// Run: node --import ./scripts/register-web-render.mjs scripts/test-billing-sandbox-client.mjs
// No payment transactions, external calls, device claims or production config.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Platform } from 'react-native';
import {
  resolveBillingSandboxApi, hasLiveScanEntitlement, BILLING_VALIDATION_WINDOW_MS,
  fetchBillingSnapshot, processPlayEvidence, checkoutPlaySubscription,
} from '../src/services/scanBilling.ts';

const origin = 'https://holohunter-billing-preview.vercel.app/api';
const offer = { productId: 'unlimited_scan', basePlanId: 'monthly', accountId: 'opaque-internal-user' };
const active = {
  entitlement: { unlimitedScan: true, expiresAt: new Date(Date.now() + 3600_000).toISOString(), provider: 'google_play' },
  googlePlay: offer,
};
const free = { entitlement: { unlimitedScan: false, expiresAt: null, provider: null }, googlePlay: offer };
const now = Date.now();
const evidence = (token) => ({ status: 'purchased', purchaseToken: token });

assert.equal(resolveBillingSandboxApi('android', '1', origin + '/', origin), origin);
for (const triple of [
  ['ios', '1', origin, origin], ['web', '1', origin, origin], ['android', '0', origin, origin],
  ['android', '1', origin, undefined], ['android', '1', origin, 'https://other.example/api'],
  ['android', '1', 'http://test.example/api', 'http://test.example/api'],
  ['android', '1', 'https://holohunter.dicoge.com/api', 'https://holohunter.dicoge.com/api'],
  ['android', '1', 'https://holocard-hunter.vercel.app/api', 'https://holocard-hunter.vercel.app/api'],
  ['android', '1', 'https://testing.example/api?billing=1', 'https://testing.example/api?billing=1'],
  ['android', '1', 'https://user@test.example/api', 'https://user@test.example/api'],
  ['android', '1', 'https://test.example/other/api', 'https://test.example/other/api'],
]) assert.equal(resolveBillingSandboxApi(...triple), null);
assert.equal(hasLiveScanEntitlement(active, now, now), true);
assert.equal(hasLiveScanEntitlement(free, now, now), false);
assert.equal(hasLiveScanEntitlement(active, now - BILLING_VALIDATION_WINDOW_MS, now), false);
assert.equal(hasLiveScanEntitlement(active, now + 1, now), false);
assert.equal(hasLiveScanEntitlement({ ...active, entitlement: { ...active.entitlement, expiresAt: new Date(now).toISOString() } }, now, now), false);

const calls = [];
const verified = await fetchBillingSnapshot({
  api: origin, session: 'simulated-session', purchaseToken: 'test-token',
  fetchImpl: async (url, req) => {
    calls.push([url, req.method, req.headers.Authorization, JSON.parse(req.body)]);
    assert.equal(req.redirect, 'error');
    return Response.json(active);
  },
});
assert.deepEqual(verified, active);
assert.deepEqual(calls, [[origin + '/billing', 'POST', 'Bearer simulated-session', { purchaseToken: 'test-token' }]]);
await assert.rejects(fetchBillingSnapshot({
  api: origin, session: 'test', fetchImpl: async () => Response.json({ ...free, entitlement: { unlimitedScan: true } }),
}), /billing_response_invalid/);
await assert.rejects(fetchBillingSnapshot({
  api: origin, session: 'test', fetchImpl: async () => Response.json({}, { status: 403 }),
}), /billing_unavailable/);

let tokens = [];
const verify = async (token) => { tokens.push(token); return token === 'approved' ? active : free; };
assert.equal(await processPlayEvidence([{ status: 'pending' }], verify), 'pending');
assert.deepEqual(tokens, []);
assert.equal(await processPlayEvidence([evidence('invalid'), evidence('invalid'), evidence('approved')], verify), 'active');
assert.deepEqual(tokens, ['invalid', 'approved']);
assert.equal(await processPlayEvidence([evidence('invalid')], async () => { throw Error('mismatch'); }), 'unavailable');

let purchaseCalls = 0;
const play = {
  listPurchases: async () => [],
  purchaseMonthly: async (...args) => {
    purchaseCalls++;
    assert.deepEqual(args, [offer.productId, offer.basePlanId, offer.accountId]);
    return evidence('approved');
  },
};
assert.equal(await checkoutPlaySubscription(play, offer, verify, () => true), 'active');
assert.equal(purchaseCalls, 1);
assert.equal(await checkoutPlaySubscription({ ...play, listPurchases: async () => [evidence('approved')] }, offer, verify, () => true), 'active');
assert.equal(await checkoutPlaySubscription({ ...play, listPurchases: async () => [evidence('invalid')] }, offer, verify, () => true), 'unavailable');
assert.equal(await checkoutPlaySubscription({ ...play, listPurchases: async () => [{ status: 'pending' }] }, offer, verify, () => true), 'pending');
assert.equal(await checkoutPlaySubscription(play, offer, verify, () => false), 'cancelled');
assert.equal(purchaseCalls, 1, 'pending/mismatched/account-switch flows must not open duplicate checkout');
assert.equal(await checkoutPlaySubscription({ ...play, purchaseMonthly: async () => ({ status: 'cancelled' }) }, offer, verify, () => true), 'cancelled');

// Exercise actual app Zustand stores and scan commit gate, not a copy of
// the 50-card predicate. RN-Web is the Node render/test shim, not a phone.
Platform.OS = 'android';
process.env.EXPO_PUBLIC_STORE_MVP = '1';
process.env.EXPO_PUBLIC_BILLING_SANDBOX = '1';
process.env.EXPO_PUBLIC_API_BASE_URL = origin;
process.env.EXPO_PUBLIC_BILLING_SANDBOX_API_URL = origin;
const { useAuthStore } = await import('../src/store/authStore.ts');
const { useBillingSandboxStore, SCAN_BILLING_SANDBOX_ENABLED, sandboxUnlimitedScan, refreshBillingSandbox } =
  await import('../src/store/billingSandboxStore.ts');
const { useScanQuotaStore } = await import('../src/store/scanQuotaStore.ts');
const { FEATURES } = await import('../src/config/releaseFlags.ts');
const { default: BillingSandboxPanel } = await import('../src/components/BillingSandboxPanel.tsx');
const { createElement, act } = await import('react');
const { JSDOM } = await import('jsdom');
const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'https://test.example/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import('react-dom/client');
const node = dom.window.document.querySelector('main');
const ui = createRoot(node);
assert.equal(SCAN_BILLING_SANDBOX_ENABLED, true);
assert.equal(FEATURES.premium, false, 'billing does not enable market/Premium');
useAuthStore.setState({ isAuthenticated: true, isGuest: false, role: 'free_user', session: 'session-a', user: { internalId: 'user-a' } });
useScanQuotaStore.setState({ scanCount: 50 });
assert.equal(useScanQuotaStore.getState().incrementScan(), false);
await act(async () => { ui.render(createElement(BillingSandboxPanel)); });
assert.match(node.textContent, /測試沙盒/);
globalThis.fetch = async (url, init) => {
  assert.equal(url, origin + '/billing');
  assert.equal(init.headers.Authorization, 'Bearer session-a');
  return Response.json(active);
};
await act(async () => { await refreshBillingSandbox(); });
assert.equal(sandboxUnlimitedScan(), true);
assert.match(node.textContent, /不限次數掃卡已開通/);
await act(async () => { ui.unmount(); });
dom.window.close();
for (let i = 0; i < 60; i++) assert.equal(useScanQuotaStore.getState().incrementScan(), true);
assert.equal(useScanQuotaStore.getState().scanCount, 50, 'paid scans do not consume free credits');
useAuthStore.setState({ session: 'session-b', user: { internalId: 'user-b' } });
assert.equal(sandboxUnlimitedScan(), false, 'new account may never inherit previous entitlement');
assert.equal(useScanQuotaStore.getState().incrementScan(), false);
useAuthStore.setState({ session: 'session-a', user: { internalId: 'user-a' } });
useBillingSandboxStore.setState({ checkedAt: now - BILLING_VALIDATION_WINDOW_MS });
assert.equal(useScanQuotaStore.getState().incrementScan(), false, 'stale verification does not grant scans');
globalThis.fetch = async () => Response.json(free);
await refreshBillingSandbox();
assert.equal(useScanQuotaStore.getState().incrementScan(), false, 'refund/expiry response restores free rule');

const screen = await readFile(new URL('../src/screens/ScanScreen.tsx', import.meta.url), 'utf8');
assert.match(screen, /if \(sandboxUnlimitedScan\(\)\) return true;\s*return canScanWithRemaining/);
assert.match(screen, /navigate\?\.\('Settings'\)/);
const kotlin = await readFile(new URL('../modules/holohunter-play-billing/android/src/sandbox/java/com/holohunter/playbilling/HoloHunterPlayBillingModule.kt', import.meta.url), 'utf8');
assert.match(kotlin, /setObfuscatedAccountId\(accountId\)/);
assert.doesNotMatch(kotlin, /acknowledgePurchase|consumeAsync/);
assert.match(kotlin, /\.recurrenceMode == ProductDetails\.RecurrenceMode\.INFINITE_RECURRING/);
console.log('billing sandbox client: transport, verified 50+ scan bypass, account binding, refund/expiry, purchase, restore and Settings render passed');
