#!/usr/bin/env node
// 2026-10-19 user report — hBP03-029 さくらみこ: the version list showed four Japanese
// shop names ("[SR] さくらみこ(パラレル)", "[SR] さくらみこ(パラレル/hEB01)", two R) with no
// picture, so a zh player could not tell the four real printings apart, and the set line
// was Japanese only.
//
// Pinned on the SHIPPED catalog rows (public/data/database.json), merged exactly the way
// search hands a card number to CardDetail (dedupeListings → toCanonicalCardRecord):
//   • the four original printings remain distinct and newly indexed official art is added;
//   • each row has a zh label, the shop's original name and ITS OWN listing image;
//   • the two unpriced ent07 alias rows add no phantom version;
//   • repeated listings of one printing collapse to one row; disagreeing prices stay
//     visible as a conflict instead of picking one;
//   • the zh hero set line LEADS with a Chinese description of the set code
//     (補充包 第 3 彈（hBP03）); the Japanese title is shown only as 原名, not as a translation.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

process.env.EXPO_PUBLIC_STORE_MVP ??= '0';

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://holohunter.dicoge.com/',
  pretendToBeVisual: true,
});
globalThis.window = dom.window;
globalThis.document = dom.window.document;
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (key in globalThis) continue;
  try { globalThis[key] = dom.window[key]; } catch {}
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = TestResizeObserver;
dom.window.ResizeObserver = TestResizeObserver;

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const CardDetailScreen = (await import('../src/screens/CardDetailScreen.tsx')).default;
const { buildPrintingDisplayRows, printingDisplayLabel, seriesLabel } = await import('../src/utils/printingDisplay.ts');
const { dedupeListings, toCanonicalCardRecord } = await import('../src/utils/canonicalCardRecord.ts');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    process.exitCode = 1;
    console.error(`  ✗ ${name} — ${err.message}`);
  }
}

const db = JSON.parse(readFileSync(new URL('../public/data/database.json', import.meta.url), 'utf8'));
const allRows = Array.isArray(db.cards) ? db.cards : Object.values(db.cards);
const rows = allRows.filter((r) => r.cardNumber === 'hBP03-029');
const listings = dedupeListings(rows.flatMap((r) => r.prices ?? []));
const originalIds = [
  'hBP03-029_hBP03_R_hBP03-029_R', 'hBP03-029_hBP03_SR_hBP03-029_SR',
  'hBP03-029_hEB01_R_hBP03-029_R_02', 'hBP03-029_hEB01_SR_hBP03-029_SR_02',
];
const aliasIds = ['hBP03-029_ent07', 'hBP03-029_ent07_R_hBP03-029_R'];
const publisherRows = JSON.parse(readFileSync(new URL('../data/official/all-cards.json', import.meta.url), 'utf8'))
  .filter((row) => row.cardNumber === 'hBP03-029');
const expectedRows = () => publisherRows.map((official) => {
  const exact = rows.filter((r) => r.sourceProduct === official.sourceProduct && r.rarity === official.rarity && r.officialImage === official.imageUrl);
  assert.equal(exact.length, 1, `official printing ${official.id} has one exact catalog row`);
  return exact[0];
});
const originalListings = dedupeListings(rows.filter((r) => originalIds.includes(r.id)).flatMap((r) => r.prices ?? []));

await test('catalog: hBP03-029 retains original four and all new official printings — only known ent07 aliases', async () => {
  const expected = expectedRows();
  const ids = expected.map((r) => r.id);
  for (const id of originalIds) assert.ok(ids.includes(id), `original printing remains: ${id}`);
  assert.equal(new Set(ids).size, publisherRows.length);
  assert.deepEqual(rows.map((r) => r.id).sort(), [...ids, ...aliasIds].sort());
  for (const id of aliasIds) assert.equal((rows.find((r) => r.id === id).prices ?? []).length, 0);
  assert.equal(originalListings.length, 4);
});

await test('four printings stay four zh rows, each with its own listing image (SR/R never merged)', async () => {
  const out = buildPrintingDisplayRows(originalListings, 'zh');
  const byLabel = Object.fromEntries(out.map((r) => [r.sourceLabel, r]));
  assert.equal(out.length, 4);
  // Per printing (keyed by the shop listing name), each row shows ITS OWN raw listing's price.
  // 2026-11-10 (PR #287 CI 42828493043): the shipped catalog moves prices (SR ¥1,280 → ¥980),
  // so the expected price is read from that printing's raw row by exact id — not from the
  // function under test, and not a sorted bag (a swap between printings would fail here).
  const PRINTINGS = {
    'さくらみこ': ['hBP03-029_hBP03_R_hBP03-029_R', 'R', '一般版'],
    'さくらみこ(パラレル)': ['hBP03-029_hBP03_SR_hBP03-029_SR', 'SR', '平行版'],
    'さくらみこ(hEB01)': ['hBP03-029_hEB01_R_hBP03-029_R_02', 'R', '一般版・hEB01 收錄'],
    'さくらみこ(パラレル/hEB01)': ['hBP03-029_hEB01_SR_hBP03-029_SR_02', 'SR', '平行版・hEB01 收錄'],
  };
  const ownListingPrice = (id, name) => {
    const row = rows.find((r) => r.id === id);
    assert.ok(row, `oracle: raw row ${id}`);
    const own = (row.prices ?? []).filter((p) => p.name === name);
    assert.equal(own.length, 1, `oracle: ${id} has exactly one listing ${name}`);
    assert.ok(own[0].sellPrice > 0 && own[0].sellPrice === row.sellPrice, `oracle: ${id} listing price is its own positive sell quote`);
    return own[0].sellPrice;
  };
  assert.deepEqual(
    Object.fromEntries(out.map((r) => [r.sourceLabel, [r.rarity, r.label, r.sellPrice]])),
    Object.fromEntries(Object.entries(PRINTINGS).map(([name, [id, rarity, label]]) => [name, [rarity, label, ownListingPrice(id, name)]])),
  );
  assert.match(byLabel['さくらみこ'].imageUrl, /hbp03\/10062\.jpg$/);
  assert.match(byLabel['さくらみこ(パラレル)'].imageUrl, /hbp03\/10063\.jpg$/);
  assert.match(byLabel['さくらみこ(hEB01)'].imageUrl, /heb01\/10135\.jpg$/);
  assert.match(byLabel['さくらみこ(パラレル/hEB01)'].imageUrl, /heb01\/10136\.jpg$/);
  assert.equal(new Set(out.map((r) => r.imageUrl)).size, 4, 'no printing borrows a sibling picture');
});

await test('ja keeps the source descriptors', async () => {
  assert.equal(printingDisplayLabel('さくらみこ(パラレル/hEB01)', 'ja'), 'パラレル/hEB01');
  assert.equal(printingDisplayLabel('さくらみこ', 'ja'), '通常');
  assert.equal(printingDisplayLabel('ラプラス・ダークネス(パラレル/サイン)', 'zh'), '平行版・簽名版');
  assert.equal(printingDisplayLabel('宝鐘マリン(パラレル)(エラッタ後)', 'zh'), '平行版');
});

await test('repeated listings of ONE printing collapse; disagreeing prices are a visible conflict', async () => {
  const same = buildPrintingDisplayRows([
    { name: 'X(パラレル)', sellPrice: 500, rarity: 'SR', imageUrl: 'a.jpg' },
    { name: 'X(パラレル)', sellPrice: 500, rarity: 'SR', imageUrl: 'a.jpg' },
  ]);
  assert.equal(same.length, 1);
  assert.equal(same[0].sellPrice, 500);
  const conflict = buildPrintingDisplayRows([
    { name: 'X(パラレル)', sellPrice: 500, imageUrl: 'a.jpg' },
    { name: 'X(パラレル)', sellPrice: 3480, imageUrl: 'b.jpg' },
  ]);
  assert.equal(conflict.length, 1);
  assert.equal(conflict[0].ambiguous, true);
  assert.equal(conflict[0].sellPrice, null, 'no price is picked');
  assert.equal(conflict[0].imageUrl, null, 'disagreeing art shows no picture');
});

await test('zh series label: Chinese description of the code leads, Japanese title only as 原名', async () => {
  assert.deepEqual(seriesLabel('hBP03', 'ブースターパック「エリートスパーク」', 'zh'), { primary: '補充包 第 3 彈（hBP03）', original: 'ブースターパック「エリートスパーク」' });
  assert.deepEqual(seriesLabel('hBP03', 'エリートスパーク', 'zh'), { primary: '補充包 第 3 彈（hBP03）', original: 'エリートスパーク' });
  assert.deepEqual(seriesLabel('hEB01', 'エクストラブースター サマー・ホログラム', 'zh'), { primary: '額外補充包 第 1 彈（hEB01）', original: 'エクストラブースター サマー・ホログラム' });
  assert.deepEqual(seriesLabel('hSD16', 'ライブスタートデッキ さくらみこ', 'zh'), { primary: 'Live 起始牌組（hSD16）', original: 'ライブスタートデッキ さくらみこ' });
  assert.deepEqual(seriesLabel('hPR', 'PRカード', 'zh'), { primary: 'PR 宣傳卡（hPR）', original: 'PRカード' });
  assert.deepEqual(seriesLabel('hY', 'Yokohama Promo', 'zh'), { primary: 'hY 系列', original: 'Yokohama Promo' }, 'unknown family: no invented translation');
  assert.deepEqual(seriesLabel('hBP03', 'ブースターパック「エリートスパーク」', 'ja'), { primary: 'ブースターパック「エリートスパーク」', original: null });
  for (const l of [seriesLabel('hBP03', 'エリートスパーク'), seriesLabel('hEB01', 'エクストラブースター サマー・ホログラム')]) {
    assert.doesNotMatch(l.primary, /[\u3040-\u30ff]/, 'zh primary has no kana');
  }
});

await test('CardDetail renders the four printings with zh labels, source names and pictures', async () => {
  const rep = rows.find((r) => r.id === 'hBP03-029_hBP03_R_hBP03-029_R');
  // nameMap = the shipped series-names.json, as search passes it (Japanese titles).
  const nameMap = JSON.parse(readFileSync(new URL('../data/series-names.json', import.meta.url), 'utf8'));
  const card = toCanonicalCardRecord({ ...rep, prices: originalListings }, nameMap);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(CardDetailScreen, {
    route: { params: { card } },
    navigation: { navigate() {}, goBack() {} },
  })));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  try {
    const variantRows = [...container.querySelectorAll('[data-testid^="card-detail-variant-"]')]
      .filter((el) => /^card-detail-variant-(?!image-|noimage-|hint)/.test(el.getAttribute('data-testid')));
    assert.equal(variantRows.length, 4, 'four version rows');
    const text = variantRows.map((el) => el.textContent).join('|');
    for (const label of ['[R] 一般版', '[SR] 平行版', '[R] 一般版・hEB01 收錄', '[SR] 平行版・hEB01 收錄']) {
      assert.ok(text.includes(label), `zh label ${label}`);
    }
    assert.ok(text.includes('さくらみこ(パラレル/hEB01)'), 'original shop name kept beside the zh label');
    const imgs = container.querySelectorAll('[data-testid^="card-detail-variant-image-"]');
    assert.equal(imgs.length, 4, 'every printing shows its own picture');
    const hero = container.querySelector('[data-testid="card-detail-hero"]');
    const set = container.querySelector('[data-testid="card-detail-set"]');
    assert.equal(set.textContent, '補充包 第 3 彈（hBP03）', 'zh primary set line');
    assert.equal(container.querySelector('[data-testid="card-detail-set-original"]').textContent, '原名：エリートスパーク', 'source title kept, labelled as original');
    assert.match(hero.textContent, /櫻巫女/, 'card name is the zh name');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

await test('actual grouped hBP03-029 search exposes newly indexed official artwork without sibling prices', async () => {
  const { searchCards } = await import('../src/screens/SearchResultsScreen.tsx');
  const { useSettingsStore } = await import('../src/store/settingsStore.ts');
  const expected = expectedRows();
  const hits = searchCards({ cards: Object.fromEntries(rows.map((r) => [r.id, r])), totalCards: rows.length, lastUpdated: '' }, 'hBP03-029', {});
  assert.equal(hits.length, 1, 'one search tile per number');
  useSettingsStore.getState().setCurrency('JPY');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(React.createElement(CardDetailScreen, {
      route: { params: { card: hits[0] } }, navigation: { navigate() {}, goBack() {} },
    })));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const unquoted = expected.filter((r) => !(r.sellPrice > 0) && (r.prices ?? []).length === 0);
    for (const row of unquoted) {
      const detail = container.querySelector(`[data-testid="card-detail-unquoted-${row.id}"]`);
      assert.match(detail?.textContent ?? '', /暫無此版本報價/, `${row.id}: distinct unquoted art is visible`);
      assert.equal(detail.querySelector('img').getAttribute('src'), row.officialImage, `${row.id}: its own image`);
    }
    for (const id of aliasIds) assert.equal(container.querySelector(`[data-testid="card-detail-unquoted-${id}"]`), null, 'alias does not duplicate an official printing');
    // Every source-backed listing picture survives the real grouped detail path.
    for (const row of expected.filter((r) => r.sellPrice > 0 && (r.prices ?? []).length)) {
      const marketRows = [...container.querySelectorAll('[data-testid^="card-detail-variant-"]')]
        .filter((el) => /^card-detail-variant-(?!image-|noimage-|hint)/.test(el.getAttribute('data-testid')));
      const listingImages = row.prices.map((p) => p.imageUrl).filter(Boolean);
      const own = marketRows.find((el) => listingImages.includes(el.querySelector('img')?.getAttribute('src')));
      assert.ok(own, `${row.id}: an own listing picture is rendered`);
      const amount = row.sellPrice.toLocaleString('en-US').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(own.textContent, new RegExp(`¥${amount}(?![0-9])`), `${row.id}: shows its own quote`);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    useSettingsStore.getState().setCurrency('TWD');
  }
});

await test('grouped hBP10 search shows original and alternate quotes independently, even when one or both are missing', async () => {
  const { searchCards } = await import('../src/screens/SearchResultsScreen.tsx');
  const { useSettingsStore } = await import('../src/store/settingsStore.ts');
  useSettingsStore.getState().setCurrency('JPY');
  const catalogBase = allRows.find((row) => row.cardNumber === 'hBP10-066' && row.rarity === 'R');
  assert.ok(catalogBase, 'bundled hBP10 base card');
  const base = { ...catalogBase, prices: [], sellPrice: null, yuyuName: '', yuyuImage: '' };
  const alternate = {
    ...base,
    id: base.id.replace('_R_', '_SR_').replace(/_R$/, '_SR'),
    rarity: 'SR',
    officialImage: base.officialImage.replace(/_R\.png$/, '_SR.png'),
  };
  // Same rarity (and even identical art) cannot stand in for another product.
  const reprint = { ...base, id: 'same-art-reprint', sourceProduct: 'hPR' };
  const sameArt = toCanonicalCardRecord(base, {}, undefined, [base, reprint]).catalogPrintingsWithoutQuote;
  assert.deepEqual(sameArt.map((row) => [row.id, row.product]), [[base.id, 'hBP10'], [reprint.id, 'hPR']]);
  const alias = { ...alternate, id: 'alias', sourceProduct: 'ent07' };
  const withQuote = (row, price, suffix) => {
    if (!price) return row;
    const listing = {
      name: row.name + suffix,
      rarity: row.rarity,
      sellPrice: price,
      imageUrl: `https://card.yuyu-tei.jp/hocg/100_140/hbp10/test-${row.rarity}.jpg`,
    };
    return { ...row, sellPrice: price, yuyuName: listing.name, yuyuImage: listing.imageUrl, prices: [listing] };
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    // Prices are fixtures, not production quotes. The base stays first so the
    // alternate-only case reproduces an unpriced card-number representative.
    for (const [basePrice, alternatePrice] of [[80, 380], [80, null], [null, 380], [null, null]]) {
      const hits = searchCards({
        cards: { [base.id]: withQuote(base, basePrice, ''), [alternate.id]: withQuote(alternate, alternatePrice, '(パラレル)'), alias },
        totalCards: 3, lastUpdated: '',
      }, base.cardNumber, {});
      assert.equal(hits.length, 1, 'search still groups by card number');
      await act(async () => root.render(React.createElement(CardDetailScreen, {
        route: { params: { card: hits[0] } }, navigation: { navigate() {}, goBack() {} },
      })));
      for (const [row, price, token] of [[base, basePrice, 'BASE'], [alternate, alternatePrice, 'PARALLEL']]) {
        const quoted = container.querySelector(`[data-testid="card-detail-variant-${token}"]`);
        const unquoted = container.querySelector(`[data-testid="card-detail-unquoted-${row.id}"]`);
        if (price) {
          assert.match(quoted?.textContent ?? '', new RegExp(`¥${price}(?![0-9])`));
          assert.equal(unquoted, null, 'no duplicate market row for the same exact quote');
          assert.match(quoted.querySelector('img').getAttribute('src'), new RegExp(`test-${row.rarity}\.jpg$`));
        } else {
          assert.equal(quoted, null, 'never show a sibling quote');
          assert.match(unquoted?.textContent ?? '', /暫無此版本報價/);
          assert.equal(unquoted.querySelector('img').getAttribute('src'), row.officialImage);
        }
      }
      assert.equal(container.querySelector('[data-testid="card-detail-unquoted-alias"]'), null, 'same-art alias does not duplicate a row');
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    useSettingsStore.getState().setCurrency('TWD');
  }
});

// CI 2026-10-19 (test:favorites-canonical-payload): a reduced route payload reached
// CardDetail with a non-string where a listing name belongs, and descriptors() threw
// "normalize is not a function". A non-string states no printing → unknown (null), never a
// guessed 一般版/平行版 and never "[object Object]"; string inputs keep their labels.
await test('label helpers: null / undefined / object / array / number are UNKNOWN, not guessed or stringified', async () => {
  for (const bad of [null, undefined, { name: 'さくらみこ(パラレル)' }, ['hBP03'], 42, true]) {
    assert.equal(printingDisplayLabel(bad, 'zh'), null, `zh ${JSON.stringify(bad)}`);
    assert.equal(printingDisplayLabel(bad, 'ja'), null, `ja ${JSON.stringify(bad)}`);
    const s = seriesLabel(bad, bad, 'zh');
    assert.ok(!/object Object/.test(`${s.primary}${s.original}`), 'no stringified object');
    assert.equal(s.original, null, 'no invented original title');
  }
  assert.deepEqual(seriesLabel('hBP03', { title: 'x' }, 'zh'), { primary: '補充包 第 3 彈（hBP03）', original: null }, 'valid code still described');
  assert.equal(printingDisplayLabel('さくらみこ(パラレル)', 'zh'), '平行版', 'strings unchanged');
  assert.equal(printingDisplayLabel('さくらみこ', 'zh'), '一般版', 'strings unchanged');
});

await test('CardDetail renders the reduced favorites-shaped payload (no listings) without crashing', async () => {
  const rep = rows.find((r) => r.id === 'hBP03-029_hBP03_SR_hBP03-029_SR');
  const full = toCanonicalCardRecord({ ...rep, prices: listings }, {});
  const reduced = {
    id: full.id, cardNumber: full.cardNumber, name: full.name, nameZh: full.nameZh,
    printing: 'PARALLEL', printingLabel: 'さくらみこ(パラレル)', series: full.series, type: full.type, imageUrl: full.imageUrl,
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(CardDetailScreen, {
    route: { params: { card: reduced } },
    navigation: { navigate() {}, goBack() {} },
  })));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  try {
    assert.ok(container.textContent.includes(full.nameZh || full.name), 'the page rendered');
    assert.ok(!container.textContent.includes('[object Object]'), 'no stringified object');
    // no price invented without listings: neither this printing's own CURRENT raw price (read
    // from its raw row) nor the 2026-10-19 reported value (was a pinned '1,280' only)
    const own = rep.sellPrice.toLocaleString('en-US');
    for (const shown of [`¥${own}`, `￥${own}`, `JPY ${own}`, '1,280']) {
      assert.ok(!container.textContent.includes(shown), `no price invented without listings (${shown})`);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

if ((process.exitCode ?? 0) === 0) console.log(`\n✅ printing-display (hBP03-029 versions): ${passed} checks passed`);
else console.error('\n❌ printing-display failed');
