#!/usr/bin/env node
// Real current catalog → multilingual filter → exact printing → detail skill/art UI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

process.env.EXPO_PUBLIC_STORE_MVP = '1';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://holohunter.dicoge.com/', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (key in globalThis) continue;
  try { globalThis[key] = dom.window[key]; } catch {}
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = dom.window.ResizeObserver = TestResizeObserver;
Object.defineProperty(dom.window, 'innerWidth', { value: 390 });
Object.defineProperty(dom.window, 'innerHeight', { value: 844 });
Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 390; } });
Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return 844; } });

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const SearchScreen = (await import('../src/screens/SearchScreen.tsx')).default;
const { default: SearchResultsScreen, searchCards, __seedSearchResultsCacheForTest: seedCache } = await import('../src/screens/SearchResultsScreen.tsx');
const CardDetailScreen = (await import('../src/screens/CardDetailScreen.tsx')).default;
const { useSettingsStore } = await import('../src/store/settingsStore.ts');
const { catalogFacetOptions, matchedCatalogRows } = await import('../src/utils/catalogBrowse.ts');
const database = JSON.parse(fs.readFileSync(new URL('../public/data/database.json', import.meta.url), 'utf8'));
const nameMap = JSON.parse(fs.readFileSync(new URL('../data/series-names.json', import.meta.url), 'utf8'));
const rows = Object.values(database.cards);
const unique = (result) => new Set(result.map((row) => row.cardNumber));
const includesNumber = (query, cardNumber) => assert.ok(unique(matchedCatalogRows(database, query)).has(cardNumber), query);
let count = 0;
function check(name, fn) { fn(); count++; console.log('  ✓ ' + name); }
const click = async (el) => {
  assert.ok(el, 'visible control exists');
  await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); await Promise.resolve(); });
};
const by = (id, root = document) => root.querySelector(`[data-testid="${id}"]`);
async function mount(Component, props) {
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(Component, props)));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { container, async rerender(nextProps) { await act(async () => root.render(React.createElement(Component, nextProps))); await act(async () => { await new Promise(r => setTimeout(r, 0)); }); }, async cleanup() { await act(async () => root.unmount()); container.remove(); } };
}

check('Traditional Chinese, Japanese and existing English member aliases all find the same actual card', () => {
  for (const query of ['鷹嶺琉衣', '鷹嶺琉依', '鷹嶺ルイ', 'Takane Lui']) includesNumber(query, 'hBP10-066');
  assert.equal(searchCards(database, 'Takane Lui', nameMap)[0].name, '鷹嶺ルイ', 'direct named card before rule references');
  for (const query of ['櫻巫女', 'さくらみこ', 'Sakura Miko']) includesNumber(query, 'hBP03-029');
});
check('Spotlight twelve official promo illustrations are findable by art series and card character', () => {
  const set = matchedCatalogRows(database, 'Spotlight', { categories: new Set(['yell']), rarities: new Set(['P']) });
  assert.equal(set.length,12);
  for(const query of ['拉普拉斯','ラプラス・ダークネス','La+ Darknesss']) {
    const match=matchedCatalogRows(database,query,{categories:new Set(['yell']),colors:new Set(['purple'])});
    assert.ok(match.some(r=>r.cardNumber==='hY05-015'));
  }
  const card=searchCards(database,'hY05-015',nameMap,{colors:new Set(['purple'])})[0];
  assert.equal(card.id,'hY05-015_hPR_P_hY05-015_P');
  assert.equal(card.nameZh,'紫色應援（拉普拉斯·達克尼斯）');
  assert.ok(card.imageUrl.endsWith('/hPR/hY05-015_P.png'));
  assert.ok(card.artwork?.series.includes('Spotlight'));
  assert.equal(searchCards(database,'hY05-015',nameMap,{colors:new Set(['colorless'])}).length,0);
});
check('new official hSS01 product is searchable as three exact unpriced Christmas printings', () => {
  const hits=searchCards(database,'hSS01',nameMap);
  assert.equal(hits.length,3);
  for(const c of hits){assert.ok(c.imageUrl.includes('/hSS01/'));assert.equal(c.sourceRarity,'SR');assert.equal(database.cards[c.id].sellPrice,null);}
});
check('exact card number does not match a different row merely referencing the number', () => {
  for (const q of ['ｈＢＰ１０－０６６', 'hBP10066']) assert.deepEqual([...unique(matchedCatalogRows(database, q))], ['hBP10-066']);
});
check('both source-backed Chinese and Japanese skill text are searchable', () => {
  includesNumber('正好 20 張', 'hBP10-071');
  includesNumber('センターポジション限定', 'hBP10-066');
});
check('browse all equals unique numbers, not raw printing count', () => {
  assert.equal(searchCards(database, '', nameMap).length, unique(rows).size);
});
check('facets come from real catalog rows, and same-printing combination cannot produce a false match', () => {
  const options = catalogFacetOptions(database, 'hBP03-029');
  assert.ok(options.series.includes('hPR'));
  assert.ok(options.rarities.includes('P'));
  assert.equal(searchCards(database, 'hBP03-029', nameMap, { series: new Set(['hPR']), rarities: new Set(['R']) }).length, 0);
  const promo = searchCards(database, 'hBP03-029', nameMap, { series: new Set(['hPR']), rarities: new Set(['P']) });
  assert.equal(promo.length, 1);
  const official = database.cards[promo[0].id];
  assert.equal(official.sourceProduct, 'hPR');
  assert.equal(official.rarity, 'P');
  assert.equal(promo[0].imageUrl, official.officialImage);
  assert.equal(promo[0].sellPrice, official.sellPrice ?? null);
  if (!official.sellPrice && !(official.prices ?? []).length)
    assert.ok(promo[0].catalogPrintingsWithoutQuote.some((row) => row.id === official.id));
  const fans = matchedCatalogRows(database, 'Takodachi', { supportTypes: new Set(['fan']) });
  assert.ok(fans.some((row) => row.cardNumber === 'hBP08-110'));
  const arts = matchedCatalogRows(database, 'hBP10-066', { stages: new Set(['2nd']), effectTypes: new Set(['arts']) });
  assert.ok(arts.length >= 2);
  assert.equal(matchedCatalogRows(database, 'hBP10-066', { stages: new Set(['debut']) }).length, 0);
});

const nav = [];
const navigation = { navigate: (...args) => nav.push(args), goBack() {} };
const landing = await mount(SearchScreen, { navigation });
try {
  await click(by('search-browse-all'));
  assert.deepEqual(nav.at(-1), ['SearchResults', { query: '' }]);
  count++; console.log('  ✓ search landing has a working browse-all route');
} finally { await landing.cleanup(); }

seedCache(database, nameMap);
const browse = await mount(SearchResultsScreen, { navigation, route: { params: { query: '' } } });
try {
  await click(by('search-results-filter-button'));
  await click(by('search-results-filter-series-hBP10'));
  await click(by('search-results-filter-rarities-SR'));
  await browse.rerender({ navigation, route: { params: { query: '鷹嶺ルイ' } } });
  assert.ok(by('search-results-chip-series-hBP10'));
  assert.ok(by('search-results-chip-rarities-SR'));
  const tiles=browse.container.querySelectorAll('[data-testid="search-card-tile"]');
  assert.equal(tiles.length,1);
  await click(tiles[0]);
  assert.equal(nav.at(-1)[1].card.cardNumber,'hBP10-066');
  assert.equal(nav.at(-1)[1].card.rarity,'SR');
  count++; console.log('  ✓ choose facets first, then edit Japanese query: both filters retained on the actual result route');
} finally { await browse.cleanup(); }

const results = await mount(SearchResultsScreen, { navigation, route: { params: { query: 'hBP03-029' } } });
let promoCard;
try {
  await click(by('search-results-filter-button'));
  await click(by('search-results-filter-series-hPR'));
  await click(by('search-results-filter-rarities-P'));
  assert.equal(by('search-results-chip-rarities-P').textContent, 'P');
  const cards = results.container.querySelectorAll('[data-testid="search-card-tile"]');
  assert.equal(cards.length, 1);
  await click(cards[0]);
  promoCard = nav.at(-1)[1].card;
  assert.match(promoCard.id, /_hPR_P_/);
  assert.equal(promoCard.rarity, 'P');
  assert.equal(promoCard.sellPrice, database.cards[promoCard.id].sellPrice ?? null);
  await click(by('search-results-filter-rarities-P'));
  await click(by('search-results-filter-rarities-R'));
  assert.equal(results.container.querySelectorAll('[data-testid="search-card-tile"]').length, 0);
  assert.ok(by('search-results-no-matches'));
  await click(by('search-results-filter-reset'));
  assert.equal(results.container.querySelectorAll('[data-testid="search-card-tile"]').length, 1);
  count++; console.log('  ✓ mobile route filters by the same real printing, gives no-match and reset, opens correct alternate art');
} finally { await results.cleanup(); seedCache(null, null); }

useSettingsStore.getState().setCurrency('JPY');
// If a merchant later publishes a legitimate quote for this PR art, the
// actual search test above still verifies its own market fields. For the
// no-quote UX regression exercise the same official row with market fields
// removed ONLY in an in-memory test fixture (never mutate published data).
const unquote = (row) => ({ ...row, sellPrice: null, prices: [], yuyuName: '', yuyuImage: '', timestamp: '' });
const subCatalog = (subset) => ({ cards: Object.fromEntries(subset.map((row) => [row.id, row])), totalCards: subset.length, lastUpdated: database.lastUpdated });
const todayPromo = database.cards[promoCard.id];
const promoPreviewCard = !todayPromo.sellPrice && !(todayPromo.prices ?? []).length ? promoCard
  : searchCards(subCatalog(rows.filter((row) => row.cardNumber === 'hBP03-029').map((row) => row.id === todayPromo.id ? unquote(row) : row)),
      'hBP03-029', nameMap, { series: new Set(['hPR']), rarities: new Set(['P']) })[0];
const detail = await mount(CardDetailScreen, { route: { params: { card: promoPreviewCard } }, navigation });
try {
  const unquoted = by(`card-detail-unquoted-${promoPreviewCard.id}`);
  assert.match(unquoted.textContent, /暫無此版本報價/);
  await click(unquoted);
  assert.ok(by('card-detail-art-preview'));
  assert.equal(by('card-detail-preview-image').getAttribute('src') ?? by('card-detail-preview-image').querySelector('img')?.getAttribute('src'), promoPreviewCard.imageUrl);
  assert.match(by('card-detail-preview-price').textContent, /暫無此版本報價/);
  await click(by('card-detail-preview-close'));
  assert.equal(by('card-detail-art-preview'), null);
  const quoted = by('card-detail-variant-BASE');
  assert.ok(quoted);
  const quotedArt = quoted.querySelector('img')?.getAttribute('src');
  const amount = quoted.textContent.match(/¥[\d,]+/)?.[0];
  assert.ok(amount && quotedArt);
  await click(quoted);
  assert.match(by('card-detail-preview-price').textContent, new RegExp(amount));
  assert.equal(by('card-detail-preview-image').getAttribute('src') ?? by('card-detail-preview-image').querySelector('img')?.getAttribute('src'), quotedArt);
  await click(by('card-detail-preview-close'));
  count++; console.log('  ✓ clicking unquoted/quoted rows previews only that printing’s own image and price, not a sibling');
} finally { await detail.cleanup(); }

// Exact same-number/same-rarity promo expansion: one earlier P has its own
// verified listing, the new Hololive Dreams P art must stay separately unquoted.
const irohaRows = rows.filter((r) => r.cardNumber === 'hSD06-005' && r.sourceProduct === 'hPR' && r.rarity === 'P');
assert.equal(irohaRows.length >= 2, true);
const irohaNew = irohaRows.find((r) => r.officialImage.endsWith('_P_02.png'));
const irohaOld = irohaRows.find((r) => r.officialImage.endsWith('_P.png'));
assert.ok(irohaNew && irohaOld);
const allIroha = rows.filter((r) => r.cardNumber === 'hSD06-005');
const realIroha = searchCards(database, 'hSD06-005', nameMap)[0];
if (!irohaNew.sellPrice && !(irohaNew.prices ?? []).length) {
  assert.ok(realIroha.catalogPrintingsWithoutQuote.some((row) => row.id === irohaNew.id && row.imageUrl === irohaNew.officialImage));
}
// Known two-art regression with the new art deliberately unquoted. Keep the
// old exact listing if available; otherwise inject an unmistakably synthetic
// price/listing in memory, so a future valid market update can't break CI.
const oldForTest = irohaOld.sellPrice > 0 && irohaOld.yuyuImage && irohaOld.prices?.length ? irohaOld : {
  ...irohaOld, sellPrice: 420, yuyuName: 'Fixture old PR', yuyuImage: 'https://fixture.invalid/iroha-old.jpg',
  prices: [{ name: 'Fixture old PR', rarity: 'P', imageUrl: 'https://fixture.invalid/iroha-old.jpg', sellPrice: 420 }],
};
const iroha = searchCards(subCatalog(allIroha.map((row) => row.id === irohaNew.id ? unquote(row) : row.id === irohaOld.id ? oldForTest : row)), 'hSD06-005', nameMap)[0];
const irohaDetail = await mount(CardDetailScreen, { route: { params: { card: iroha } }, navigation });
try {
  const exactNew = by(`card-detail-unquoted-${irohaNew.id}`);
  assert.ok(exactNew);
  await click(exactNew);
  assert.match(by('card-detail-preview-price').textContent, /暫無此版本報價/);
  assert.equal(by('card-detail-preview-image').getAttribute('src') ?? by('card-detail-preview-image').querySelector('img')?.getAttribute('src'), irohaNew.officialImage);
  await click(by('card-detail-preview-close'));
  const exactOld = [...irohaDetail.container.querySelectorAll('[data-testid^="card-detail-variant-"]')]
    .find((el) => /^card-detail-variant-(?!image-|noimage-|hint)/.test(el.getAttribute('data-testid')) && el.querySelector('img')?.getAttribute('src') === oldForTest.officialImage);
  assert.ok(exactOld, 'original P listing rendered independently');
  await click(exactOld);
  assert.match(by('card-detail-preview-price').textContent, new RegExp(`¥${oldForTest.sellPrice.toLocaleString('en-US')}`));
  assert.equal(by('card-detail-preview-image').getAttribute('src') ?? by('card-detail-preview-image').querySelector('img')?.getAttribute('src'), oldForTest.officialImage);
  await click(by('card-detail-preview-close'));
  count++; console.log('  ✓ same card-number + same P rarity old/new Iroha art stays independently priced/unquoted');
} finally { await irohaDetail.cleanup(); }

const lui = searchCards(database, 'hBP10-066', nameMap)[0];
const skillDetail = await mount(CardDetailScreen, { route: { params: { card: lui } }, navigation });
try {
  await click(by('card-detail-seg-skills'));
  await click(by('card-detail-skill-language-zh'));
  const panel = by('card-detail-skills-panel');
  assert.match(panel.textContent, /中央位置限定/);
  assert.match(panel.textContent, /進行Bloom/);
  await click(by('card-detail-skill-language-ja'));
  assert.match(panel.textContent, /センターポジション限定/i);
  assert.doesNotMatch(panel.textContent, /進行Bloom/);
  assert.equal(useSettingsStore.getState().preferredLanguage, 'zh', 'local bilingual toggle must not change global setting');
  count++; console.log('  ✓ skill translation and original toggle works without changing account language');
} finally { await skillDetail.cleanup(); }

const melo = searchCards(database, 'hBP10-071', nameMap)[0];
const meloDetail = await mount(CardDetailScreen, { route: { params: { card: melo } }, navigation });
try {
  await click(by('card-detail-seg-skills'));
  await click(by('card-detail-skill-language-zh'));
  assert.match(by('card-detail-skills-panel').textContent, /正好 ?20 ?張/);
  count++; console.log('  ✓ latest hBP10-071 exact translated rule is displayed in the detail tab');
} finally { await meloDetail.cleanup(); }

console.log(`\n✅ catalog browse real user flow: ${count} checks passed`);
