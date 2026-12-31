/**
 * Scan result sheet (scan best-match fix 2026-10-15). Pen
 * `docs/pen-scan/holohunter-scan-best-match.pen`: B 最佳結果預覽 (n3W78w),
 * C 已辨識卡片・版本未定 (nHtew), D 找不到相符卡牌 (BrI2U).
 *
 * Pure presentation: every action is a callback, and the only one that adds a card
 * (and uses a scan) is `onAdd`. It disables itself after the first tap so a double tap
 * cannot add or charge twice. No percentage is ever shown — the ranker's score is not
 * a calibrated probability; the sheet shows the evidence that was read instead.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Image, Platform, TouchableOpacity, StyleSheet, ScrollView, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SCAN_TOP_BAR_HEIGHT, useScanTopInset } from './ScanTopBar';
import { convertPrice } from '../constants';
import { FEATURES } from '../config/releaseFlags';
import { useTranslation } from '../i18n';
import { resolveCardDisplayName } from '../utils/cardDisplayName';
import type { ScanPresentation } from '../services/scanPresentation';
import { LOCAL_OCR_EVIDENCE } from '../services/scanPresentation';
import { LOCAL_ART_EVIDENCE } from '../services/localScan';
import { LOCAL_FIRST_SCAN } from '../services/localScanMode';
import { referencePath } from '../services/localArtworkReference';
import type { CardInfo } from '../services/cardRecognition';

export interface ScanMatchSheetProps {
  presentation: ScanPresentation | null;
  onAdd: (card: CardInfo) => void;
  onCorrect: () => void;
  onPickPrinting: () => void;
  onManualSearch: () => void;
  onRetake: () => void;
  /** No-match 「重試」: end this round and start a new capture (v41). */
  onRetry?: () => void;
  onCloudFallback?: () => void;
  preferredCurrency?: string;
  preferredLanguage?: string;
}

export default function ScanMatchSheet({
  presentation,
  onAdd,
  onCorrect,
  onPickPrinting,
  onManualSearch,
  onRetake,
  onRetry,
  onCloudFallback,
  preferredCurrency = 'TWD',
  preferredLanguage = 'zh',
}: ScanMatchSheetProps) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const topInset = useScanTopInset();
  const sheetBounds = { maxHeight: Math.max(0, height - topInset - SCAN_TOP_BAR_HEIGHT), left: insets.left ?? 0, right: insets.right ?? 0 };
  const sheetContent = [styles.sheetContent, { paddingBottom: 28 + (insets.bottom ?? 0) }];
  const [added, setAdded] = useState(false);
  const [artProxy,setArtProxy]=useState(false);
  useEffect(() => { setAdded(false);setArtProxy(false); }, [presentation]);
  if (!presentation) return null;

  const formatPrice = (price: number | null | undefined): string => {
    if (price == null) return t('scan_no_trade');
    if (preferredCurrency === 'JPY') return `¥${price.toLocaleString()}`;
    const { value, symbol } = convertPrice(price, preferredCurrency);
    return value == null ? t('scan_no_trade') : `${symbol}${value.toLocaleString()}`;
  };

  const evidenceText = (card: CardInfo, evidence: string[]): string => evidence
    .map((e) => {
      if (e === LOCAL_ART_EVIDENCE) return t('scan_evidence_local_art');
      if (e === LOCAL_OCR_EVIDENCE) return t('scan_evidence_local');
      if (e.startsWith('cardNumber')) return t('scan_evidence_number', { number: card.cardNumber });
      if (e === 'rarity') return t('scan_evidence_rarity', { rarity: card.rarity });
      if (e.startsWith('character') || e.startsWith('title')) return t('scan_evidence_name');
      return null;
    })
    .filter((x, i, a): x is string => !!x && a.indexOf(x) === i)
    .join(' · ');

  if (presentation.kind === 'best') {
    const { card, evidence, alternatives } = presentation;
    const { primary: name } = resolveCardDisplayName(card, preferredLanguage);
    const why = evidenceText(card, evidence);
    const officialPath=referencePath(card.imageUrl);
    const artworkUri=artProxy&&officialPath&&Platform.OS==='web'?'/api/image?officialPath='+encodeURIComponent(officialPath):card.imageUrl;
    return (
      <ScrollView style={[styles.sheet, sheetBounds]} contentContainerStyle={sheetContent} keyboardShouldPersistTaps="handled" testID="scan-match-best">
        {presentation.suggested ? <View style={{ flexDirection:'row',alignItems:'center',gap:12 }}>
          <Image source={{uri:artworkUri}} onError={()=>{if(officialPath&&Platform.OS==='web'&&!artProxy)setArtProxy(true);}} resizeMode="contain" style={{width:66,height:92}} testID="scan-suggested-art"/>
          <View style={{flex:1}}>
            <Text style={styles.body}>{t('scan_local_recommended_print')}</Text>
            <Text style={styles.name} numberOfLines={2}>{name}</Text>
          </View>
        </View> : <Text style={styles.name} numberOfLines={1}>{name}</Text>}
        <Text style={styles.meta}>{[card.cardNumber, card.rarity, card.series].filter(Boolean).join(' · ')}</Text>
        {FEATURES.sellPrice && !presentation.suggested ? <Text style={styles.price}>{formatPrice(card.sellPrice)}</Text> : null}
        {why ? (
          <View style={styles.evidence} testID="scan-match-evidence">
            <Text style={styles.evidenceText}>{t('scan_match_evidence', { evidence: why })}</Text>
          </View>
        ) : null}
        <TouchableOpacity
          style={[styles.primary, added && styles.disabled]}
          disabled={added}
          onPress={() => { if (added) return; setAdded(true); onAdd(card); }}
          accessibilityRole="button"
          testID="scan-match-add"
        >
          <Text style={styles.primaryText}>{t(LOCAL_FIRST_SCAN && presentation.source === 'local_ocr' ? 'scan_local_add' : 'scan_match_add')}</Text>
        </TouchableOpacity>
        <View style={styles.secondaryRow}>
          <TouchableOpacity onPress={alternatives.length ? onCorrect : onManualSearch} disabled={added} testID="scan-match-correct">
            <Text style={styles.link}>{t('scan_match_correct')}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onRetake} disabled={added} testID="scan-match-retake">
            <Text style={styles.muted}>{t('scan_match_retake')}</Text>
          </TouchableOpacity>
        </View>
        {presentation.rankedPreview && onCloudFallback ? (
          <TouchableOpacity style={styles.secondary} onPress={onCloudFallback} disabled={added} accessibilityRole="button" testID="scan-match-cloud">
            <Text style={styles.secondaryText}>{t('scan_cloud_fallback')}</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    );
  }

  if (presentation.kind === 'identity') {
    const { card } = presentation;
    const { primary: name } = resolveCardDisplayName(card, preferredLanguage);
    return (
      <ScrollView style={[styles.sheet, sheetBounds]} contentContainerStyle={sheetContent} keyboardShouldPersistTaps="handled" testID="scan-match-identity">
        <Text style={styles.title}>{t('scan_identity_title', { name, number: card.cardNumber })}</Text>
        {/* v42: only 請選擇卡片版本 — how the identity was resolved (e.g. a number/name
            conflict) is kept in the local diagnostics log, never shown here. */}
        <Text style={styles.body} testID={presentation.numberCorrected ? 'scan-match-number-corrected' : undefined}>
          {t('scan_identity_body')}
        </Text>
        <View style={styles.pill}><Text style={styles.pillText}>{t('scan_identity_price')}</Text></View>
        <TouchableOpacity style={styles.primary} onPress={onPickPrinting} testID="scan-match-pick">
          <Text style={styles.primaryText}>{t('scan_identity_pick')}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondary} onPress={onManualSearch} testID="scan-match-manual">
          <Text style={styles.secondaryText}>{t('scan_match_manual')}</Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  const hasLocalSuggestions = LOCAL_FIRST_SCAN && presentation.source === 'local_ocr' && presentation.suggestions.length > 0;
  // v42: one short line — 辨識失敗，請再試一次. Why it failed (no number read, number
  // not in the catalogue, number/name conflict, low evidence) is in the local
  // diagnostics log only (presentation.reason), not on screen.
  return (
    <ScrollView style={[styles.sheet, sheetBounds]} contentContainerStyle={sheetContent} keyboardShouldPersistTaps="handled" testID="scan-match-none">
      <Text style={styles.title}>{t(hasLocalSuggestions ? 'scan_local_candidates_title' : 'scan_failed_title')}</Text>
      {hasLocalSuggestions ? (
        <TouchableOpacity style={styles.primary} onPress={onCorrect} accessibilityRole="button" testID="scan-match-suggestions">
          <Text style={styles.primaryText}>{t('scan_none_suggestions', { count: presentation.suggestions.length })}</Text>
        </TouchableOpacity>
      ) : null}
      {/* v41: a short reason + 重試／取消 (same pair as the service-failure panel).
          重試 starts a new capture; 取消 ends this round (nothing sent, nothing used). */}
      {onCloudFallback ? (
        <TouchableOpacity style={styles.secondary} onPress={onCloudFallback} accessibilityRole="button" testID="scan-match-cloud">
          <Text style={styles.secondaryText}>{t('scan_cloud_fallback')}</Text>
        </TouchableOpacity>
      ) : null}
      <TouchableOpacity style={hasLocalSuggestions ? styles.secondary : styles.primary} onPress={onRetry ?? onRetake} accessibilityRole="button" testID="scan-match-retry">
        <Text style={styles.primaryText}>{t('scan_retry_recognition')}</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.secondary} onPress={onRetake} accessibilityRole="button" testID="scan-match-cancel">
        <Text style={styles.secondaryText}>{t('scan_service_cancel')}</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={onManualSearch} testID="scan-match-manual">
        <Text style={styles.link}>{t('scan_match_manual')}</Text>
      </TouchableOpacity>
      {presentation.suggestions.length && !hasLocalSuggestions ? (
        <TouchableOpacity onPress={onCorrect} testID="scan-match-suggestions">
          <Text style={styles.link}>{t('scan_none_suggestions', { count: presentation.suggestions.length })}</Text>
        </TouchableOpacity>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: '#14111C', borderTopLeftRadius: 24, borderTopRightRadius: 24,
    flexGrow: 0,
  },
  sheetContent: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 28, gap: 12 },
  name: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' },
  meta: { color: '#A79FBA', fontSize: 13 },
  price: { color: '#F4C26B', fontSize: 15, fontWeight: '700' },
  evidence: { alignSelf: 'flex-start', backgroundColor: '#1F2A22', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  evidenceText: { color: '#B9E8C8', fontSize: 12 },
  title: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  body: { color: '#A79FBA', fontSize: 13, lineHeight: 19 },
  pill: { alignSelf: 'flex-start', backgroundColor: '#2A2438', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  pillText: { color: '#D8D2E6', fontSize: 12 },
  primary: { height: 48, borderRadius: 12, backgroundColor: '#E5487F', alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  secondary: { height: 48, borderRadius: 12, backgroundColor: '#2A2438', alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: '#D8D2E6', fontSize: 15, fontWeight: '700' },
  secondaryRow: { flexDirection: 'row', justifyContent: 'space-between' },
  link: { color: '#C9B8FF', fontSize: 14, paddingVertical: 4 },
  muted: { color: '#8E879E', fontSize: 14, paddingVertical: 4 },
});
