#!/usr/bin/env node
// 2026-11-30 — web desktop navigation (src/components/shell/navigationChrome.ts).
//
// Web ≥768 shows MainDrawer as a permanent sidebar, so the mobile bottom tab
// bar must not be drawn there. Root-stack screens (outside the drawer) keep
// every tab destination as a top row instead. Web <768 and native keep the
// original bottom tab bar.
//
// The parent run checks the pure mode rule, then re-runs this file once per
// viewport width (react-native-web reads the window size at start-up), each
// mounting the REAL NavigationContainer + StackNavigator tree.

process.env.EXPO_PUBLIC_STORE_MVP = '0';

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WIDTH = Number(process.env.HH_NAV_TEST_WIDTH || 0);

let passed = 0;
async function test(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${label}`);
  } catch (err) {
    process.exitCode = 1;
    console.error(`  ✗ ${label} — ${err.message}`);
  }
}

if (!WIDTH) {
  const { resolveShellNavMode } = await import('../src/components/shell/navigationChrome.ts');
  await test('mode rule: native keeps bottom tabs at every width, in and out of the drawer', () => {
    for (const platform of ['android', 'ios']) {
      for (const isDesktop of [false, true]) {
        for (const inDrawer of [false, true]) {
          assert.equal(resolveShellNavMode({ platform, isDesktop, inDrawer }), 'bottom-tabs');
        }
      }
    }
  });
  await test('mode rule: web below 768 keeps bottom tabs', () => {
    assert.equal(resolveShellNavMode({ platform: 'web', isDesktop: false, inDrawer: true }), 'bottom-tabs');
    assert.equal(resolveShellNavMode({ platform: 'web', isDesktop: false, inDrawer: false }), 'bottom-tabs');
  });
  await test('mode rule: web desktop uses the sidebar in the drawer and top tabs outside it', () => {
    assert.equal(resolveShellNavMode({ platform: 'web', isDesktop: true, inDrawer: true }), 'sidebar');
    assert.equal(resolveShellNavMode({ platform: 'web', isDesktop: true, inDrawer: false }), 'top-tabs');
  });

  for (const width of [390, 767, 768, 1024, 1440]) {
    const child = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
      env: { ...process.env, HH_NAV_TEST_WIDTH: String(width) },
      encoding: 'utf8',
    });
    process.stdout.write(child.stdout);
    process.stderr.write(child.stderr);
    if (child.status !== 0) process.exitCode = 1;
  }
  if ((process.exitCode ?? 0) === 0) {
    console.log(`\n✅ web desktop navigation: ${passed} rule checks + 5 viewport runs passed`);
  } else {
    console.error('\n❌ web desktop navigation failed');
  }
} else {
  const { JSDOM } = await import('jsdom');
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
  class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
  globalThis.ResizeObserver = NoopResizeObserver;
  dom.window.ResizeObserver = NoopResizeObserver;
  if (!dom.window.matchMedia) {
    dom.window.matchMedia = () => ({
      matches: false,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
    });
    globalThis.matchMedia = dom.window.matchMedia;
  }
  Object.defineProperty(dom.window, 'innerWidth', { value: WIDTH, configurable: true });
  Object.defineProperty(dom.window, 'innerHeight', { value: 900, configurable: true });
  Object.defineProperty(dom.window.document.documentElement, 'clientWidth', { value: WIDTH, configurable: true });
  Object.defineProperty(dom.window.document.documentElement, 'clientHeight', { value: 900, configurable: true });
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });

  const React = (await import('react')).default;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { NavigationContainer, createNavigationContainerRef } = await import('@react-navigation/native');
  const { StackNavigator } = await import('../src/navigation/AppNavigator.tsx');

  const byTestId = (id) => dom.window.document.querySelector(`[data-testid="${id}"]`);
  const settle = async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const click = async (el) => {
    await act(async () => {
      el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await settle();
  };

  const desktop = WIDTH >= 768;
  const navRef = createNavigationContainerRef();
  const host = dom.window.document.createElement('div');
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(NavigationContainer, { ref: navRef }, React.createElement(StackNavigator)));
    await Promise.resolve();
  });
  await settle();

  const bottomBar = () => byTestId('shell-bottom-tab-bar');
  const topTabs = () => byTestId('shell-desktop-top-tabs');

  await test(`[${WIDTH}] drawer screens: ${desktop ? 'no bottom bar (sidebar navigates)' : 'original bottom bar'}`, async () => {
    for (const screen of ['Home', 'Search', 'Me', 'Settings']) {
      await act(async () => { navRef.navigate('MainDrawer', { screen }); });
      await settle();
      assert.equal(navRef.getCurrentRoute()?.name, screen);
      if (desktop) {
        assert.equal(bottomBar(), null, `${screen}: bottom bar must not render on web desktop`);
      } else {
        assert.ok(bottomBar(), `${screen}: bottom bar must stay on narrow web`);
      }
      assert.equal(topTabs(), null, `${screen}: no top tabs inside the drawer`);
    }
  });

  await test(`[${WIDTH}] root-stack screen keeps every tab destination reachable`, async () => {
    await act(async () => { navRef.navigate('SearchResults', { query: 'すいせい' }); });
    await settle();
    assert.equal(navRef.getCurrentRoute()?.name, 'SearchResults');
    const prefix = desktop ? 'shell-desktop-top-tabs' : 'shell-bottom-tab';
    if (desktop) {
      assert.equal(bottomBar(), null, 'no bottom bar on a web-desktop root-stack screen');
      assert.ok(topTabs(), 'top tabs replace it');
    } else {
      assert.ok(bottomBar(), 'bottom bar stays on narrow web');
      assert.equal(topTabs(), null, 'no top tabs on narrow web');
    }
    for (const key of ['home', 'search', 'deck', 'me']) {
      assert.ok(byTestId(`${prefix}-${key}`), `${key} entry present`);
    }
    assert.ok(byTestId(desktop ? 'shell-desktop-top-tabs-scan' : 'shell-bottom-tab-bar-scan-fab'), 'scan entry present');
    await click(byTestId(`${prefix}-home`));
    assert.equal(navRef.getCurrentRoute()?.name, 'Home', `home entry lands on Home, got ${navRef.getCurrentRoute()?.name}`);
  });

  if (desktop) {
    await test(`[${WIDTH}] top-tab deck entry lands on the deck stack`, async () => {
      await act(async () => { navRef.navigate('TutorialDetail', { sectionId: 'section-1' }); });
      await settle();
      await click(byTestId('shell-desktop-top-tabs-deck'));
      assert.equal(navRef.getCurrentRoute()?.name, 'DeckList', `got ${navRef.getCurrentRoute()?.name}`);
    });
  }

  await act(async () => root.unmount());
  if ((process.exitCode ?? 0) !== 0) process.exit(1);
}
