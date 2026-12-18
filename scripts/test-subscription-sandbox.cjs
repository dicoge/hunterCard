#!/usr/bin/env node
/* Real Request/Response handler and Play adapter; no external fetches or card charges. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { buildSync } = require('esbuild');

const tmp = mkdtempSync(join(tmpdir(), 'holohunter-billing-test-'));
buildSync({
  stdin: { contents: "export * from './api/_lib/billing-endpoint'; export * from './api/_lib/billing-google'; export * from './api/_lib/billing-policy'; export { default as authRoute } from './api/auth/[action]';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', outfile: join(tmp, 'billing.cjs'), logLevel: 'silent',
});
const { makeBillingHandler, billingSandboxEnabled, handleBilling, verifyGoogleSandboxPurchase, scanEntitlement, makePlayPublisher, authRoute } = require(join(tmp, 'billing.cjs'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

const cfg = { productId: 'scan_unlimited', basePlanId: 'monthly', key: Buffer.alloc(32, 7) };
const end = () => new Date(Date.now() + 600_000).toISOString();
const active = (accountId) => ({
  testPurchase: {}, subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
  externalAccountIdentifiers: { obfuscatedExternalAccountId: accountId },
  lineItems: [{ productId: cfg.productId, expiryTime: end(), offerDetails: { basePlanId: cfg.basePlanId }, autoRenewingPlan: {} }],
});
const request = (user, token) => new Request('http://localhost/api/billing', {
  headers: user ? { authorization: 'Bearer ' + user } : {},
  ...(token === undefined ? {} : { method: 'POST', body: JSON.stringify({ purchaseToken: token }) }),
});
const TOK = 'token-abcd-1234';
const sample = () => {
  const rows = new Map();
  const remote = new Map();
  let acks = 0;
  let ackFails = false;
  let storageFails = false;
  const handler = makeBillingHandler(cfg, {
    userId: async req => ({
      'Bearer tester1': 'u1', 'Bearer tester2': 'u2',
    }[req.headers.get('authorization')] ?? null),
    storedToken: async uid => rows.get(uid) ?? null,
    saveToken: async (uid, expected, token) => {
      if (storageFails) throw Error('private network detail');
      if ((rows.get(uid) ?? null) !== expected) return false;
      rows.set(uid, token); return true;
    },
    verify: async (token, allowed) => verifyGoogleSandboxPurchase(remote.get(token), allowed),
    acknowledge: async token => {
      acks++;
      if (ackFails) throw Error('private network detail');
      remote.get(token).acknowledgementState = 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';
    },
  });
  return { handler, remote, rows, acks: () => acks, ackFails: v => { ackFails = v; }, storageFails: v => { storageFails = v; } };
};
async function entitled(handler, user, expected, token) {
  const res = await handler(request(user, token));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const json = await res.json();
  assert.equal(json.entitlement.unlimitedScan, expected);
  return json;
}
test('disabled even when flag was wrongly set on a production or undefined deployment', async () => {
  assert.equal(billingSandboxEnabled({ HOLO_BILLING_MODE: 'google_test', VERCEL_ENV: 'production' }), false);
  assert.equal(billingSandboxEnabled({ HOLO_BILLING_MODE: 'google_test' }), false);
  assert.equal(billingSandboxEnabled({ HOLO_BILLING_MODE: 'google_test', VERCEL: '1', NODE_ENV: 'development' }), false);
  assert.equal(billingSandboxEnabled({ HOLO_BILLING_MODE: 'google_test', VERCEL_ENV: 'preview' }), true);
  assert.equal((await handleBilling(request('tester1'))).status, 404);
});
test('Vercel billing rewrite reaches the shared Node route and is off by default', async () => {
  const rewrite = require('../vercel.json').rewrites.find(x => x.source === '/api/billing');
  assert.equal(rewrite?.destination, '/api/auth/billing');
  const received = {};
  await authRoute({ method: 'GET', url: rewrite.destination, headers: { host: 'stage.example.invalid' } }, {
    status: code => { received.status = code; },
    setHeader: (k, v) => { received[k] = v; },
    send: b => { received.body = JSON.parse(b.toString('utf8')); },
  });
  assert.equal(received.status, 404);
  assert.equal(received['cache-control'], 'no-store');
  assert.deepEqual(received.body, { error: 'not_found' });
});
test('checkout → server entitlement → restore after restart → renewal → cancellation until expiration', async () => {
  const s = sample();
  const { googlePlay } = await entitled(s.handler, 'tester1', false);
  assert.match(googlePlay.accountId, /^[a-f0-9]{64}$/);
  const p = active(googlePlay.accountId);
  s.remote.set(TOK, p);
  const grant = await entitled(s.handler, 'tester1', true, TOK);
  assert.equal(s.acks(), 1);
  assert.equal(grant.entitlement.provider, 'google_play');
  await entitled(s.handler, 'tester1', true);
  await entitled(s.handler, 'tester1', true, TOK);
  assert.equal(s.acks(), 1);
  p.lineItems[0].expiryTime = new Date(Date.now() + 1_200_000).toISOString();
  assert.equal((await entitled(s.handler, 'tester1', true)).entitlement.expiresAt, p.lineItems[0].expiryTime);
  p.subscriptionState = 'SUBSCRIPTION_STATE_CANCELED';
  await entitled(s.handler, 'tester1', true);
  p.lineItems[0].expiryTime = new Date(Date.now() - 1000).toISOString();
  await entitled(s.handler, 'tester1', false);
});
test('pending, grace, hold, pause and revocation respect entitlement policy', async () => {
  const s = sample();
  const g = (await entitled(s.handler, 'tester1', false)).googlePlay;
  const p = active(g.accountId);
  s.remote.set(TOK, p);
  p.subscriptionState = 'SUBSCRIPTION_STATE_PENDING';
  await entitled(s.handler, 'tester1', false, TOK);
  assert.equal(s.rows.size, 0);
  assert.equal(s.acks(), 0);
  p.subscriptionState = 'SUBSCRIPTION_STATE_ACTIVE';
  await entitled(s.handler, 'tester1', true, TOK);
  p.subscriptionState = 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';
  await entitled(s.handler, 'tester1', true);
  for (const v of ['ON_HOLD', 'PAUSED', 'EXPIRED', 'PENDING_PURCHASE_CANCELED']) {
    p.subscriptionState = 'SUBSCRIPTION_STATE_' + v;
    await entitled(s.handler, 'tester1', false);
  }
});
test('unauthorized account, real purchase, mismatched user and other SKU are never granted or acknowledged', async () => {
  const s = sample();
  assert.equal((await s.handler(request('wrong'))).status, 401);
  const p = active((await entitled(s.handler, 'tester1', false)).googlePlay.accountId);
  s.remote.set(TOK, p);
  delete p.testPurchase;
  assert.equal((await s.handler(request('tester1', TOK))).status, 403);
  p.testPurchase = {};
  assert.equal((await s.handler(request('tester2', TOK))).status, 409);
  p.lineItems[0].offerDetails.basePlanId = 'another-plan';
  assert.equal((await s.handler(request('tester1', TOK))).status, 400);
  assert.equal(s.rows.size, 0);
  assert.equal(s.acks(), 0);
});
test('network/storage outage fails closed; verified and stored purchase can recover acknowledgement', async () => {
  const s = sample();
  s.remote.set(TOK, active((await entitled(s.handler, 'tester1', false)).googlePlay.accountId));
  s.storageFails(true);
  const fail = await s.handler(request('tester1', TOK));
  assert.equal(fail.status, 503);
  assert.deepEqual(await fail.json(), { error: 'billing_unavailable' });
  assert.equal(s.acks(), 0);
  s.storageFails(false);
  s.ackFails(true);
  assert.equal((await s.handler(request('tester1', TOK))).status, 503);
  s.ackFails(false);
  await entitled(s.handler, 'tester1', true);
});
test('production entitlement cannot inherit test grants; platforms can use the same policy without rerouting checkout', () => {
  const apple = { provider: 'app_store', environment: 'production', expiresAt: end(), active: true };
  const web = { ...apple, provider: 'web', expiresAt: new Date(Date.now() + 700_000).toISOString() };
  assert.equal(scanEntitlement([apple, web], 'sandbox').unlimitedScan, false);
  assert.equal(scanEntitlement([apple, web], 'production').provider, 'web');
});
test('Play adapter uses official OAuth scope, V2 verification and server acknowledgment endpoints', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const seen = [];
  const p = active('account-x');
  const client = makePlayPublisher({ email: 'test@example.invalid', privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) }, async (url, init) => {
    seen.push([String(url), init.method]);
    if (String(url).startsWith('https://oauth2.googleapis.com/')) {
      const jwt = init.body.get('assertion');
      const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
      assert.equal(payload.scope, 'https://www.googleapis.com/auth/androidpublisher');
      assert.equal(payload.iss, 'test@example.invalid');
      assert.equal(jwt.split('.').length, 3);
      return Response.json({ access_token: 'example', expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer example');
    return init.method === 'GET' ? Response.json(p) : new Response(null, { status: 204 });
  });
  const result = await client.verify(TOK, { productId: cfg.productId, basePlanId: cfg.basePlanId, accountId: 'account-x' });
  assert.equal(result.grant.active, true);
  await client.acknowledge(TOK, cfg.productId);
  assert.match(seen[1][0], /com\.dicoge\.holohunter\/purchases\/subscriptionsv2\/tokens\/token-abcd-1234$/);
  assert.match(seen[2][0], /purchases\/subscriptions\/scan_unlimited\/tokens\/token-abcd-1234:acknowledge$/);
  assert.equal(seen.length, 3);
});
