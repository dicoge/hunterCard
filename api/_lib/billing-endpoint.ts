import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { createClient } from '@vercel/kv';
import { getUser } from './identity-store';
import { sessionUserId } from './auth-endpoint';
import { makePlayPublisher } from './billing-google';
import { BillingError, scanEntitlement, type VerifiedGrant } from './billing-policy';

type VerifiedPurchase = { grant: VerifiedGrant; needsAcknowledgement: boolean };
interface Dependencies {
  userId(req: Request): Promise<string | null>;
  storedToken(userId: string): Promise<string | null>;
  saveToken(userId: string, expected: string | null, token: string): Promise<boolean>;
  verify(token: string, expected: { productId: string; basePlanId: string; accountId: string }): Promise<VerifiedPurchase>;
  acknowledge(token: string, productId: string): Promise<void>;
}
interface Config { productId: string; basePlanId: string; key: Buffer }
const tokenPattern = /^[A-Za-z0-9._~+\/=:-]{8,4096}$/;

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function makeBillingHandler(config: Config, deps: Dependencies) {
  return async (req: Request) => {
    if (req.method !== 'GET' && req.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);
    try {
      const uid = await deps.userId(req);
      if (!uid) return reply({ error: 'invalid_session' }, 401);
      const accountId = createHmac('sha256', config.key).update('holohunter:sandbox:play:' + uid).digest('hex');
      const googlePlay = { productId: config.productId, basePlanId: config.basePlanId, accountId };
      const old = await deps.storedToken(uid);
      let token = old;
      if (req.method === 'POST') {
        const raw = await req.text();
        if (Buffer.byteLength(raw) > 8192) return reply({ error: 'invalid_purchase_token' }, 400);
        let body: { purchaseToken?: unknown } | null;
        try { body = JSON.parse(raw); } catch { return reply({ error: 'invalid_json' }, 400); }
        if (typeof body?.purchaseToken !== 'string' || !tokenPattern.test(body.purchaseToken)) {
          return reply({ error: 'invalid_purchase_token' }, 400);
        }
        token = body.purchaseToken;
      }
      if (!token) return reply({ entitlement: scanEntitlement([], 'sandbox'), googlePlay });

      let result: VerifiedPurchase;
      try {
        result = await deps.verify(token, googlePlay);
      } catch (e) {
        // Old test tokens stop resolving after Google retention. No active grant.
        if (req.method === 'GET' && e instanceof BillingError && e.code === 'purchase_not_found') {
          return reply({ entitlement: scanEntitlement([], 'sandbox'), googlePlay });
        }
        throw e;
      }
      const entitlement = scanEntitlement([result.grant], 'sandbox');
      if (req.method === 'POST' && entitlement.unlimitedScan && token !== old) {
        if (old) {
          try {
            const previous = await deps.verify(old, googlePlay);
            if (scanEntitlement([previous.grant], 'sandbox').unlimitedScan) {
              throw new BillingError('already_subscribed', 409);
            }
          } catch (e) {
            if (!(e instanceof BillingError && e.code === 'purchase_not_found')) throw e;
          }
        }
        // Persist before acknowledgement so interruption between write and Google
        // confirmation is recoverable by GET/restore. CAS prevents dual attachment.
        if (!await deps.saveToken(uid, old, token)) throw new BillingError('subscription_changed_retry', 409);
      }
      if (entitlement.unlimitedScan && result.needsAcknowledgement) {
        try {
          await deps.acknowledge(token, googlePlay.productId);
        } catch (e) {
          // Concurrent rechecks may have acknowledged the same token already.
          const latest = await deps.verify(token, googlePlay);
          if (latest.needsAcknowledgement || !scanEntitlement([latest.grant], 'sandbox').unlimitedScan) throw e;
          return reply({ entitlement: scanEntitlement([latest.grant], 'sandbox'), googlePlay });
        }
      }
      return reply({ entitlement, googlePlay });
    } catch (e) {
      return e instanceof BillingError ? reply({ error: e.code }, e.status) : reply({ error: 'billing_unavailable' }, 503);
    }
  };
}

export function billingSandboxEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.HOLO_BILLING_MODE === 'google_test'
    && (env.VERCEL_ENV === 'preview' || (!env.VERCEL && !env.VERCEL_ENV && env.NODE_ENV === 'development'));
}

let handler: ReturnType<typeof makeBillingHandler> | undefined;
export async function handleBilling(req: Request) {
  if (!billingSandboxEnabled(process.env)) return reply({ error: 'not_found' }, 404);
  if (!handler) {
    const {
      HOLO_BILLING_GOOGLE_PRODUCT, HOLO_BILLING_GOOGLE_BASE_PLAN, HOLO_BILLING_PLAY_EMAIL,
      HOLO_BILLING_PLAY_KEY, HOLO_BILLING_TEST_KEY, HOLO_BILLING_KV_URL, HOLO_BILLING_KV_TOKEN, HOLO_BILLING_TEST_UIDS,
    } = process.env;
    if (!HOLO_BILLING_GOOGLE_PRODUCT || !HOLO_BILLING_GOOGLE_BASE_PLAN || !HOLO_BILLING_PLAY_EMAIL ||
        !HOLO_BILLING_PLAY_KEY || !HOLO_BILLING_TEST_KEY || !/^[A-Fa-f0-9]{64}$/.test(HOLO_BILLING_TEST_KEY) ||
        !HOLO_BILLING_KV_URL || !HOLO_BILLING_KV_TOKEN || !HOLO_BILLING_TEST_UIDS) {
      return reply({ error: 'billing_not_configured' }, 503);
    }
    const key = Buffer.from(HOLO_BILLING_TEST_KEY, 'hex');
    const allowlist = new Set(HOLO_BILLING_TEST_UIDS.split(',').map((s: string) => s.trim()).filter(Boolean));
    const kv = createClient({ url: HOLO_BILLING_KV_URL, token: HOLO_BILLING_KV_TOKEN, automaticDeserialization: false });
    const publisher = makePlayPublisher({ email: HOLO_BILLING_PLAY_EMAIL, privateKey: HOLO_BILLING_PLAY_KEY.replace(/\\n/g, '\n') });
    const dbKey = (uid: string) => 'holo:billing:sandbox:google:' + uid;
    const encrypt = (uid: string, token: string) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(uid));
      const ciphertext = Buffer.concat([cipher.update(token), cipher.final()]);
      return [iv, cipher.getAuthTag(), ciphertext].map(b => b.toString('base64url')).join('.');
    };
    const decrypt = (uid: string, value: string) => {
      const [iv, tag, data] = value.split('.').map(s => Buffer.from(s, 'base64url'));
      const decipher = createDecipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(uid)).setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    };
    handler = makeBillingHandler({ productId: HOLO_BILLING_GOOGLE_PRODUCT, basePlanId: HOLO_BILLING_GOOGLE_BASE_PLAN, key }, {
      async userId(req) {
        const uid = sessionUserId(req);
        return uid && allowlist.has(uid) && await getUser(uid) ? uid : null;
      },
      async storedToken(uid) {
        const value = await kv.get<string>(dbKey(uid));
        return value === null ? null : decrypt(uid, value);
      },
      async saveToken(uid, expected, token) {
        // Use the current encrypted value as the compare-and-swap revision.
        const current = await kv.get<string>(dbKey(uid));
        if ((current === null ? null : decrypt(uid, current)) !== expected) return false;
        const val = encrypt(uid, token);
        if (current === null) return await kv.set(dbKey(uid), val, { nx: true, ex: 86400 * 180 }) === 'OK';
        return Number(await kv.eval(
          'if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end redis.call("SET", KEYS[1], ARGV[2], "EX", 15552000) return 1',
          [dbKey(uid)], [current, val],
        )) === 1;
      },
      verify: publisher.verify, acknowledge: publisher.acknowledge,
    });
  }
  return handler(req);
}
