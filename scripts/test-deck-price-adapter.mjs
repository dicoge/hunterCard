#!/usr/bin/env node
/**
 * DIC-1013 price-provenance regression: the deck estimate is built from the
 * player-facing SELL price of a SOURCE-PROVEN printing.
 *
 * Two invariants are guarded at the raw-database → PriceRecord boundary
 * (src/utils/deckCardData.ts):
 *
 *  1. A printing exists only when the source listing's own label names it —
 *     plain, (パラレル), (パラレル/サイン) … — never the dataset's row-level
 *     rarity, which describes the card number as a whole (hBP04-005 is SEC on
 *     both of its rows while the source plainly lists a ¥980 printing).
 *  2. Only the sell price becomes a PriceRecord. A store's buy price is what a
 *     shop PAYS the player; it can never stand in for what a missing card costs
 *     to acquire, so it must not appear anywhere in the deck pipeline.
 *
 * Ambiguity fails closed: two listings that reach the same printing at different
 * prices leave that printing unpriced rather than picking one.
 *
 * Run: node --experimental-strip-types --import ./scripts/register-ts.mjs scripts/test-deck-price-adapter.mjs
 */
import assert from 'node:assert/strict';
import { officialDeckToken } from '../src/utils/officialDeckPrintings.ts';
import { buildCanonicalCardIndex } from '../src/utils/canonicalCardRecord.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  adaptCardNumber, adaptDatabase, dropConflictingPrices, pickRepresentative,
  PRICE_CURRENCY, PRICE_SOURCE,
} from '../src/utils/deckCardData.ts';
import { computeGap, resolveExactPrice } from '../src/utils/deckRules.ts';
import { resolveLowCostVariant } from '../src/utils/deckVariants.ts';
import { buildSourcePrintings, printingFromLabel, isPlainPrinting, deckPrintingRank } from '../src/utils/printingIdentity.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const SRC_TS = '2026-08-14T12:15:00.000Z';

// Production shape of hBP04-005 (the screenshot case). Both rows carry rarity
// SEC and the SAME listing set; the printings live in the listing labels.
const HBP04_005_ROWS = ['ent07', 'hBP04'].map((series) => ({
  id: `hBP04-005_${series}`,
  cardNumber: 'hBP04-005',
  name: 'ラプラス・ダークネス',
  rarity: 'SEC',
  series,
  sellPrice: 980,
  timestamp: SRC_TS,
  skillsJp: { cardType: '推しホロメン' },
  prices: [
    { name: 'ラプラス・ダークネス(パラレル/サイン)', sellPrice: 69800, rarity: '', buyPrice: 38000, buyPriceVersion: 'SEC', buyPriceSource: 'fullahead', buyPriceTimestamp: SRC_TS },
    { name: 'ラプラス・ダークネス(パラレル)', sellPrice: 9980, rarity: '', buyPrice: 5000, buyPriceVersion: 'SR', buyPriceSource: 'fullahead', buyPriceTimestamp: SRC_TS },
    { name: 'ラプラス・ダークネス', sellPrice: 980, rarity: '', buyPrice: 150, buyPriceVersion: 'BASE', buyPriceSource: 'fullahead', buyPriceTimestamp: SRC_TS },
  ],
}));

// ── Printing identity: nested sell variants stay isolated ────────────────────

test('nested plain / parallel / signed listings become three isolated printings', () => {
  const printings = buildSourcePrintings(HBP04_005_ROWS[0].prices);
  const byToken = Object.fromEntries(printings.map((p) => [p.printing, p]));
  assert.deepEqual(Object.keys(byToken).sort(), ['BASE', 'PARALLEL', 'PARALLEL/SIGN']);
  assert.equal(byToken.BASE.sellPrice, 980);
  assert.equal(byToken.PARALLEL.sellPrice, 9980);
  assert.equal(byToken['PARALLEL/SIGN'].sellPrice, 69800);
  // The raw label is preserved for display / provenance, never fabricated.
  assert.equal(byToken.BASE.label, 'ラプラス・ダークネス');
  assert.equal(byToken['PARALLEL/SIGN'].label, 'ラプラス・ダークネス(パラレル/サイン)');
});

test('every source descriptor is identity-bearing, not just premium markers', () => {
  // A listing with no parenthetical is the plain printing.
  assert.equal(printingFromLabel('ときのそら'), 'BASE');
  // Known treatments get a stable ASCII token …
  assert.equal(printingFromLabel('白銀ノエル(パラレル)'), 'PARALLEL');
  assert.equal(printingFromLabel('AZKi(パラレル/HR)'), 'PARALLEL/HR');
  assert.equal(printingFromLabel('白エール(S仕様)'), 'S-SPEC');
  assert.equal(printingFromLabel('AZKi(パラレル/hBP07)'), 'PARALLEL/HBP07');
  // … and an explicit base REPRINT is its own printing, not the plain one.
  // Collapsing it onto BASE made two unambiguous listings look ambiguous and
  // dropped both of their prices (DIC-1013 CR).
  assert.equal(printingFromLabel('AZKi(hBP07)'), 'HBP07');
  assert.equal(printingFromLabel('みっころね24(hBP04)'), 'HBP04');
  // Both are plain: a reprint is playable and budget-eligible like the original.
  assert.equal(isPlainPrinting(printingFromLabel('みっころね24(hBP04)')), true);
});

test('plain printings are distinguished from premium ones', () => {
  assert.equal(isPlainPrinting('BASE'), true);
  assert.equal(isPlainPrinting('PARALLEL'), false);
  assert.equal(isPlainPrinting('PARALLEL/SIGN'), false);
  assert.equal(isPlainPrinting('PARALLEL/HR'), false);
  assert.equal(isPlainPrinting('S-SPEC'), false);
  assert.equal(isPlainPrinting('S仕様'), false);
  assert.equal(isPlainPrinting('FOIL'), false);
});

// ── Buy price never enters the deck pipeline ────────────────────────────────

test('buy prices never become PriceRecords', () => {
  const { priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  const prices = priceRecords.map((r) => r.price).sort((a, b) => a - b);
  assert.deepEqual(prices, [980, 9980, 69800]);
  for (const buy of [150, 5000, 38000]) {
    assert.equal(priceRecords.some((r) => r.price === buy), false,
      `store buy price ${buy} must never reach the deck price pipeline`);
  }
});

test('every emitted record carries currency, source and the row timestamp', () => {
  const { priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  for (const r of priceRecords) {
    assert.equal(r.currency, PRICE_CURRENCY);
    assert.equal(r.source, PRICE_SOURCE);
    assert.equal(r.timestamp, SRC_TS, 'timestamp comes from the source row, never fabricated');
    assert.notEqual(r.version, '');
  }
});

// ── Low-cost / exact-version resolution ─────────────────────────────────────

test('the plain printing resolves to its own ¥980 sell price', () => {
  const { priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  assert.equal(resolveExactPrice('hBP04-005', 'BASE', priceRecords).price, 980);
  assert.equal(resolveExactPrice('hBP04-005', 'PARALLEL', priceRecords).price, 9980);
  assert.equal(resolveExactPrice('hBP04-005', 'PARALLEL/SIGN', priceRecords).price, 69800);
});

test('the row-level rarity is never a price key', () => {
  const { priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  // 'SEC' is what both rows declare; no listing proves it, so it stays unpriced.
  assert.equal(resolveExactPrice('hBP04-005', 'SEC', priceRecords).status, 'NO_EXACT_PRICE');
});

test('reprint rows of one card number collapse to one printing set', () => {
  // ent07 + hBP04 rows share the listing set → three cards, three prices, not six.
  const { cards, priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  assert.equal(cards.length, 3);
  assert.equal(priceRecords.length, 3);
  assert.deepEqual(cards.map((c) => c.id).sort(),
    ['hBP04-005#BASE', 'hBP04-005#PARALLEL', 'hBP04-005#PARALLEL/SIGN']);
  // The representative supplies display fields; the card number's own set wins.
  assert.equal(pickRepresentative(HBP04_005_ROWS).series, 'hBP04');
});

// ── Fail closed on ambiguity ────────────────────────────────────────────────

test('two identical labels at different sell prices leave the printing unpriced', () => {
  // Real shape (hBP02-017): the source lists 白銀ノエル(パラレル) twice, ¥3,480 and
  // ¥500. Nothing distinguishes them, so PARALLEL must not be priced at either.
  const rows = [{
    id: 'hBP02-017_hBP02', cardNumber: 'hBP02-017', name: '白銀ノエル',
    rarity: 'UR', series: 'hBP02', timestamp: SRC_TS,
    skillsJp: { cardType: 'Buzzホロメン' },
    prices: [
      { name: '白銀ノエル(パラレル)', sellPrice: 3480, rarity: '' },
      { name: '白銀ノエル(パラレル)', sellPrice: 500, rarity: '' },
      { name: '白銀ノエル', sellPrice: 120, rarity: '', buyPrice: 1 },
    ],
  }];
  const { priceRecords } = adaptCardNumber(rows);
  assert.equal(resolveExactPrice('hBP02-017', 'PARALLEL', priceRecords).status, 'NO_EXACT_PRICE');
  // The unambiguous plain printing is unaffected — ambiguity is per printing.
  assert.equal(resolveExactPrice('hBP02-017', 'BASE', priceRecords).price, 120);
});

test('an explicit base reprint keeps its own price instead of colliding with BASE', () => {
  // Real shape (hBP02-084): the source lists the original みっころね24 at ¥120 and
  // its hBP04 reprint at ¥180. These are NOT ambiguous — the labels say which is
  // which — so reading only パラレル/サイン markers collapsed them onto one key
  // and dropped both prices (DIC-1013 CR blocker).
  const rows = [{
    id: 'hBP02-084_hBP04', cardNumber: 'hBP02-084', name: 'みっころね24',
    rarity: 'SR', series: 'hBP04', timestamp: SRC_TS,
    skillsJp: { cardType: 'サポート・イベント・LIMITED' },
    prices: [
      { name: 'みっころね24(パラレル/箔押し)', sellPrice: 99800, rarity: '' },
      { name: 'みっころね24(パラレル)', sellPrice: 1780, rarity: '', buyPrice: 2000 },
      { name: 'みっころね24', sellPrice: 120, rarity: '' },
      { name: 'みっころね24(パラレル/hBP04)', sellPrice: 5980, rarity: '', buyPrice: 1 },
      { name: 'みっころね24(hBP04)', sellPrice: 180, rarity: '' },
    ],
  }];
  const { cards, priceRecords } = adaptCardNumber(rows);
  assert.equal(resolveExactPrice('hBP02-084', 'BASE', priceRecords).price, 120);
  assert.equal(resolveExactPrice('hBP02-084', 'HBP04', priceRecords).price, 180);
  assert.equal(resolveExactPrice('hBP02-084', 'PARALLEL', priceRecords).price, 1780);
  assert.equal(resolveExactPrice('hBP02-084', 'PARALLEL/HBP04', priceRecords).price, 5980);
  assert.equal(resolveExactPrice('hBP02-084', 'PARALLEL/FOIL', priceRecords).price, 99800);
  // Each printing is separately ownable, and each keeps its raw source label.
  const byId = Object.fromEntries(cards.map((c) => [c.id, c]));
  assert.equal(byId['hBP02-084#BASE'].printingLabel, 'みっころね24');
  assert.equal(byId['hBP02-084#HBP04'].printingLabel, 'みっころね24(hBP04)');
  // Owning the reprint never satisfies a deck slot asking for the original.
  const deck = {
    id: 'd', name: 'reprint', updatedAt: '',
    oshi: [], main: [{ card: byId['hBP02-084#BASE'], qty: 2 }], yell: [],
  };
  const gap = computeGap(deck, { 'hBP02-084|HBP04': 2 }, priceRecords);
  assert.equal(gap.rows[0].owned, 0);
  assert.equal(gap.total, 240);
});

test('a listing with no sell price stays unpriced rather than borrowing one', () => {
  const rows = [{
    id: 'hXX-001', cardNumber: 'hXX-001', name: 'X', rarity: 'R', series: 'hXX',
    timestamp: SRC_TS, skillsJp: { cardType: 'ホロメン' },
    prices: [
      { name: 'X', sellPrice: 500, rarity: '' },
      { name: 'X(パラレル)', sellPrice: null, rarity: '', buyPrice: 4000 },
    ],
  }];
  const { cards, priceRecords } = adaptCardNumber(rows);
  assert.equal(cards.length, 2, 'the parallel printing still exists as a choice');
  assert.equal(resolveExactPrice('hXX-001', 'PARALLEL', priceRecords).status, 'NO_EXACT_PRICE');
  assert.equal(resolveExactPrice('hXX-001', 'BASE', priceRecords).price, 500);
});

test('conflicting records for the same (cardNumber, printing) are all dropped', () => {
  const records = [
    { cardNumber: 'hXX-004', version: 'BASE', price: 100, currency: 'JPY', source: 's', timestamp: SRC_TS },
    { cardNumber: 'hXX-004', version: 'BASE', price: 250, currency: 'JPY', source: 's', timestamp: SRC_TS },
    { cardNumber: 'hXX-004', version: 'PARALLEL', price: 900, currency: 'JPY', source: 's', timestamp: SRC_TS },
  ];
  const kept = dropConflictingPrices(records);
  assert.deepEqual(kept.map((r) => r.version), ['PARALLEL']);
  assert.equal(resolveExactPrice('hXX-004', 'BASE', kept).status, 'NO_EXACT_PRICE');
});

test('a card number with no listings at all yields one unpriced BASE printing', () => {
  const rows = [{
    id: 'hXX-006', cardNumber: 'hXX-006', name: 'Y', rarity: 'C', series: 'hXX',
    timestamp: SRC_TS, skillsJp: { cardType: 'ホロメン' }, prices: [],
  }];
  const { cards, priceRecords } = adaptCardNumber(rows);
  assert.deepEqual(cards.map((c) => c.printing), ['BASE']);
  assert.deepEqual(priceRecords, []);
});

test('unpriced ordinary rows keep BASE default when only S仕様 is listed', () => {
  const rows = [
    {
      id: 'hY01-001_hBP01', cardNumber: 'hY01-001', name: '白エール', series: 'hBP01',
      timestamp: SRC_TS, skillsJp: { cardType: 'エール' }, prices: [],
    },
    {
      id: 'hY01-001', cardNumber: 'hY01-001', name: '白エール(S仕様)', series: '',
      timestamp: SRC_TS, skillsJp: { cardType: 'エール' },
      prices: [{ name: '白エール(S仕様)', sellPrice: 120, rarity: '' }],
    },
  ];
  const { cards, priceRecords } = adaptCardNumber(rows);
  assert.deepEqual(cards.map((c) => c.id), ['hY01-001#BASE', 'hY01-001#S-SPEC']);
  assert.equal(resolveExactPrice('hY01-001', 'BASE', priceRecords).status, 'NO_EXACT_PRICE');
  assert.equal(resolveExactPrice('hY01-001', 'S-SPEC', priceRecords).price, 120);
});

// ── Gap estimate: the screenshot case ───────────────────────────────────────

const deckCard = (cards, id) => {
  const card = cards.find((c) => c.id === id);
  assert.ok(card, `fixture is missing ${id}`);
  return card;
};

test('missing-card subtotal uses the exact plain sell price, never the buy price', () => {
  const { cards, priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  const deck = {
    id: 'd', name: 'screenshot', updatedAt: '',
    oshi: [{ card: deckCard(cards, 'hBP04-005#BASE'), qty: 1 }], main: [], yell: [],
  };
  const gap = computeGap(deck, {}, priceRecords); // own nothing → 1 missing
  assert.equal(gap.total, 980, 'the ¥980 plain sell price, not ¥69,800 and not the ¥150 buy price');
  assert.equal(gap.currency, 'JPY');
  assert.equal(gap.rows[0].versionLabel, 'ラプラス・ダークネス');
  assert.equal(gap.unpriced.length, 0);
});

test('a deliberately picked signed printing is priced at ITS listing, not the base one', () => {
  const { cards, priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  const deck = {
    id: 'd', name: 'premium', updatedAt: '',
    oshi: [{ card: deckCard(cards, 'hBP04-005#PARALLEL/SIGN'), qty: 1 }], main: [], yell: [],
  };
  assert.equal(computeGap(deck, {}, priceRecords).total, 69800);
});

test('owning the plain printing does not satisfy a signed requirement', () => {
  const { cards, priceRecords } = adaptCardNumber(HBP04_005_ROWS);
  const deck = {
    id: 'd', name: 'mixed', updatedAt: '',
    oshi: [{ card: deckCard(cards, 'hBP04-005#PARALLEL/SIGN'), qty: 1 }], main: [], yell: [],
  };
  const gap = computeGap(deck, { 'hBP04-005|BASE': 4 }, priceRecords);
  assert.equal(gap.rows[0].owned, 0);
  assert.equal(gap.total, 69800);
});

// ── Whole-dataset invariants against the committed database ─────────────────

const DB = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'database.json'), 'utf8'));
const RAW_CARDS = Object.values(DB.cards || {});
const REAL = adaptDatabase(RAW_CARDS);

// Real cards spanning plain-only, plain+parallel, plain+parallel+signed,
// duplicated-label (fail closed) and explicit base-reprint cases.
//
// A premium printing is priced exactly when its OWN listing proves it.
// hBP04-005's (パラレル/サイン) and hBP02-084's (パラレル/箔押し) each carry a
// listing image on their row's own product path, so each is priced from that
// listing. Refusing them because the ROW's rarity reads SEC would contradict
// DIC-1013: rarity describes the card number as a whole and never states which
// printing a price belongs to. A printing still fails closed when its own
// evidence is missing or ambiguous — hBP02-017's duplicate-label (パラレル)
// below is the case that must stay unpriced.
//
// Each printing is pinned to its OWN source listing (the yuyu-tei image path
// that identifies it), never to a yen literal: the expected price is read from
// that listing in the committed catalog. Yen pins went stale on every scrape
// that moved a price (DIC-1482 2026-09-19, DIC-1167 2026-09-23 hBP02-084
// 1780→1280, 2026-09-25 hBP04-041 50→120 / 180→680 — each an exact move on the
// printing's own listing), while a cross-tier borrow or a wrong-listing
// election still fails here because the resolved price must equal THIS
// listing's price.
const REAL_EXPECTATIONS = [
  {
    cardNumber: 'hBP04-005',
    printings: { BASE: 'hbp04/10011.jpg', PARALLEL: 'hbp04/10012.jpg', 'PARALLEL/SIGN': 'hbp04/10013.jpg' },
  },
  { cardNumber: 'hBP04-057', printings: { BASE: 'hbp04/10115.jpg', PARALLEL: 'hbp04/10116.jpg' } },
  { cardNumber: 'hBP04-041', printings: { BASE: 'hbp04/10082.jpg', PARALLEL: 'hbp04/10083.jpg' } },
  { cardNumber: 'hSD01-001', printings: { BASE: 'hsd01/10001.jpg' } },
  {
    cardNumber: 'hBP01-044',
    printings: { BASE: 'hbp01/10058.jpg', 'PARALLEL/HR': 'hbp07/10235.jpg', 'PARALLEL/HBP07': 'hbp07/10224.jpg' },
  },
  { cardNumber: 'hBP02-017', printings: { BASE: 'hbp02/10034.jpg' }, unpriced: ['PARALLEL'] },
  // Base reprints: original and hBP04 reprint must BOTH keep their exact price.
  {
    cardNumber: 'hBP02-084',
    printings: {
      BASE: 'hbp02/10168.jpg',
      HBP04: 'hbp04/10216.jpg',
      PARALLEL: 'hbp02/10169.jpg',
      'PARALLEL/HBP04': 'hbp04/10217.jpg',
      'PARALLEL/FOIL': 'hbp02/10170.jpg',
    },
  },
  {
    cardNumber: 'hSD01-017',
    printings: {
      BASE: 'hsd01/10017.jpg',
      HBP04: 'hbp04/10218.jpg',
      'PARALLEL/HBP04': 'hbp04/10219.jpg',
      'PARALLEL/ベーシックPRパック VOL.3': 'promo-hsd10/10008.jpg',
    },
  },
];

// The sell price the committed catalog lists for one exact source listing of a
// card number. Every row carrying that listing must agree — a listing that
// reads two prices is itself ambiguous and must not become an expectation.
function ownListingPrice(cardNumber, listingPath) {
  const seen = new Set();
  for (const card of RAW_CARDS) {
    if (card?.cardNumber !== cardNumber) continue;
    for (const entry of Array.isArray(card.prices) ? card.prices : []) {
      if (!String(entry?.imageUrl || '').endsWith(`/${listingPath}`)) continue;
      if (Number.isFinite(entry.sellPrice) && entry.sellPrice > 0) seen.add(entry.sellPrice);
    }
  }
  assert.equal(seen.size, 1,
    `${cardNumber} listing ${listingPath} must carry exactly one sell price (got ${[...seen].join(',') || 'none'})`);
  return [...seen][0];
}

test('five+ real cards resolve each printing to its own listed sell price', () => {
  for (const { cardNumber, printings, unpriced = [] } of REAL_EXPECTATIONS) {
    for (const [printing, listingPath] of Object.entries(printings)) {
      const res = resolveExactPrice(cardNumber, printing, REAL.priceRecords);
      assert.equal(res.status, 'ok', `${cardNumber} ${printing} should be priced`);
      assert.equal(res.price, ownListingPrice(cardNumber, listingPath),
        `${cardNumber} ${printing} must be priced from its own listing ${listingPath}`);
    }
    for (const printing of unpriced) {
      assert.equal(resolveExactPrice(cardNumber, printing, REAL.priceRecords).status,
        'NO_EXACT_PRICE', `${cardNumber} ${printing} is ambiguous and must fail closed`);
    }
  }
});

test('no buy price from the real dataset appears as a deck price', () => {
  // Build the set of (cardNumber, buyPrice) pairs the source states, then assert
  // no emitted record for that card number carries a buy-only amount.
  const sellByNumber = new Map();
  const buyByNumber = new Map();
  const bucket = (map, key) => {
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    return set;
  };
  for (const card of RAW_CARDS) {
    for (const p of card.prices || []) {
      if (typeof p.sellPrice === 'number' && p.sellPrice > 0) bucket(sellByNumber, card.cardNumber).add(p.sellPrice);
      if (typeof p.buyPrice === 'number' && p.buyPrice > 0) bucket(buyByNumber, card.cardNumber).add(p.buyPrice);
    }
  }
  const leaked = [];
  for (const r of REAL.priceRecords) {
    if (sellByNumber.get(r.cardNumber)?.has(r.price)) continue; // a real sell price
    if (buyByNumber.get(r.cardNumber)?.has(r.price)) leaked.push(`${r.cardNumber} ${r.version}=${r.price}`);
  }
  assert.deepEqual(leaked, [], 'buy prices leaked into the deck price pipeline: ' + leaked.slice(0, 5).join(', '));
});

test('every real record is an exact, source-labelled printing with provenance', () => {
  assert.ok(REAL.priceRecords.length > 1000, 'the dataset must actually be priced now');
  const seen = new Map();
  for (const r of REAL.priceRecords) {
    assert.notEqual(r.version, '', `${r.cardNumber} emitted an empty printing`);
    assert.equal(r.currency, PRICE_CURRENCY);
    assert.equal(r.source, PRICE_SOURCE);
    assert.ok(r.price > 0);
    const key = `${r.cardNumber}|${r.version}`;
    assert.equal(seen.has(key), false, `duplicate record for ${key} survived the conflict filter`);
    seen.set(key, r.price);
  }
});

test('every real card id is unique and re-derivable from its printing', () => {
  const ids = new Set();
  for (const c of REAL.cards) {
    assert.equal(ids.has(c.id), false, `duplicate card id ${c.id}`);
    ids.add(c.id);
    assert.equal(c.id, `${c.cardNumber}#${c.printing}`);
    if (c.officialSourceId) {
      const row = RAW_CARDS.find(r => r.id === c.officialSourceId);
      assert.ok(row && row.officialImage, `${c.id}: official version must have its own proven publisher row`);
      assert.equal(officialDeckToken(row), c.printing);
      assert.equal(c.exactImageUrl, row.officialImage);
    } else assert.equal(printingFromLabel(c.printingLabel), c.printing,
      `${c.id}: printing must be derivable from its own source label`);
  }
});

test('official unquoted hSD06-005 new P is independently ownable and never borrows old P pricing', () => {
  const rows = RAW_CARDS.filter(row=>row.cardNumber==='hSD06-005');
  const newRow = rows.find(row=>row.officialImage?.endsWith('/hSD06-005_P_02.png'));
  assert.ok(newRow, 'the actual new publisher artwork must exist');
  const db = adaptCardNumber(rows);
  const fresh = db.cards.find(c=>c.officialSourceId===newRow.id);
  const old = db.cards.find(c=>c.printing==='PARALLEL/ベーシックPRパック VOL.8');
  assert.equal(db.cards.length,5,'all five actual printings, aliases collapsed');
  assert.ok(fresh && old && fresh.printing!==old.printing);
  assert.equal(fresh.exactImageUrl,newRow.officialImage);
  assert.ok(!db.priceRecords.some(p=>p.version===fresh.printing),'new P must remain unpriced');
  assert.equal(db.priceRecords.find(p=>p.version===old.printing)?.price,420);
  assert.equal(resolveExactPrice(fresh.cardNumber,fresh.printing,db.priceRecords).status,'NO_EXACT_PRICE');
  const index = buildCanonicalCardIndex(rows, {});
  const exact = index.resolve(fresh.cardNumber,fresh.printing);
  assert.equal(exact.status,'ok');
  assert.equal(exact.card.imageUrl,newRow.officialImage);
  assert.equal(exact.card.yuyuPrice,null);
  assert.ok(exact.card.skillsZh,'collection detail must retain the actual translated skills');
  const snapshot={id:newRow.id,cardNumber:newRow.cardNumber,name:newRow.name,rarity:newRow.rarity,
    series:newRow.series,type:newRow.type,color:newRow.color,yuyuName:'',imageUrl:newRow.officialImage,
    sellPrice:null,prices:[],provenance:null};
  const scanIndex=buildCanonicalCardIndex(rows,{});
  const scanned=scanIndex.resolveScannedRow(snapshot);
  assert.equal(scanned.printing,fresh.printing,'scan and collection share the exact stable key');
  assert.equal(scanned.imageUrl,newRow.officialImage);
  assert.equal(scanned.yuyuPrice,null,'do not borrow the old P’s price');
  assert.equal(scanned.priceQuotedAt,null);
  assert.deepEqual(scanned.skillsZh,newRow.skillsZh);
  assert.equal(scanIndex.resolveScannedRow({...snapshot,imageUrl:rows.find(r=>r.officialImage?.includes('hSD06-005_P.png')).officialImage}),null,'mismatched artwork never enriches another row');
  assert.equal(scanIndex.resolveScannedRow({...snapshot,id:'hSD06-005'}),null,'bare card number is not physical identity');

  // Synthetic future exact quote on THIS row only; the stable official key
  // must persist, current legacy quote keys must not move or share price.
  const listingName='風真いろは(パラレル/新PR検証用)';
  const listingImage='https://card.yuyu-tei.jp/hocg/100_140/promo-hsd10/99999.jpg';
  const updated=rows.map(row=>row.id===newRow.id?{...row,yuyuName:listingName,yuyuImage:listingImage,sellPrice:777,timestamp:'2026-12-26T12:00:00Z',prices:[{name:listingName,imageUrl:listingImage,sellPrice:777}]}:row);
  const next=adaptCardNumber(updated);
  assert.equal(next.cards.length,5,'the new quote must not duplicate the printing');
  assert.equal(next.cards.find(c=>c.officialSourceId===newRow.id)?.printing,fresh.printing);
  assert.equal(next.priceRecords.find(p=>p.version===fresh.printing)?.price,777);
  assert.equal(next.priceRecords.find(p=>p.version===old.printing)?.price,420);
});
test('future single official unquoted card has one stable printing, not a duplicate generic BASE',()=>{
  const row={id:'hBP99-001_hBP99_R_hBP99-001_R',cardNumber:'hBP99-001',name:'新カード',type:'ホロメン',rarity:'R',series:'hBP99',sourceProduct:'hBP99',officialImage:'https://hololive-official-cardgame.com/wp-content/images/cardlist/hBP99/hBP99-001_R.png',prices:[]};
  const now=adaptCardNumber([row]);assert.equal(now.cards.length,1);assert.equal(now.cards[0].printing,officialDeckToken(row));assert.equal(now.priceRecords.length,0);
  const quote={...row,sellPrice:100,yuyuName:'新カード',yuyuImage:'https://card.yuyu-tei.jp/hocg/100_140/hbp99/10001.jpg',prices:[{name:'新カード',sellPrice:100,imageUrl:'https://card.yuyu-tei.jp/hocg/100_140/hbp99/10001.jpg'}]};
  const later=adaptCardNumber([quote]);assert.equal(later.cards.length,1);assert.equal(later.cards[0].printing,now.cards[0].printing);assert.equal(later.priceRecords[0].version,now.cards[0].printing);
});

test('new same-rarity official alternate keeps stable ownership but ranks by proven parallel listing', () => {
  const rows = RAW_CARDS.filter(r => r.cardNumber === 'hBP01-032');
  const base = rows.find(r => r.sourceProduct === 'hBP01' && r.rarity === 'C');
  const alt = rows.find(r => r.sourceProduct === 'hBP10' && r.rarity === 'C');
  assert.ok(base && alt && base.officialImage !== alt.officialImage);
  const quote = (r, name, amount, image) => ({ ...r, yuyuName: name, yuyuImage: image, sellPrice: amount, prices: [{name, sellPrice: amount, imageUrl: image}] });
  const original = quote(base, base.name, 120, 'https://card.yuyu-tei.jp/hocg/100_140/hbp01/10045.jpg');
  const noQuote = {...alt, yuyuName:'', yuyuImage:'', sellPrice:null, prices:[]};
  const first = adaptCardNumber([original, noQuote]);
  const stable = first.cards.find(c => c.officialSourceId === alt.id);
  assert.ok(stable && stable.printing === officialDeckToken(alt));
  const listed = quote(noQuote, alt.name + '(パラレル/hBP10)', 50, 'https://card.yuyu-tei.jp/hocg/100_140/hbp10/10213.jpg');
  const next = adaptCardNumber([original, listed]);
  const exact = next.cards.find(c => c.officialSourceId === alt.id);
  assert.equal(exact.printing, stable.printing, 'ownership key remains unchanged after first quotation');
  assert.equal(deckPrintingRank(exact), 'PARALLEL/HBP10');
  assert.equal(isPlainPrinting(deckPrintingRank(exact)), false);
  assert.equal(resolveExactPrice(exact.cardNumber, exact.printing, next.priceRecords).price, 50);
  assert.equal(exact.exactImageUrl, alt.officialImage);
  const chosen = resolveLowCostVariant(next.cards, next.priceRecords);
  assert.equal(chosen.printing, 'BASE', 'cheaper alternate must not become default over original');
  assert.equal(resolveExactPrice(chosen.cardNumber, chosen.printing, next.priceRecords).price, 120);
  assert.equal(resolveLowCostVariant(next.cards.slice().reverse(), next.priceRecords).printing, 'BASE');
});

console.log(`\nDIC-1013 deck price adapter: ${passed} tests passed`);
