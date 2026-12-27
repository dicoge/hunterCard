#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { officialPrintingImages, isOfficialCardImage } from '../src/utils/officialPrintingImages.ts';
import { buildSourcePrintings, printingFromLabel } from '../src/utils/printingIdentity.ts';
import { adaptCardNumber } from '../src/utils/deckCardData.ts';
import { toCanonicalCardRecord, dedupeListings, buildCanonicalCardIndex } from '../src/utils/canonicalCardRecord.ts';
import { buildPrintingDisplayRows } from '../src/utils/printingDisplay.ts';

const db = JSON.parse(readFileSync('data/database.json', 'utf8'));
const groups = Map.groupBy(Object.values(db.cards), row => row.cardNumber);
let total = 0, verified = 0, unresolved = 0;
for (const [number, rows] of groups) {
  for (const row of rows) assert.ok(isOfficialCardImage(row.officialImage), `${row.id} needs a real official card image`);
  const listings = rows.flatMap(row => row.prices ?? []);
  const raw = JSON.stringify(listings);
  const images = officialPrintingImages(rows);
  const adapted = adaptCardNumber(rows);
  const projected = toCanonicalCardRecord({...rows[0], prices: dedupeListings(listings)}, {}, undefined, rows);
  const displayed = buildPrintingDisplayRows(projected.prices, 'zh', projected.officialImageByPrinting);
  const byToken = new Map(displayed.map(x => [x.printing, x]));
  for (const p of buildSourcePrintings(listings)) {
    total++;
    const ui = byToken.get(p.printing);
    assert.equal(ui?.sellPrice, p.sellPrice, `${number}/${p.printing} quote preserved`);
    const exact = adapted.cards.find(x => x.printing === p.printing);
    if (p.imageAmbiguous || !p.imageUrl) {
      assert.equal(images[p.printing], undefined, `${number}/${p.printing}: missing/conflicting source art never guessed`);
      unresolved++;
      continue;
    }
    // Independent raw-data oracle: every published listing with this token and
    // image must have an exact same-name/image/price catalog row; one official
    // URL across those records, not merely a matching rarity.
    const candidates = rows.filter(r => r.yuyuImage === p.imageUrl && r.yuyuName && printingFromLabel(r.yuyuName) === p.printing && r.prices?.some(l => l.imageUrl === r.yuyuImage && l.name === r.yuyuName && l.sellPrice === r.sellPrice && l.sellPrice > 0));
    const expected = [...new Set(candidates.map(r => r.officialImage))];
    if (expected.length !== 1 || !p.sellPrice) {
      assert.ok(!images[p.printing] || expected.includes(images[p.printing]), `${number}/${p.printing}: no sibling art`);
      unresolved++;
      continue;
    }
    assert.equal(images[p.printing], expected[0], `${number}/${p.printing}: exact publisher image`);
    assert.equal(ui.imageUrl, expected[0], `${number}/${p.printing}: market/preview uses official image`);
    if (exact) assert.equal(exact.exactImageUrl, expected[0], `${number}/${p.printing}: deck/favorite exact card art`);
    verified++;
  }
  assert.equal(JSON.stringify(listings), raw, `${number}: raw market evidence unchanged`);
  for (const card of adapted.cards) {
    if (card.imageUrl) assert.ok(isOfficialCardImage(card.imageUrl), `${card.id}: no merchant/local display image`);
    if (card.exactImageUrl) assert.ok(isOfficialCardImage(card.exactImageUrl), `${card.id}: no merchant exact image`);
  }
  for (const row of displayed) if (row.imageUrl) assert.ok(isOfficialCardImage(row.imageUrl), `${number}/${row.printing}: official only`);
}
assert.ok(verified > 1000, 'catalog-wide priced coverage remains substantial');
const old = groups.get('hBP01-024');
const index = buildCanonicalCardIndex(old, {});
assert.equal(index.resolve('hBP01-024', 'PARALLEL/HR').card.imageUrl, 'https://hololive-official-cardgame.com/wp-content/images/cardlist/hBP07/hBP01-024_HR.png');
const official = old.find(x => x.rarity === 'HR' && x.yuyuImage);
const contradictory = {...official, officialImage: old.find(x => x.rarity === 'C' && x.yuyuImage).officialImage};
assert.equal(officialPrintingImages([official, contradictory])['PARALLEL/HR'], undefined, 'two different publisher images for the same quote fail closed');
assert.equal(officialPrintingImages([{...official, yuyuName: 'wrong name'}])['PARALLEL/HR'], undefined, 'unmatched merchant evidence never inherits art');
assert.equal(officialPrintingImages([{...official, officialImage: 'https://evil-hololive-official-cardgame.com/wp-content/images/cardlist/hBP07/a.png'}])['PARALLEL/HR'], undefined, 'lookalike publisher rejected');
const conflictRows = groups.get('hBP02-017');
const conflictCard = toCanonicalCardRecord({...conflictRows[0], prices: dedupeListings(conflictRows.flatMap(row => row.prices ?? []))}, {}, undefined, conflictRows);
assert.equal(conflictCard.officialImageByPrinting.PARALLEL, undefined, 'ambiguous price/print token stays without linked image');
for (const row of conflictRows.filter(row => row.yuyuName && printingFromLabel(row.yuyuName) === 'PARALLEL' && row.yuyuImage)) {
  assert.ok(conflictCard.catalogPrintingsWithoutQuote.some(x => x.imageUrl === row.officialImage), `${row.id}: conflicting market linkage does not hide the separately proven official art`);
}
const newer = groups.get('hBP10-066');
const sr = newer.find(row => row.rarity === 'SR' && row.sourceProduct === 'hBP10');
const base = newer.find(row => row.rarity === 'R' && row.sourceProduct === 'hBP10');
const srArt = 'https://hololive-official-cardgame.com/wp-content/images/cardlist/hBP10/hBP10-066_SR.png';
assert.equal(sr.officialImage, srArt);
assert.notEqual(base.officialImage, srArt);
const project = rows => toCanonicalCardRecord({...rows[0], prices: dedupeListings(rows.flatMap(row => row.prices ?? []))}, {}, undefined, rows);
const newerCard = project(newer);
// Quote availability is market data. When this printing is newly priced,
// verify its own quote and exact publisher art; never require it to stay unpriced.
const ownQuote = sr.prices?.find(p => p.sellPrice > 0 && p.name === sr.yuyuName && p.imageUrl === sr.yuyuImage);
if (ownQuote) {
  assert.equal(sr.sellPrice, ownQuote.sellPrice);
  assert.equal(ownQuote.rarity, 'SR');
  assert.ok(ownQuote.imageUrl.endsWith('/hbp10/10140.jpg'), 'SR retains exact store listing identity');
  assert.ok(sr._rawPricesArchive.some(p => p.imageUrl === ownQuote.imageUrl && p.name === ownQuote.name && p.sellPrice === ownQuote.sellPrice), 'SR quote has own raw sell evidence');
  const token = printingFromLabel(ownQuote.name);
  const displayed = buildPrintingDisplayRows(newerCard.prices, 'zh', newerCard.officialImageByPrinting);
  const actual = displayed.find(row => row.printing === token);
  assert.equal(actual?.imageUrl, srArt);
  assert.equal(actual?.sellPrice, ownQuote.sellPrice);
  assert.ok(!newerCard.catalogPrintingsWithoutQuote.some(row => row.imageUrl === srArt), 'quoted SR is not duplicated in unquoted list');
} else {
  assert.ok(newerCard.catalogPrintingsWithoutQuote.some(row => row.imageUrl === srArt), 'unquoted alternate retains exact official image');
}
// Deterministic no-quote regression, regardless of today's market status.
// Keep publisher identity and the other printing's current quotes; remove this
// one's evidence only, proving the alternate remains visible without borrowing.
const unquoted = project(newer.map(row => row.id === sr.id
  ? {...row, sellPrice: null, prices: [], yuyuName: '', yuyuImage: '', _rawPricesArchive: []}
  : row));
assert.ok(unquoted.catalogPrintingsWithoutQuote.some(row => row.imageUrl === srArt), 'unquoted SR retains exact official image');
assert.ok(!Object.values(unquoted.officialImageByPrinting).includes(srArt), 'unquoted SR never inherits sibling quote');
console.log(`Official image catalog guard: ${Object.keys(db.cards).length} catalog rows, ${verified}/${total} quoted tokens uniquely verified, ${unresolved} unresolved/conflicting tokens; no merchant display images.`);
