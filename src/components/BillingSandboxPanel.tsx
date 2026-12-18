import React, { useEffect, useState } from 'react';
import { Alert, Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTranslation } from '../i18n';
import { PALETTE, SEMANTIC } from '../theme/tokensV2';
import { useAuthStore } from '../store/authStore';
import {
  doSandboxSubscription, getSandboxMonthlyPrice, refreshBillingSandbox,
  sandboxUnlimitedScan, SCAN_BILLING_SANDBOX_ENABLED, useBillingSandboxStore,
} from '../store/billingSandboxStore';
import type { BillingStatus } from '../services/scanBilling';

const texts = {
  zh: {
    title: '無限掃卡（測試沙盒）', active: '不限次數掃卡已開通', inactive: '目前使用免費掃卡額度',
    limited: '這個 HoloHunter 帳號尚未開放訂閱測試。', loading: '正在確認 Google Play 測試方案…',
    unavailable: '目前無法取得方案，請確認登入測試帳號及 Google Play 設定。',
    signIn: '請先登入已授權的 HoloHunter 測試帳號。', plan: '無限掃卡，按月自動續訂。可隨時在 Google Play 取消續訂。',
    buy: '測試訂閱', restore: '恢復購買', manage: 'Google Play 管理訂閱', retry: '重新載入方案',
    testOnly: '只使用 Google Play 測試付款方式。若未看到「測試」付款方式，請返回，不要付款。',
    confirm: '開啟測試結帳', cancel: '取消', busy: '正在確認交易…',
    statuses: {
      active: '已確認訂閱，掃卡不受免費額度限制。',
      pending: '付款尚待確認。交易完成後可點「恢復購買」。',
      cancelled: '已取消本次結帳。',
      none: '此 Play 帳號沒有可還原的訂閱。',
      unavailable: '無法確認訂閱。請檢查測試帳號是否正確，再點「恢復購買」。',
    } satisfies Record<BillingStatus, string>,
  },
  ja: {
    title: '無制限スキャン（テスト環境）', active: '無制限スキャンが有効です', inactive: '無料スキャン枠を利用中',
    limited: 'この HoloHunter アカウントは購読テストの対象外です。', loading: 'Google Play のテストプランを確認中…',
    unavailable: 'プランを取得できません。テストアカウントと Google Play の設定をご確認ください。',
    signIn: '許可された HoloHunter テストアカウントでログインしてください。',
    plan: '無制限にスキャンできます。毎月自動更新。Google Play でいつでも更新を停止できます。',
    buy: 'テスト購読', restore: '購入を復元', manage: 'Google Play で購読を管理', retry: 'プランを再読み込み',
    testOnly: 'Google Play のテスト用支払い方法だけを使用してください。表示されない場合は購入せず戻ってください。',
    confirm: 'テスト購入画面を開く', cancel: 'キャンセル', busy: '取引を確認中…',
    statuses: {
      active: '購読が確認され、スキャンの回数制限が解除されました。',
      pending: '支払い確認中です。完了後に「購入を復元」を選んでください。',
      cancelled: '購入をキャンセルしました。',
      none: 'この Play アカウントに復元できる購読はありません。',
      unavailable: '購読を確認できません。テストアカウントを確認して「購入を復元」を選んでください。',
    } satisfies Record<BillingStatus, string>,
  },
};

export default function BillingSandboxPanel() {
  const { language } = useTranslation();
  const l = language === 'ja' ? texts.ja : texts.zh;
  const snapshot = useBillingSandboxStore((s) => s.snapshot);
  const checkedAt = useBillingSandboxStore((s) => s.checkedAt);
  const unavailable = useBillingSandboxStore((s) => s.unavailable);
  const busy = useBillingSandboxStore((s) => s.busy);
  const owner = useAuthStore((s) => s.isAuthenticated ? s.user?.internalId : undefined);
  const entitled = sandboxUnlimitedScan();
  const product = snapshot?.googlePlay?.productId;
  const plan = snapshot?.googlePlay?.basePlanId;
  const [price, setPrice] = useState<string | null>(null);
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [pricing, setPricing] = useState(false);
  const [priceLoad, setPriceLoad] = useState(0);
  useEffect(() => { setStatus(null); }, [owner]);
  useEffect(() => {
    setPrice(null);
    if (!owner || !product || !plan) return;
    let current = true;
    setPricing(true);
    void getSandboxMonthlyPrice().then((result) => {
      if (current) {
        setPrice(result);
        setPricing(false);
      }
    });
    return () => { current = false; };
  }, [owner, product, plan, priceLoad]);

  if (!SCAN_BILLING_SANDBOX_ENABLED) return null;
  const transact = (action: 'purchase' | 'restore') => {
    const previous = useAuthStore.getState().user?.internalId;
    void doSandboxSubscription(action).then((outcome) => {
      if (previous === useAuthStore.getState().user?.internalId) setStatus(outcome);
    });
  };
  const purchase = () => Alert.alert(l.title, l.testOnly, [
    { text: l.cancel, style: 'cancel' },
    { text: l.confirm, onPress: () => transact('purchase') },
  ]);
  const manage = () => {
    const root = 'https://play.google.com/store/account/subscriptions';
    const url = product ? root + '?sku=' + encodeURIComponent(product) + '&package=com.dicoge.holohunter' : root;
    void Linking.openURL(url).catch(() => setStatus('unavailable'));
  };
  const retry = () => {
    setStatus(null);
    void refreshBillingSandbox().then(() => setPriceLoad((count) => count + 1));
  };
  const priceLabel = price ? (language === 'ja' ? `月額 ${price}` : `${price}／月`) : null;
  const summary = !owner ? l.signIn : unavailable ? l.unavailable : !checkedAt ? l.loading
    : !product && !entitled ? l.limited : entitled ? l.active : l.inactive;

  return (
    <View style={styles.card} testID="billing-sandbox-panel">
      <Text style={styles.title}>{l.title}</Text>
      <Text style={styles.hint}>{summary}</Text>
      {!!product && <Text style={styles.hint}>{l.plan}</Text>}
      {!!product && !entitled && (
        <Text style={styles.hint} testID="billing-store-price">
          {priceLabel ?? (pricing ? l.loading : l.unavailable)}
        </Text>
      )}
      {!!product && !entitled && !!priceLabel && (
        <Action
          text={l.buy} onPress={purchase} testID="billing-test-purchase"
          disabled={busy || status === 'pending'}
        />
      )}
      {!!product && <Action text={l.restore} onPress={() => transact('restore')} disabled={busy} testID="billing-restore" />}
      {!!product && <Action text={l.manage} onPress={manage} testID="billing-manage" />}
      {!!owner && (unavailable || (!price && !pricing && !!product)) && (
        <Action text={l.retry} onPress={retry} disabled={busy} testID="billing-retry" />
      )}
      {(busy || status) && (
        <Text style={styles.hint} testID="billing-status" accessibilityLiveRegion="polite">
          {busy ? l.busy : status ? l.statuses[status] : ''}
        </Text>
      )}
    </View>
  );
}

function Action({ text, onPress, disabled, testID }: {
  text: string; onPress: () => void; disabled?: boolean; testID: string;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button" onPress={onPress} testID={testID} disabled={disabled}
      style={[styles.button, disabled && { opacity: 0.5 }]}
    >
      <Text style={styles.action}>{text}</Text>
    </TouchableOpacity>
  );
}
const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: PALETTE.border, borderRadius: 16, padding: 14, gap: 8, marginBottom: 14 },
  title: { fontSize: 16, fontWeight: '700', color: SEMANTIC.onBg },
  hint: { fontSize: 13, lineHeight: 19, color: SEMANTIC.onBgDim },
  action: { fontSize: 14, fontWeight: '600', color: PALETTE.accent2 },
  button: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: PALETTE.border, borderRadius: 12, paddingHorizontal: 12 },
});
