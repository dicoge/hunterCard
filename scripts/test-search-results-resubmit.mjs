#!/usr/bin/env node
// 2026-12-05 v52 QA #13: on the search RESULTS page, editing the query and submitting must
// show the new query's results (it kept the previous card on Android). Real nested navigator
// (StackNavigator) in jsdom + one isolated screen whose navigation never updates on
// navigate() — the native-stack symptom — to prove the submit updates THIS route in place.
process.env.EXPO_PUBLIC_STORE_MVP = '0';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://holohunter.dicoge.com/', pretendToBeVisual: true });
globalThis.window = dom.window; globalThis.document = dom.window.document;
for (const k of Object.getOwnPropertyNames(dom.window)) { if (k in globalThis) continue; try { globalThis[k] = dom.window[k]; } catch {} }
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
class RO { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = RO; dom.window.ResizeObserver = RO;
dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
globalThis.matchMedia = dom.window.matchMedia;
Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
Object.defineProperty(dom.window, 'innerHeight', { value: 844, configurable: true });
globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { NavigationContainer, createNavigationContainerRef } = await import('@react-navigation/native');
const { StackNavigator } = await import('../src/navigation/AppNavigator.tsx');
const SearchResultsScreen = (await import('../src/screens/SearchResultsScreen.tsx')).default;

let passed = 0;
async function test(label, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${label}`); }
  catch (err) { process.exitCode = 1; console.error(`  ✗ ${label} — ${err.message}`); }
}
const settle = async () => {
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
};
const q = (id) => document.querySelector(`[data-testid="${id}"]`);
const typeInto = async (el, text) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(el, text);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
};
const pressEnter = async (el) => {
  await act(async () => {
    el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    el.dispatchEvent(new dom.window.KeyboardEvent('keypress', { key: 'Enter', keyCode: 13, charCode: 13, bubbles: true }));
  });
};
const click = async (el) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const shows = (text) => document.body.textContent.includes(text);

const host = document.createElement('div'); document.body.appendChild(host);
const root = createRoot(host);
const navRef = createNavigationContainerRef();
await act(async () => { root.render(React.createElement(NavigationContainer, { ref: navRef }, React.createElement(StackNavigator))); });
await settle();

await test('real navigator: results page, edit hSD10-008 → hBP01-001, keyboard submit → hBP01-001 results', async () => {
  await act(async () => { navRef.navigate('SearchResults', { query: 'hSD10-008' }); });
  await settle();
  assert.ok(shows('綺綺羅羅薇薇'), 'first query shows hSD10-008');
  await typeInto(q('search-results-input'), 'hBP01-001');
  await pressEnter(q('search-results-input'));
  await settle();
  assert.equal(navRef.getCurrentRoute()?.params?.query, 'hBP01-001');
  assert.ok(shows('天音彼方'), 'new results shown');
  assert.ok(!shows('綺綺羅羅薇薇'), 'old card no longer shown');
  const stack = navRef.getRootState().routes.map((r) => r.name);
  assert.equal(stack.filter((n) => n === 'SearchResults').length, 1, 'updated in place, no extra screen');
});
await test('real navigator: the 搜尋 button in the field submits the edited query', async () => {
  await typeInto(q('search-results-input'), 'hSD10-008');
  await click(q('search-results-submit'));
  await settle();
  assert.equal(navRef.getCurrentRoute()?.params?.query, 'hSD10-008');
  assert.ok(shows('綺綺羅羅薇薇'));
});
await test('an empty or blank draft does not change the query', async () => {
  await typeInto(q('search-results-input'), '   ');
  await click(q('search-results-submit'));
  await settle();
  assert.equal(navRef.getCurrentRoute()?.params?.query, 'hSD10-008');
  assert.ok(shows('綺綺羅羅薇薇'));
});

// 2026-12-05 PR #301 release-APK QA round 2 (head 41912e70, b04/b05/b08/b10): while typing,
// the soft keyboard covers the bottom tab bar; the taps aimed at 搜尋 landed on the keyboard
// (its emoji panel opened) and the app never saw them. The field now ends in a labelled 搜尋
// button in the top app bar, on the same handler as the keyboard key. Each check below edits
// the query REPEATEDLY on one mounted results page, not just once.
const EXPECT = {
  'hSD10-008': { count: '1', has: '綺綺羅羅薇薇' },
  'hBP01-001': { count: '1', has: '天音彼方' },
  hCS02: { count: '7', has: '兔田佩克拉' },
};
const SEQUENCE = ['hBP01-001', 'hCS02', 'hSD10-008', 'hBP01-001', 'hCS02', 'hSD10-008'];
const countText = () => q('search-results-count')?.textContent ?? '';
const rootStack = () => navRef.getRootState().routes.map((r) => r.name);
async function expectShowing(query, label) {
  assert.equal(navRef.getCurrentRoute()?.name, 'SearchResults', `${label}: still on the results page`);
  assert.equal(navRef.getCurrentRoute()?.params?.query, query, `${label}: route query`);
  assert.ok(countText().includes(EXPECT[query].count), `${label}: count "${countText()}" for ${query}`);
  assert.ok(shows(EXPECT[query].has), `${label}: ${EXPECT[query].has} shown`);
  for (const [other, e] of Object.entries(EXPECT)) {
    if (other !== query && e.has !== EXPECT[query].has) assert.ok(!shows(e.has), `${label}: stale ${e.has} (${other}) still shown`);
  }
  assert.deepEqual(rootStack(), ['MainDrawer', 'SearchResults'], `${label}: updated in place`);
  assert.equal(q('search-results-input').value, query, `${label}: field keeps the submitted text`);
}
const { Keyboard } = await import('react-native');
let dismissCalls = 0;
const realDismiss = Keyboard.dismiss;
Keyboard.dismiss = (...a) => { dismissCalls += 1; return realDismiss?.(...a); };

await test('the 搜尋 button is a labelled button INSIDE the field in the top app bar, not a tab', async () => {
  const btn = q('search-results-submit');
  assert.ok(btn, 'button rendered');
  assert.equal(btn.getAttribute('role'), 'button');
  assert.equal(btn.getAttribute('aria-label'), '搜尋');
  assert.equal(btn.textContent, '搜尋', 'visible label, not an icon');
  assert.ok(btn.closest('[data-testid="search-results-search-field"]'), 'inside the search field');
  assert.ok(!btn.closest('[data-testid="shell-bottom-tab-bar"]'), 'not part of the bottom tab bar');
  const glyph = q('search-results-field-glyph');
  assert.ok(glyph && !glyph.closest('[role="button"]'), 'the magnifier is decorative only');
});
await test(`搜尋 button: ${SEQUENCE.length} consecutive edits on one page, each one updates`, async () => {
  for (const [i, next] of SEQUENCE.entries()) {
    const before = dismissCalls;
    await typeInto(q('search-results-input'), next);
    await click(q('search-results-submit'));
    await settle();
    await expectShowing(next, `button #${i + 1} → ${next}`);
    assert.equal(dismissCalls, before + 1, `button #${i + 1}: keyboard closed so the results are visible`);
  }
});
await test(`keyboard search key: ${SEQUENCE.length} consecutive edits on one page, each one updates`, async () => {
  for (const [i, next] of SEQUENCE.entries()) {
    await typeInto(q('search-results-input'), next);
    await pressEnter(q('search-results-input'));
    await settle();
    await expectShowing(next, `keyboard #${i + 1} → ${next}`);
  }
});
await test(`搜尋 tab (keyboard closed): ${SEQUENCE.length} consecutive edits on one page, each one updates`, async () => {
  const tab = () => document.querySelector('[data-testid="search-results-shell"] [data-testid="shell-bottom-tab-search"]');
  for (const [i, next] of SEQUENCE.entries()) {
    await typeInto(q('search-results-input'), next);
    await click(tab());
    await settle();
    await expectShowing(next, `tab #${i + 1} → ${next}`);
  }
});
await test('mixed: button, keyboard, button, keyboard, button — every edit updates', async () => {
  const steps = [['button', 'hBP01-001'], ['keyboard', 'hCS02'], ['button', 'hSD10-008'], ['keyboard', 'hBP01-001'], ['button', 'hCS02']];
  for (const [i, [how, next]] of steps.entries()) {
    await typeInto(q('search-results-input'), next);
    if (how === 'button') await click(q('search-results-submit'));
    else await pressEnter(q('search-results-input'));
    await settle();
    await expectShowing(next, `mixed #${i + 1} ${how} → ${next}`);
  }
});
await test('negative: 搜尋 button with an unchanged or blank draft keeps the page and results', async () => {
  await click(q('search-results-submit'));
  await settle();
  await expectShowing('hCS02', 'unchanged draft');
  await typeInto(q('search-results-input'), '  ');
  await click(q('search-results-submit'));
  await settle();
  assert.equal(navRef.getCurrentRoute()?.params?.query, 'hCS02', 'blank draft does not search');
  assert.ok(countText().includes('7') && shows('兔田佩克拉'), 'results unchanged');
  assert.deepEqual(rootStack(), ['MainDrawer', 'SearchResults']);
  await typeInto(q('search-results-input'), 'hCS02');
});
await test('source contract: keyboard key, 搜尋 button and edited 搜尋 tab call the SAME submitDraft', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/screens/SearchResultsScreen.tsx', import.meta.url), 'utf8');
  assert.match(src, /onSubmitEditing=\{submitDraft\}/, 'keyboard key → submitDraft');
  assert.match(src, /<TouchableOpacity\s+onPress=\{submitDraft\}[\s\S]{0,400}?testID="search-results-submit"/, '搜尋 button → submitDraft');
  assert.match(src, /if \(next && next !== query\.trim\(\)\) submitDraft\(\);/, 'edited 搜尋 tab → submitDraft');
  assert.match(src, /const submitDraft = useCallback\(\(\) => \{\s*const next = queryDraft\.trim\(\);\s*if \(!next\) return;\s*Keyboard\.dismiss\(\);/, 'one handler closes the keyboard');
});
// 2026-12-05 PR #301 release-APK QA: the pink 搜尋 pressed after editing is the ACTIVE 搜尋
// tab of the results page's bottom bar, not the magnifier. Real navigator, real tab element,
// no setParams mock.
const resultsTab = () => document.querySelector('[data-testid="search-results-shell"] [data-testid="shell-bottom-tab-search"]');
const rootNames = () => navRef.getRootState().routes.map((r) => r.name);
await test('the pressed pink 搜尋 is the results page\'s active bottom tab (role tab, selected, label 搜尋)', async () => {
  const tab = resultsTab();
  assert.ok(tab, 'the results page shell renders its own 搜尋 tab');
  assert.equal(tab.getAttribute('role'), 'tab');
  assert.equal(tab.getAttribute('aria-selected'), 'true', 'it is the active (pink) tab');
  assert.equal(tab.getAttribute('aria-label'), '搜尋');
  assert.ok(tab.textContent.includes('搜尋'));
});
await test('pink 搜尋 tab after editing hSD10-008 → hBP01-001 shows hBP01-001 results in place (QA a03/a04)', async () => {
  await typeInto(q('search-results-input'), 'hBP01-001');
  await click(resultsTab());
  await settle();
  assert.equal(navRef.getCurrentRoute()?.name, 'SearchResults', `still on results, got ${navRef.getCurrentRoute()?.name}`);
  assert.equal(navRef.getCurrentRoute()?.params?.query, 'hBP01-001');
  assert.ok(shows('天音彼方'), 'new results shown');
  assert.ok(!shows('綺綺羅羅薇薇'), 'old card no longer shown');
  assert.deepEqual(rootNames(), ['MainDrawer', 'SearchResults'], 'no extra drawer pushed over the results');
  assert.equal(q('search-results-input').value, 'hBP01-001');
});
await test('pink 搜尋 tab with a second edit back to hSD10-008 updates again', async () => {
  await typeInto(q('search-results-input'), 'hSD10-008');
  await click(resultsTab());
  await settle();
  assert.equal(navRef.getCurrentRoute()?.params?.query, 'hSD10-008');
  assert.ok(shows('綺綺羅羅薇薇') && !shows('天音彼方'));
  assert.deepEqual(rootNames(), ['MainDrawer', 'SearchResults']);
});
await test('pink 搜尋 tab with no edit goes back to the existing 搜尋 page (no stacked drawer)', async () => {
  await click(resultsTab());
  await settle();
  assert.equal(navRef.getCurrentRoute()?.name, 'Search', `expected Search, got ${navRef.getCurrentRoute()?.name}`);
  assert.deepEqual(rootNames(), ['MainDrawer'], 'results page popped, one drawer');
});
await act(async () => root.unmount());

await test('native-stack symptom: navigate() never updates this route — submit still re-runs the search in place', async () => {
  const calls = [];
  function Harness() {
    const [params, setP] = React.useState({ query: 'hSD10-008' });
    const navigation = {
      navigate: (...a) => calls.push(['navigate', ...a]),          // no-op, as observed on device
      setParams: (p) => { calls.push(['setParams', p]); setP((old) => ({ ...old, ...p })); },
      goBack() {}, addListener: () => () => {},
    };
    return React.createElement(SearchResultsScreen, { route: { params }, navigation });
  }
  const h2 = document.createElement('div'); document.body.appendChild(h2);
  const r2 = createRoot(h2);
  await act(async () => { r2.render(React.createElement(NavigationContainer, null, React.createElement(Harness))); });
  await settle();
  assert.ok(shows('綺綺羅羅薇薇'));
  await typeInto(q('search-results-input'), 'hBP01-001');
  await pressEnter(q('search-results-input'));
  await settle();
  assert.deepEqual(calls, [['setParams', { query: 'hBP01-001' }]]);
  assert.ok(shows('天音彼方') && !shows('綺綺羅羅薇薇'));
  await act(async () => r2.unmount());
});

if ((process.exitCode ?? 0) === 0) console.log(`\n✅ search results re-submit: ${passed} checks passed`);
else console.error('\n❌ search results re-submit failed');
