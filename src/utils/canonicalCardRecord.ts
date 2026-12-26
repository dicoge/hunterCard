/**
 * canonicalCardRecord — the ONE raw-record → CardDetail payload mapper, plus the
 * exact-printing resolver that lets a saved `(cardNumber, printing)` pair open
 * the same canonical payload the search route produces.
 *
 * DIC-1430: Favorites used to hand CardDetail a reduced `DeckCard` (the deck
 * editor's shape), which carries no price, skills, stats or history — so tapping
 * a correctly priced favorite opened a detail view with no real market data.
 * Both entry points now build their payload here, so a field added for search
 * cannot silently go missing on the favorites route.
 *
 * Exact-printing identity is preserved end to end. The resolver matches the
 * saved printing token EXACTLY — never card-number-only, never a sibling
 * version — and the resolved payload's headline price is THAT printing's own
 * sell price. The card-number-level `sellPrice` is the minimum across every
 * printing of the number (see versionAlignment.ts), so copying it onto an
 * exact-printing payload would misreport a ¥3,480 parallel as its ¥50 sibling.
 * A printing the source prices ambiguously, or does not price at all, fails
 * closed to `null` so CardDetail renders its honest unavailable state instead of
 * a borrowed number.
 *
 * Artwork follows the SAME rule as price, for the same reason. yuyu-tei
 * publishes art per listing, so the only thing that may depict a printing is
 * that printing's own listing. The card-level image is shared by every printing
 * of the number, so substituting it puts an unproven picture beside a proven
 * price — the failure mode a player cannot detect. No proven listing art
 * resolves to `''`, never the representative image and never a sibling's.
 */

import { releaseCardFlags } from '../config/releaseFlags';
import { stripDisabledCardFields, type ReleaseCardFlags } from './cardReleaseFilter';
import { normalizeCardIdentity, resolveCardColorsWithNestedFallback } from './cardNormalization';
import { getCatalogRevision, loadCatalogSnapshot } from './staticData';
import { adaptCardNumber, pickRepresentative, type RawCard } from './deckCardData';
import { buildSourcePrintings, canonicalPrinting, printingFromLabel, type SourceListing } from './printingIdentity';
import { printingQuoteTimes } from './priceFreshness';
import { buildPrintingVersions, provenanceFromRow } from './printingQuotes';
import { officialDeckGroups } from './officialDeckPrintings';
import { scanQuoteProvenance } from './scanQuoteProvenance';
import type { CardInfo } from '../services/cardRecognition';

export const COLOR_MAP: Record<string, string> = {
  white: '白色', blue: '藍色', green: '綠色', red: '紅色',
  purple: '紫色', yellow: '黃色', colorless: '無色',
};

/** One card row exactly as the shipped database.json stores it. */
export interface CardRecord {
  id: string; name: string; series: string; type: string; rarity: string;
  /** The card number every printing row of the number shares (the shipped rows carry it). */
  cardNumber?: string;
  color: string; localImage?: string; officialImage?: string; sourceProduct?: string;
  physicalPrinting?: string;
  sellPrice?: number | null; buyPrice?: number | null; yuyuName?: string; yuyuImage?: string;
  prices?: {
    name: string; sellPrice: number | null; rarity: string; buyPrice?: number | null;
    /** Art published on THIS listing. Part of the listing's identity, so two
     * listings that agree on label and price but not on art are two different
     * pieces of evidence, not one (DIC-1430). */
    imageUrl?: string;
  }[];
  priceHistory?: Record<string, number>;
  ytStats?: any;
  effects?: string[]; hp?: string; life?: string; arts?: string;
  nameZh?: string;
  skillsJp?: any; skillsZh?: any;
  /** When THIS row's sell payload was quoted (scrape time, kept verbatim by preservation). */
  timestamp?: string;
  /**
   * Set by the writer (build-database.js / official sync) when THIS run produced no new
   * sell quote for the row and the shown payload is the preserved previous one. Absent =
   * the row was freshly priced this run (or written before the flag existed).
   */
  sellQuoteRetained?: boolean;
  /** merge-buy-prices: card-level buyPrice is a verified last-known quote (no new quote this run). */
  buyPriceRetained?: boolean;
}

/** The canonical CardDetail payload. Every `CardDetail` route param is one of these. */
export interface CardResult {
  id: string; name: string; type: string; grade: string; rarity: string; sourceRarity: string;
  colors: string[]; colorNames: string[]; series: string[]; seriesNames: string[];
  tags: string[]; cardNumber: string; imageUrl: string;
  yuyuUrl: string; carousellUrl: string; officialUrl: string;
  yuyuPrice?: number | null;
  /** Official artwork that has no displayable exact quote. Never carries a price. */
  catalogPrintingsWithoutQuote?: { id: string; imageUrl: string; rarity: string; product: string }[];
  sellPrice?: number | null; buyPrice?: number | null; ytStats?: any;
  buyPriceRetained?: true;
  prices?: {
    name: string; sellPrice: number | null; rarity: string; buyPrice?: number | null;
    imageUrl?: string;
  }[];
  priceHistory?: Record<string, number>;
  searchKeywords?: string[];
  nameZh?: string;
  skillsJp?: any;
  skillsZh?: any;
  normalized?: any;
  yuyuPriceName?: string;
  yuyuImage?: string; officialImage?: string; localImage?: string;
  effects?: string[]; hp?: string; life?: string; arts?: string;
  /** Exact printing token (BASE / PARALLEL / PARALLEL/SIGN …), set only when the
   * caller opened a specific printing. Absent on card-number-level search hits. */
  printing?: string;
  /** The source's own listing label for `printing`, preserved verbatim. */
  printingLabel?: string;
  /**
   * Last-known price (2026-11-07): the quote time of the HEADLINE sell price
   * (`yuyuPrice` / `sellPrice`) — that row's own `timestamp` verbatim, or, on an exact-
   * printing payload, that printing's own price-record time. null = unknown (never the
   * catalog's publish time). Sell-price metadata only; no buy field is ever read.
   */
  priceQuotedAt?: string | null;
  /** printing token → that exact printing's own sell quote time (absent = unknown). */
  printingQuotedAt?: Record<string, string>;
  /** The headline sell quote is a retained previous quote (writer's `sellQuoteRetained`). */
  priceRetained?: boolean;
  /** printing token → true when EVERY row stating that printing's price retained it this run. */
  printingRetained?: Record<string, boolean>;
}

/**
 * printing token → retained, for the PriceRecords `adaptCardNumber` derived. A printing is
 * retained only when every row that lists it at that price carries the writer's explicit
 * `sellQuoteRetained`; one freshly priced row proves a new quote. Never inferred from time.
 */
function printingRetainedMap(
  rows: ReadonlyArray<CardRecord>,
  records: ReadonlyArray<{ version: string; price: number }>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const r of records) {
    const contributing = rows.filter((row) => (row.prices ?? []).some((l) => l
      && printingFromLabel((l.name ?? '').trim()) === r.version
      && typeof l.sellPrice === 'number' && l.sellPrice === r.price));
    if (contributing.length > 0 && contributing.every((row) => row.sellQuoteRetained === true)) out[r.version] = true;
  }
  return out;
}

export interface DatabaseSchema {
  cards: Record<string, CardRecord>;
  totalCards: number;
  lastUpdated: string;
}

/**
 * A database row in the shape `adaptCardNumber` reads (`RawCard`, which requires the card
 * number). A shallow copy — the caller's rows are never mutated — that states the card
 * number explicitly (`cardNumber`, else the row id), the same fallback the mapper uses.
 */
function asQuoteRow(row: CardRecord): RawCard {
  return { ...row, cardNumber: row.cardNumber || row.id || '' };
}

function getCatalogPrintingsWithoutQuote(rows: ReadonlyArray<CardRecord>): NonNullable<CardResult['catalogPrintingsWithoutQuote']> {
  if (rows.length < 2) return [];
  // Use the same alias proof as scan. Equal art alone does not merge a reprint,
  // and the shared local thumbnail is never evidence of a physical version.
  const versions = buildPrintingVersions(rows.filter((row) => row.officialImage).map((row) => ({
    ...row,
    cardNumber: row.cardNumber || row.id,
    artIdentity: row.officialImage,
    provenance: provenanceFromRow(row),
  })));
  if (versions.length < 2) return [];
  return versions.flatMap(({ primary: row, members }) => {
    // A matching exact row quote is already represented in the listing rows.
    // Do not resolve by rarity or use the merged representative's sellPrice.
    if (members.some((member) => member.yuyuImage && member.prices?.some(
      (listing) => listing.imageUrl === member.yuyuImage
        && listing.name === member.yuyuName
        && listing.sellPrice != null && listing.sellPrice > 0 && listing.sellPrice === member.sellPrice,
    ))) return [];
    return [{ id: row.id, imageUrl: row.officialImage!, rarity: row.rarity, product: row.sourceProduct || row.series }];
  });
}

/**
 * Raw database record → canonical CardDetail payload.
 *
 * This is the single place the detail-route fields are produced. Release-gated
 * fields are stripped here so no caller can leak a field the build disables.
 */
export function toCanonicalCardRecord(
  c: CardRecord,
  nameMap: Record<string, string>,
  flags: ReleaseCardFlags = releaseCardFlags(),
  /**
   * Every database row of this card number, when the caller merged their listings into
   * `c.prices`. Only real rows can state a printing's quote time; without them the
   * per-printing times stay unknown rather than being attributed to `c`'s own time.
   */
  quoteRows?: ReadonlyArray<CardRecord>,
): CardResult {
  const id = c.id || '';
  const name = c.name || '';
  // DIC-1159 + DIC-1192 + CR #1: strict canonicalCardColors first (so raw
  // `◇` / `blue_red` cannot reach `t(\`color_${color}\`)`), fall through to
  // the permissive normaliser so DIC-1192's shipped `◇ → 無色` render still
  // lands at 1440×900. When the top-level source produces no colors (the
  // 2026-08-28 catalog sync now writes `"null"` at top level for the real
  // hBP04-087/088/hBP06-084 winners), fall back to the authoritative
  // ◇ token in `skillsJp.color` / `skillsZh.color` so those diamond
  // winners still render as colorless instead of dropping the label.
  const colors = resolveCardColorsWithNestedFallback(c);
  const colorNames = colors.map((x: string) => COLOR_MAP[x] || x);
  const series = c.series ? [c.series] : [];
  const seriesNames = series.map((s: string) => nameMap[s] || s);
  const cardNumber = (c as any).cardNumber || id;

  const normalized = normalizeCardIdentity(c);
  const rarity = (c.rarity || '').toUpperCase();

  // Use official image (400×559) first for sharp display, local image (100×140) as fallback
  const imageUrl = c.officialImage || c.localImage || '';
  const hasRows = !!quoteRows && quoteRows.length > 0;
  const quoteRecords = hasRows ? adaptCardNumber(quoteRows!.map(asQuoteRow)).priceRecords : [];

  return stripDisabledCardFields({
    id,
    name,
    cardNumber,
    type: normalized.category || '',
    grade: normalized.stage || '',
    normalized,
    rarity,
    sourceRarity: c.rarity || '',
    colors,
    colorNames,
    series,
    seriesNames,
    imageUrl,
    yuyuPrice: c.sellPrice || null,
    sellPrice: c.sellPrice ?? null,
    buyPrice: c.buyPrice ?? null,
    // Card-level buy last-known status (merge-buy-prices); buy feature group, stripped with buyPrice.
    ...(c.buyPriceRetained === true ? { buyPriceRetained: true as const } : {}),
    ytStats: c.ytStats ?? null,
    yuyuPriceName: c.yuyuName || '',
    prices: c.prices || [],
    catalogPrintingsWithoutQuote: quoteRows ? getCatalogPrintingsWithoutQuote(quoteRows) : undefined,
    priceHistory: c.priceHistory || {},
    yuyuImage: c.yuyuImage || '',
    officialImage: c.officialImage || '',
    localImage: c.localImage || '',
    effects: c.effects || [],
    hp: c.hp || '',
    life: c.life || '',
    arts: c.arts || '',
    skillsJp: (c as any).skillsJp,
    skillsZh: (c as any).skillsZh,
    searchKeywords: [c.name || '', '', ''],
    tags: [],
    nameZh: c.nameZh || '',
    yuyuUrl: `https://yuyu-tei.jp/sell/hocg/s/search?search_word=${encodeURIComponent(cardNumber)}`,
    carousellUrl: '',
    officialUrl: `https://hololive-official-cardgame.com/cardlist/?keyword=${encodeURIComponent(cardNumber)}&view=image`,
    // The headline price is THIS row's own sellPrice, so its quote time is THIS row's own
    // timestamp — the two are written, and preserved, together. Only stated when the caller
    // supplied the card number's real rows (the search / favorites routes); otherwise
    // absent, so a payload built without provenance renders exactly as before.
    priceQuotedAt: hasRows
      ? (typeof c.timestamp === 'string' && c.timestamp.trim() ? c.timestamp : null)
      : undefined,
    // Absent (not {}) without rows: nothing is claimed about per-printing quote times.
    printingQuotedAt: hasRows ? printingQuoteTimes(quoteRecords) : undefined,
    // Retained (no new quote this run) travels with the same row / records as the time.
    priceRetained: hasRows ? c.sellQuoteRetained === true : undefined,
    printingRetained: hasRows ? printingRetainedMap(quoteRows!, quoteRecords) : undefined,
  }, flags);
}

/** Why an exact `(cardNumber, printing)` pair could not be resolved. Both
 * reasons are honest dead ends, never a reason to widen the match. */
export type CanonicalUnresolvedReason = 'unknown-card-number' | 'unknown-printing';

export type CanonicalCardResolution =
  | { status: 'ok'; card: CardResult }
  | { status: 'unresolved'; reason: CanonicalUnresolvedReason };

export interface CanonicalCardIndex {
  /**
   * Resolve a saved bookmark to its canonical detail payload.
   *
   * Synchronous by design: the caller loads the index once, so a tap navigates
   * in the same turn as the press rather than resolving in a later microtask.
   */
  resolve(cardNumber: string, printing: string): CanonicalCardResolution;
  /** Exact row AND publisher artwork proof, never a card-number fallback. */
  resolveScannedRow(card: CardInfo): CardResult | null;
}

/**
 * Collapse the listings repeated across a card number's rows.
 *
 * Two listings that claim the same label at DIFFERENT prices are deliberately
 * both kept: that disagreement is what `buildSourcePrintings` reads to mark the
 * printing ambiguous and leave it unpriced (fail closed). Deduping by label
 * alone would hide it and invent a price the source never stated.
 *
 * `imageUrl` is part of that identity for the same reason (DIC-1430). Two
 * listings that agree on label and price but publish DIFFERENT art disagree
 * about what the printing looks like; collapsing them on a label+price key
 * would erase the disagreement and let the survivor's art be presented as
 * proven. Keeping both lets `buildSourcePrintings` mark the printing's image
 * ambiguous and show none.
 */
export function dedupeListings(
  listings: NonNullable<CardRecord['prices']>,
): NonNullable<CardRecord['prices']> {
  const seen = new Set<string>();
  const out: NonNullable<CardRecord['prices']> = [];
  for (const listing of listings) {
    if (!listing) continue;
    const key = `${listing.name ?? ''}|${listing.sellPrice ?? ''}|${listing.buyPrice ?? ''}`
      + `|${listing.imageUrl ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(listing);
  }
  return out;
}

// Keyed by catalog revision (remote native catalog, 2026-11-06): the index is
// built from ONE snapshot, so its database and series names share a revision.
let cache: { revision: string; index: CanonicalCardIndex } | null = null;
let inflight: { revision: string; promise: Promise<CanonicalCardIndex> } | null = null;

/**
 * Pure raw-records → exact-printing index. Kept separate from the fetch/cache
 * wrapper — the same split `adaptDatabase` / `loadCardDatabase` already uses in
 * deckCardData.ts — so the resolution rules can be regression-tested directly
 * against constructed listing evidence, including the conflicting-art case the
 * shipped catalog does not currently contain.
 */
export function buildCanonicalCardIndex(
  rawCards: (CardRecord & RawCard)[],
  nameMap: Record<string, string>,
): CanonicalCardIndex {
  const byNumber = new Map<string, (CardRecord & RawCard)[]>();
  for (const raw of rawCards) {
    const key = raw.cardNumber;
    if (!key) continue;
    const list = byNumber.get(key);
    if (list) list.push(raw);
    else byNumber.set(key, [raw]);
  }

  // Adapting a card number walks every listing it ships, so memoize per number:
  // a favorites list of 200 bookmarks otherwise re-adapts on every tap.
  const memo = new Map<string, CanonicalCardResolution>();

  return {
    resolveScannedRow(card) {
      const rows = byNumber.get(card.cardNumber);
      if (!rows || !card.id || !card.imageUrl) return null;
      const raw = rows.find(row => row.id === card.id && row.officialImage === card.imageUrl);
      if (!raw) return null;
      const group = officialDeckGroups(rows).find(g => g.members.some(row => row.id === raw.id));
      // A new official-only printing already has a stable deck/ownership key.
      // Bind that exact ID here too, including a proven aggregate alias.
      const adapted = adaptCardNumber(rows);
      const official = group && adapted.cards.find(c => c.officialSourceId === group.primary.id && c.printing === group.token);
      const resolved = official ? this.resolve(card.cardNumber, official.printing) : null;
      const base = resolved?.status === 'ok' ? resolved.card : toCanonicalCardRecord(raw, nameMap, undefined, [raw]);
      const quote = scanQuoteProvenance(card);
      return stripDisabledCardFields({
        ...base,
        // The session's actual selected physical artwork and snapshot quote
        // must survive; the refresh is for skills and identity, not repricing.
        id: card.id, imageUrl: card.imageUrl,
        sellPrice: card.sellPrice, yuyuPrice: card.sellPrice,
        buyPrice: card.buyPrice, prices: card.prices?.map(p=>({...p,rarity:p.rarity ?? ''})),
        priceHistory: card.priceHistory, ytStats: card.ytStats,
        yuyuPriceName: card.yuyuName,
        ...quote,
        priceRetained: quote.priceRetained === true,
        printingRetained: quote.printingRetained ?? {},
      }, releaseCardFlags());
    },
    resolve(cardNumber, printing) {
      const want = canonicalPrinting(printing);
      const memoKey = `${cardNumber}|${want}`;
      const hit = memo.get(memoKey);
      if (hit) return hit;

      const resolution = ((): CanonicalCardResolution => {
        const rows = byNumber.get(cardNumber);
        if (!rows || rows.length === 0) {
          return { status: 'unresolved', reason: 'unknown-card-number' };
        }
        // Same adapter the favorites row and the deck editor read, so the row a
        // user sees and the detail view they open can never disagree about which
        // printings exist or what they cost.
        const adapted = adaptCardNumber(rows);
        const match = adapted.cards.find((entry) => canonicalPrinting(entry.printing) === want);
        if (!match) return { status: 'unresolved', reason: 'unknown-printing' };

        const rep = (match.officialSourceId ? rows.find(row => row.id === match.officialSourceId) : undefined) ?? pickRepresentative(rows) as CardRecord & RawCard;
        // A card number is stored as one row per set it was printed in, and only
        // SOME of those rows carry the listing set. The elected representative
        // supplies the display fields but may list just its own printing —
        // hBP01-024's representative carries only the ¥120 BASE listing while the
        // number really ships BASE / PARALLEL/HR / PARALLEL/hBP07. Handing that
        // row's `prices` to CardDetail would build a version list that does not
        // contain the printing the user opened, and label a ¥3,480 parallel with
        // its ¥120 sibling. Merge the listings across every row — the same input
        // `adaptCardNumber` derived the printings from — so the version list and
        // the resolved printing can never disagree.
        //
        // The merge is fed THROUGH the mapper rather than spliced onto its result
        // so the release filter still strips per-listing buy fields on a build
        // that disables them.
        const merged: CardRecord = {
          ...rep,
          prices: dedupeListings(
            rows.flatMap((row) => row.prices ?? []) as NonNullable<CardRecord['prices']>,
          ),
        };
        const base = toCanonicalCardRecord(merged, nameMap, undefined, rows);
        // The exact printing's OWN sell price. `adaptCardNumber` emits no record
        // for an unpriced or ambiguously priced printing, so this stays null and
        // CardDetail shows its unavailable state — never the card number's
        // cross-printing minimum.
        const record = adapted.priceRecords.find((r) => canonicalPrinting(r.version) === want);
        const exactPrice = record ? record.price : null;

        // The exact printing's OWN artwork, or NONE. `base.imageUrl` is the
        // elected representative row's card-level image, which is IDENTICAL for
        // every printing of the number — so hBP01-024's ¥3,480 PARALLEL/HR
        // opened showing the same picture as its ¥50 PARALLEL/hBP07 sibling.
        // The source publishes art per LISTING, so the ONLY thing that may
        // depict a printing is that printing's own listing.
        //
        // This fails closed uniformly. An earlier round let a printing with no
        // listing art keep the card-level image, reasoning that it was "the only
        // art the source states". That is still an unproven claim about THIS
        // printing, and it is indistinguishable on screen from the sibling-art
        // bug above: the picture is presented as this printing's, next to this
        // printing's price, with nothing saying the art was never proven. A
        // player deciding what to buy cannot tell the two apart, so neither is
        // allowed. No proven listing image → no image, and the caller renders
        // its honest unavailable state (see CardDetailScreen's hero fallback).
        //
        //   * exactly one proven image → that image;
        //   * listings disagree (`imageAmbiguous`) → no image;
        //   * listing published no art / no listing at all → no image.
        const sourcePrinting = buildSourcePrintings(
          rows.flatMap((row) => row.prices ?? []) as SourceListing[],
        ).find((p) => canonicalPrinting(p.printing) === want);
        const exactImage = match.officialSourceId ? match.exactImageUrl ?? '' : sourcePrinting?.imageUrl ?? '';

        return {
          status: 'ok',
          card: {
            ...base,
            printing: match.printing,
            printingLabel: match.printingLabel,
            imageUrl: exactImage,
            yuyuPrice: exactPrice,
            sellPrice: exactPrice,
            // The exact printing's OWN quote time (the merged representative row's
            // timestamp belongs to a different payload). '' / no record → unknown.
            priceQuotedAt: record && record.timestamp ? record.timestamp : null,
            priceRetained: record ? base.printingRetained?.[record.version] === true : false,
            yuyuPriceName: match.printingLabel || base.yuyuPriceName || '',
          },
        };
      })();

      memo.set(memoKey, resolution);
      return resolution;
    },
  };
}

/**
 * Load (and cache) the exact-printing index over the shipped catalog.
 *
 * Reads through the same platform-split loader the rest of the app uses, so
 * native reads its bundled copy instead of a page-relative fetch (DIC-972).
 */
export async function loadCanonicalCardIndex(): Promise<CanonicalCardIndex> {
  const revision = getCatalogRevision();
  if (cache?.revision === revision) return cache.index;
  if (inflight?.revision === revision) return inflight.promise;

  const promise = (async () => {
    const snapshot = await loadCatalogSnapshot();
    const rawCards = Object.values((snapshot.database as DatabaseSchema).cards || {}) as (CardRecord & RawCard)[];
    const index = buildCanonicalCardIndex(rawCards, snapshot.seriesNames || {});
    cache = { revision: snapshot.revision, index };
    return index;
  })();
  inflight = { revision, promise };
  promise.catch(() => { if (inflight?.promise === promise) inflight = null; });

  return promise;
}
