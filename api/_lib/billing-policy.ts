/** Cross-platform entitlement contract. Store and web purchase channels stay independent. */
export type BillingProvider = 'google_play' | 'app_store' | 'web';
export type BillingEnvironment = 'sandbox' | 'production';

export interface VerifiedGrant {
  provider: BillingProvider;
  environment: BillingEnvironment;
  expiresAt: string | null;
  active: boolean;
}

export interface ScanEntitlement {
  unlimitedScan: boolean;
  expiresAt: string | null;
  provider: BillingProvider | null;
}

export function scanEntitlement(grants: readonly VerifiedGrant[], environment: BillingEnvironment, now = Date.now()): ScanEntitlement {
  const active = grants.filter(g => g.active && g.environment === environment && g.expiresAt && Date.parse(g.expiresAt) > now)
    .sort((a, b) => Date.parse(b.expiresAt!) - Date.parse(a.expiresAt!))[0];
  return active ? { unlimitedScan: true, expiresAt: active.expiresAt, provider: active.provider }
    : { unlimitedScan: false, expiresAt: null, provider: null };
}

export class BillingError extends Error {
  constructor(public readonly code: string, public readonly status: number) { super(code); }
}

interface GooglePurchase {
  testPurchase?: Record<string, unknown>;
  subscriptionState?: string;
  acknowledgementState?: string;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  lineItems?: { productId?: string; expiryTime?: string; offerDetails?: { basePlanId?: string }; autoRenewingPlan?: object }[];
}
export const GOOGLE_PACKAGE = 'com.dicoge.holohunter';

export function verifyGoogleSandboxPurchase(
  purchase: GooglePurchase, expected: { productId: string; basePlanId: string; accountId: string },
): { grant: VerifiedGrant; needsAcknowledgement: boolean } {
  if (typeof purchase?.testPurchase !== 'object' || !purchase.testPurchase || Array.isArray(purchase.testPurchase)) {
    throw new BillingError('not_a_test_purchase', 403);
  }
  if (purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId !== expected.accountId) {
    throw new BillingError('purchase_account_mismatch', 409);
  }
  if (!Array.isArray(purchase.lineItems) || purchase.lineItems.length !== 1) {
    throw new BillingError('unsupported_subscription', 400);
  }
  const item = purchase.lineItems[0];
  if (item?.productId !== expected.productId || item.offerDetails?.basePlanId !== expected.basePlanId) {
    throw new BillingError('unsupported_subscription', 400);
  }
  const state = purchase.subscriptionState;
  // CANCELED is a cancellation of future renewal, not an immediate revocation.
  const active = state === 'SUBSCRIPTION_STATE_ACTIVE'
    || state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' || state === 'SUBSCRIPTION_STATE_CANCELED';
  const expiry = typeof item.expiryTime === 'string' ? Date.parse(item.expiryTime) : NaN;
  if (active && !Number.isFinite(expiry)) throw new BillingError('invalid_subscription_state', 502);
  const ack = purchase.acknowledgementState;
  if (active && ack !== 'ACKNOWLEDGEMENT_STATE_PENDING' && ack !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED') {
    throw new BillingError('invalid_subscription_state', 502);
  }
  return {
    grant: { provider: 'google_play', environment: 'sandbox', expiresAt: Number.isFinite(expiry) ? new Date(expiry).toISOString() : null, active },
    needsAcknowledgement: active && ack === 'ACKNOWLEDGEMENT_STATE_PENDING',
  };
}
