#!/usr/bin/env node
// Mobile-width actual Tutorial and CardDetail entry → searchable, source-linked factual rulings.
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
const TutorialScreen = (await import('../src/screens/TutorialScreen.tsx')).default;
const { CARD_RULINGS, findCardRulings, officialRulingSearch } = await import('../src/data/cardRulings.ts');
const { Linking } = await import('react-native');
const { searchCards } = await import('../src/screens/SearchResultsScreen.tsx');
const CardDetailScreen = (await import('../src/screens/CardDetailScreen.tsx')).default;
const database = JSON.parse(fs.readFileSync(new URL('../public/data/database.json', import.meta.url), 'utf8'));
const nameMap = JSON.parse(fs.readFileSync(new URL('../data/series-names.json', import.meta.url), 'utf8'));
const rows = Object.values(database.cards);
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
  return { container, async cleanup() { await act(async () => root.unmount()); container.remove(); } };
}

check('reviewed rulings have unique official IDs, valid dates, allowed source URLs and existing exact card numbers', () => {
  const ids = new Set();
  const catalogNumbers = new Set(rows.map((r) => r.cardNumber));
  assert.ok(CARD_RULINGS.length >= 17, 'initial source-backed set');
  for (const row of CARD_RULINGS) {
    assert.match(row.id, /^Q\d+$/);
    assert.ok(!ids.has(row.id)); ids.add(row.id);
    for (const date of [row.date, row.verifiedOn]) assert.equal(new Date(date).toISOString().slice(0, 10), date);
    assert.ok(row.date <= row.verifiedOn);
    const url = new URL(row.source);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.hostname, 'hololive-official-cardgame.com');
    assert.ok(url.pathname === '/cardlist/' || url.pathname === '/rules/question/search/');
    assert.ok(row.situation && row.resolution && row.topic && row.cards.length);
    assert.equal(new Set(row.cards.map(c => c.number)).size, row.cards.length);
    for(const card of row.cards) assert.ok(catalogNumbers.has(card.number), `${row.id}: ${card.number}`);
  }
});
check('officially reviewed factual boundaries: search is card-linked and never substitutes another ruling', () => {
  for (const term of ['ｈＢＰ１０－０７１','hBP10071']) {
    const matches = findCardRulings(term);
    assert.ok(matches.some(r => r.id === 'Q815') && matches.some(r => r.id === 'Q797'));
    for (const result of matches) assert.ok(result.cards.some(c => c.number === 'hBP10-071'));
  }
  for(const term of ['鷹嶺琉衣','鷹嶺ルイ','Takane Lui','Q795']) assert.ok(findCardRulings(term).some(r => r.id === 'Q795'));
  const ayundaRulings = findCardRulings('', 'hBP10-086');
  assert.ok(ayundaRulings.some(r => r.id === 'Q813') && ayundaRulings.some(r => r.id === 'Q812'));
  for (const result of ayundaRulings) assert.ok(result.cards.some(c => c.number === 'hBP10-086'));
  assert.deepEqual(findCardRulings('Q812','hBP10-039'), []);
  assert.match(findCardRulings('Q815')[0].resolution, /正好 20 張.*少於 20 張不能/);
  assert.match(findCardRulings('Q797')[0].resolution, /尚在舞台.*未進入存檔區/);
  assert.match(findCardRulings('Q795')[0].resolution, /剛放上舞台.*不能 Bloom/);
  assert.match(findCardRulings('Q813')[0].resolution, /減少 1 點.*之後才處理擊倒/);
  assert.match(findCardRulings('Q819')[0].resolution, /先交換位置.*再處理擊倒/);
  assert.match(findCardRulings('Q817')[0].resolution, /合計張數.*不要求三色都存在/);
  assert.match(findCardRulings('Q816')[0].resolution, /各有至少 1 張綠、藍、黃/);
  assert.match(findCardRulings('Q807')[0].resolution, /對手表演階段開始時檢查/);
  assert.match(findCardRulings('Q808')[0].resolution, /聯動成員已不在場/);
});
check('source-backed December tournament and event rulings resolve by number, name and card context', () => {
  for (const [id,num,zh,jp] of [
    ['Q777','004','儒烏風亭螺鈿','儒烏風亭らでん'], ['Q778','004','儒烏風亭螺鈿','儒烏風亭らでん'],
    ['Q794','052','儒烏風亭螺鈿','儒烏風亭らでん'], ['Q804','089','全勤獎','皆勤賞'], ['Q803','087','說不出口','言えぬ'],
    ...['Q780','Q781','Q782'].map(id => [id,'007','獅白牡丹','獅白ぼたん']),
  ]) {
    for (const query of [id, 'hBP10'+num, zh, jp]) assert.ok(findCardRulings(query).some(r => r.id === id));
    assert.equal(findCardRulings(id,'hBP10-'+num)[0].id, id);
  }
});
const navigated = [];
const urls = [];
const navigation = { navigate: (...args) => navigated.push(args), goBack() {} };
Linking.canOpenURL = async () => true;
Linking.openURL = async (url) => { urls.push(url); };
async function type(value) {
  const input = by('card-rulings-search');
  assert.ok(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}
const tutorial = await mount(TutorialScreen, { navigation });
try {
  await click(by('card-rulings-entry'));
  assert.ok(by('card-rulings-browser'));
  assert.equal(by('card-rulings-result-count').textContent, `${CARD_RULINGS.length} 則摘要`);
  await type('hBP10-071');
  assert.ok(by('card-ruling-Q815')); assert.ok(by('card-ruling-Q797'));
  assert.ok(!by('card-ruling-Q795'));
  assert.match(by('card-ruling-Q815').textContent, /2026-12-11.*正好 20 張.*來源核對：\d{4}-\d{2}-\d{2}/);
  await click(by('card-ruling-Q815-source'));
  assert.equal(urls.at(-1), findCardRulings('Q815')[0].source);
  await click(by('card-ruling-Q815-related-hBP10-071'));
  assert.deepEqual(navigated.at(-1), ['SearchResults',{query:'hBP10-071'}]);
  assert.ok(!by('card-rulings-browser'));
  count++; console.log('  ✓ Tutorial entry searches and links actual source/date, opens card via real SearchResults route');
} finally { await tutorial.cleanup(); }
const result = searchCards(database, 'hBP10-071', nameMap)[0];
const cardDetail = await mount(CardDetailScreen, { navigation, route: { params: { card: result } } });
try {
  await click(by('card-detail-seg-skills'));
  await click(by('card-rulings-entry'));
  assert.equal(by('card-rulings-result-count').textContent, `${findCardRulings('', result.cardNumber).length} 則摘要`);
  assert.ok(by('card-ruling-Q815'));
  await click(by('card-rulings-official-search'));
  assert.equal(urls.at(-1), officialRulingSearch('hBP10-071'));
  await click(by('card-rulings-scope'));
  await type('Takane Lui');
  assert.ok(by('card-ruling-Q795'));
  assert.ok(!by('card-ruling-Q815'));
  await type('不存在的裁定');
  assert.ok(by('card-rulings-empty'));
  assert.match(by('card-rulings-empty').textContent, /這不表示官方沒有裁定/);
  await click(by('card-rulings-clear'));
  assert.equal(by('card-rulings-result-count').textContent, `${CARD_RULINGS.length} 則摘要`);
  await click(by('card-rulings-close'));
  assert.ok(!by('card-rulings-browser'));
  count++; console.log('  ✓ CardDetail scopes by exact card number, expands all, bilingual searches, empty/clear/close, official source link');
} finally { await cardDetail.cleanup(); }
const uncoveredNumber = rows.find(row => !findCardRulings('', row.cardNumber).length).cardNumber;
const cardDetailUnknown = await mount(CardDetailScreen, { navigation, route: { params: { card: searchCards(database, uncoveredNumber, nameMap)[0] } } });
try {
  await click(by('card-detail-seg-skills'));
  await click(by('card-rulings-entry'));
  assert.ok(by('card-rulings-empty'));
  await click(by('card-rulings-official-search'));
  assert.equal(urls.at(-1), officialRulingSearch(uncoveredNumber));
  count++; console.log('  ✓ Uncovered card shows honest unavailable message and opens exact-card official lookup');
} finally { await cardDetailUnknown.cleanup(); }
console.log(`\n✅ card rulings real user flow: ${count} checks passed`);
process.exit(0);
