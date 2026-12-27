import { AppState, Platform } from 'react-native';
import { useEffect } from 'react';
import { create } from 'zustand';
import { useAuthStore } from './authStore';
import {
  checkoutPlaySubscription, fetchBillingSnapshot, hasLiveScanEntitlement,
  processPlayEvidence, resolveBillingSandboxApi,
  type BillingSnapshot, type PlayBillingBridge, type BillingStatus,
} from '../services/scanBilling';

const SANDBOX_API = resolveBillingSandboxApi(
  Platform.OS,
  process.env.EXPO_PUBLIC_BILLING_SANDBOX,
  process.env.EXPO_PUBLIC_BILLING_SANDBOX_API_URL,
  process.env.EXPO_PUBLIC_API_BASE_URL,
);
export const SCAN_BILLING_SANDBOX_ENABLED = SANDBOX_API !== null;

type Store = {
  snapshot: BillingSnapshot | null;
  checkedAt: number;
  owner: string | null;
  busy: boolean;
  unavailable: boolean;
};
const initial: Store = { snapshot: null, checkedAt: 0, owner: null, busy: false, unavailable: false };
export const useBillingSandboxStore = create<Store>(() => initial);
let epoch = 0;
let refreshInFlight: Promise<void> | null = null;

function nativeBridge(): PlayBillingBridge | null {
  if (!SANDBOX_API) return null;
  try {
    const core = require('expo-modules-core') as unknown as {
      requireOptionalNativeModule?: (name: string) => PlayBillingBridge | null;
    };
    const bridge = core.requireOptionalNativeModule?.('HoloHunterPlayBilling');
    return bridge && typeof bridge.purchaseMonthly === 'function' &&
      typeof bridge.listPurchases === 'function' && typeof bridge.getMonthlyOffer === 'function'
      ? bridge : null;
  } catch {
    return null;
  }
}
function context() {
  const { session, user, isAuthenticated } = useAuthStore.getState();
  return isAuthenticated && session && user?.internalId
    ? { session, owner: user.internalId }
    : null;
}

export function sandboxUnlimitedScan(now = Date.now()): boolean {
  if (!SANDBOX_API) return false;
  const { owner, snapshot, checkedAt } = useBillingSandboxStore.getState();
  return !!(owner && context()?.owner === owner && hasLiveScanEntitlement(snapshot, checkedAt, now));
}

function beginRequest() {
  const c = context();
  if (!SANDBOX_API || !c) return null;
  const api = SANDBOX_API;
  const request = ++epoch;
  const stillCurrent = () => {
    const now = context();
    return request === epoch && c.owner === now?.owner && c.session === now.session;
  };
  return {
    ...c, stillCurrent,
    read: async (purchaseToken?: string) => {
      if (!stillCurrent()) throw new Error('billing_session_changed');
      const snapshot = await fetchBillingSnapshot({ api, session: c.session, purchaseToken });
      if (!stillCurrent()) throw new Error('billing_session_changed');
      useBillingSandboxStore.setState({ snapshot, checkedAt: Date.now(), owner: c.owner, unavailable: false });
      return snapshot;
    },
  };
}

export function refreshBillingSandbox(): Promise<void> {
  if (!SANDBOX_API || !context() || useBillingSandboxStore.getState().busy) return Promise.resolve();
  if (refreshInFlight) return refreshInFlight;
  const request = beginRequest();
  if (!request) return Promise.resolve();
  const refresh = request.read().then(() => undefined, () => {
    if (request.stillCurrent()) {
      // Do not let an offline or invalid response authorize new scans.
      useBillingSandboxStore.setState({ snapshot: null, checkedAt: 0, unavailable: true });
    }
  }).finally(() => { if (refreshInFlight === refresh) refreshInFlight = null; });
  refreshInFlight = refresh;
  return refresh;
}

export async function getSandboxMonthlyPrice(): Promise<string | null> {
  const offer = useBillingSandboxStore.getState().snapshot?.googlePlay;
  if (!offer || useBillingSandboxStore.getState().owner !== context()?.owner) return null;
  try {
    return (await nativeBridge()?.getMonthlyOffer(offer.productId, offer.basePlanId))?.formattedPrice || null;
  } catch {
    return null;
  }
}

export async function doSandboxSubscription(action: 'purchase' | 'restore'): Promise<BillingStatus> {
  if (useBillingSandboxStore.getState().busy) return 'unavailable';
  const native = nativeBridge();
  const request = native && beginRequest();
  if (!request) return 'unavailable';
  useBillingSandboxStore.setState({ busy: true });
  try {
    const snapshot = await request.read();
    if (sandboxUnlimitedScan()) return 'active';
    const offer = snapshot.googlePlay;
    if (!offer) return 'unavailable';
    if (action === 'restore') {
      const purchases = await native.listPurchases(offer.productId);
      return processPlayEvidence(purchases, request.read);
    }
    return checkoutPlaySubscription(native, offer, request.read, request.stillCurrent);
  } catch {
    return 'unavailable';
  } finally {
    if (request.stillCurrent()) useBillingSandboxStore.setState({ busy: false });
  }
}

export function useInstallSandboxBilling(): void {
  // Initial launch and auth/session changes, then periodic and foreground reads.
  // No persistent premium flag is ever written to device storage.
  const session = useAuthStore((state) => state.session);
  const owner = useAuthStore((state) => state.user?.internalId);
  const ready = useAuthStore((state) => state.hasHydrated && state.isAuthenticated);
  useBillingLifecycle(session, owner, ready);
}

function useBillingLifecycle(session: string | null, owner: string | undefined, ready: boolean) {
  useEffect(() => {
    if (!SANDBOX_API) return;
    ++epoch;
    refreshInFlight = null;
    useBillingSandboxStore.setState(initial);
    if (!ready || !owner || !session) return;
    void refreshBillingSandbox();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshBillingSandbox();
    });
    const periodic = setInterval(() => {
      if (AppState.currentState === 'active') void refreshBillingSandbox();
    }, 60_000);
    return () => {
      ++epoch;
      refreshInFlight = null;
      sub.remove();
      clearInterval(periodic);
      useBillingSandboxStore.setState(initial);
    };
  }, [owner, ready, session]);
}
