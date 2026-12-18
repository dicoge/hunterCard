export type BillingProvider = 'google_play' | 'app_store' | 'web';
export type ScanEntitlement = {
  unlimitedScan: boolean;
  expiresAt: string | null;
  provider: BillingProvider | null;
};
export type GooglePlayOffer = { productId: string; basePlanId: string; accountId: string };
export type BillingSnapshot = { entitlement: ScanEntitlement; googlePlay: GooglePlayOffer | null };
export type BillingEvidence =
  | { status: 'purchased'; purchaseToken: string }
  | { status: 'pending' | 'cancelled' | 'check_restore' | 'unavailable' };
export type BillingStatus = 'active' | 'pending' | 'cancelled' | 'none' | 'unavailable';
export interface PlayBillingBridge {
  getMonthlyOffer(product: string, basePlan: string): Promise<{ formattedPrice: string }>;
  purchaseMonthly(product: string, basePlan: string, accountId: string): Promise<BillingEvidence>;
  listPurchases(product: string): Promise<BillingEvidence[]>;
}

// Use a narrowly scoped flag, never the global market/trends Premium flag.
// Both API bases must explicitly identify the same isolated /api origin;
// shipping an omitted/stale override must not send billing or auth to prod.
export function resolveBillingSandboxApi(
  platform: string,
  enabled: string | undefined,
  billingApi: string | undefined,
  authApi: string | undefined,
): string | null {
  if (platform !== 'android' || enabled !== '1' || !billingApi || !authApi) return null;
  // Hermes/React Native and browser URL parsers can disagree on malformed
  // authority syntax; only accept ordinary lowercase DNS names and /api.
  const exact = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/api\/?$/;
  if (!exact.test(billingApi) || !exact.test(authApi)) return null;
  try {
    const billing = new URL(billingApi);
    const auth = new URL(authApi);
    const valid = (url: URL) =>
      url.protocol === 'https:' && !url.username && !url.password &&
      !url.search && !url.hash && url.pathname.replace(/\/+$/, '') === '/api';
    if (!valid(billing) || !valid(auth) || auth.origin !== billing.origin) return null;
    if (
      billing.hostname === 'dicoge.com' ||
      billing.hostname.endsWith('.dicoge.com') ||
      billing.hostname === 'holocard-hunter.vercel.app' ||
      billing.hostname === 'card-hunter-mu.vercel.app'
    ) return null;
    return billing.origin + '/api';
  } catch {
    return null;
  }
}

function safePlayId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,149}$/.test(value);
}

function parseSnapshot(raw: unknown): BillingSnapshot {
  const data = raw as BillingSnapshot | null;
  const e = data?.entitlement;
  const play = data?.googlePlay;
  if (
    !e || typeof e.unlimitedScan !== 'boolean' ||
    (e.provider !== null && e.provider !== 'google_play' && e.provider !== 'app_store' && e.provider !== 'web') ||
    (e.expiresAt !== null && (typeof e.expiresAt !== 'string' || !Number.isFinite(Date.parse(e.expiresAt)))) ||
    (e.unlimitedScan && (!e.provider || !e.expiresAt)) ||
    (play !== null && (!play || !safePlayId(play.productId) || !safePlayId(play.basePlanId) ||
      typeof play.accountId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(play.accountId)))
  ) throw new Error('billing_response_invalid');
  return { entitlement: e, googlePlay: play };
}

export const BILLING_VALIDATION_WINDOW_MS = 5 * 60_000;
export function hasLiveScanEntitlement(
  snapshot: BillingSnapshot | null,
  checkedAt: number,
  now = Date.now(),
): boolean {
  const e = snapshot?.entitlement;
  return !!(
    e?.unlimitedScan && e.expiresAt &&
    now >= checkedAt && now - checkedAt < BILLING_VALIDATION_WINDOW_MS &&
    Date.parse(e.expiresAt) > now
  );
}

export async function fetchBillingSnapshot(input: {
  api: string;
  session: string;
  purchaseToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<BillingSnapshot> {
  const { api, session, purchaseToken, fetchImpl = fetch } = input;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetchImpl(api + '/billing', {
      method: purchaseToken ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + session,
        Accept: 'application/json',
        ...(purchaseToken ? { 'Content-Type': 'application/json' } : {}),
      },
      body: purchaseToken ? JSON.stringify({ purchaseToken }) : undefined,
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('billing_unavailable');
    return parseSnapshot(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

export async function processPlayEvidence(
  purchases: BillingEvidence[],
  verify: (token: string) => Promise<BillingSnapshot>,
): Promise<BillingStatus> {
  let rejected = false;
  let pending = false;
  const seen = new Set<string>();
  for (const purchase of purchases) {
    if (purchase.status === 'pending') pending = true;
    if (purchase.status !== 'purchased' || !purchase.purchaseToken || seen.has(purchase.purchaseToken)) continue;
    seen.add(purchase.purchaseToken);
    try {
      const snapshot = await verify(purchase.purchaseToken);
      if (hasLiveScanEntitlement(snapshot, Date.now())) return 'active';
    } catch {
      rejected = true;
    }
  }
  return pending ? 'pending' : rejected ? 'unavailable' : 'none';
}

export async function checkoutPlaySubscription(
  native: PlayBillingBridge,
  offer: GooglePlayOffer,
  verify: (token: string) => Promise<BillingSnapshot>,
  stillCurrent: () => boolean,
): Promise<BillingStatus> {
  // Prevent duplicate checkout even when an existing token is attached to
  // another app login or not yet bound. Never bypass this with a retry.
  const existing = await native.listPurchases(offer.productId);
  if (!stillCurrent()) return 'cancelled';
  if (existing.length) {
    const status = await processPlayEvidence(existing, verify);
    return status === 'none' ? 'unavailable' : status;
  }
  const result = await native.purchaseMonthly(offer.productId, offer.basePlanId, offer.accountId);
  if (!stillCurrent()) return 'cancelled';
  if (result.status === 'cancelled' || result.status === 'unavailable') return result.status;
  if (result.status === 'check_restore') {
    return processPlayEvidence(await native.listPurchases(offer.productId), verify);
  }
  return processPlayEvidence([result], verify);
}
