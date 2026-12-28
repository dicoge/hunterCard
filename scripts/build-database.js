/**
 * build-database.js — 統合爬蟲 + 圖片下載 + 資料庫產出
 *
 * 流程：
 * 1. 用 Puppeteer 爬 yuyu-tei 價格 + 圖片 URL（含反偵測頭部）
 * 2. 若 Puppeteer 失敗，自動降級到 HTTP fetch（Node 內建，不需瀏覽器）
 * 3. 下載新卡片圖片到 data/images/
 * 4. 讀取 data/official/*.json 合併基本資料
 * 5. 產出 data/database.json
 * 6. 安全檢查：totalCards < 50 就拋錯
 */

// ─── Output Tee: 所有 console 輸出也寫入 data/scrape-log.txt ───
import fs from 'fs';
import path from 'path';
import https from 'https';
import { fileURLToPath } from 'url';
import * as cheerio from 'cheerio';
import { addZhNames } from './add-zh-names.js';
import { applyOfficialArtworkLabels, normalizeVerifiedYellColors } from './lib/official-artwork-labels.mjs';
import { addDiscoveredOfficialSeriesNames } from './sync-official-catalog-to-database.mjs';
import { withOfficialLocalizationStatus } from './lib/official-localization-status.mjs';
import { computeGrowthDeltas } from './lib/yt-growth.js';
import { canonicalVariantKey, normalizeRarityCode } from './lib/variant-key.js';
import { isCanonicalCardNumber, canonicalizeCardNumber, CANONICAL_CARD_NUMBER_RE } from './lib/card-number.js';
import { canonicalizePrices, canonicalYuyuName, canonicalYuyuImage } from './lib/canonical-printings.js';
import {
  buildPreservationIndex,
  findPreservedMatch,
  applyPreservedMarketFields,
  seedCanonicalHistoryFiles,
  stampHistoryRecord,
  filterProvenanceMatchedRecords,
  findAmbiguousPromoRowIds,
  hasCurrentPriceProvenance,
  findUnprovenPriceHistoryViolations,
  pricesEntryExactPrintMatchesSource,
  yuyuImageProductPath,
  isKnownPromoPath,
  promoPathMatchesCardNumber,
  restoreBuyPriceHistory,
  restoreBuyQuotes,
} from './lib/preserve-market-fields.js';
import { orderCardsForDetailAlignment } from './lib/order-cards-for-detail-alignment.js';
import { capturePriorBuySources } from './lib/buy-source-cache.js';
import { collectPriceEvidence, writePriceEvidenceAtomic } from './lib/price-evidence.js';
import {
  classifyExactPrintPayload,
  ent07OwnPromoPayloadProven,
  evaluatePriceRegressionGate,
  buildPriceRejectionManifest,
  formatGateViolations,
  writeJsonAtomic,
  makeRejection,
  isPricedRow,
} from './lib/price-regression-gate.mjs';
import {
  reconcileScrapedCoverage,
  reconciliationManifestBlock,
  formatReconciliationFailure,
  scrapedListingId,
} from './lib/price-coverage-reconciliation.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(PROJECT_DIR, 'data');
const LOG_PATH = path.join(DATA_DIR, 'scrape-log.txt');

// DIC-1349 (CR round 3, hermeticity fix): only initialise data/scrape-log.txt
// and rewire console.log/console.error to tee into it when this module is
// invoked as the main script. Importing `parseCardHtml` from a test file
// otherwise overwrites the tracked log at ES-module-import time — earlier
// than any snapshot the test can take — which was the CR-flagged "test
// leaves data/scrape-log.txt dirty" hermeticity blocker.
const IS_MAIN_MODULE = process.argv[1]?.includes('build-database');
if (IS_MAIN_MODULE) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  // Write initial log
  fs.writeFileSync(LOG_PATH, `=== Scrape Log ${new Date().toISOString()} ===\n`, 'utf-8');

  // Tee: capture console.log AND console.error to log file
  const origLog = console.log;
  const origError = console.error;
  console.log = function(...args) {
    const msg = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ');
    fs.appendFileSync(LOG_PATH, msg + '\n', 'utf-8');
    origLog.apply(console, args);
  };
  console.error = function(...args) {
    const msg = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ');
    fs.appendFileSync(LOG_PATH, '[ERROR] ' + msg + '\n', 'utf-8');
    origError.apply(console, args);
  };
}
// ─── End Tee ───

// Catch unhandled promise rejections for better diagnostics
process.on('unhandledRejection', (reason) => {
  console.error('\n❌ Unhandled Rejection:', reason);
  process.exit(1);
});

const BASE_URL = 'https://yuyu-tei.jp';
const SCRIPT_DIR = __dirname;
const IMAGES_DIR = path.join(DATA_DIR, 'images');
const OFFICIAL_DIR = path.join(DATA_DIR, 'official');
const OUTPUT_PATH = path.join(DATA_DIR, 'database.json');
const YUYU_IMAGE_BASE = 'https://card.yuyu-tei.jp/hocg/100_140';

// Extra HTTP headers to mimic a real browser
const EXTRA_HEADERS = {
  'Accept-Language': 'ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
};

// User-Agent for fetch-based requests
const UA_STRING = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Series URLs - same as scrape-yuyu-prices.js
//
// Known special series → yuyu-tei URL mapping
const SPECIAL_URLS = {
  'hPR': '/sell/hocg/s/special/1',
  'hY': '/sell/hocg/s/special/2',
  'ent07': '/sell/hocg/s/special/4',
  'hCS01': '/sell/hocg/s/special/5',
  'hPC01': '/sell/hocg/s/special/7',
  'hSD2025summer': '/sell/hocg/s/special/8',
};

// Series without a yuyu-tei page (skip with warning)
// hCO02 / hCO03 (エクストリーマーカップ25-26 Final オフィシャルホロカコレクションA / B,
// first synced 2026-10-13): yuyu-tei listed no such product when checked read-only
// 2026-10-14T16:14–16:17Z — the hocg product navigation (38 vers[] entries) had no
// コレクションA/B / Final entry, and the card-number searches for all 12 printings
// returned only their hBP/hSD/hEB01/promo siblings — yuyu labels collection-set
// printings explicitly (e.g. ohc02 "(パラレル/2025ライブセット)"), and none says
// コレクションA/B. Re-check and map to the real page once yuyu adds the product.
// Sibling listings cannot leak in: yuyuEntryMatchesOfficial requires the listing's
// sourceSeries to equal the printing's own product.
// hCS02 (2nd Anniversary Celebration Set, first synced 2026-11-30, 7 official cardNumbers):
// checked read-only 2026-11-30T14:2xZ — the hocg vers[] navigation has no Celebration Set
// entry. The nearest product, ohc04 "オフィシャルホロカコレクション-2nd Anniversary-", lists
// 52 cardNumbers (a superset of hCS02's 7), so its identity with hCS02 is not proven; hCS02
// printings ship unpriced (fail-closed, no borrowed price) until a matching page is confirmed.
// hSS01 (Christmas Special Set 2026): official product is confirmed, but no
// exact-print Yuyu product page was verified on 2026-12-28. Keep this source
// unmapped pending evidence rather than guessing a page or borrowing sibling prices.
const NO_PAGE_SERIES = new Set(['hCO01', 'hCO02', 'hCO03', 'hCS02', 'hWF01', 'hSS01']);

/**
 * Generate series page list from database.json, replacing hardcoded SERIES_PAGES.
 * Falls back gracefully if database.json is missing or unreadable.
 */
function generateSeriesPages() {
  let db;
  try {
    db = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'database.json'), 'utf-8'));
  } catch (err) {
    console.warn(`[warn] 無法讀取 data/database.json (${err.message}) — 使用空 series 清單`);
    return [];
  }

  if (!db.cards || typeof db.cards !== 'object') {
    console.warn('[warn] database.json 格式錯誤：缺少 cards 欄位');
    return [];
  }

  const seriesCodes = new Set(Object.values(db.cards).map(c => c.series));
  const hbpSeries = [];
  const hsdSeries = [];
  const hysSeries = [];
  const hebSeries = [];
  const specialSeries = [];

  for (const series of seriesCodes) {
    if (NO_PAGE_SERIES.has(series)) {
      console.warn(`[warn] 系列 "${series}" — 無對應 yuyu-tei URL，跳過`);
      continue;
    }

    if (SPECIAL_URLS[series]) {
      specialSeries.push({ name: series, url: SPECIAL_URLS[series] });
    } else if (series.startsWith('hBP')) {
      const code = series.toLowerCase();
      if (series === 'hBP04') {
        hbpSeries.push({ name: series, url: `/sell/hocg/s/${code}` });
      } else {
        hbpSeries.push({ name: series, url: `/sell/hocg/s/search?search_word=&vers[]=${code}` });
      }
    } else if (series.startsWith('hSD')) {
      hsdSeries.push({ name: series, url: `/sell/hocg/s/search?search_word=&vers[]=${series.toLowerCase()}` });
    } else if (series.startsWith('hYS')) {
      hysSeries.push({ name: series, url: `/sell/hocg/s/${series.toLowerCase()}` });
    } else if (series.startsWith('hEB')) {
      // DIC-1167 (2026-09-26): extra boosters have their own yuyu product page
      // (listing images under /hocg/…/heb01/). Without this branch the whole
      // hEB01 product (214 official rows, 34 cardNumbers) was never scraped
      // and every row shipped null — the listings the builder did see came
      // only from other products' pages and correctly failed exact-print proof.
      hebSeries.push({ name: series, url: `/sell/hocg/s/search?search_word=&vers[]=${series.toLowerCase()}` });
    } else {
      console.warn(`[warn] 系列 "${series}" — 無對應 yuyu-tei URL，跳過`);
    }
  }

  const sortByName = (a, b) => a.name.localeCompare(b.name);
  hbpSeries.sort(sortByName);
  hsdSeries.sort(sortByName);
  hysSeries.sort(sortByName);
  hebSeries.sort(sortByName);
  specialSeries.sort(sortByName);

  return [...hbpSeries, ...hsdSeries, ...hysSeries, ...hebSeries, ...specialSeries];
}

const SERIES_PAGES = generateSeriesPages();

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function sanitizePriceHistory(priceHistory) {
  if (!priceHistory || typeof priceHistory !== 'object') return priceHistory;

  const entries = Object.entries(priceHistory).sort(([a],[b]) => a.localeCompare(b));
  if (entries.length < 3) return priceHistory;

  const laterHalf = entries.slice(Math.floor(entries.length / 2));
  const laterPrices = laterHalf.map(([,p]) => p).filter(Boolean).sort((a,b) => a-b);
  const median = laterPrices[Math.floor(laterPrices.length/2)];
  if (!median) return priceHistory;

  const cleaned = {};
  let removedCount = 0;
  entries.forEach(([date, price]) => {
    if (price > 0 && price <= median * 5) {
      cleaned[date] = price;
    } else {
      console.warn(`[sanitize] 移除疑似髒資料：${date} ¥${price}（中位數 ¥${median}）`);
      removedCount++;
    }
  });
  if (removedCount > 0) {
    console.warn(`[sanitize] 共移除 ${removedCount} 筆疑似髒資料，保留 ${Object.keys(cleaned).length} 筆`);
  }
  return cleaned;
}

/**
 * DIC-1349 (CR round 3): parse the yuyu-tei HTTP-fallback HTML into
 * per-listing rows using a real HTML parser (cheerio / parse5) instead
 * of hand-rolled regex + depth counting.
 *
 * History. The pre-DIC-1349 implementation stripped every HTML tag
 * before parsing and looked up `<img>` URLs from raw HTML using
 * text-position offsets that did not correspond to HTML positions —
 * every fallback listing landed with an empty / wrong `yuyuImage` and
 * the DIC-1334 exact-print gate rejected all of them (0 / 1,196 in
 * DIC-1348 QA). Two rounds of regex hardening (dc987ef09 → 1871f8c55)
 * closed several bypasses but the CR flagged three more that a regex-
 * based parser cannot address soundly:
 *
 *   1. A genuinely-unclosed `<div class="card-product">` whose own
 *      `</div>` was missing was still admitted, because a div-depth
 *      counter cannot tell an ancestor `</div>` apart from the card's
 *      own — both bring depth back to zero.
 *   2. `getTagAttr` used `\b${name}`, so `data-class="card-product"` and
 *      `data-class="cart_ver"` matched the same regex as real `class`
 *      attributes (word boundary between `data-` and the attribute
 *      name).
 *   3. The container regex only accepted `class="…"` / `class='…'`, so
 *      the valid bare `<div class=card-product>` shape produced zero
 *      rows.
 *
 * A real HTML5 parser fixes each of these by construction: parse5
 * auto-closes unclosed elements at their natural parent boundary,
 * attribute names are token-scoped (never prefixed), and bareword /
 * quoted / single-quoted / entity-encoded attributes all round-trip
 * identically. Cheerio is already a `dependencies` entry (used by other
 * scripts) so no new package is added.
 *
 * Contract (per parsed card-product element, all reads via cheerio DOM):
 *   - product image: any descendant `<img>` whose `src` is NOT the
 *     starbtn asset on the `cdn.yuyu-tei.jp` CDN is a product-image
 *     candidate. Every product-image candidate's `src` MUST parse via
 *     `yuyuImageProductPath` — a present-but-invalid image drops the
 *     card. Only an absent product image (no non-CDN `<img>` at all)
 *     falls back to synthesising the canonical
 *     `/hocg/100_140/{cart_ver}/{cart_cid}.jpg` URL from the block's
 *     own `<input class="cart_ver">` / `<input class="cart_cid">`, and
 *     that synthesised URL is itself validated via
 *     `yuyuImageProductPath` before admission.
 *   - card number + rarity: product image `alt` (`hXXX-nnn RARITY name`),
 *     falling back to the standalone `<span>hXXX-nnn</span>`.
 *   - card name: `<h4>` inner text (entity-decoded).
 *   - price: first `[\d,]+ 円` in the element's own text.
 *   - `imageVersion` / `imageCid`: `<input class="cart_ver">` /
 *     `<input class="cart_cid">` within the card. Class tokens are
 *     matched by cheerio's class-selector, so no prefix ambiguity.
 */
function decodeHtmlEntities(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    // '&amp;' MUST be last so `&amp;quot;` does not double-decode into `"`.
    .replace(/&amp;/g, '&');
}

function parseCardProductElement($, el) {
  const $el = $(el);

  // 0a) Source-element boundary (CR round-3 fix): a well-formed
  //    card-product NEVER contains another card-product as a descendant
  //    — they are siblings, not nested. If cheerio sees one nested,
  //    it means an outer card-product's own `</div>` was missing and
  //    HTML5 parsing folded what would be its sibling INTO it (there is
  //    no implicit-close rule for `<div>`). Dropping the outer prevents
  //    the classic "unclosed outer with empty product-img borrows the
  //    later sibling's trusted image / cart provenance and emits its own
  //    laundered price" bypass the CR round-3 mutation flagged. The
  //    nested card-product is still enumerated separately by parseCardHtml
  //    and processed independently.
  if ($el.find('div.card-product').length > 0) return null;

  // 0a2) Enclosing wrapper closure chain (CR round-6 fix): walk the card's
  //    ancestor chain (div / section / article / main) up to <body> and
  //    verify every ancestor was EXPLICITLY closed in the source (parse5
  //    exposes `sourceCodeLocation.endTag` only when it saw a real
  //    closing tag). An unclosed ancestor is a signal that this card
  //    may have absorbed the ancestor's `</div>` via HTML5's no-
  //    implicit-close rule for `<div>` — the CR round-6 mutation where
  //    a folded footer counter + cart_sell_in appear inside an outer
  //    whose OWN `</div>` was missing, so parse5 attributed the row's
  //    close to the card and left the row unclosed.
  //
  //    The check must not reject a well-formed card whose LATER sibling
  //    caused the ancestor unclosure. Exception rule: for each unclosed
  //    ancestor along the chain, check whether the subtree we are
  //    walking up from has any FOLLOWING SIBLING with its own explicit
  //    `endTag`. If yes, some sibling AFTER our subtree extends into
  //    the ancestor's would-be close space — our own bounds remain
  //    trustworthy. If no following sibling has an explicit `endTag`,
  //    our card is at the tail of the unclosed ancestor and its own
  //    close was very likely the ancestor's absorbed `</div>`. Drop
  //    fail-closed.
  //
  //    Real yuyu-tei markup wraps every card in `<div class="col-md">`
  //    inside `<div class="row …">` inside `<div class="container">`
  //    inside `<main>`, and every wrapper is explicitly closed — the
  //    whole ancestor chain passes on real input. The CR round-6
  //    mutation has one card as the only child of an unclosed row; no
  //    following sibling has an endTag → drop.
  {
    let $child = $el;
    let $ancestor = $child.parent();
    while ($ancestor.length) {
      const anc = $ancestor[0];
      const tag = String(anc?.tagName || '').toLowerCase();
      if (!tag || tag === 'body' || tag === 'html' || tag === '#document') break;
      // Stop if we hit a card-product ancestor — nested card-products
      // are structurally impossible in real markup and can only appear
      // when an outer card was unclosed and cheerio folded us in as a
      // descendant. Our own wrapper lives inside that outer; the outer
      // is dropped separately by the round-3 nested-card guard (0a).
      // We must not blame the sibling for the outer's unclosure.
      const ancClass = String(anc.attribs?.class || '');
      if (ancClass.split(/\s+/).includes('card-product')) break;
      if (!anc.sourceCodeLocation?.endTag) {
        // Parent is unclosed. If our subtree at this level has any
        // following sibling, we cannot be the absorber (the absorber
        // is whatever content sits at the tail of the unclosed
        // ancestor). Following sibling can itself be malformed —
        // that's a separate card-product's problem, not ours; a
        // sibling that is a nested-card-product weirdness is caught
        // by the round-3 guard (0a) on that card independently.
        if ($child.next().length === 0) return null;
      }
      $child = $ancestor;
      $ancestor = $ancestor.parent();
    }
  }

  // 0b) Structural invariant: a real yuyu-tei card-product always contains
  //    a `<div class="… product-img …">` container (which wraps the
  //    product image). A card-product with no such container is either a
  //    UI shell or the CR round-2 "genuinely unclosed with no product-img"
  //    bypass shape — HTML5 parsing keeps footer inputs as children of an
  //    unclosed `<div>`, so parse5 cannot on its own tell an unclosed card
  //    apart from a well-formed one whose image tag happens to be absent.
  //    Requiring the yuyu-tei structural signature is the guard: the
  //    malformed shape the CR flagged ("only span, h4, strong, and footer
  //    cart inputs") has no product-img container, so it fails closed
  //    here. Every real yuyu-tei card-product ships with this container,
  //    and the regression fixture ships it even when the inner `<img>` is
  //    intentionally omitted.
  if ($el.find('div.product-img').length < 1) return null;

  // 1) Product image candidates — every descendant <img> that is NOT the
  //    starbtn asset on the CDN. A present-but-invalid one drops the card.
  const productImgs = $el.find('img').toArray().filter((img) => {
    const src = String($(img).attr('src') || '').toLowerCase();
    if (src.startsWith('https://cdn.yuyu-tei.jp/')) return false;
    if (src.startsWith('http://cdn.yuyu-tei.jp/')) return false;
    return true;
  });
  let productImg = null;
  let rawImageUrl = '';
  if (productImgs.length > 0) {
    for (const img of productImgs) {
      const src = String($(img).attr('src') || '');
      if (!yuyuImageProductPath(src)) return null;
    }
    productImg = productImgs[0];
    rawImageUrl = String($(productImg).attr('src') || '');
  }

  // 2) Card number + rarity — product image alt, with <span>hXXX-nnn</span> fallback.
  const alt = productImg ? String($(productImg).attr('alt') || '') : '';
  const altNumMatch = alt.match(/(h[A-Z]{1,3}\d+-\d{2,3})/i);
  let cardNum = altNumMatch ? altNumMatch[1] : '';
  if (!cardNum) {
    // First <span> whose text is exactly a canonical card number.
    $el.find('span').each((_, span) => {
      if (cardNum) return;
      const txt = ($(span).text() || '').trim();
      const m = txt.match(/^(h[A-Z]{1,3}\d+-\d{2,3})$/i);
      if (m) cardNum = m[1];
    });
  }
  if (!cardNum) return null;

  const altRarityMatch = alt.match(/h[A-Z]{1,3}\d+-\d{2,3}\s+([A-Z]{1,4})\b/i);
  const rarity = altRarityMatch ? altRarityMatch[1] : '';

  // 3) Price — first `[\d,]+ 円` in the element's own text. Cheerio's
  //    .text() returns the concatenated descendant text, which is exactly
  //    what the original regex-based parser walked.
  const cardText = $el.text() || '';
  const priceMatch = cardText.match(/([\d,]+)\s*円/);
  if (!priceMatch) return null;
  const price = parseInt(priceMatch[1].replace(/,/g, ''), 10);
  if (!Number.isFinite(price) || price <= 0) return null;

  // 4) Card name — <h4> inner text, entity-decoded. Fall back to the alt
  //    with the cardNum + rarity tokens stripped when no <h4> is present.
  const $h4 = $el.find('h4').first();
  let name = $h4.length ? decodeHtmlEntities(($h4.text() || '')).replace(/\s+/g, ' ').trim() : '';
  if (!name && alt) {
    const nameFromAlt = alt.replace(/^h[A-Z]{1,3}\d+-\d{2,3}\s*[A-Z]{1,4}?\s*/i, '').trim();
    if (nameFromAlt) name = nameFromAlt;
  }

  // 5) cart_ver / cart_cid inputs — CR round-5 source-boundary invariant:
  //    yuyu-tei's real card-product always has BOTH a direct-child
  //    `<div class="… counter …">` (holding cart_ver / cart_cid /
  //    cart_gid / … inputs) AND a direct-child `<a class="cart_sell_in">`
  //    (the "カートへ" cart button), and `cart_sell_in` appears AFTER
  //    `.counter` in source order — it is the LAST direct child in
  //    real markup. This is the yuyu-tei structural signature.
  //
  //    The earlier CR-round-4 fix used `$el.find('div.counter')` — an
  //    UNRESTRICTED descendant lookup. HTML5 parsing has no implicit-
  //    close rule for `<div>`, so an unclosed card-product absorbs any
  //    following HTML (footer / next sibling) until an ancestor closes,
  //    and a footer that ships its OWN `<div class="counter">` with
  //    cart_ver / cart_cid gets folded into the unclosed card as a
  //    descendant. Unrestricted `.find` picks that folded `.counter`
  //    up and the parser synthesises a laundered `/hbp04/99999.jpg`
  //    URL. That is the CR-round-5-reported bypass.
  //
  //    The invariant enforced here proves the card was EXPLICITLY closed
  //    with its own contents inside via three cross-checks that a folded
  //    footer would collectively fail:
  //      (a) `.counter` is a DIRECT child of the card (not a nested
  //          descendant that could belong to a folded structure);
  //      (b) `a.cart_sell_in` is also a direct child, source-ordered
  //          AFTER `.counter` — real yuyu-tei always has this button
  //          as the LAST direct child, and it lives INSIDE the card's
  //          own scope;
  //      (c) the card's parse5 `endTag.startOffset` is >= the
  //          cart_sell_in's `endOffset` — proves the card's `</div>`
  //          closes AFTER its own cart_sell_in in the raw HTML, i.e.
  //          the explicit close is real rather than an ancestor's
  //          `</div>` that happens to satisfy depth counting.
  //
  //    A folded footer that ships a `.counter` cannot pass all three:
  //    it either does not include a `cart_sell_in` (round-4 / round-5
  //    plain / counter-only mutations), includes one but in the wrong
  //    source order, or the outer card's endTag falls before the folded
  //    button's endOffset. In every failure mode the card drops via the
  //    no-cart-inputs fallthrough.
  const $counter = $el.children('div.counter').first();
  const $sellIn = $el.children('a.cart_sell_in').first();
  const cardEndTag = $el[0]?.sourceCodeLocation?.endTag;
  let imageVersion = '';
  let imageCid = '';
  if ($counter.length && $sellIn.length && cardEndTag) {
    const counterEnd = $counter[0]?.sourceCodeLocation?.endOffset ?? -1;
    const sellInStart = $sellIn[0]?.sourceCodeLocation?.startOffset ?? -1;
    const sellInEnd = $sellIn[0]?.sourceCodeLocation?.endOffset ?? -1;
    const cardEndStart = cardEndTag.startOffset ?? -1;
    const wellFormed =
      counterEnd >= 0 && sellInStart >= 0 && sellInEnd >= 0 && cardEndStart >= 0
      && counterEnd <= sellInStart
      && sellInEnd <= cardEndStart;
    if (wellFormed) {
      imageVersion = String($counter.find('input.cart_ver').first().attr('value') || '');
      imageCid = String($counter.find('input.cart_cid').first().attr('value') || '');
    }
  }

  // 6) Final `yuyuImage`:
  //      (i) the product `<img src>` verified in step (1), or
  //     (ii) the canonical `/hocg/100_140/{ver}/{cid}.jpg` synth when the
  //          block has NO product image and BOTH cart_ver + cart_cid.
  //    Either way, the resulting URL is re-run through
  //    `yuyuImageProductPath` before admission.
  let yuyuImage = rawImageUrl;
  if (!yuyuImage && imageVersion && imageCid) {
    const safeVer = /^[A-Za-z0-9-]+$/.test(imageVersion) ? imageVersion : '';
    const safeCid = /^[A-Za-z0-9-]+$/.test(imageCid) ? imageCid : '';
    if (safeVer && safeCid) {
      yuyuImage = `https://card.yuyu-tei.jp/hocg/100_140/${safeVer}/${safeCid}.jpg`;
    }
  }
  if (!yuyuImage) return null;
  if (!yuyuImageProductPath(yuyuImage)) return null;

  return {
    cardNum,
    sellPrice: price,
    rarity,
    name,
    yuyuImage,
    imageVersion,
    imageCid,
  };
}

export function parseCardHtml(html) {
  const results = [];
  if (typeof html !== 'string' || html.length === 0) return results;
  // `sourceCodeLocationInfo: true` is required so parseCardProductElement's
  // CR-round-5 source-boundary invariant can consult parse5's per-node
  // source ranges (raw-HTML startOffset / endOffset / endTag) to prove
  // that `.counter` and `a.cart_sell_in` are OWNED by the current
  // explicitly-closed card wrapper — not folded in from footer HTML that
  // HTML5 parsing absorbed into an unclosed card.
  const $ = cheerio.load(html, { sourceCodeLocationInfo: true });
  $('div.card-product').each((_, el) => {
    const parsed = parseCardProductElement($, el);
    if (parsed) results.push(parsed);
  });
  return results;
}

/**
 * 降級方案：用 Node.js 內建 fetch + regex 解析 HTML
 * 不需要 Puppeteer/Chrome，減少 CI 環境依賴
 */
async function scrapeSeriesPageWithFetch(url) {
  console.log(`  [fetch] GET ${url}`);

  const response = await fetch(url, {
    headers: {
      'User-Agent': UA_STRING,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7',
      'Referer': 'https://yuyu-tei.jp/',
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }

  const html = await response.text();
  console.log(`  [fetch] Downloaded ${html.length} bytes`);

  const cards = parseCardHtml(html);
  console.log(`  [fetch] Parsed ${cards.length} cards from HTML`);

  if (cards.length === 0) {
    // Diagnostic: what does the HTML look like?
    console.log(`  [fetch] WARN: No cards found. HTML snippet: ${html.slice(0, 300).replace(/\n/g, ' ')}`);
  }

  return cards;
}

/**
 * 下載單張圖片到 data/images/{cardNumber}.jpg
 * 增量：已存在就跳過
 */
async function downloadImage(url, destPath) {
  if (fs.existsSync(destPath)) {
    return false; // 已存在，跳過
  }
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    https.get(url, (response) => {
      // Handle redirects
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        file.close();
        fs.unlinkSync(destPath);
        resolve(downloadImage(response.headers.location, destPath));
        return;
      }
      if (response.statusCode !== 200) {
        file.close();
        fs.unlinkSync(destPath);
        reject(new Error(`HTTP ${response.statusCode} for ${url}`));
        return;
      }
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        resolve(true); // 新下載
      });
    }).on('error', (err) => {
      file.close();
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      reject(err);
    });
  });
}

/**
 * 用 Puppeteer 開啟頁面、等待卡片元素載入、用 page.evaluate 抽取資料
 * 含反偵測：額外 header、navigator.webdriver 覆蓋、隨機 viewport
 */
async function scrapeSeriesPage(browser, url) {
  const page = await browser.newPage();

  // Give navigation more headroom so a slow-but-alive page isn't mistaken for a
  // crash and forced into a browser relaunch (DIC-442).
  page.setDefaultNavigationTimeout(45000);
  page.setDefaultTimeout(30000);

  // 1. Set extra HTTP headers
  await page.setExtraHTTPHeaders(EXTRA_HEADERS);

  // Additional anti-detection: override navigator properties
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    // Override plugins array to match real browser
    Object.defineProperty(navigator, 'plugins', {
      get: () => [1, 2, 3, 4, 5],
    });
    // Override languages
    Object.defineProperty(navigator, 'languages', {
      get: () => ['ja-JP', 'ja', 'en-US', 'en'],
    });
    // Remove chrome.runtime (headless Chrome has this, real Chrome doesn't in some cases)
    // Override chrome object
    window.chrome = {
      runtime: {},
      loadTimes: function() {},
      csi: function() {},
      app: {},
    };
  });

  // 3. Random viewport size (1280-1366 width, 768-900 height)
  const width = Math.floor(Math.random() * (1366 - 1280 + 1)) + 1280;
  const height = Math.floor(Math.random() * (900 - 768 + 1)) + 768;
  await page.setViewport({ width, height });

  // 4. Set realistic User-Agent to avoid Cloudflare headless detection
  await page.setUserAgent(UA_STRING);

  try {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });

    // 4. Diagnostic: check page structure (helps debug CI failures)
    const diag = await page.evaluate(() => ({
      title: (document.title || '').slice(0, 80),
      cardProduct: document.querySelectorAll('.card-product').length,
    }));
    if (diag.cardProduct === 0) {
      console.log(`  [diag] Page title: "${diag.title}"`);
      console.log(`  [diag] No .card-product found — will retry with short wait`);
      // Give it one more chance with a short wait
      try {
        await page.waitForSelector('.card-product', { timeout: 5000 });
      } catch {
        console.log(`  [diag] Still no .card-product — proceeding with fallback`);
      }
    }

    // Scroll to bottom to trigger lazy loading of all content
    await page.evaluate(async () => {
      await new Promise((resolve) => {
        let totalHeight = 0;
        const distance = 300;
        const timer = setInterval(() => {
          const scrollHeight = document.body.scrollHeight;
          window.scrollBy(0, distance);
          totalHeight += distance;
          if (totalHeight >= scrollHeight) {
            clearInterval(timer);
            resolve(true);
          }
        }, 50);
      });
    });
    // Small wait for any remaining lazy-loaded content
    await sleep(1000);

    // Extract card data directly from the DOM using page.evaluate
    const cards = await page.evaluate(() => {
      const results = [];
      const products = document.querySelectorAll('.card-product');
      products.forEach(el => {
        const text = el.textContent.trim();

        // Extract card number
        const numMatch = text.match(/(h[A-Z]{1,3}\d+-\d{2,3})/i);
        if (!numMatch) return;
        const cardNum = numMatch[1];

        // Extract price
        const priceMatch = text.match(/([\d,]+)\s*円/);
        if (!priceMatch) return;
        const price = parseInt(priceMatch[1].replace(/,/g, ''));
        if (isNaN(price) || price <= 0) return;

        // Extract card name
        const lines = text.split('\n').map(l => l.trim()).filter(l => l);
        let name = '';
        let rarity = '';
        const numIdx = lines.findIndex(l => l.match(/h[A-Z]{1,3}\d+-\d{2,3}/i));
        if (numIdx >= 0 && numIdx + 1 < lines.length) {
          // Extract rarity code (e.g. "OUR", "OSR") from the line containing cardNum
          const cardLine = lines[numIdx];
          const rarityMatch = cardLine.match(/h[A-Z]{1,3}\d+-\d{2,3}\s+([A-Z]{2,4})\b/i);
          if (rarityMatch) rarity = rarityMatch[1];
          for (let i = numIdx + 1; i < lines.length; i++) {
            if (!lines[i].match(/[\d,]+\s*円/) && !lines[i].includes('在庫') && !lines[i].includes('カート')) {
              name = lines[i];
              break;
            }
          }
        }

        // If name is still empty, try parsing differently
        if (!name && lines.length > 0) {
          // Try extracting from the line with cardNum
          const cardLine = lines[numIdx >= 0 ? numIdx : 0];
          // Format: "hBP01-001 OSR 天音かなた" → remove cardNum and rarity
          const namePart = cardLine.replace(/h[A-Z]{1,3}\d+-\d{2,3}\s*[A-Z]{2,4}\s*/i, '').trim();
          if (namePart && namePart.length > 1) name = namePart;
        }

        // Extract image URL (+ its alt, which carries the listing identity)
        let imageUrl = '';
        let imageAlt = '';
        const imgs = el.querySelectorAll('img');
        imgs.forEach(img => {
          const src = img.getAttribute('src') || '';
          if (src.includes('card.yuyu-tei.jp')) {
            imageUrl = src;
            imageAlt = img.getAttribute('alt') || '';
          }
        });

        // DIC-1461: yuyu-tei's redesigned card-product renders the card
        // number alone in its own <span> and the name in an <h4>, so the
        // legacy single-line "hXXX-nnn RARITY name" text shape no longer
        // exists and the line-based rarity extraction above yields '' for
        // every listing (the 2026-09-17 1216→424 collapse: without a rarity
        // token, only single-candidate printings can prove). The listing's
        // own product image alt still carries the full immutable identity
        // ("hBP01-001 OUR 天音かなた(パラレル)"), and the DIC-1349 HTTP
        // fallback parser already sources card number + rarity from that
        // same alt. Mirror it here, gated on the alt's own card number
        // matching THIS listing's card number so a foreign alt can never
        // vouch for the wrong card. No fallback beyond the listing itself.
        if (!rarity && imageAlt) {
          const altNumMatch = imageAlt.match(/(h[A-Z]{1,3}\d+-\d{2,3})/i);
          if (altNumMatch && altNumMatch[1].toUpperCase() === cardNum.toUpperCase()) {
            const altRarityMatch = imageAlt.match(/h[A-Z]{1,3}\d+-\d{2,3}\s+([A-Z]{1,4})\b/i);
            if (altRarityMatch) rarity = altRarityMatch[1];
          }
        }

        // Extract version/cid for backup URL
        const versionInput = el.querySelector('.cart_ver');
        const cidInput = el.querySelector('.cart_cid');
        const version = versionInput ? versionInput.value : '';
        const cardId = cidInput ? cidInput.value : '';

        results.push({
          cardNum,
          sellPrice: price,
          rarity,
          name,
          yuyuImage: imageUrl || (version && cardId ? `https://card.yuyu-tei.jp/hocg/100_140/${version}/${cardId}.jpg` : ''),
          imageVersion: version,
          imageCid: cardId,
        });
      });
      return results;
    });

    return cards;
  } finally {
    await page.close();
  }
}

// ─── DIC-1167: yuyu-stage wall-clock budgets ────────────────────────────────
// 2026-09-24 P0: the inline yuyu Puppeteer loop hung inside an unbounded
// operation (page.evaluate scroll/extraction after the hSD09 renderer-crash
// relaunch) — setDefaultNavigationTimeout/setDefaultTimeout do not cover
// page.evaluate or puppeteer.launch, so the build sat until the external
// 600s supervisor killed it (exit 124) and a fully-scraped official catalog
// was silently discarded. Pricing must NEVER block official-catalog
// publication: every yuyu operation gets a wall-clock budget, and budget
// expiry RESOLVES the stage with the partial prices collected so far. The
// downstream DIC-1321 partial-scrape preservation then keeps previously
// proven exact-print prices and leaves truly-unknown printings null — no
// sibling/cardNumber/cross-rarity/cross-product/cross-version fallback.
function positiveIntEnv(name, fallback) {
  const raw = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}
const YUYU_STAGE_BUDGET_MS = positiveIntEnv('HUNTERCARD_YUYU_STAGE_BUDGET_MS', 480_000);
const YUYU_SERIES_BUDGET_MS = positiveIntEnv('HUNTERCARD_YUYU_SERIES_BUDGET_MS', 90_000);
const YUYU_LAUNCH_BUDGET_MS = positiveIntEnv('HUNTERCARD_YUYU_LAUNCH_BUDGET_MS', 45_000);

// DIC-1167 (2026-09-29 P0): the scheduler sizes the stage budget from its own
// run deadline, so on a tight day the stage ends before the tail of the series
// list. Visiting series in a fixed order would starve the SAME tail every day
// (hEB01/hPR/specials sit last) — their prices would never refresh and newly
// listed printings would stay null forever. A non-negative rotation seed
// (the scheduler passes the epoch day) rotates the VISIT order so every series
// leads within a few days. Prices are still merged in canonical series order,
// so the rotation never changes which entry wins downstream. Unset = the
// historical fixed order.
function rotationSeedEnv() {
  const raw = process.env.HUNTERCARD_YUYU_ROTATION_SEED;
  if (raw == null || !/^\d+$/.test(raw.trim())) return null;
  return Number.parseInt(raw.trim(), 10);
}

function rotateSeriesVisitOrder(seriesPages, rotationSeed) {
  if (!Number.isInteger(rotationSeed) || rotationSeed < 0 || seriesPages.length < 2) return [...seriesPages];
  const offset = rotationSeed % seriesPages.length;
  return [...seriesPages.slice(offset), ...seriesPages.slice(0, offset)];
}

// `timeout` bounds puppeteer.launch's wait for the browser process to start;
// `protocolTimeout` bounds EVERY CDP call — including the page.evaluate
// scroll/extraction ops that the per-page navigation/default timeouts do not
// cover (the exact op class that hung on 2026-09-24). The per-series
// withWallClock race is the primary bound; protocolTimeout is the CDP-level
// backstop when the transport itself wedges.
const LAUNCH_OPTS = {
  headless: 'new',
  timeout: YUYU_LAUNCH_BUDGET_MS,
  protocolTimeout: 120_000,
  args: [
    '--no-sandbox',
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
    '--disable-gpu',
  ],
};

class YuyuBudgetExceededError extends Error {
  constructor(label, budgetMs) {
    super(`[DIC-1167] ${label} exceeded its ${budgetMs}ms wall-clock budget`);
    this.name = 'YuyuBudgetExceededError';
    this.budgetExceeded = true;
  }
}

// Promise.race with two hard guarantees: (1) the caller ALWAYS settles within
// budgetMs; (2) the losing promise is detached with a no-op catch so its
// eventual rejection (e.g. after the hung browser is SIGKILLed) cannot become
// an unhandled-rejection crash after the race has already settled.
function withWallClock(promise, budgetMs, label) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      Promise.resolve(promise).catch(() => {});
      reject(new YuyuBudgetExceededError(label, budgetMs));
    }, budgetMs);
    Promise.resolve(promise).then(
      (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } },
      (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } },
    );
  });
}

function isBrowserCrashError(err) {
  if (!err) return false;
  if (err.name === 'TargetCloseError' || err.name === 'ConnectionClosedError') return true;
  // A ProtocolError (incl. protocolTimeout expiry) means the CDP transport is
  // unresponsive — same remedy as a crash: relaunch a fresh browser.
  if (err.name === 'ProtocolError') return true;
  return /Protocol error|Connection closed|Target closed|Session closed|Page crashed/i.test(err.message || '');
}

// Bounded teardown: a browser whose CDP transport is wedged can hang
// browser.close() forever; escalate to SIGKILL of the child process so the
// event loop can drain and the build can exit (never exit 124).
async function disposeBrowser(browser) {
  if (!browser) return;
  try {
    await withWallClock(browser.close(), 10_000, 'browser.close');
  } catch (_) {
    try {
      const proc = typeof browser.process === 'function' ? browser.process() : null;
      if (proc) proc.kill('SIGKILL');
    } catch (_) { /* already gone */ }
  }
}

/**
 * 從 yuyu-tei 爬價格和圖片
 * 先試 Puppeteer，若失敗或結果不足則降級到 HTTP fetch
 *
 * DIC-1167: every phase of this function is wall-clock bounded and it ALWAYS
 * resolves. `truncated: true` in the result marks any run where series were
 * skipped (hang, crash retries exhausted, any other per-series error such
 * as a navigation timeout, stage budget exhausted, relaunch failure, a
 * series that yielded zero priced cards, or a failed/empty series in the
 * HTTP fetch fallback) so the caller routes it
 * through the DIC-1321 partial-scrape preservation instead of treating unvisited rows as delistings. The
 * `options` seams (launchBrowserFn / scrapeSeriesPageFn / sleepFn / …)
 * mirror scrape-yuyu-prices.js so the crash/hang paths are unit-testable.
 */
async function scrapeYuyuPrices(options = {}) {
  const {
    seriesPages = SERIES_PAGES,
    sleepFn = sleep,
    fetchAllFn = scrapeAllWithFetch,
    nowFn = Date.now,
    stageBudgetMs = YUYU_STAGE_BUDGET_MS,
    seriesBudgetMs = YUYU_SERIES_BUDGET_MS,
    launchBudgetMs = YUYU_LAUNCH_BUDGET_MS,
    rotationSeed = rotationSeedEnv(),
  } = options;

  if (process.env.HUNTERCARD_YUYU_FIXTURE_PATH) {
    const fixturePath = process.env.HUNTERCARD_YUYU_FIXTURE_PATH;
    console.log(`[database] Loading yuyu fixture: ${fixturePath}`);
    return JSON.parse(fs.readFileSync(fixturePath, 'utf-8'));
  }

  if (process.env.HUNTERCARD_SKIP_YUYU === '1') {
    console.log('[database] HUNTERCARD_SKIP_YUYU=1 — skipping yuyu price scrape');
    return { prices: {}, totalCards: 0, seriesWithPrices: 0, pricingUnavailable: true };
  }

  let scrapeSeriesPageFn = options.scrapeSeriesPageFn || scrapeSeriesPage;
  let launchBrowserFn = options.launchBrowserFn || null;

  // DIC-1167 test-only fault injection (same convention as the
  // HUNTERCARD_DIC1229_DISABLE_* hooks): make every series hang forever so
  // the E2E suite can prove a hung price stage still publishes the official
  // catalog within budget. Logs loudly so a leak into a real run is visible.
  if (process.env.HUNTERCARD_DIC1167_FAULT_HANG_YUYU === '1') {
    console.log('  [DIC-1167] ⚠️ HUNTERCARD_DIC1167_FAULT_HANG_YUYU=1 — yuyu series scrape will HANG (test-only fault injection)');
    launchBrowserFn = async () => ({ close: async () => {}, process: () => null });
    scrapeSeriesPageFn = () => new Promise(() => {});
  }

  let usePuppeteer = true;

  if (!launchBrowserFn) {
    // Try to load puppeteer-extra; if unavailable, skip to fetch
    try {
      const puppeteer = (await import('puppeteer-extra')).default;
      const StealthPlugin = (await import('puppeteer-extra-plugin-stealth')).default;
      puppeteer.use(StealthPlugin());
      launchBrowserFn = () => puppeteer.launch(LAUNCH_OPTS);
    } catch (e) {
      console.log(`[database] Puppeteer-extra not available (${e.message}), will use HTTP fetch fallback`);
      usePuppeteer = false;
    }
  }

  const allPrices = {};
  let totalCards = 0;
  let seriesWithPrices = 0;
  let truncated = false;
  // DIC-1167 CR cbad0ba6: a series page that loads but yields zero priced
  // cards (WAF/challenge page, markup the parser no longer matches) was not
  // actually scraped. Every configured series has live listings, so an empty
  // one is missing evidence, not a delisting. Tracked separately because the
  // HTTP fetch fallback re-visits every series and reports its own gaps.
  const emptySeries = [];
  const stageDeadline = nowFn() + stageBudgetMs;

  if (usePuppeteer) {
    console.log('[database] Starting yuyu-tei scrape (Puppeteer)...');
    let browser = null;
    try {
      browser = await withWallClock(launchBrowserFn(), launchBudgetMs, 'puppeteer launch');
    } catch (e) {
      console.log(`[database] Puppeteer launch failed: ${e.message}. Falling back to HTTP fetch.`);
      usePuppeteer = false;
    }

    if (browser) {
      // Per-series results, merged into allPrices in CANONICAL series order
      // after the loop so a rotated visit order cannot change entry order.
      const pricesBySeries = new Map();
      // Turn a series' scraped cards into per-series price entries. Returns the
      // unique card count for that series.
      const accumulateCards = (cards, sourceSeries) => {
        const seriesPrices = {};
        for (const card of cards) {
          const key = card.cardNum;
          if (!seriesPrices[key]) {
            seriesPrices[key] = [];
          }
          seriesPrices[key].push({
            sellPrice: card.sellPrice,
            rarity: card.rarity || '',
            name: card.name,
            yuyuImage: card.yuyuImage,
            imageVersion: card.imageVersion,
            imageCid: card.imageCid,
            sourceSeries,
            timestamp: new Date().toISOString(),
          });
        }
        const count = Object.keys(seriesPrices).length;
        pricesBySeries.set(sourceSeries, seriesPrices);
        return count;
      };

      // Replace a (possibly hung/dead) browser with a fresh one, bounded.
      // Returns false when the relaunch itself fails/times out — the
      // remaining series are then abandoned with the partial prices already
      // collected rather than risking an unbounded stall (DIC-1167). Every
      // caller breaks out of the loop on false, so the failure itself marks
      // the scrape truncated — otherwise a crash (not hang) followed by a
      // failed relaunch would report a complete scrape and skip the
      // partial-scrape preservation path for the unvisited series.
      const relaunchBrowser = async (reason) => {
        await disposeBrowser(browser);
        browser = null;
        // DIC-1167 (2026-09-29): a relaunch may not outlive the stage deadline
        // the scheduler derived from its run budget — a full launch budget
        // after expiry would push the build past the external supervisor.
        const relaunchBudgetMs = Math.min(launchBudgetMs, stageDeadline - nowFn());
        if (relaunchBudgetMs <= 0) {
          truncated = true;
          console.warn(`  → [DIC-1167] yuyu stage wall-clock budget (${stageBudgetMs}ms) exhausted; not relaunching (${reason}) — abandoning remaining series with partial prices`);
          return false;
        }
        try {
          browser = await withWallClock(launchBrowserFn(), relaunchBudgetMs, `puppeteer relaunch (${reason})`);
          return true;
        } catch (e) {
          truncated = true;
          console.error(`  → [DIC-1167] Relaunch failed (${reason}): ${e.message} — abandoning remaining series with partial prices`);
          return false;
        }
      };

      const visitOrder = rotateSeriesVisitOrder(seriesPages, rotationSeed);
      if (visitOrder.length > 0 && visitOrder[0] !== seriesPages[0]) {
        console.log(`[database] DIC-1167 series visit order rotated (seed ${rotationSeed}) — starting at ${visitOrder[0].name}`);
      }

      try {
        for (const seriesInfo of visitOrder) {
          const remainingMs = stageDeadline - nowFn();
          if (remainingMs <= 0) {
            truncated = true;
            console.warn(`[DIC-1167] yuyu stage wall-clock budget (${stageBudgetMs}ms) exhausted before ${seriesInfo.name} — continuing build with partial prices`);
            break;
          }

          console.log(`[database] Scraping ${seriesInfo.name}: ${seriesInfo.url}`);

          const url = BASE_URL + seriesInfo.url;

          try {
            // Random delay between series requests (3-5s)
            await sleepFn(3000 + Math.random() * 2000);

            const cards = await withWallClock(
              scrapeSeriesPageFn(browser, url),
              Math.min(seriesBudgetMs, remainingMs),
              `series ${seriesInfo.name}`,
            );
            const count = accumulateCards(cards, seriesInfo.name);
            console.log(`  → Found ${count} cards with prices`);
            if (count > 0) seriesWithPrices++;
            else emptySeries.push(seriesInfo.name);
            totalCards += count;

          } catch (err) {
            if (err && err.budgetExceeded) {
              // A hung series is NOT retried: it already consumed a full
              // budget slice and a rerun would likely hang again, starving
              // the series behind it. Skip it (previously proven prices are
              // preserved via the partial-scrape path; unknown printings
              // stay null) and relaunch so the next series gets a live
              // browser instead of the wedged one.
              truncated = true;
              console.error(`  → ${err.message} — skipping ${seriesInfo.name} and relaunching browser`);
              if (!(await relaunchBrowser(`hang on ${seriesInfo.name}`))) break;
            } else if (isBrowserCrashError(err)) {
              // A browser-level crash kills every subsequent series if we
              // keep using the same dead browser object. Detect it, relaunch
              // a fresh browser, and retry the current series once
              // (DIC-442), bounded like the first attempt (DIC-1167).
              console.log(`  → Browser crashed on ${seriesInfo.name}, relaunching...`);
              if (!(await relaunchBrowser(`crash on ${seriesInfo.name}`))) break;
              const retryRemainingMs = stageDeadline - nowFn();
              if (retryRemainingMs <= 0) {
                truncated = true;
                console.warn(`[DIC-1167] yuyu stage wall-clock budget (${stageBudgetMs}ms) exhausted before retrying ${seriesInfo.name} — continuing build with partial prices`);
                break;
              }
              try {
                const cards = await withWallClock(
                  scrapeSeriesPageFn(browser, url),
                  Math.min(seriesBudgetMs, retryRemainingMs),
                  `series ${seriesInfo.name} (retry)`,
                );
                const count = accumulateCards(cards, seriesInfo.name);
                console.log(`  → Retry OK: found ${count} cards with prices`);
                if (count > 0) seriesWithPrices++;
                else emptySeries.push(seriesInfo.name);
                totalCards += count;
              } catch (retryErr) {
                // Second failure on the same series: stop retrying it — a
                // dead series must never stall the ones behind it (DIC-1167:
                // hSD09 must not block hSD10+). Mark the scrape truncated so
                // previously proven prices for this series are preserved,
                // and give the next series a live browser.
                truncated = true;
                console.error(`  → Retry failed: ${retryErr.message} — giving up on ${seriesInfo.name}, continuing with next series`);
                if ((retryErr && retryErr.budgetExceeded) || isBrowserCrashError(retryErr)) {
                  if (!(await relaunchBrowser(`retry failure on ${seriesInfo.name}`))) break;
                }
              }
            } else {
              // Any other failure (e.g. a puppeteer navigation TimeoutError,
              // an HTTP/WAF error page) also skips this series, so its rows
              // were never visited: mark the scrape truncated so previously
              // proven prices are preserved instead of nulled as delistings
              // (DIC-1167 CR 6797d0aa). The browser is still alive — no
              // relaunch, the next series continues on it.
              truncated = true;
              console.error(`  → Error: ${err.message} — skipping ${seriesInfo.name} (scrape marked truncated)`);
            }
          }
        }
      } finally {
        await disposeBrowser(browser);
      }

      for (const seriesInfo of seriesPages) {
        const seriesPrices = pricesBySeries.get(seriesInfo.name);
        if (!seriesPrices) continue;
        for (const [key, entries] of Object.entries(seriesPrices)) {
          if (!allPrices[key]) allPrices[key] = [];
          allPrices[key].push(...entries);
        }
      }
    }
  }

  // Without a fetch fallback nothing re-visits an empty puppeteer series.
  if (totalCards >= 50 && emptySeries.length > 0) {
    truncated = true;
    console.warn(`[DIC-1167] ${emptySeries.length} series returned zero priced cards (${emptySeries.join(', ')}) — scrape truncated`);
  }

  // If puppeteer got too few cards, fall back to HTTP fetch — but only inside
  // the remaining stage budget: the fetch path has no per-request abort and
  // must not reintroduce the unbounded stall this budget exists to prevent
  // (DIC-1167).
  if (totalCards < 50) {
    const remainingMs = stageDeadline - nowFn();
    if (remainingMs <= 0) {
      truncated = true;
      console.warn('[DIC-1167] Skipping HTTP fetch fallback: yuyu stage wall-clock budget exhausted — continuing build with partial prices');
    } else {
      // Reset and try with fetch
      console.log(`\n[database] Puppeteer scrape only got ${totalCards} cards (< 50). Switching to HTTP fetch...`);
      try {
        const fetchResult = await withWallClock(fetchAllFn(), remainingMs, 'HTTP fetch fallback');
        for (const [key, entries] of Object.entries(fetchResult.prices)) {
          if (!allPrices[key]) allPrices[key] = [];
          allPrices[key].push(...entries);
        }
        totalCards += fetchResult.fetchedCards;
        if (fetchResult.truncated) truncated = true;
      } catch (err) {
        if (err && err.budgetExceeded) {
          truncated = true;
          console.warn(`  → ${err.message} — continuing build with partial prices`);
        } else {
          // Existing contract: a fetch-fallback failure propagates to the
          // build-level catch, which continues with pricingUnavailable.
          throw err;
        }
      }
    }
  }

  return { prices: allPrices, totalCards, seriesWithPrices, truncated };
}

/**
 * 使用 HTTP fetch + HTML regex 爬取所有系列價格
 */
async function scrapeAllWithFetch({
  seriesPages = SERIES_PAGES,
  sleepFn = sleep,
  scrapeSeriesPageWithFetchFn = scrapeSeriesPageWithFetch,
} = {}) {
  console.log('[fetch] Starting HTTP fetch-based scrape...');
  const allPrices = {};
  let fetchedCards = 0;
  let seriesFetched = 0;
  // DIC-1167 CR 6797d0aa: a series whose fetch fails was never visited, so
  // the caller must treat the result as truncated (partial preservation),
  // same as a skipped series on the Puppeteer path.
  const failedSeries = [];

  for (const seriesInfo of seriesPages) {
    console.log(`[fetch] Fetching ${seriesInfo.name}: ${seriesInfo.url}`);

    const url = BASE_URL + seriesInfo.url;

    try {
      await sleepFn(3000 + Math.random() * 2000);

      const cards = await scrapeSeriesPageWithFetchFn(url);

      for (const card of cards) {
        const key = card.cardNum;
        if (!allPrices[key]) {
          allPrices[key] = [];
        }
        allPrices[key].push({
          sellPrice: card.sellPrice,
          rarity: card.rarity || '',
          name: card.name,
          yuyuImage: card.yuyuImage,
          imageVersion: card.imageVersion,
          imageCid: card.imageCid,
          sourceSeries: seriesInfo.name,
          timestamp: new Date().toISOString(),
        });
      }

      const count = Object.keys(allPrices).length;
      console.log(`  → Found ${count} total unique cards (${cards.length} total listings)`);
      fetchedCards = count;
      if (cards.length === 0) {
        // DIC-1167 CR cbad0ba6: an HTTP 200 page with no parseable cards
        // (challenge page, changed markup) is a skipped series, not an
        // empty one — the cumulative count above would otherwise hide it.
        failedSeries.push(seriesInfo.name);
        console.error(`  → No cards parsed for ${seriesInfo.name} (scrape marked truncated)`);
      } else {
        seriesFetched++;
      }

    } catch (err) {
      failedSeries.push(seriesInfo.name);
      console.error(`  → Error: ${err.message} — skipping ${seriesInfo.name} (scrape marked truncated)`);
    }
  }

  console.log(`\n[fetch] Done. Total: ${fetchedCards} cards from ${seriesFetched} series`);
  if (failedSeries.length > 0) {
    console.warn(`[DIC-1167] HTTP fetch skipped ${failedSeries.length} series (${failedSeries.join(', ')}) — scrape truncated`);
  }
  return { prices: allPrices, fetchedCards, truncated: failedSeries.length > 0 };
}

/**
 * 下載所有新卡片的圖片
 * 回傳 { downloaded: 新下載數量, skipped: 已存在數量 }
 */
async function downloadAllImages(prices) {
  console.log('\n[database] Downloading images...');
  if (!fs.existsSync(IMAGES_DIR)) {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
  }

  let downloaded = 0;
  let skipped = 0;
  let errors = 0;

  for (const [cardNum, data] of Object.entries(prices)) {
    // data is an array of price variants — find the first one with an image URL
    const entries = Array.isArray(data) ? data : [data];
    let imageUrl = '';
    for (const entry of entries) {
      if (entry.yuyuImage) {
        imageUrl = entry.yuyuImage;
        break;
      }
    }
    if (!imageUrl) {
      errors++;
      continue;
    }

    const destPath = path.join(IMAGES_DIR, `${cardNum}.jpg`);

    try {
      if (fs.existsSync(destPath)) {
        skipped++;
        continue;
      }
      const result = await downloadImage(imageUrl, destPath);
      if (result) {
        downloaded++;
        if (downloaded % 50 === 0) {
          console.log(`  [images] Downloaded ${downloaded} so far...`);
        }
      }
    } catch (err) {
      errors++;
      if (errors <= 5) {
        console.error(`  [images] Failed ${cardNum}: ${err.message}`);
      }
    }
  }

  console.log(`  [images] Downloaded: ${downloaded}, Skipped: ${skipped}, Errors: ${errors}`);
  return { downloaded, skipped, errors };
}

/**
 * 讀取官方資料統合
 * 用 cardNumber_series 複合 key 避免復刻本被覆蓋
 * 每個官方入口都保留，有 yuyu 價格的合併，沒有的顯示「暫無資料」
 */
// Merge scraped skill data (data/effects-jp.json + effects-zh.json) into the
// card map, keyed by cardNumber. Adds `skillsJp` / `skillsZh` to each card that
// has scraped skills. Safe to call when the effects files are absent.
function mergeSkills(cards, prevSkills = new Map()) {
  const readJson = (p) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf-8')); }
    catch (err) { if (err.code !== 'ENOENT') console.warn(`  [skills] ${path.basename(p)}: ${err.message}`); return {}; }
  };
  const effectsJp = readJson(path.join(DATA_DIR, 'effects-jp.json'));
  const effectsZh = readJson(path.join(DATA_DIR, 'effects-zh.json'));
  if (!Object.keys(effectsJp).length) {
    console.log('  [skills] No effects-jp.json found — preserving skills from previous build only');
  }

  let merged = 0, preserved = 0;
  for (const [cardId, card] of Object.entries(cards)) {
    const cn = card.cardNumber;
    const prev = prevSkills.get(cardId);

    // Prefer freshly scraped effects, but fall back to the previous build for
    // either language so a missing/partial effects file never wipes existing
    // skills — the skillsZh regression in DIC-454.
    const jp = (cn && effectsJp[cn]) || prev?.skillsJp;
    const zh = (cn && effectsZh[cn]) || prev?.skillsZh;

    if (jp) card.skillsJp = jp;
    if (zh) card.skillsZh = zh;

    if (cn && effectsJp[cn]) merged++;
    else if (jp || zh) preserved++;
  }
  console.log(`  [skills] Merged skills into ${merged} cards` +
    (preserved ? `, preserved ${preserved} from previous build` : ''));
}

// Canonical Bloom Level overlay: cardNumber → 'Debut' | '1st' | '2nd' | 'Buzz' | 'Spot'.
// Written by scripts/scrape-bloom-levels.mjs from the official card pages'
// <dt>Bloomレベル</dt> field. This is checked in so the field survives even if a
// re-scrape hasn't populated card.bloomLevel yet (DIC-1141).
//
// DIC-1141 CR follow-up — this loader is fail-CLOSED. A missing / malformed /
// empty overlay used to silently degrade back to "every Holomen is called
// Holomen"; now the build refuses to run. The overlay ships in the repo, so
// missing or truncated is a bug, not a graceful case.
export const VALID_BLOOM_LEVELS = Object.freeze(['Debut', '1st', '2nd', 'Buzz', 'Spot']);
const VALID_BLOOM_LEVEL_SET = new Set(VALID_BLOOM_LEVELS);
// Coverage floor. Prior scrapes returned 316 canonical Holomen; new sets can
// only grow. A regression below this floor almost always means the overlay
// was wiped by a broken scrape run, so we fail closed rather than publish a
// database that silently loses badges. Override via BLOOM_MIN_COVERAGE for a
// legitimate shrink (e.g. official removed cards).
const DEFAULT_BLOOM_MIN_COVERAGE = 300;

/**
 * Coerce BLOOM_MIN_COVERAGE from env (or an injected map for tests) to a
 * finite, non-negative integer. Fail closed on NaN, negative, or non-integer —
 * a legitimate operator can still set BLOOM_MIN_COVERAGE=0 to bypass, but a
 * typo like `BLOOM_MIN_COVERAGE=-1` or `BLOOM_MIN_COVERAGE=abc` must never
 * let an empty overlay slip past `validateBloomOverlay` (Codex CR blocker
 * supplement).
 *
 * CR#3: whitespace-only (e.g. `' '`, `'\t\n'`) MUST be treated as unset — a
 * typo like `BLOOM_MIN_COVERAGE=' '` used to coerce to 0 (because `Number(' ')`
 * is 0) and silently disabled the guard.
 */
export function coerceBloomMinCoverage(env = process.env, fallback = DEFAULT_BLOOM_MIN_COVERAGE) {
  const raw = env.BLOOM_MIN_COVERAGE;
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new Error(`[bloom] BLOOM_MIN_COVERAGE must be a non-negative integer, got ${JSON.stringify(raw)}. (DIC-1141)`);
  }
  const trimmed = typeof raw === 'string' ? raw.trim() : String(raw);
  if (trimmed === '') return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new Error(`[bloom] BLOOM_MIN_COVERAGE must be a non-negative integer, got ${JSON.stringify(raw)}. (DIC-1141)`);
  }
  return n;
}

export function validateBloomOverlay(payload, { minCoverage = DEFAULT_BLOOM_MIN_COVERAGE } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'payload is not an object' };
  }
  const by = payload.byCardNumber;
  if (!by || typeof by !== 'object' || Array.isArray(by)) {
    return { ok: false, reason: 'byCardNumber is missing or not an object' };
  }
  const invalid = [];
  for (const [k, v] of Object.entries(by)) {
    // CR#3: reuse the shared canonical card-number validator — a payload of
    // 300 `bogus-0`..`bogus-299` entries used to satisfy the coverage floor
    // because non-empty strings passed. Now every key must match the same
    // ^h[A-Za-z0-9]+-\d{3}$ schema the scraper enforces.
    if (!isCanonicalCardNumber(k)) {
      invalid.push({ key: k, value: v, reason: `card-number does not match ${CANONICAL_CARD_NUMBER_RE}` });
      continue;
    }
    if (typeof v !== 'string' || !VALID_BLOOM_LEVEL_SET.has(v)) {
      invalid.push({ key: k, value: v, reason: 'invalid level' });
    }
  }
  if (invalid.length) {
    return { ok: false, reason: `${invalid.length} invalid entries (first: ${JSON.stringify(invalid[0])})` };
  }
  const count = Object.keys(by).length;
  if (count < minCoverage) {
    return { ok: false, reason: `only ${count} canonical entries — below minimum coverage ${minCoverage}. A wiped overlay indicates a broken scrape run; refusing to publish a database that would silently regress DIC-1141.` };
  }
  return { ok: true, count };
}

function loadBloomLevelOverlay() {
  const p = path.join(DATA_DIR, 'bloom-levels.json');
  if (!fs.existsSync(p)) {
    throw new Error(`[bloom] canonical overlay missing: ${p} — restore data/bloom-levels.json (run scripts/scrape-bloom-levels.mjs) before rebuilding the database. (DIC-1141)`);
  }
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (err) {
    throw new Error(`[bloom] canonical overlay is malformed JSON: ${p}: ${err.message}. (DIC-1141)`);
  }
  // coerceBloomMinCoverage throws on NaN / negative / non-integer overrides so
  // a typo can't downgrade the guard to trivially-passable.
  const minCoverage = coerceBloomMinCoverage();
  const check = validateBloomOverlay(payload, { minCoverage });
  if (!check.ok) {
    throw new Error(`[bloom] canonical overlay validation failed: ${check.reason}. Fix data/bloom-levels.json or set BLOOM_MIN_COVERAGE=<lower> for an intentional shrink. (DIC-1141)`);
  }
  console.log(`  [bloom] Loaded ${check.count} canonical bloom levels (min coverage ${minCoverage})`);
  return payload.byCardNumber;
}

function loadOfficialData() {
  console.log('\n[database] Loading official card data...');
  const officialCards = {};  // { cardNumber_series: cardData }

  if (!fs.existsSync(OFFICIAL_DIR)) {
    console.log('  [official] No official data directory found');
    return officialCards;
  }

  const files = fs.readdirSync(OFFICIAL_DIR).filter(f => (
    f.endsWith('.json') &&
    !f.startsWith('_') &&
    !f.startsWith('all-') &&
    !f.startsWith('cardList_')
  ));

  const imageSuffixFor = (url = '') => String(url).match(/\/([^/]+)\.png$/i)?.[1] || '';
  const officialBackfillByImage = new Map();
  for (const file of files) {
    const filePath = path.join(OFFICIAL_DIR, file);
    try {
      const cards = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (!Array.isArray(cards)) continue;
      for (const card of cards) {
        const suffix = imageSuffixFor(card.imageUrl);
        const type = card.cardType || card.type || '';
        const color = card.color || '';
        if (!suffix || (!type && !color)) continue;
        if (!officialBackfillByImage.has(suffix)) officialBackfillByImage.set(suffix, { type, color });
      }
    } catch (err) {
      console.error(`  [official] Error reading ${file} for metadata backfill: ${err.message}`);
    }
  }

  for (const file of files) {
    const filePath = path.join(OFFICIAL_DIR, file);
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      const cards = JSON.parse(content);
      if (Array.isArray(cards)) {
        for (const card of cards) {
          const imageCardNumber = String(card.imageUrl || '').match(/\/(h[A-Za-z0-9]+-\d{3})(?:_[^/]*)?\.png$/i)?.[1] || '';
          const cardNum = card.cardNumber || imageCardNumber;
          if (!cardNum) continue;
          const series = card.expansion || card.series || '';
          const imageSuffix = imageSuffixFor(card.imageUrl);
          const richerOfficial = officialBackfillByImage.get(imageSuffix) || {};
          // Use compound keys to preserve all series and all official printings.
          // hEB01 contains many same-card-number variants inside one expansion;
          // those must not overwrite one another or inherit a single old price.
          const baseKey = series ? `${cardNum}_${series}` : cardNum;
          const mustUsePrintingKey = !!card.sourceProduct;
          const printingKey = [baseKey, card.rarity || '', imageSuffix || card.id || ''].filter(Boolean).join('_');
          const makeInfo = () => ({
            name: card.name || '',
            type: card.cardType || card.type || richerOfficial.type || '',
            color: card.color || richerOfficial.color || '',
            rarity: card.rarity || '',
            series: series,
            sourceProduct: card.sourceProduct || series,
            sourceProductName: card.sourceProductName || '',
            sourceProductText: card.sourceProductText || '',
            officialImage: card.imageUrl || '',
            hp: card.hp || '',
            life: card.life || '',
            arts: card.arts || '',
            // Bloom Level (Debut / 1st / 2nd / Buzz / Spot). Only Holomen cards
            // carry this; Oshi/Support/Yell/Mascot leave it empty. Reprinted
            // Holomen may miss the field if the reprint scrape ran before the
            // official page had a Bloomレベル tag — loadBloomLevelOverlay()
            // backfills those from data/bloom-levels.json (DIC-1141).
            bloomLevel: card.bloomLevel || '',
            cardNumber: cardNum,
          });
          if (mustUsePrintingKey) {
            officialCards[printingKey] = makeInfo();
          } else {
            if (officialCards[baseKey] && officialCards[baseKey].officialImage !== (card.imageUrl || '')) {
              const prior = officialCards[baseKey];
              const priorSuffix = String(prior.officialImage || '').match(/\/([^/]+)\.png$/i)?.[1] || '';
              const priorKey = [baseKey, prior.rarity || '', priorSuffix].filter(Boolean).join('_');
              officialCards[priorKey] = prior;
              delete officialCards[baseKey];
            }
            officialCards[officialCards[baseKey] ? printingKey : (officialCards[printingKey] ? printingKey : baseKey)] = makeInfo();
          }
        }
      }
    } catch (err) {
      console.error(`  [official] Error reading ${file}: ${err.message}`);
    }
  }

  // Merge canonical Bloom Level overlay: fill missing bloomLevel and normalize
  // any Holomen entry that lost the field on reprint. Bloom Level is a property
  // of the character card, not a printing, so the same value applies to every
  // (cardNumber, series) copy (DIC-1141).
  const bloomOverlay = loadBloomLevelOverlay();
  let bloomFilled = 0;
  let bloomOverridden = 0;
  for (const info of Object.values(officialCards)) {
    const canonical = bloomOverlay[info.cardNumber];
    if (!canonical) continue;
    if (!info.bloomLevel) {
      info.bloomLevel = canonical;
      bloomFilled++;
    } else if (info.bloomLevel !== canonical) {
      info.bloomLevel = canonical;
      bloomOverridden++;
    }
  }
  if (bloomFilled || bloomOverridden) {
    console.log(`  [bloom] Backfilled ${bloomFilled} cards, overrode ${bloomOverridden} mismatched entries`);
  }

  console.log(`  [official] Loaded ${Object.keys(officialCards).length} cards from ${files.length} files`);
  return officialCards;
}

// ─── VTuber YouTube stats merge (DIC-249) ───

// Turn a channel's raw daily history into the full ytStats object merged onto
// each card. Subscriber/view growth deltas are computed via the shared
// lib/yt-growth.js (same algorithm scrape-yt-stats.js stamps into each
// snapshot). News sentiment counts are read straight from the latest snapshot
// (written there by scrape-news-sentiment.js). Legacy aliases (growth_1d/7d,
// viewCount_daily/weekly/monthly) are kept because src/screens/CardDetailScreen
// reads them — do not drop without updating the UI.
function computeYtGrowth(history) {
  if (!Array.isArray(history) || history.length === 0) return null;
  const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));

  // The newest snapshot may be a news-only "blank" snapshot (both counts null)
  // that scrape-news-sentiment.js writes on a day scrape-yt-stats didn't run, so
  // read from snapshots that actually carry YT stats (DIC-391). A snapshot is a
  // real YT snapshot if it has EITHER count: scrape-yt-stats.js stamps view-only
  // snapshots (subscriberCount null, totalViewCount set) when YouTube hides the
  // sub count, and those must not be filtered out or their views/view-growth are
  // lost (DIC-398). Subscriber and view figures are resolved independently so a
  // trailing snapshot carrying only one of them can't wipe the other's last
  // known value.
  const withStats = sorted.filter(
    (s) => s.subscriberCount != null || s.totalViewCount != null,
  );
  const latestStats = withStats.length ? withStats[withStats.length - 1] : null;
  const latestSubs = [...withStats].reverse().find((s) => s.subscriberCount != null) ?? null;
  const latestViews = [...withStats].reverse().find((s) => s.totalViewCount != null) ?? null;
  // DIC-1140 blocker #2: compute deltas from the FULL sorted history so
  // computeGrowthDeltas' "latest snapshot" is the true trailing scrape.
  // Feeding it the pre-filtered `withStats` used to hide today's parser
  // failure — if scrape-yt-stats.js produced no counts today, the trailing
  // row got dropped and yesterday's success became the "latest", yielding
  // a numeric delta stamped against today's build date. computeGrowthDeltas
  // now fails closed on that missing current-day evidence (both a null
  // count and any provenance discontinuity).
  const d = computeGrowthDeltas(sorted);

  // News counts come from whichever snapshot the news scraper last stamped,
  // which may be the trailing blank one.
  const withNews = sorted.filter((s) => s.newsCount != null);
  const latestNews = withNews.length ? withNews[withNews.length - 1] : null;

  return {
    subscriberCount: latestSubs?.subscriberCount ?? null,
    totalViewCount: latestViews?.totalViewCount ?? null,
    date: (latestStats ?? sorted[sorted.length - 1]).date,
    channelId: latestSubs?.channelId ?? null,
    source: latestSubs?.source ?? null,
    parser: latestSubs?.parser ?? null,
    fetchedAt: latestSubs?.fetchedAt ?? null,
    subscriberDate: latestSubs?.date ?? null,
    viewChannelId: latestViews?.channelId ?? null,
    viewSource: latestViews?.source ?? null,
    viewParser: latestViews?.parser ?? null,
    viewFetchedAt: latestViews?.fetchedAt ?? null,

    subscriberGrowth_1d: d.subscriberGrowth_1d,
    subscriberGrowth_7d: d.subscriberGrowth_7d,
    subscriberGrowth_15d: d.subscriberGrowth_15d,
    subscriberGrowth_30d: d.subscriberGrowth_30d,
    viewCount_1d: d.viewCount_1d,
    viewCount_7d: d.viewCount_7d,
    viewCount_15d: d.viewCount_15d,
    viewCount_30d: d.viewCount_30d,

    newsCount: latestNews?.newsCount ?? null,
    newsPositive: latestNews?.newsPositive ?? null,
    newsNegative: latestNews?.newsNegative ?? null,

    // Legacy aliases for the existing CardDetailScreen UI.
    growth_1d: d.subscriberGrowth_1d,
    growth_7d: d.subscriberGrowth_7d,
    growth_15d: d.subscriberGrowth_15d,
    growth_30d: d.subscriberGrowth_30d,
    viewCount_daily: d.viewCount_1d,
    viewCount_weekly: d.viewCount_7d,
    viewCount_monthly: d.viewCount_30d,
  };
}

/**
 * Merge the latest VTuber YouTube stats (subscriber/view counts + growth) onto
 * each card whose character matches a tracked hololive member. Matching is by
 * Japanese name (card.name === member.nameJp) with Chinese name as fallback.
 * yt-stats-history.json is keyed by channelId; yt-members.json maps channelId →
 * member names. No-op (with a warning) if either file is missing/empty — the
 * scraper (scrape-yt-stats.js) may not have run yet on a fresh checkout.
 */
function mergeYtStats(database) {
  let members;
  let statsHistory;
  try {
    members = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'yt-members.json'), 'utf-8')).members || [];
  } catch (err) {
    console.warn(`  [yt-stats] Skipping merge — cannot read yt-members.json (${err.message})`);
    return;
  }
  try {
    statsHistory = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'yt-stats-history.json'), 'utf-8'));
  } catch (err) {
    if (err.code === 'ENOENT') {
      console.warn('  [yt-stats] Skipping merge — yt-stats-history.json not found (run scrape-yt-stats.js first)');
    } else {
      console.warn(`  [yt-stats] Skipping merge — cannot read yt-stats-history.json (${err.message})`);
    }
    return;
  }

  // channelId → computed stats
  const statsByChannel = {};
  for (const [channelId, entry] of Object.entries(statsHistory)) {
    const stats = computeYtGrowth(entry.history);
    if (stats) statsByChannel[channelId] = stats;
  }

  // name (jp/zh) → stats, via the members channelId mapping
  const statsByNameJp = {};
  const statsByNameZh = {};
  for (const m of members) {
    const stats = m.channelId && statsByChannel[m.channelId];
    if (!stats) continue;
    if (m.nameJp && !statsByNameJp[m.nameJp]) statsByNameJp[m.nameJp] = stats;
    if (m.nameZh && !statsByNameZh[m.nameZh]) statsByNameZh[m.nameZh] = stats;
    // Cards sometimes use a name variant that differs from the canonical
    // nameJp/nameZh (e.g. 儒烏風亭らでん vs 火威青). altNames let a member
    // claim those variants so ytStats still merge.
    for (const alt of m.altNamesJp || []) {
      if (alt && !statsByNameJp[alt]) statsByNameJp[alt] = stats;
    }
    for (const alt of m.altNamesZh || []) {
      if (alt && !statsByNameZh[alt]) statsByNameZh[alt] = stats;
    }
  }

  // DIC-1204: broadcast ytStats onto every printing of the same holomen, not
  // only the first row a given cardNumber lands on. DIC-1084 canonicalization
  // creates multiple printings per cardNumber (each rarity / product printing
  // gets its own row), and the audit contract in scripts/audit-card-data.mjs
  // pins the full-dataset ytStats row count (DIC-1153) — an early-return that
  // skipped later variants of the same cardNumber silently regressed that
  // pinned count to the number of unique cardNumbers with a stats-carrying
  // holomen name.
  let merged = 0;
  for (const card of Object.values(database.cards)) {
    const stats =
      (card.name && statsByNameJp[card.name.trim()]) ||
      (card.nameZh && statsByNameZh[card.nameZh.trim()]) ||
      null;
    if (stats) {
      card.ytStats = stats;
      merged++;
    }
  }
  console.log(
    `  [yt-stats] Merged stats onto ${merged} cards ` +
      `(${Object.keys(statsByChannel).length} channels tracked)`
  );
}

/**
 * 主流程
 */
async function buildDatabase() {
  const startTime = Date.now();
  console.log('═══════════════════════════════════════');
  console.log('  hunterCard Database Builder');
  console.log('═══════════════════════════════════════\n');

  // Ensure directories
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(IMAGES_DIR)) fs.mkdirSync(IMAGES_DIR, { recursive: true });

  // Capture the previous build's market payload before we overwrite database.json.
  // A yuyu outage/403 is allowed to decouple from official catalog ingestion,
  // but it must not turn a failed/incomplete scrape into a successful write that
  // erases the last proven sell prices. DIC-1204: the previous exact-id-only
  // preservation missed rows whose printing IDs got renamed by DIC-1084
  // canonicalization, wiping their proven sellPrice / priceHistory / ytStats.
  // Use `preserve-market-fields.js` to (a) preserve by exact id when it still
  // matches and (b) fall back to a strict cardNumber|sourceProduct|rarity
  // signature so renamed printings still carry their proven payload; ambiguous
  // signatures refuse to guess (fail-closed, no cross-printing / cross-rarity
  // leakage).
  let prevCards = {};
  try {
    prevCards = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf-8')).cards || {};
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`  [sellPrice] Could not read previous database for market-field preservation: ${err.message}`);
    }
  }
  const preservationIndex = buildPreservationIndex(prevCards);
  if (preservationIndex.byId.size > 0) {
    console.log(`  [sellPrice] Indexed ${preservationIndex.byId.size} previous rows for market-field preservation`);
  }

  // Capture the previous build's skillsJp / skillsZh so a rebuild can fall back
  // to them when the scraped effects files lack an entry. A fresh rebuild
  // re-derives skills only from data/effects-jp.json + effects-zh.json; if a
  // build ever runs with effects-zh.json empty/partial while effects-jp.json is
  // present, affected cards keep skillsJp but lose skillsZh and the app falls
  // back to Japanese in zh mode (DIC-454). Preserving prior skills stops that
  // regression from silently wiping translations.
  const prevSkillsByCardId = new Map();
  for (const [cardId, card] of Object.entries(prevCards)) {
    const saved = {};
    if (card.skillsJp && typeof card.skillsJp === 'object') saved.skillsJp = card.skillsJp;
    if (card.skillsZh && typeof card.skillsZh === 'object') saved.skillsZh = card.skillsZh;
    if (Object.keys(saved).length > 0) prevSkillsByCardId.set(cardId, saved);
  }
  if (prevSkillsByCardId.size > 0) {
    console.log(`  [skills] Preserving skills for ${prevSkillsByCardId.size} cards from previous build`);
  }

  // Step 1: Scrape yuyu-tei with Puppeteer + anti-detection (fallback to HTTP fetch).
  // Official catalog ingestion is intentionally decoupled from yuyu pricing: if
  // yuyu is WAF-blocked/403 and returns 0 cards, new official printings still
  // build and ship with null/unknown prices instead of blocking the catalog.
  console.log('── Step 1: Scrape yuyu-tei ──');
  let yuyuResult;
  try {
    yuyuResult = await scrapeYuyuPrices();
  } catch (err) {
    console.warn(`[database] yuyu scrape failed (${err.message}); continuing official catalog build with null prices`);
    yuyuResult = { prices: {}, totalCards: 0, seriesWithPrices: 0, pricingUnavailable: true };
  }

  const { prices, totalCards, seriesWithPrices } = yuyuResult;
  const pricingUnavailable = Boolean(yuyuResult.pricingUnavailable || totalCards < 50);
  // DIC-1167: a truncated scrape (hung series skipped, crash retries
  // exhausted, stage wall-clock budget expired) is partial EVIDENCE, not
  // evidence of delisting — route it through the DIC-1321 partial-scrape
  // preservation below even when its coverage happens to stay above the 90%
  // floor, so rows the truncated run never visited keep their previously
  // proven exact-print prices instead of being nulled.
  const scrapeTruncated = Boolean(yuyuResult.truncated);
  // DIC-1321: a "partial scrape" is a scrape that returned far fewer priced
  // cardNumbers than the previous build — the WAF-throttle shape. The old
  // binary (fully-available OR fully-unavailable) treated a partial scrape as
  // fully-available, so every cardNumber the partial scrape did not touch was
  // rebuilt as sellPrice:null AND NOT preserved (`hasCurrentYuyuPayload` was
  // false), permanently dropping the previously-proven price. That is the
  // degradation 1,885 → 1,547 and the local 0-priced snapshots. Detect it by
  // comparing the unique scraped cardNumbers against the previous build's
  // priced card-number coverage, and preserve the previous proven price for
  // rows that were NOT freshly scraped (still subject to the existing
  // `yuyuPayloadMatchesSource` printing-isolation gate in
  // applyPreservedMarketFields — no cross-product / cross-printing restore).
  const scrapedCardNumbers = new Set(Object.keys(prices || {}));
  const prevPricedCardNumbers = new Set(
    Object.values(prevCards)
      .filter((c) => Number.isFinite(c?.sellPrice) && c.sellPrice > 0)
      .map((c) => c.cardNumber),
  );
  const coverageFloorRatio = 0.9;
  const previousCoverage = prevPricedCardNumbers.size;
  const currentCoverage = scrapedCardNumbers.size;
  // `coveragePartialScrape` is the WAF-throttle shape (coverage well below the
  // previous build). It alone scopes the DIC-1334 fresh-fill collapse audit:
  // a truncated-but-otherwise-full-scale scrape keeps that audit armed — the
  // audit compares fresh fills against THIS run's scraped set, which shrinks
  // with the truncation, so a healthy matcher still clears it while a broken
  // parser/matcher cannot hide behind a single hung series (DIC-1167).
  const coveragePartialScrape = !pricingUnavailable
    && previousCoverage > 0
    && currentCoverage < previousCoverage * coverageFloorRatio;
  const partialScrape = coveragePartialScrape || (!pricingUnavailable && scrapeTruncated);
  console.log(`\n  Total cards from yuyu-tei: ${totalCards}`);
  console.log(`  [DIC-1321] scrape coverage: ${currentCoverage} priced cardNumbers vs previous ${previousCoverage}; partial=${partialScrape}; truncated=${scrapeTruncated} (DIC-1167)`);
  if (pricingUnavailable) {
    console.warn(`[database] yuyu pricing unavailable or incomplete (totalCards=${totalCards}); preserving previous exact-card sell prices and leaving new/unknown printings null`);
  } else if (partialScrape) {
    console.warn(`[database] yuyu scrape is PARTIAL (${currentCoverage}/${previousCoverage} priced cardNumbers < ${coverageFloorRatio * 100}%); preserving previous proven prices for rows not freshly scraped (DIC-1321)`);
  }

  // Step 2: Download images
  console.log('\n── Step 2: Download images ──');
  const dlResult = await downloadAllImages(prices);

  // Step 3: Load official data
  console.log('\n── Step 3: Merge official data ──');
  const officialCards = loadOfficialData();

  // Step 4: Build unified database
  console.log('\n── Step 4: Build unified database ──');
  const database = {
    lastUpdated: new Date().toISOString(),
    totalCards: totalCards,
    source: 'hunterCard unified database',
    cards: {},
  };

  // Build a reverse lookup: cardNum → array of official entries (for merging)
  const officialByCardNum = {};
  // DIC-1343/CR rev.2: the compound key IS the official printing identity
  // (`cardNumber_series_rarity_imageSuffix`). It is the only value that keeps
  // genuinely distinct rows such as ent07 `C` and ent07 `02_C` apart — those
  // collapse onto one another under normalizeRarityCode. Keep a row → key map
  // so the yuyu-only fallback can count DISTINCT printings and bind a proven
  // price onto the official row itself instead of a bare cardNumber duplicate.
  const officialKeyByRow = new Map();
  for (const [key, info] of Object.entries(officialCards)) {
    const base = info.cardNumber || '';
    if (base) {
      if (!officialByCardNum[base]) officialByCardNum[base] = [];
      officialByCardNum[base].push(info);
      officialKeyByRow.set(info, key);
    }
  }

  // Deduplicate price entries: same (name, sellPrice) = same version, keep first occurrence only
  function deduplicatePrices(entries) {
    const seen = new Set();
    return entries.filter(e => {
      const key = `${e.name || ''}|${e.sellPrice || 0}|${e.rarity || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function yuyuEntryMatchesOfficial(entry, official, candidateCount = 1) {
    if (!entry || !official) return false;
    const sourceSeries = String(entry.sourceSeries || '').toLowerCase();
    if (!sourceSeries) return false;
    const officialSeries = String(official.series || '').toLowerCase();
    const officialSource = String(official.sourceProduct || '').toLowerCase();
    const officialRarity = normalizeRarityCode(official.rarity);
    const entryRarity = normalizeRarityCode(entry.rarity);

    if (entryRarity !== '' && officialRarity !== '') {
      if (sourceSeries === officialSeries || sourceSeries === officialSource) {
        return entryRarity === officialRarity;
      }

      const taggedBySeries = String(entry.name || '').toLowerCase().includes(`/${sourceSeries}`);
      if (taggedBySeries && sourceSeries === officialSource) {
        return entryRarity === officialRarity;
      }
    }

    // Live yuyu pages usually do not expose an explicit rarity token; the
    // image URL and sourceSeries still prove the source product. Accept that
    // empty-rarity shape only when there is exactly one official printing for
    // this cardNumber+sourceProduct, otherwise fail closed instead of guessing
    // between C/SR/HR siblings.
    if (entryRarity === '' && sourceSeries === officialSource && candidateCount === 1) {
      return pricesEntryExactPrintMatchesSource(
        { sellPrice: entry.sellPrice, imageUrl: entry.yuyuImage },
        official.sourceProduct || official.series || '',
        official.cardNumber,
      );
    }

    return false;
  }

  // Helper: resolve yuyu price data for one exact official printing.  Healthy
  // scrapes may contain same-card-number rows from multiple official printings;
  // require an explicit sourceSeries/name-tag tie instead of card-number fallback.
  // CR 73021e28: yuyu emits one printing under raw alias keys (hY01-14 and
  // hY01-014). Reading only `prices[cardNum]` left the short-key listing
  // unmatched, so the fallback then refused it as an unbound sibling while its
  // (possibly lower) price for the SAME exact printing was omitted. Every raw
  // key of the canonical cardNumber is read here; each listing keeps its own
  // raw-key `scrapedListingId`.
  const rawListingsByCanonical = new Map(); // canonical cardNumber → [{ entry, id, rawKey }]
  for (const [rawCardNum, rawPriceData] of Object.entries(prices || {})) {
    const canonicalNum = canonicalizeCardNumber(rawCardNum);
    if (!rawListingsByCanonical.has(canonicalNum)) rawListingsByCanonical.set(canonicalNum, []);
    (Array.isArray(rawPriceData) ? rawPriceData : [rawPriceData]).forEach((entry, index) => {
      rawListingsByCanonical.get(canonicalNum).push({ entry, id: scrapedListingId(rawCardNum, index), rawKey: rawCardNum });
    });
  }

  const sameSourceCandidateCount = (cardNum, official) => (officialByCardNum[cardNum] || [])
    .filter((candidate) => {
      const candidateSource = String(candidate.sourceProduct || candidate.series || '').toLowerCase();
      const officialSource = String(official.sourceProduct || official.series || '').toLowerCase();
      return candidateSource && candidateSource === officialSource;
    })
    .length;
  // An alias-key listing reaches official matching only when it proves to
  // exactly ONE official printing of the cardNumber — the rule the yuyu-only
  // fallback applied to it before (DIC-1334/CR rev.2). A listing that matches
  // several printings (ent07 C vs 02_C) stays unmatched here, so the fallback
  // still refuses it by listing id instead of pricing every sibling.
  // CR 5349b420: an explicit sourceSeries/rarity label never consults the
  // listing's image, so an alias listing labelled hbp06/SY but carrying an
  // hbp05 image matched the hbp06 printing and could set its lowest price —
  // the later provenance gate then passed the row on a SEPARATE valid entry.
  // An alias listing must also prove the printing by its OWN image product.
  // CR 064672e4: the same hole existed for CANONICAL-key listings — a
  // listing filed under the exact cardNumber (hY02-008) labelled hbp06/SY but
  // carrying an hbp05 image matched, lowered the lowest price, and the gate
  // passed on the separate valid entry. Every listing, whatever its raw key,
  // proves a printing only by its own image product. `ent07` is yuyu's
  // entry-promo aggregation page, not an image product: its printings carry
  // promo pack images (/promo-hbp10/, /promo-hsd10/, /promo-hbd20/), so an
  // ent07 row accepts a known promo pack image and nothing else — a /yell01/
  // or /hbp05/ image on that page still proves nothing.
  // CR 6c62db8b: nor does ANOTHER family's promo pack — a cheaper hBD24-008
  // ent07/P listing with a /promo-hsd10/ image lowered the already-priced
  // /promo-hbd20/ hBD24-008_ent07 row. The pack must host the row's own
  // card-number family.
  // CR bdd2c367: hPR rows had the same hole — `pricesEntryExactPrintMatchesSource`
  // accepts ANY known promo pack for hpr, and it ran before the family guard,
  // so a cheaper hBD24-006 hpr/P listing with a /promo-hsd10/ image lowered the
  // already-priced /promo-hbd20/ hBD24-006_hPR row. A promo pack image now
  // proves an hPR or ent07 printing only through the family guard.
  const listingImageProvesPrinting = (entry, row) => {
    const source = String(row.sourceProduct || row.series || '').toLowerCase();
    const urlProd = yuyuImageProductPath(entry.yuyuImage);
    if (isKnownPromoPath(urlProd)) {
      return (source === 'hpr' || source === 'ent07') && promoPathMatchesCardNumber(urlProd, row.cardNumber);
    }
    return pricesEntryExactPrintMatchesSource({ sellPrice: entry.sellPrice, imageUrl: entry.yuyuImage }, source, row.cardNumber);
  };
  const aliasListingProvesUniquePrinting = (entry, cardNum) => (officialByCardNum[cardNum] || [])
    .filter((row) => yuyuEntryMatchesOfficial(entry, row, sameSourceCandidateCount(cardNum, row))
      && listingImageProvesPrinting(entry, row))
    .length === 1;

  function getYuyuForCard(cardNum, official) {
    const listings = rawListingsByCanonical.get(canonicalizeCardNumber(cardNum));
    if (!listings || listings.length === 0) return null;
    const candidateCount = sameSourceCandidateCount(cardNum, official);
    const matched = listings.filter(({ entry, rawKey }) => yuyuEntryMatchesOfficial(entry, official, candidateCount)
      && listingImageProvesPrinting(entry, official)
      && (rawKey === cardNum || aliasListingProvesUniquePrinting(entry, cardNum)));
    if (matched.length === 0) return null;
    const rawEntries = matched.map(({ entry }) => entry);
    const listingIds = matched.map(({ id }) => id);
    const priceEntries = deduplicatePrices(rawEntries);
    let lowestPrice = null;
    let lowestName = '';
    let firstImage = '';
    let firstTimestamp = '';
    for (const entry of priceEntries) {
      if (!firstImage && entry.yuyuImage) firstImage = entry.yuyuImage;
      if (entry.timestamp) firstTimestamp = entry.timestamp;
      if (entry.sellPrice && (lowestPrice === null || entry.sellPrice < lowestPrice)) {
        lowestPrice = entry.sellPrice;
        lowestName = entry.name || '';
      }
    }
    return {
      lowestPrice,
      lowestName,
      firstImage,
      firstTimestamp,
      priceEntries,
      listingIds,
    };
  }

  // DIC-1167 (2026-09-23): the top-level sellPrice must be read off the
  // CANONICAL prices[] — never the raw pre-canonicalisation listings. DIC-1139
  // keeps only the corrected (エラッタ後) row in prices[], so deriving the
  // top-level from raw let a retired, cheaper pre-errata listing ship as
  // card.sellPrice while prices[] carried only the corrected value
  // (hBP03-027_S_2 ¥500 vs ¥680 and hBP02-078_S ¥180 vs ¥280 on the
  // 2026-09-23 scrape). Mirrors DIC-1140, which pinned the top-level image to
  // a canonical row for the same reason. Returns null when no canonical row
  // is priced — a price carried only by a retired listing must not ship.
  function lowestCanonicalPriceEntry(canonical) {
    let best = null;
    for (const entry of Array.isArray(canonical) ? canonical : []) {
      const p = entry?.sellPrice;
      if (typeof p === 'number' && p > 0 && (best === null || p < best.sellPrice)) best = entry;
    }
    return best;
  }

  // DIC-1334: track which cardNumbers received a sellPrice from official+yuyu
  // matching. The yuyu-only fallback below must only create a yuyu-only entry
  // when NO official entry for that cardNumber got priced — otherwise the
  // existing official entry (sellPrice:null) blocks the fallback via
  // alreadyExists, permanently discarding the yuyu price data. This is the
  // root cause of the 1,214→424 collapse: yuyu data is irrecoverably lost
  // when the official catalog has entries but none match the yuyu listing's
  // exact series+rarity combination.
  const officialPricedCardNums = new Set();

  // DIC-1482 / DIC-1484 CR blocker 2: freshness for the price-regression gate
  // is tracked per EXACT PRINTING, never per cardNumber. A row lands here only
  // when THIS scrape produced a listing that tied to that exact official
  // printing (`yuyuEntryMatchesOfficial` — explicit sourceSeries/rarity tie, no
  // cardNumber fallback). Sibling printings of one cardNumber come from
  // different products, so a cardNumber-wide notion of "freshly scraped" let a
  // scrape of one printing waive entry loss on an unscraped sibling.
  const freshlyScrapedPrintingIds = new Set();
  // DIC-1167 CR 81802b00: the narrower subset of those matches whose listing
  // set carried a POSITIVE sellPrice. `freshlyScrapedPrintingIds` must keep its
  // broad "matched any listing" meaning for the DIC-1482 gate; the coverage
  // reconciliation needs to know which printings a positive price reached, so
  // one that then received no fresh price can never hide behind a priced
  // sibling. `printingListingRefusals` holds the per-printing disposition for
  // each such printing that lawfully stays unpriced.
  const positiveListingPrintingIds = new Set();
  const printingListingRefusals = new Map();
  // CR e0a089af: per-listing identity (`scrapedListingId`) of every scraped
  // listing that reached an exact printing (or a truly yuyu-only row). A
  // positive listing outside this set must be named by a `listingRefusals`
  // record — a priced sibling printing never disposes of it.
  const matchedListingIds = new Set();
  const hasPositiveSellPrice = (entries) => (entries || []).some((e) => Number.isFinite(e?.sellPrice) && e.sellPrice > 0);
  // Record the matched-listing outcome of one exact printing: every positive
  // listing either yields a positive canonical price or a durable refusal.
  const recordPositiveListingOutcome = (rowId, cardNum, matchedEntries, canonical, lowestCanonical) => {
    printingListingRefusals.delete(rowId);
    if (!hasPositiveSellPrice(matchedEntries)) return;
    positiveListingPrintingIds.add(rowId);
    if (lowestCanonical && lowestCanonical.sellPrice > 0) return;
    printingListingRefusals.set(rowId, {
      id: rowId,
      cardNumber: cardNum,
      reason: 'no-positive-canonical-price',
      listingSellPrices: matchedEntries.map((e) => (Number.isFinite(e?.sellPrice) ? e.sellPrice : null)),
      canonicalSellPrices: (canonical || []).map((e) => (Number.isFinite(e?.sellPrice) ? e.sellPrice : null)),
    });
  };

  // Process ALL official entries (compound keys preserve reprints across series)
  for (const [key, official] of Object.entries(officialCards)) {
    const baseCardNum = official.cardNumber || '';
    const yuyu = pricingUnavailable ? null : getYuyuForCard(baseCardNum, official);

    const rawEntries = yuyu ? yuyu.priceEntries.map(e => ({
      name: e.name || '',
      sellPrice: e.sellPrice || null,
      rarity: e.rarity || '',
      imageUrl: e.yuyuImage || undefined,
    })) : [];
    // DIC-1139: user-facing prices[] never carries source-maintenance errata
    // history. When both `エラッタ前` and `エラッタ後` exist in the same tier,
    // keep only the corrected row; raw rows survive internally on
    // `_rawPricesArchive` for audit but are not rendered.
    const { canonical, archive } = canonicalizePrices(rawEntries);
    const lowestCanonical = lowestCanonicalPriceEntry(canonical);
    const cleanYuyuName = canonicalYuyuName(lowestCanonical ? lowestCanonical.name : (yuyu ? yuyu.lowestName : ''));
    // DIC-1140 blocker #1: the top-level image must come from a CANONICAL row
    // — never from the raw first-seen listing which is often the pre-errata
    // signed image on a card the top-level name calls "base" (hBP02-003 was
    // shipping 10008.jpg / signed / pre-errata while yuyuName said 宝鐘マリン).
    const cleanYuyuImage = canonicalYuyuImage(canonical, cleanYuyuName, yuyu ? yuyu.firstImage : '');

    database.cards[key] = {
      id: key,
      cardNumber: baseCardNum,
      name: official.name || (yuyu ? yuyu.lowestName : '') || '',
      type: official.type || '',
      color: official.color || '',
      rarity: official.rarity || '',
      series: official.series || '',
      sourceProduct: official.sourceProduct || official.series || '',
      sourceProductName: official.sourceProductName || '',
      sourceProductText: official.sourceProductText || '',
      sellPrice: lowestCanonical ? lowestCanonical.sellPrice : null,
      yuyuName: cleanYuyuName,
      yuyuImage: cleanYuyuImage,
      prices: canonical,
      officialImage: official.officialImage || '',
      localImage: fs.existsSync(path.join(IMAGES_DIR, `${baseCardNum}.jpg`)) ? `/images/${baseCardNum}.jpg` : '',
      hp: official.hp || '',
      life: official.life || '',
      arts: official.arts || '',
      // Canonical Bloom Level for Holomen (Debut / 1st / 2nd / Buzz / Spot).
      // Non-holomen cards leave this empty; the UI never renders empty as
      // "Holomen" (see cardNormalization.ts + DIC-1141).
      bloomLevel: official.bloomLevel || '',
      timestamp: yuyu ? yuyu.firstTimestamp : '',
      _rawPricesArchive: archive,
    };
    // This exact printing was matched by the current scrape (see the
    // freshlyScrapedPrintingIds declaration above).
    if (yuyu) freshlyScrapedPrintingIds.add(key);
    if (yuyu) for (const id of yuyu.listingIds) matchedListingIds.add(id);
    if (yuyu) recordPositiveListingOutcome(key, baseCardNum, yuyu.priceEntries, canonical, lowestCanonical);
    // DIC-1334: record that this cardNumber received a sellPrice from
    // official+yuyu matching so the yuyu-only fallback below does not
    // discard the yuyu price data for OTHER unmatched printings of this
    // cardNumber.
    if (lowestCanonical && lowestCanonical.sellPrice > 0) {
      officialPricedCardNums.add(baseCardNum);
    }
  }

  // DIC-1167 (2026-09-28): every listing set the yuyu-only fallback refuses is
  // recorded per canonical cardNumber, with the official printing candidates
  // it failed to resolve against. These refusals used to exist only as a
  // console line (71 on 2026-09-28, none of them in any artifact), so the
  // scraped-vs-shipped reconciliation below could not tell a lawful
  // fail-closed refusal from a silent price loss. Keyed by cardNumber, not
  // printing id: a refused listing never identified a printing, and the
  // DIC-1482 `rejections[]` array is strictly per printing.
  const listingRefusals = new Map();
  // `refusedIds` are the `scrapedListingId`s this refusal disposes of; the
  // reconciliation covers a positive listing only when its id is named here.
  // The fallback processes all raw keys of one canonical cardNumber (hY01-14 /
  // hY01-014) as one listing set, so each cardNumber records at most one
  // refusal; the merge below is defensive and never drops a refused id.
  const recordListingRefusal = (cardNum, reason, priceData, officialRows, provenKeys, refusedIds) => {
    const entries = Array.isArray(priceData) ? priceData : [priceData];
    const record = {
      cardNumber: cardNum,
      reason,
      listings: entries.length,
      listingImageProducts: [...new Set(entries.map((e) => yuyuImageProductPath(e?.yuyuImage) || '').filter(Boolean))].sort(),
      listingSellPrices: entries.map((e) => (Number.isFinite(e?.sellPrice) ? e.sellPrice : null)),
      candidatePrintings: officialRows.map((row) => officialKeyByRow.get(row)).filter(Boolean),
      provenPrintings: provenKeys,
      refusedListingIds: [...refusedIds].sort(),
    };
    const prior = listingRefusals.get(cardNum);
    if (prior) {
      const union = (a, b) => [...new Set([...a, ...b])].sort();
      record.reason = prior.reason;
      record.additionalReasons = union(prior.additionalReasons || [], prior.reason === reason ? [] : [reason]);
      record.listings += prior.listings;
      record.listingImageProducts = union(prior.listingImageProducts, record.listingImageProducts);
      record.listingSellPrices = [...prior.listingSellPrices, ...record.listingSellPrices];
      record.candidatePrintings = union(prior.candidatePrintings, record.candidatePrintings);
      record.provenPrintings = union(prior.provenPrintings, record.provenPrintings);
      record.refusedListingIds = union(prior.refusedListingIds, record.refusedListingIds);
    }
    listingRefusals.set(cardNum, record);
  };

  // Also add yuyu-only cards (prices without matching official entry).
  // Canonicalize: yuyu-tei emits short suffixes (hY01-14) but the canonical
  // schema requires 3 digits (hY01-014).  DIC-1084.
  // CR 4132f98e: raw alias keys of one canonical cardNumber (hZZ01-14 and
  // hZZ01-014) are ONE listing set. Processing them per raw key wrote the same
  // row twice — the later alias overwrote the earlier one's price while both
  // listings stayed `matched`, so the reconciliation passed on a lost price.
  // Each listing keeps its own raw-key `scrapedListingId` (the same alias
  // grouping the official pass reads — see `rawListingsByCanonical`).
  const fallbackListingSets = new Map(); // canonical cardNumber → { entries, ids }
  for (const [cardNum, listings] of rawListingsByCanonical) {
    fallbackListingSets.set(cardNum, {
      entries: listings.map(({ entry }) => entry),
      ids: new Map(listings.map(({ entry, id }) => [entry, id])),
    });
  }
  // Every row the fallback publishes or binds, once. A second write to one row
  // would displace positive listings the ledger already counts as matched.
  const fallbackWrittenRowIds = new Set();
  const claimFallbackRow = (rowId, cardNum) => {
    if (fallbackWrittenRowIds.has(rowId)) {
      throw new Error(`[DIC-1167] yuyu-only fallback would overwrite row ${rowId} (cardNumber ${cardNum}) already written this run — a positive listing would be displaced while counted as matched; refusing to build`);
    }
    fallbackWrittenRowIds.add(rowId);
  };
  for (const [cardNum, listingSet] of fallbackListingSets) {
    const priceData = listingSet.entries;
    // DIC-1334: replace the old `alreadyExists` gate (which dropped yuyu price
    // data whenever ANY official entry existed, even when every official entry
    // had sellPrice:null — the 1,214→424 collapse). Now we only block the
    // fallback when at least one official entry for this cardNumber actually
    // received a sellPrice from official+yuyu matching. When official entries
    // exist but ALL are unpriced, we ADD the yuyu listing as yuyu-only instead
    // of silently discarding it.
    const officialRows = officialByCardNum[cardNum] || [];
    const allEntries = priceData;
    const idOf = (entry) => listingSet.ids.get(entry);
    const officialAlreadyPriced = officialPricedCardNums.has(cardNum);
    if (officialAlreadyPriced) {
      // CR e0a089af: an exactly-priced sibling printing (U ¥100) says nothing
      // about a positive listing that matched no printing (SR ¥2,480). Skipping
      // the fallback must not drop it silently: refuse it by listing id.
      const unbound = allEntries.filter((e) => hasPositiveSellPrice([e]) && !matchedListingIds.has(idOf(e)));
      if (unbound.length > 0) {
        const pricedKeys = officialRows
          .map((row) => officialKeyByRow.get(row))
          .filter((k) => k && hasPositiveSellPrice([database.cards[k]]))
          .sort();
        recordListingRefusal(cardNum, 'positive-listings-unbound-priced-sibling', priceData, officialRows, pricedKeys, unbound.map(idOf));
        console.log(`  [DIC-1167] ${cardNum}: ${unbound.length} positive listing(s) matched no official printing while sibling printing(s) ${pricedKeys.join(', ')} priced by exact match — refusal recorded`);
      }
      continue;
    }
    // DIC-1334 + DIC-1343/CR: strict exact-printing provenance for the
    // yuyu-only fallback. When official rows exist for this cardNumber, we
    // must resolve EACH accepted listing to exactly one distinct official
    // compound printing identity before any scalar selection or publication —
    // never a cardNumber-wide, sibling/reprint, rarity-guess, buyPrice, or
    // cross-product fallback. The old gate only checked the FIRST entry's
    // image product, then admitted the whole priceData array and picked the
    // lowest scalar across siblings — which could publish an unproven
    // sibling/reprint price (e.g. a hBP03 cardNumber resolving ¥1 from a
    // hBP07/C sibling listing). Truly yuyu-only cardNumbers (no official row
    // at all) have no official identity to conflict with and keep the
    // original behavior.
    let priceEntries;
    // Compound key of the single official printing this listing set proved to.
    // Non-null means the price must be bound onto that already-emitted official
    // row; null means this is a truly yuyu-only cardNumber.
    let boundPrintingKey = null;
    if (officialRows.length > 0) {
      // Proven printings: map each listing to EVERY exact official printing it
      // matches, identified by the official compound key. Two things this must
      // not do, both of which the previous revision did: (1) key by
      // `sourceProduct|normalizeRarityCode(rarity)`, which merges the distinct
      // ent07 `C` and `02_C` rows into one bucket and reports a collision as a
      // unique match; (2) stop at the first matching official row, which hides
      // the very ambiguity this gate exists to catch. Zero proven printings
      // (unprovable / rarity-guess) and more than one distinct proven printing
      // (ambiguous sibling / reprint / C-vs-02_C) both fail closed.
      const provenPrintings = new Map(); // official compound key → proven entries
      for (const entry of allEntries) {
        for (const official of officialRows) {
          const candidateCount = officialRows
            .filter((c) => String(c.sourceProduct || c.series || '').toLowerCase() === String(official.sourceProduct || official.series || '').toLowerCase())
            .length;
          if (!yuyuEntryMatchesOfficial(entry, official, candidateCount)) continue;
          // CR 5349b420 / 064672e4: same rule as the official pass — a
          // listing (alias OR canonical key) proves a printing only by its OWN
          // image product. The increase gate never re-checks a previously-
          // priced row, so a foreign-image listing bound here would silently
          // lower its last-known-good price.
          if (!listingImageProvesPrinting(entry, official)) continue;
          const printKey = officialKeyByRow.get(official);
          if (!printKey) continue;
          if (!provenPrintings.has(printKey)) provenPrintings.set(printKey, []);
          provenPrintings.get(printKey).push(entry);
        }
      }
      if (provenPrintings.size !== 1) {
        recordListingRefusal(
          cardNum,
          provenPrintings.size === 0 ? 'no-exact-printing-proven' : 'ambiguous-official-printings',
          priceData,
          officialRows,
          [...provenPrintings.keys()],
          allEntries.map(idOf),
        );
        console.log(`  [DIC-1334/CR] yuyu-only fallback skipped for officially-known cardNumber ${cardNum}: ${provenPrintings.size === 0 ? 'no listing proves to an exact official printing' : `${provenPrintings.size} distinct official printings proven (ambiguous sibling/reprint)`} — fail-closed, no cardNumber-wide fallback`);
        continue;
      }
      const [[printKey, proven]] = provenPrintings;
      // The proven printing must be an official row that already exists in the
      // artifact — binding is the only lawful outcome here. If it somehow does
      // not, fail closed rather than publish an identity-less duplicate.
      if (!database.cards[printKey]) {
        recordListingRefusal(cardNum, 'proven-printing-missing-row', priceData, officialRows, [printKey], allEntries.map(idOf));
        console.log(`  [DIC-1334/CR] yuyu-only fallback skipped for ${cardNum}: proven printing ${printKey} has no official row to bind (fail-closed)`);
        continue;
      }
      // CR 81802b00 / e0a089af: binding the listing(s) proved to one printing
      // does not dispose of a positive listing that proved to none — whether
      // the proven listing is priced or not. Without this record the positive
      // price vanished with no trace.
      const unprovenPositive = allEntries.filter((e) => !proven.includes(e) && hasPositiveSellPrice([e]) && !matchedListingIds.has(idOf(e)));
      if (unprovenPositive.length > 0) {
        recordListingRefusal(cardNum, 'positive-listings-unproven', priceData, officialRows, [printKey], unprovenPositive.map(idOf));
        console.log(`  [DIC-1167] ${cardNum}: ${unprovenPositive.length} positive listing(s) proved to no official printing; the listing(s) proved to ${printKey} are bound — refusal recorded`);
      }
      for (const e of proven) matchedListingIds.add(idOf(e));
      boundPrintingKey = printKey;
      priceEntries = deduplicatePrices(proven);
    } else {
      // Truly yuyu-only cardNumber: every listing is published on its row.
      priceEntries = deduplicatePrices(allEntries);
      for (const e of allEntries) matchedListingIds.add(idOf(e));
    }
    let lowestPrice = null;
    let lowestName = '';
    let firstImage = '';
    let firstTimestamp = new Date().toISOString();
    for (const entry of priceEntries) {
      if (!firstImage && entry.yuyuImage) firstImage = entry.yuyuImage;
      if (entry.timestamp) firstTimestamp = entry.timestamp;
      if (entry.sellPrice && (lowestPrice === null || entry.sellPrice < lowestPrice)) {
        lowestPrice = entry.sellPrice;
        lowestName = entry.name || '';
      }
    }

    const rawEntries = priceEntries.map(e => ({
      name: e.name || '',
      sellPrice: e.sellPrice || null,
      rarity: e.rarity || '',
      imageUrl: e.yuyuImage || undefined,
    }));
    // Same canonicalisation as the official-cards branch (DIC-1139): the
    // yuyu-only fallback must also hide errata history and archive the raw
    // rows for internal audit.
    const { canonical, archive } = canonicalizePrices(rawEntries);
    // Same DIC-1167 canonical-derivation contract as the official branch:
    // the top-level price/name follow the canonical (post-errata) rows only.
    const lowestCanonical = lowestCanonicalPriceEntry(canonical);
    const canonicalLowestPrice = lowestCanonical ? lowestCanonical.sellPrice : null;
    const cleanYuyuName = canonicalYuyuName(lowestCanonical ? lowestCanonical.name : lowestName);
    const cleanYuyuImage = canonicalYuyuImage(canonical, cleanYuyuName, firstImage);

    // DIC-1343/CR rev.2: when the listing set proved to exactly one official
    // printing, write the price ONTO that printing's existing row. Emitting a
    // second, bare-cardNumber row instead published an identity-less duplicate
    // (no rarity / series / official image) while the printing it claimed to
    // have proven stayed unpriced — the artifact then carried both a null
    // official row and a rogue priced row for the same card.
    if (boundPrintingKey) {
      claimFallbackRow(boundPrintingKey, cardNum);
      const bound = database.cards[boundPrintingKey];
      bound.sellPrice = canonicalLowestPrice;
      bound.yuyuName = cleanYuyuName;
      bound.yuyuImage = cleanYuyuImage;
      bound.prices = canonical;
      bound.timestamp = firstTimestamp;
      bound._rawPricesArchive = archive;
      if (!bound.name) bound.name = lowestName || '';
      freshlyScrapedPrintingIds.add(boundPrintingKey);
      recordPositiveListingOutcome(boundPrintingKey, cardNum, priceEntries, canonical, lowestCanonical);
      console.log(`  [DIC-1334/CR] yuyu-only fallback bound ${cardNum} to official printing ${boundPrintingKey} (sellPrice=${canonicalLowestPrice})`);
      continue;
    }

    const canonicalCardNum = isCanonicalCardNumber(cardNum)
      ? cardNum
      : cardNum.replace(/-(\d{1,2})$/, (_, n) => `-${n.padStart(3, '0')}`);
    const outCardNum = isCanonicalCardNumber(canonicalCardNum) ? canonicalCardNum : cardNum;

    claimFallbackRow(outCardNum, cardNum);
    database.cards[outCardNum] = {
      id: outCardNum,
      cardNumber: outCardNum,
      name: lowestName || '',
      type: '',
      color: '',
      rarity: '',
      series: '',
      sellPrice: canonicalLowestPrice,
      yuyuName: cleanYuyuName,
      yuyuImage: cleanYuyuImage,
      prices: canonical,
      officialImage: '',
      localImage: fs.existsSync(path.join(IMAGES_DIR, `${outCardNum}.jpg`)) ? `/images/${outCardNum}.jpg` : '',
      hp: '',
      life: '',
      arts: '',
      timestamp: firstTimestamp,
      _rawPricesArchive: archive,
    };
    freshlyScrapedPrintingIds.add(outCardNum);
    recordPositiveListingOutcome(outCardNum, outCardNum, priceEntries, canonical, lowestCanonical);
  }

  // DIC-1204: preserve proven market payload onto every current row that maps
  // to a previous row by exact id or by strict signature. During a yuyu outage
  // this keeps previously proven exact-card sell prices. During a healthy /
  // partial scrape, do not resurrect yuyu sell payload onto a freshly rebuilt
  // official row that has no current exact yuyu match: that is an unproven
  // cross-product fallback, not provenance (DIC-1167).
  const hasCurrentYuyuPayload = (card) => (
    (Number.isFinite(card?.sellPrice) && card.sellPrice > 0)
    || (Array.isArray(card?.prices) && card.prices.length > 0)
    || Boolean(card?.yuyuName || card?.yuyuImage || card?.timestamp)
  );
  // DIC-1482: snapshot which rows THIS RUN's fresh scrape actually priced,
  // BEFORE preservation can top rows up from the previous database. The
  // DIC-1334 coverage audit below must measure freshly-proven coverage —
  // otherwise last-known-good preservation would let a systemically broken
  // scrape (parser/matcher proving ~nothing, the DIC-1461 shape) coast
  // silently on stale preserved prices instead of failing loudly.
  const freshlyPricedRowIds = new Set(
    Object.entries(database.cards)
      .filter(([, card]) => Number.isFinite(card?.sellPrice) && card.sellPrice > 0)
      .map(([id]) => id),
  );
  if (preservationIndex.byId.size > 0) {
    let restoredSell = 0;
    let restoredPriceHistory = 0;
    let restoredYt = 0;
    let restoredPrices = 0;
    for (const [cardId, card] of Object.entries(database.cards)) {
      const match = findPreservedMatch(preservationIndex, cardId, card);
      if (!match) continue;
      const summary = applyPreservedMarketFields(card, match.card, {
        matchKind: match.matchKind,
        // DIC-1321: preserve previous proven yuyu payload not only on a full
        // outage (pricingUnavailable) but also on a PARTIAL scrape for rows the
        // partial scrape did not touch. Without this a WAF-throttled partial
        // scrape permanently drops every row it missed (hasCurrentYuyuPayload
        // false → nothing preserved). The applyPreservedMarketFields gate still
        // enforces `yuyuPayloadMatchesSource`, so a partial restore never
        // crosses printings / products — only provably-matched rows keep their
        // price.
        //
        // DIC-1482: a HEALTHY scrape must also keep the last SOURCE-PROVEN
        // exact-print payload when yuyu-tei rotates a listing out of its
        // index. The 2026-09-19 candidate nulled all 29 hBD24 /promo-hbd20/
        // rows exactly because a healthy scrape only preserved rows that
        // still had current payload. `classifyExactPrintPayload` extends
        // preservation strictly: only a previous payload whose OWN evidence
        // proves this exact printing (top-level or strict entry-level product
        // match, never SEC / ent07-aggregation / cross-product) qualifies —
        // the DIC-1167 "no current proof → no stale sell payload" rule stays
        // in force for everything unproven, which then lands in the
        // data/price-rejections.json manifest instead of vanishing silently.
        //
        // 2026-11-30 (owner decision): an ent07 printing keeps its last
        // own-family promo-pack price under the same rule fresh matching
        // accepts it (`ent07OwnPromoPayloadProven`), exact id only.
        preserveYuyuPayload: pricingUnavailable || partialScrape || hasCurrentYuyuPayload(card)
          || classifyExactPrintPayload(match.card).proven
          || (match.matchKind === 'exact-id' && ent07OwnPromoPayloadProven(match.card)),
      });
      if (summary.sellPrice) restoredSell++;
      if (summary.prices) restoredPrices++;
      if (summary.priceHistory) restoredPriceHistory++;
      if (summary.ytStats) restoredYt++;
    }
    console.log(
      `  [preserve] restored sellPrice=${restoredSell} prices=${restoredPrices} `
      + `priceHistory=${restoredPriceHistory} ytStats=${restoredYt}`
    );
  }

  // DIC-1227 CR follow-up rev.4: fail-closed on ambiguous promo assignment.
  // If two hPR rows of the same cardNumber both claim the same yuyuImage URL,
  // a single yuyu listing cannot vouch for both distinct printings — null
  // every one of them so the daily build path cannot recreate the pairs
  // Mac-Codex CR flagged (hSD03-002 P/P_2, hBP01-108 P/P_01, hBP02-028 P/P_2).
  // Runs BEFORE detail-align so the ranker sees the corrected prices[].
  // DIC-1482: the nulled ids are captured for the price-regression gate —
  // an ambiguity-null is a deliberate per-print rejection, and the manifest
  // must carry it so the resulting priced-payload decrease stays covered.
  let ambiguityNulledIds = new Set();
  {
    const ambiguous = findAmbiguousPromoRowIds(database.cards);
    ambiguityNulledIds = ambiguous;
    if (ambiguous.size > 0) {
      for (const id of ambiguous) {
        const card = database.cards[id];
        if (!card) continue;
        card.sellPrice = null;
        card.prices = [];
        card.yuyuName = '';
        card.yuyuImage = '';
        card.timestamp = '';
        if (card.priceHistory) card.priceHistory = {};
        if (card.priceHistoryMeta) delete card.priceHistoryMeta;
        if (Array.isArray(card._rawPricesArchive)) card._rawPricesArchive = [];
      }
      console.log(`  [promo-ambiguity] nulled ${ambiguous.size} hPR rows sharing a yuyuImage across distinct printings`);
    }
  }

  // DIC-1167: keep the CardDetail and deck pipelines resolving to the same
  // default printing per cardNumber. The daily official scrape iterates
  // expansion files in filesystem order, so reprint rows (hBP08, hEB01, hPR, …)
  // can land first and their sourceProduct-tight prices[] then drives
  // CardDetail to PARALLEL while deck aggregation still resolves to BASE. This
  // reorders every cardNumber group so the origin-product row is first
  // (verify-version-alignment.js is the shipped contract behind this).
  // `prevCards` breaks same-rank ties by the previous committed order so a
  // rebuild in official-site listing order cannot invert reprint siblings
  // (DIC-1430 hBP01-024 HR vs 02_C, PR #215).
  {
    const { cards: ordered, reorderedCardNumbers } = orderCardsForDetailAlignment(database.cards, prevCards);
    database.cards = ordered;
    if (reorderedCardNumbers > 0) {
      console.log(`  [detail-align] reordered rows within ${reorderedCardNumbers} cardNumber groups`);
    }
  }

  // Step 4b: Merge scraped card skills (Japanese + Chinese) by cardNumber,
  // preserving any skills from the previous build the effects files no longer supply.
  mergeSkills(database.cards, prevSkillsByCardId);

  const officialPrintingKeys = new Set(Object.keys(officialCards));
  const increaseRejections = [];
  {
    // DIC-1167 (2026-09-23): increase-side provenance gate. The decrease gate
    // below only sees payloads that VANISH, so a row the previous artifact
    // shipped fail-closed (unpriced) that this refresh freshly re-prices used
    // to bypass provenance entirely — the 2026-09-23 scrape re-shipped ten
    // DIC-1482-rejected cross-product / no-provenance payloads through exactly
    // this blind spot. A newly-priced row now ships only when its OWN current
    // payload is exact-print proven under `classifyExactPrintPayload` — the
    // same classifier the decrease gate re-verifies rejections with. An
    // unproven fresh price is stripped back to the fail-closed shape and
    // recorded in the manifest under its derived reason, so every refused
    // increase is auditable per printing. Truly yuyu-only rows (no official
    // printing identity to prove against) keep the DIC-1334 fallback
    // behaviour. priceHistory is deliberately NOT touched: the Step 6
    // DIC-1229 gate owns history provenance.
    //
    // DIC-1167 (2026-09-28): this strip runs BEFORE the price-evidence dump,
    // the DIC-1334 coverage audit and the scraped-vs-shipped reconciliation, so
    // every coverage number they report is the one that ships. It used to run
    // after them: the 2026-09-28 build reported 1289/1260 priced cardNumbers
    // while shipping 1288/1259 (hBD24-064's only priced row, hBD24-064_ent07,
    // was stripped as cross-product-image afterwards). Nothing between the old
    // and new position mutates cards, so the shipped artifact is unchanged.
    for (const [id, card] of Object.entries(database.cards)) {
      if (!isPricedRow(card)) continue;
      const prevCard = prevCards[id];
      if (prevCard && isPricedRow(prevCard)) continue;
      const verdict = classifyExactPrintPayload(card);
      if (verdict.proven) continue;
      if (verdict.reason === 'missing-source-product' && !officialPrintingKeys.has(id)) continue;
      increaseRejections.push(makeRejection(id, card, verdict.reason));
      card.sellPrice = null;
      card.prices = [];
      card.yuyuName = '';
      card.yuyuImage = '';
      card.timestamp = '';
      if (Array.isArray(card._rawPricesArchive)) card._rawPricesArchive = [];
    }
    if (increaseRejections.length > 0) {
      const sample = increaseRejections.slice(0, 5).map((r) => `${r.id} [${r.reason}]`).join(', ');
      console.log(
        `  [DIC-1167] fail-closed ${increaseRejections.length} newly-priced row(s) without exact-print provenance: `
        + `${sample}${increaseRejections.length > 5 ? ` +${increaseRejections.length - 5} more` : ''}`
      );
      // The detail-align pass above ranked these rows while they still
      // carried the refused payload (prices[] richness / base-entry rank),
      // so a rejected listing could still decide row order — and at worst the
      // CardDetail default printing. Re-align on the fail-closed shape: the
      // 2026-09-25 scrape shipped 5 cardNumber groups (hBP01-048, hBP02-014,
      // hBP02-024, hSD03-002, hBP04-013) reordered by refused payloads alone.
      const { cards: realigned, reorderedCardNumbers } = orderCardsForDetailAlignment(database.cards, prevCards);
      database.cards = realigned;
      if (reorderedCardNumbers > 0) {
        console.log(`  [DIC-1167] re-aligned ${reorderedCardNumbers} cardNumber group(s) after stripping refused payloads`);
      }
    }
  }

  // DIC-1461: opt-in diagnostic evidence dump. When (and only when)
  // HUNTERCARD_PRICE_EVIDENCE_PATH is set, capture the structured matcher
  // evidence for every scraped cardNumber — the exact in-memory listing rows,
  // the predicates they failed, candidate counts, and the final decision —
  // and write it atomically BEFORE the DIC-1334 coverage gate below, so a
  // fail-closed collapse still leaves the diagnostic artifact on disk.
  // Default builds (env unset) take no branch here and emit nothing. The
  // collector re-applies the same predicate functions read-only; it cannot
  // change canonical output.
  if (process.env.HUNTERCARD_PRICE_EVIDENCE_PATH) {
    // DIC-1482: mirror the coverage audit below — the gate diagnostic counts
    // FRESHLY-proven coverage (rows this run's scrape priced that are still
    // priced), not preservation-inflated final coverage.
    const evidenceFinalPriced = new Set(
      Object.entries(database.cards)
        .filter(([id, c]) => freshlyPricedRowIds.has(id) && Number.isFinite(c?.sellPrice) && c.sellPrice > 0)
        .map(([, c]) => c.cardNumber),
    );
    const evidenceFloor = Math.floor(scrapedCardNumbers.size / 2);
    const evidence = collectPriceEvidence({
      prices,
      officialByCardNum,
      officialKeyByRow,
      officialPricedCardNums,
      canonicalizeCardNumber,
      matchesOfficial: yuyuEntryMatchesOfficial,
      imageProductPath: yuyuImageProductPath,
      normalizeRarity: normalizeRarityCode,
      finalCards: database.cards,
      prevPricedCardNumbers,
      pricingUnavailable,
      partialScrape,
      gate: {
        scrapedCoverage: scrapedCardNumbers.size,
        finalCoverage: evidenceFinalPriced.size,
        floor: evidenceFloor,
        wouldFail: !pricingUnavailable
          && scrapedCardNumbers.size > 0
          && evidenceFinalPriced.size < evidenceFloor,
      },
    });
    const written = writePriceEvidenceAtomic(process.env.HUNTERCARD_PRICE_EVIDENCE_PATH, evidence);
    console.log(`  [DIC-1461] price-provenance evidence written: ${written} (${evidence.cardNumbers.length} scraped cardNumbers)`);
  }

  // DIC-1334: post-transformation coverage audit. After every destructive
  // transformation (official matching, yuyu-only fallback, ambiguous-promo
  // nullification, detail-align reorder, skills merge), verify the FINAL
  // canonical artifact's priced-cardNumber coverage against the fresh yuyu
  // scrape. Scenario r5 of the surgery spec: a healthy pre-stage coverage
  // followed by a final-artifact collapse must FAIL the build (exit non-zero,
  // HUNTERCARD_SCRAPE_STATUS=FAILED, no commit). We compare the final
  // priced-cardNumber set against the freshly scraped yuyu set: the gap must
  // stay small, otherwise a transformation discarded yuyu price data.
  if (!pricingUnavailable) {
    const finalPricedCardNums = new Set(
      Object.values(database.cards)
        .filter((c) => Number.isFinite(c?.sellPrice) && c.sellPrice > 0)
        .map((c) => c.cardNumber),
    );
    // DIC-1482: the coverage the audit measures is FRESHLY-PROVEN coverage —
    // cardNumbers whose surviving price was filled by THIS RUN's scrape (the
    // row was priced before the preservation pass and is still priced now).
    // Last-known-good preservation deliberately keeps previously proven
    // payloads alive when yuyu rotates listings out, so counting the final
    // artifact would let a scrape that proves ~nothing (broken parser /
    // matcher — the DIC-1461 redesign shape) coast on stale preserved prices
    // forever. Measuring fresh fills keeps this audit as loud as before.
    const freshFinalPricedCardNums = new Set(
      Object.entries(database.cards)
        .filter(([id, c]) => freshlyPricedRowIds.has(id) && Number.isFinite(c?.sellPrice) && c.sellPrice > 0)
        .map(([, c]) => c.cardNumber),
    );
    // DIC-1334: with the wrong alreadyExists gate a scrape of N priced
    // cardNumbers can collapse to a small fraction of N. Enforce a hard
    // floor: the freshly-proven priced-cardNumber coverage must exceed 50% of
    // the freshly scraped yuyu coverage. A healthy run matches nearly all of
    // them (yuyu only lists pricing for cards that exist in the catalog),
    // so 50% is a deliberately generous fail-closed floor that still
    // catches a 1214→424 collapse (35%).
    const finalCoverage = freshFinalPricedCardNums.size;
    const scrapedCoverage = scrapedCardNumbers.size;
    const gapFloor = Math.floor(scrapedCoverage / 2);
    // DIC-1482: the floor applies to FULL-SCALE scrapes only. Before
    // last-known-good preservation this audit compared the whole final
    // artifact against the scrape, so a small/partial scrape could never
    // trip it (the global artifact dwarfed the floor); measuring fresh fills
    // must keep that scoping, otherwise every deliberately-rejecting small
    // fixture (and every WAF-throttled partial scrape, which DIC-1321
    // already handles by preservation + scheduler coverage floors) would
    // fail here. A full-scale scrape whose proven fills collapse below 50%
    // is the systemic parser/matcher breakage this audit exists to catch.
    if (scrapedCoverage > 0 && !coveragePartialScrape && finalCoverage < gapFloor) {
      throw new Error(
        `[DIC-1334] final canonical artifact collapsed priced-cardNumber coverage: ` +
        `scraped ${scrapedCoverage} priced cardNumbers but final artifact only has ${finalCoverage} freshly proven ` +
        `(< 50% floor ${gapFloor}; ${finalPricedCardNums.size} priced including preservation). ` +
        `A transformation discarded yuyu price data; refusing to ship.`,
      );
    }
    const lostCardNums = [...scrapedCardNumbers].filter((n) => !finalPricedCardNums.has(n));
    if (lostCardNums.length > 0) {
      console.log(`  [DIC-1334] final artifact keeps ${finalCoverage}/${scrapedCoverage} freshly-proven priced cardNumbers (${finalPricedCardNums.size} total incl. preservation); ${lostCardNums.length} not priced in final artifact (examined sample: ${lostCardNums.slice(0, 5).join(', ')})`);
    }
  }

  // DIC-1167 (2026-09-28): scraped-vs-shipped reconciliation. The DIC-1334
  // floor above only catches a wholesale collapse; a partial loss well inside
  // the 50% floor (and invisible to the DIC-1482 decrease gate whenever the
  // lost cardNumbers were never priced before) still exited 0. Every scraped
  // cardNumber must now be accounted for on the shipped artifact — fresh,
  // preserved, or unpriced under a recorded refusal/rejection — and a scraped
  // cardNumber with a positive sell listing that ships unpriced for no
  // recorded reason fails the build before the canonical write.
  let coverageReconciliation = null;
  if (!pricingUnavailable) {
    coverageReconciliation = reconcileScrapedCoverage({
      prices,
      canonicalizeCardNumber,
      cards: database.cards,
      freshlyPricedRowIds,
      positiveListingRowIds: positiveListingPrintingIds,
      matchedListingIds,
      printingListingRefusals,
      listingRefusals,
      increaseRejections,
      ambiguityNulledIds,
    });
    const rc = coverageReconciliation.counts;
    const pl = coverageReconciliation.printingLedger;
    console.log(
      `  [DIC-1167] price coverage reconciled: ${coverageReconciliation.scrapedCardNumbers} scraped cardNumbers = `
      + `${rc.fresh} fresh + ${rc.preserved} preserved (${rc.preservedAfterFallbackRefusal} after fallback refusal) `
      + `+ ${rc.refusedFallback} refused-fallback + ${rc.refusedIncrease} refused-increase `
      + `+ ${rc.ambiguityNulled} ambiguity-nulled + ${rc.noSellListing} no-sell-listing + ${rc.unaccounted} unaccounted; `
      + `${listingRefusals.size} listing refusal(s) recorded`
    );
    // CR 1924ef80 / 81802b00: the cardNumber buckets above let one priced
    // sibling mask a lost printing; this ledger accounts, by compound-key row
    // id, for every freshly-priced printing and every printing a positive
    // listing matched.
    console.log(
      `  [DIC-1167] exact-printing ledger: ${pl.freshlyPriced} freshly-priced `
      + `+ ${pl.positiveListingUnpriced} positive-listing-unpriced printings = `
      + `${pl.shippedPriced} shipped priced + ${pl.refusedIncrease} refused-increase `
      + `+ ${pl.ambiguityNulled} ambiguity-nulled + ${pl.refusedListing} refused-listing + ${pl.unaccounted} unaccounted`
    );
    const ll = coverageReconciliation.listingLedger;
    console.log(
      `  [DIC-1167] listing ledger: ${ll.positiveListings} positive listings = ${ll.matched} matched to an exact printing `
      + `+ ${ll.refused} refused by listing id + ${ll.unaccounted} unaccounted`
    );
    if (!coverageReconciliation.ok) {
      throw new Error(formatReconciliationFailure(coverageReconciliation));
    }
  }

  // Fix totalCards to reflect actual unique cards
  database.totalCards = Object.keys(database.cards).length;

  // DIC-1482: hard priced-payload decrease gate + machine-readable rejection
  // manifest. Every previously priced printing that is unpriced (or gone) in
  // the final artifact must carry a per-print, independently re-verifiable
  // rejection reason — otherwise the build fails closed BEFORE the canonical
  // write, so a silent decrease can never reach a committed snapshot
  // (the 48→20 hBD24 drop the 2026-09-19 candidate shipped). Rows preserved
  // by the DIC-1482 last-known-good pass above never land here: they are
  // still priced. The manifest is written atomically even when empty, so
  // data/price-rejections.json always reflects the latest refresh.
  {
    // DIC-1484 CR blocker 1: independently derived removal evidence. A
    // previously priced printing may be reported as removed ONLY when the
    // sources this refresh actually read no longer carry it — the official
    // catalog no longer lists that printing identity AND the scrape no longer
    // lists its cardNumber. Absence from the rebuilt map is the very fact the
    // label asserts, so it cannot authorize itself: if either live source
    // still carries the printing, its disappearance is a rebuild defect and
    // stays an uncovered violation that fails the build.
    const catalogRemovedIds = new Set();
    for (const [prevId, prevCard] of Object.entries(prevCards)) {
      if (database.cards[prevId]) continue;
      if (officialPrintingKeys.has(prevId)) continue;
      if (prevCard?.cardNumber && scrapedCardNumbers.has(prevCard.cardNumber)) continue;
      catalogRemovedIds.add(prevId);
    }

    const dic1482Rejections = [];
    for (const [prevId, prevCard] of Object.entries(prevCards)) {
      if (!isPricedRow(prevCard)) continue;
      const nextCard = database.cards[prevId];
      if (nextCard && isPricedRow(nextCard)) continue;
      if (!nextCard) {
        // No rejection is emitted without evidence — the gate then reports the
        // loss as an uncovered `priced-row-removed` violation.
        if (catalogRemovedIds.has(prevId)) {
          dic1482Rejections.push(makeRejection(prevId, prevCard, 'printing-removed-from-catalog'));
        }
        continue;
      }
      if (ambiguityNulledIds.has(prevId)) {
        dic1482Rejections.push(makeRejection(prevId, prevCard, 'ambiguous-promo-identity'));
        continue;
      }
      const verdict = classifyExactPrintPayload(prevCard);
      // A proven previous payload with no rejection reason cannot be covered
      // — the gate below will refuse to ship, which is exactly the contract.
      if (!verdict.proven && verdict.reason !== 'unpriced') {
        dic1482Rejections.push(makeRejection(prevId, prevCard, verdict.reason));
      }
    }
    // The manifest carries BOTH rejection families: decreases the gate
    // re-verifies below, and DIC-1167 refused increases (prev-unpriced rows,
    // so the decrease gate never consults them — they are audit trail).
    const allRejections = [...dic1482Rejections, ...increaseRejections];
    const gate = evaluatePriceRegressionGate({
      previousCards: prevCards,
      nextCards: database.cards,
      rejections: allRejections,
      // An exact printing the scrape freshly matched carries the source's own
      // current listing — fewer prices[] entries there is the source's claim,
      // not a silent drop. Per printing, never per cardNumber.
      freshlyScrapedPrintingIds,
      ambiguousIds: ambiguityNulledIds,
      removedIds: catalogRemovedIds,
    });
    const manifest = buildPriceRejectionManifest({
      label: 'build-database',
      previousCards: prevCards,
      nextCards: database.cards,
      rejections: allRejections,
      listingRefusals: [...listingRefusals.values()].sort((a, b) => a.cardNumber.localeCompare(b.cardNumber)),
      printingListingRefusals: [...printingListingRefusals.values()].sort((a, b) => a.id.localeCompare(b.id)),
      coverage: reconciliationManifestBlock(coverageReconciliation),
    });
    writeJsonAtomic(path.join(DATA_DIR, 'price-rejections.json'), manifest);
    console.log(
      `  [DIC-1482] priced metrics rows ${gate.before.pricedRows}→${gate.after.pricedRows}, `
      + `uniqueCardNumbers ${gate.before.pricedUniqueCardNumbers}→${gate.after.pricedUniqueCardNumbers}, `
      + `entries ${gate.before.priceEntries}→${gate.after.priceEntries}; `
      + `rejections=${allRejections.length} (decrease=${dic1482Rejections.length}, refused-increase=${increaseRejections.length}), `
      + `listing refusals=${listingRefusals.size}`
    );
    if (!gate.ok) {
      throw new Error(formatGateViolations('build-database refused to ship', gate.violations));
    }
  }

  // Last-known SELL status (2026-11-07): a priced row this run's scrape did NOT price (it
  // carries a preserved payload) is explicitly marked `sellQuoteRetained: true` — whatever
  // its age, "no new quote this run" is stated, never inferred from timestamps or the
  // catalog's build time. A row this run priced from its own listing carries no flag.
  for (const [id, card] of Object.entries(database.cards)) {
    if (isPricedRow(card) && !freshlyPricedRowIds.has(id)) card.sellQuoteRetained = true;
    else delete card.sellQuoteRetained;
  }

  // Seed the same source-backed display fields that the official sync ships
  // BEFORE addZhNames checks for missing names. The key, original name, card
  // number, and exact image must all come from the verified official printing;
  // a price-only row, invented ID or sibling image cannot opt into pending.
  const canMarkOfficialPending = (id, card) => {
    const source = Object.hasOwn(officialCards, id) ? officialCards[id] : null;
    return source && card.cardNumber === source.cardNumber &&
      card.name === source.name && card.officialImage === source.officialImage &&
      typeof source.officialImage === 'string' &&
      source.officialImage.startsWith('https://hololive-official-cardgame.com/wp-content/images/cardlist/');
  };
  for (const [id, card] of Object.entries(database.cards)) {
    if (canMarkOfficialPending(id, card)) database.cards[id] = withOfficialLocalizationStatus(card);
  }

  // Write database.json
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(database, null, 2)}\n`, 'utf-8');

  // Add controlled Chinese names; a newly reviewed name replaces its label.
  await addZhNames(OUTPUT_PATH);

  // addZhNames only writes nameZh to the file, not the in-memory `database`
  // object. Sync it back so Step 5 (history) and Step 6 (re-write) preserve nameZh.
  try {
    const withZh = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf-8'));
    for (const [cardId, card] of Object.entries(database.cards)) {
      if (withZh.cards?.[cardId]?.nameZh !== undefined) {
        card.nameZh = withZh.cards[cardId].nameZh;
      }
      // A price refresh must not drop pending-card visibility or leave stale
      // markers when the new reviewed name/skills have just been attached.
      if (canMarkOfficialPending(cardId, card)) {
        database.cards[cardId] = withOfficialLocalizationStatus(card);
      }
    }
  } catch (err) {
    console.warn(`  [nameZh] Failed to sync nameZh from file: ${err.message}`);
  }

  // Step 5: Save daily price history
  console.log('\n── Step 5: Save price history ──');
  const today = new Date().toISOString().split('T')[0];
  const historyDir = path.join(DATA_DIR, 'price-history');
  fs.mkdirSync(historyDir, { recursive: true });

  // DIC-1204 Step 4c: Before appending today's record, seed the canonical-ID
  // history file with the multi-day priceHistory the preservation step above
  // just carried onto renamed printings. Without this seed, Step 5 would
  // create a fresh file containing only today's record and Step 6 would
  // unconditionally overwrite `card.priceHistory` with that single-record
  // read, collapsing the 66-day history we just restored on a card like
  // hBP01-028_hBP08_HR_hBP01-028_HR (66 shipped days, no canonical-ID file
  // yet). Existing records[] entries survive verbatim; only preserved dates
  // that are not already recorded get appended — no cross-printing or
  // stale-price leakage.
  const seedResult = seedCanonicalHistoryFiles({
    cards: database.cards,
    historyDir,
    fsAdapter: { fs, path },
  });
  if (seedResult.seededFiles > 0) {
    console.log(
      `  [preserve-history] Seeded ${seedResult.seededFiles} canonical-ID history files with ${seedResult.addedRecords} preserved records`
    );
  }

  // Collect price records from all cards. DIC-1219: stamp each record with the
  // row's sourceProduct so Step 6 (merge) and future preservation cycles can
  // reject any cross-product record a seed / restore script may have written
  // onto this canonical-ID history file. New records emitted here are always
  // stamped; legacy records without a stamp are grandfathered in only on
  // origin-product rows (see filterProvenanceMatchedRecords).
  //
  // DIC-1229 CR rev.4: gate the durable write on `hasCurrentPriceProvenance`
  // BEFORE emitting a record. Without this, every row with a positive scalar
  // `sellPrice` (including ent07 aggregation rows whose sellPrice is derived
  // from cross-printing yuyu entries) writes a single-record durable file
  // every daily run. The scheduler's broad `git add data/price-history/*.json`
  // then republishes those files even after `purge-unproven-price-history-
  // DIC-1229.mjs` has cleaned them. Mac-Codex CR rev.4 flagged the exact
  // reproduction: 0 files after purge → normal build → 377 recreated. Under
  // the strict predicate ent07/reprint rows fail the gate, no record is
  // emitted, and the existing durable file (if any) is left untouched. The
  // gate options are identical to Step 6 / the audit (ambiguousIds derived
  // once from the final cards map below) so all three defence points share
  // the same non-ambiguity / freshness / exact-print contract.
  const step5GateOptions = {
    ambiguousIds: findAmbiguousPromoRowIds(database.cards),
  };
  const disableStep5Gate = process.env.HUNTERCARD_DIC1229_DISABLE_STEP5_GATE === '1';
  if (disableStep5Gate) {
    console.log('  [DIC-1229] ⚠️ HUNTERCARD_DIC1229_DISABLE_STEP5_GATE=1 — Step 5 provenance gate DISABLED (test-only fault injection)');
  }
  const priceRecords = [];
  let step5SkippedUnproven = 0;
  let step5SkippedLastKnown = 0;
  for (const [cardId, card] of Object.entries(database.cards)) {
    if (card.sellPrice != null && card.sellPrice > 0) {
      if (!disableStep5Gate && !hasCurrentPriceProvenance(card, step5GateOptions)) {
        step5SkippedUnproven++;
        continue;
      }
      // Last-known price (2026-11-07): a row priced ONLY by the DIC-1482 /
      // DIC-1321 last-known-good preservation was not re-observed by this run's
      // scrape. Its value and original `timestamp` ship unchanged, but writing a
      // `date: today` history record would fabricate a same-day observation of a
      // price the source did not quote today. Only rows THIS run's scrape priced
      // (captured before preservation, per exact printing id) get today's record.
      if (!freshlyPricedRowIds.has(cardId)) {
        step5SkippedLastKnown++;
        continue;
      }
      priceRecords.push(stampHistoryRecord({
        date: today,
        price: card.sellPrice,
        source: 'yuyu-tei',
        currency: 'JPY',
        cardId,
      }, card));
    }
  }
  if (step5SkippedUnproven > 0) {
    console.log(`  [DIC-1229] Step 5 skipped ${step5SkippedUnproven} unproven printings — no durable record written (DIC-1229 fail-closed)`);
  }
  if (step5SkippedLastKnown > 0) {
    console.log(`  [last-known] Step 5 wrote no today record for ${step5SkippedLastKnown} last-known (not re-observed this run) printings`);
  }

  // Group by cardId and write history files
  const groupedRecords = {};
  for (const r of priceRecords) {
    if (!groupedRecords[r.cardId]) groupedRecords[r.cardId] = [];
    groupedRecords[r.cardId].push(r);
  }

  let totalSaved = 0;
  for (const [cardId, newRecords] of Object.entries(groupedRecords)) {
    const filePath = path.join(historyDir, `${cardId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
    let existing = { cardId, cardNumber: '', name: '', records: [], lastUpdated: '' };
    try {
      existing = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch {
      // new file
    }

    const existingDates = new Set(existing.records.map(r => r.date));
    const existingPrices = existing.records.map(r => r.price).filter(p => p && p > 0).sort((a, b) => a - b);
    const existingMedian = existingPrices.length >= 3
      ? existingPrices[Math.floor(existingPrices.length / 2)]
      : null;

    for (const nr of newRecords) {
      if (!existingDates.has(nr.date)) {
        if (existingMedian && nr.price > existingMedian * 5) {
          console.warn(`[sanitize] 跳過異常價格記錄：${nr.cardId} ${nr.date} ¥${nr.price}（現有中位數 ¥${existingMedian}）`);
          continue;
        }
        existing.records.push(nr);
        totalSaved++;
      }
    }

    existing.records.sort((a, b) => a.date.localeCompare(b.date));
    existing.lastUpdated = new Date().toISOString();

    // Fill in card details from database
    const cardInfo = database.cards[cardId];
    if (cardInfo) {
      existing.cardNumber = cardInfo.cardNumber || '';
      existing.name = cardInfo.name || '';
      existing.nameZh = cardInfo.nameZh || '';
    }

    fs.writeFileSync(filePath, JSON.stringify(existing, null, 2));
  }

  // Build/update index by scanning ALL history files, not just this run's cards,
  // so totalCards/totalRecords reflect the full accumulated history. cardIds use
  // the sanitized filename to match src/services/priceHistory.ts (rebuildIndex).
  const indexCardIds = [];
  let indexTotalRecords = 0;
  for (const file of fs.readdirSync(historyDir)) {
    if (!file.endsWith('.json') || file === 'index.json') continue;
    indexCardIds.push(file.replace('.json', ''));
    try {
      const hist = JSON.parse(fs.readFileSync(path.join(historyDir, file), 'utf-8'));
      indexTotalRecords += hist.records?.length || 0;
    } catch {
      // skip corrupted file
    }
  }
  const index = {
    lastUpdated: new Date().toISOString(),
    totalCards: indexCardIds.length,
    totalRecords: indexTotalRecords,
    cardIds: indexCardIds,
  };
  fs.writeFileSync(path.join(historyDir, 'index.json'), JSON.stringify(index, null, 2));

  console.log(`  [price-history] Saved ${totalSaved} new records; index totals: ${indexCardIds.length} cards / ${indexTotalRecords} records`);

  // Step 6: Merge priceHistory back into database cards.
  // DIC-1219: filter out durable records whose provenance does not match the
  // current row before we build card.priceHistory. Stamped records survive
  // only when their sourceProduct equals the row's sourceProduct; unstamped
  // legacy records survive only on origin-product rows. This is what stops
  // the cross-product history the DIC-1204 seed script left on 813 reprint
  // rows from re-materialising onto card.priceHistory on every rebuild.
  //
  // DIC-1229 hardening: `filterProvenanceMatchedRecords` checks the stamp
  // ONLY against `card.sourceProduct`. That alone doesn't prove the record
  // reflects a current exact-print listing — a poisoned record whose stamp
  // is technically correct can still ship as a user-visible priceHistory
  // when the row itself has no current provenance. Fail closed: only merge
  // priceHistory when the row has a proven CURRENT listing
  // (`hasCurrentPriceProvenance`); otherwise skip the merge AND purge the
  // durable file so a follow-up rebuild cannot re-materialise the stale
  // record. Mac-Codex CR flagged `hBP01-090_hPR_P_hBP01-090_P_02` shipping
  // `priceHistory={"2026-08-28":30}` alongside `sellPrice:null`,
  // `prices:[]`, `yuyuImage:""` — the exact shape this gate rules out.
  console.log('\n── Step 6: Merge priceHistory into database ──');
  // DIC-1229 rev.2: compute the ambiguous-hPR set once so both the Step 6
  // gate and the post-Step-6 audit see the same non-ambiguity rule that
  // findAmbiguousPromoRowIds enforces elsewhere in the build. The set is
  // an input to hasCurrentPriceProvenance below — passing it here (not
  // deriving inside the predicate) keeps the pure helper testable without
  // holding the whole cards map.
  const provenanceGateOptions = {
    ambiguousIds: findAmbiguousPromoRowIds(database.cards),
  };
  // DIC-1229 CR rev.3 fault-injection hooks — test-only. The regression
  // suite spawns build-database.js with EXACTLY ONE of these set at a
  // time to prove each defence layer catches contamination in isolation:
  //   - HUNTERCARD_DIC1229_DISABLE_STEP6_SKIP=1 disables the Step 6
  //     `continue`, leaving only the audit to catch. When contamination
  //     is present the audit MUST throw — a mutation that removes the
  //     audit is what this scenario is sensitive to.
  //   - HUNTERCARD_DIC1229_DISABLE_AUDIT=1 disables the post-Step-6
  //     throw, leaving only Step 6 to catch. When contamination is
  //     present Step 6 skip MUST prevent the merge and the row MUST
  //     ship priceHistory=empty — a mutation that removes the Step 6
  //     skip is what this scenario is sensitive to.
  // Under normal daily runs BOTH env vars are unset; both defences run.
  // The one-time log lines make the fault injection observable in the
  // scheduler log and force the test suite to fail loudly if either
  // hook accidentally leaks into a real run.
  const disableStep6Skip = process.env.HUNTERCARD_DIC1229_DISABLE_STEP6_SKIP === '1';
  const disableAudit = process.env.HUNTERCARD_DIC1229_DISABLE_AUDIT === '1';
  if (disableStep6Skip) {
    console.log('  [DIC-1229] ⚠️ HUNTERCARD_DIC1229_DISABLE_STEP6_SKIP=1 — Step 6 skip DISABLED (test-only fault injection)');
  }
  if (disableAudit) {
    console.log('  [DIC-1229] ⚠️ HUNTERCARD_DIC1229_DISABLE_AUDIT=1 — post-Step-6 audit DISABLED (test-only fault injection)');
  }
  let mergedCount = 0;
  let droppedRecords = 0;
  let skippedUnproven = 0;
  for (const [cardId, card] of Object.entries(database.cards)) {
    const histFile = path.join(historyDir, `${cardId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
    // DIC-1229: unproven printings must never inherit a durable history.
    // Skip the merge (card.priceHistory stays empty) — the durable file is
    // left in place so a follow-up scrape that restores provenance can also
    // restore any LEGITIMATE historical records the file still carries. A
    // one-shot cleanup pass (migration) is responsible for purging clearly-
    // poisoned files (e.g. the single-record 08-28 stamps left on hPR
    // rows by the pre-DIC-1227 daily scrape). The DIC-1229 post-Step-6
    // hard-fail audit guarantees no unproven row ever ships priceHistory
    // regardless of what survives on disk.
    if (!hasCurrentPriceProvenance(card, provenanceGateOptions)) {
      skippedUnproven++;
      // DIC-1229 rev.5: `applyPreservedMarketFields` can copy priceHistory
      // forward when its structural checks pass; those checks don't include
      // the freshness dimension the rev.3 predicate added. Fail-closed the
      // same rule at Step 6 by also clearing any preserved priceHistory on
      // the unproven row so the audit invariant holds regardless of arrival
      // path. Audit stays live as the mutation-sensitive guard.
      if (card.priceHistory && typeof card.priceHistory === 'object'
          && Object.keys(card.priceHistory).length > 0) {
        card.priceHistory = {};
      }
      if (card.priceHistoryMeta) delete card.priceHistoryMeta;
      if (disableStep6Skip) {
        // Fault-injection path: fall through to the merge below so the
        // audit gets to catch the contamination. This is UNREACHABLE
        // under normal runs — HUNTERCARD_DIC1229_DISABLE_STEP6_SKIP is
        // test-only.
      } else {
        continue;
      }
    }
    try {
      const hist = JSON.parse(fs.readFileSync(histFile, 'utf-8'));
      if (hist.records && hist.records.length > 0) {
        const filtered = filterProvenanceMatchedRecords(hist.records, card);
        droppedRecords += (hist.records.length - filtered.length);
        if (filtered.length === 0) continue;
        const ph = {};
        for (const r of filtered) ph[r.date] = r.price;
        card.priceHistory = sanitizePriceHistory(ph);
        mergedCount++;
      }
    } catch {
      // no history file for this card, skip
    }
  }
  console.log(`  [priceHistory] Merged into ${mergedCount} cards${droppedRecords > 0 ? `; dropped ${droppedRecords} cross-provenance records` : ''}${skippedUnproven > 0 ? `; skipped ${skippedUnproven} unproven printings (DIC-1229 fail-closed)` : ''}`);

  // DIC-1229 hard-fail audit: after Step 6 no card may ship a non-empty
  // `priceHistory` unless it also has current price provenance. This gate
  // makes the "unproven printing must stay unknown across all price
  // surfaces" invariant a build-time failure rather than a warn-only
  // regression. If any row violates it, throw so the daily scheduler
  // exits non-zero (the pipeline's fail-fast contract, DIC-1219). The
  // predicate is a pure function (`findUnprovenPriceHistoryViolations`
  // in preserve-market-fields.js) so the mutation-sensitive test suite
  // can call it directly with poisoned fixtures — this call is the
  // production wire.
  if (!disableAudit) {
    const violations = findUnprovenPriceHistoryViolations(database.cards, provenanceGateOptions);
    if (violations.length > 0) {
      const rendered = violations.slice(0, 5).map((v) => `${v.id} (days=${v.dayCount})`);
      throw new Error(
        `[DIC-1229] ${violations.length} unproven printing(s) shipped priceHistory: ` +
        rendered.join(', ') +
        (violations.length > 5 ? `, +${violations.length - 5} more` : '') +
        `. hasCurrentPriceProvenance must be true for any row carrying priceHistory (no cross-version / cross-printing fallback).`
      );
    }
  }

  // Step 6b: Do not restore stale buy prices from the previous database. Buy prices
  // are source-listing claims, not history like sell prices; merge-buy-prices.js is
  // the only writer allowed to attach current exact-print provenance.
  // The cumulative buyPriceHistory IS history, though: carry it forward by exact
  // printing id so merge-buy-prices.js appends today's date instead of replacing
  // the series (DIC-1167 CR 2660774f).
  const buyHistory = restoreBuyPriceHistory(database.cards, prevCards);
  console.log(`  [buyPriceHistory] Carried ${buyHistory.observations} observations onto ${buyHistory.cards} cards`
    + (buyHistory.skippedIdentityMismatch > 0 ? `; skipped ${buyHistory.skippedIdentityMismatch} identity mismatches` : ''));
  // Last-known BUY quote (2026-11-07): carry each exact variant's previous buy evidence as a
  // `buyLastKnown` HOLDER (never a current claim — merge-buy-prices.js re-verifies it).
  const buyQuotes = restoreBuyQuotes(database.cards, prevCards);
  console.log(`  [buyLastKnown] Held ${buyQuotes.variants} previous buy quote(s) and ${buyQuotes.cardHolders} card-level holder(s) for the buy merge`
    + (buyQuotes.converted > 0 ? `; converted ${buyQuotes.converted} carried claim(s) to holders` : ''));
  // Review N1 (PR283): this step runs BEFORE local-scrape-and-push.sh's buy scrapes, so the
  // previous run's data/buy-prices/*.json is still on disk. Capture it now as internal raw
  // evidence (exact source key / token / shop / own time) — a partial fresh scrape that then
  // overwrites a file can no longer erase a proven quote. merge-buy-prices.js offers these as
  // retained-only candidates and removes the holder.
  const priorBuy = capturePriorBuySources(database.cards, {
    dir: process.env.HUNTERCARD_BUY_PRICES_DIR || path.join(DATA_DIR, 'buy-prices'),
    now: Date.now(),
  });
  console.log(`  [buyPriorSource] Captured ${priorBuy.records} prior buy-source record(s) onto ${priorBuy.cards} card(s) (${JSON.stringify(priorBuy.files)})`);

  // Step 7: Merge VTuber YouTube stats (subscriber/view counts + growth) (DIC-249)
  console.log('\n── Step 7: Merge VTuber YouTube stats ──');
  mergeYtStats(database);

  // Attach reviewed art identity only to exact official printings after names/skills.
  normalizeVerifiedYellColors(database.cards);
  applyOfficialArtworkLabels(database.cards);
  const seriesPath = path.join(DATA_DIR, 'series-names.json');
  const officialMetaPath = path.join(OFFICIAL_DIR, '_meta.json');
  if (fs.existsSync(seriesPath) && fs.existsSync(officialMetaPath)) {
    const current = JSON.parse(fs.readFileSync(seriesPath, 'utf8'));
    const updated = addDiscoveredOfficialSeriesNames(JSON.parse(fs.readFileSync(officialMetaPath, 'utf8')), current);
    if (Object.keys(updated).length !== Object.keys(current).length) {
      writeJsonAtomic(seriesPath, Object.fromEntries(Object.entries(updated).sort(([a],[b]) => a.localeCompare(b))));
    }
  }

  // Re-write database.json with priceHistory + preserved buyPriceHistory included
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(database, null, 2)}\n`);

  const duration = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n═══════════════════════════════════════`);
  console.log(`  ✅ Build complete!`);
  console.log(`  Total cards: ${database.totalCards}`);
  console.log(`  Cards with prices: ${Object.keys(prices).length}`);
  console.log(`  Images downloaded: ${dlResult.downloaded}`);
  console.log(`  Duration: ${duration}s`);
  console.log(`  Output: ${OUTPUT_PATH}`);
  console.log(`═══════════════════════════════════════`);

  return {
    totalCards: database.totalCards,
    yuyuCount: Object.keys(prices).length,
    officialCount: Object.keys(officialCards).length,
    imagesDownloaded: dlResult.downloaded,
    duration: parseFloat(duration),
  };
}

// Run if called directly
if (process.argv[1]?.includes('build-database')) {
  buildDatabase()
    .then(result => {
      console.log('\nBuild result:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch(err => {
      console.error('\n❌ Build failed:', err.message);
      console.error(err.stack);
      process.exit(1);
    });
}

export { buildDatabase, mergeYtStats, computeYtGrowth, mergeSkills, scrapeSeriesPage, generateSeriesPages, NO_PAGE_SERIES, scrapeYuyuPrices, scrapeAllWithFetch, rotateSeriesVisitOrder, LAUNCH_OPTS };
