import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, Platform, ScrollView, Share, StyleSheet, Text,
  TextInput, TouchableOpacity, View,
} from 'react-native';
import DeckQrCamera from './DeckQrCamera';
import { compactDeckText, createDeckQr, QR_PREFIX } from '../utils/deckQr';
import { COLORS } from '../constants';
import { useTranslation } from '../i18n';
import { resolveApiBase } from '../services/authStrategy';
import { deckStats, type Deck, type DeckZone } from '../utils/deckRules';
import type { CardDatabase } from '../utils/deckCardData';
import type { ImportedDeckDraft } from '../utils/tournamentDeckImport';
import {
  decodePortableDeck, DeckTransferError, draftFromDeckLog, encodePortableDeck,
  parseDeckLogCode, type DeckLogPayload,
} from '../utils/deckTransfer';

export type TransferDraft = Omit<ImportedDeckDraft, 'origin'> & { origin?: ImportedDeckDraft['origin'] };
export type TransferMode = 'import' | 'share' | null;
const ZONES: DeckZone[] = ['oshi', 'main', 'yell'];

interface Props {
  mode: TransferMode;
  catalog: CardDatabase | null;
  existingNames: string[];
  shareDeck: Deck | null;
  onImport: (draft: TransferDraft) => void;
  onClose: () => void;
}

export default function DeckTransferSheet({ mode, catalog, existingNames, shareDeck, onImport, onClose }: Props) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const [preview, setPreview] = useState<TransferDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [scanning, setScanning] = useState(false);
  const scanningRef=useRef(false);
  const generation = useRef(0);
  const confirmedGeneration = useRef(-1);
  const inFlight = useRef<AbortController | null>(null);
  // A dismissed sheet or new input must never accept an older network result.
  useEffect(() => {
    generation.current++;
    inFlight.current?.abort();
    inFlight.current = null;
    setInput(''); setPreview(null); setBusy(false); setError(''); setCopied(false); setShowQr(false); setScanning(false); scanningRef.current=false;
    return () => { generation.current++; inFlight.current?.abort(); };
  }, [mode]);
  const shareText = shareDeck ? encodePortableDeck(shareDeck) : '';

  const qr = useMemo(() => {
    const compact=shareDeck && showQr ? compactDeckText(shareDeck):null;
    return compact ? createDeckQr(compact) : null;
  },[shareDeck,showQr]);

  function scanned(data:string) {
    if(!scanningRef.current)return;
    scanningRef.current=false; setScanning(false);
    if(typeof data!=='string'||data.length>32768||(!data.startsWith(QR_PREFIX)&&!parseDeckLogCode(data))){
      setError(t('deck_qr_invalid'));return;
    }
    editInput(data);
  }

  function cameraError(){
    scanningRef.current=false; setScanning(false); setError(t('deck_qr_camera_error'));
  }

  function handleError(err: unknown) {
    if (err instanceof DeckTransferError) {
      switch (err.code) {
        case 'CATALOG': return t('deck_transfer_catalog_error', { detail: err.message });
        case 'PRINTING': return t('deck_transfer_print_error', { detail: err.message });
        case 'ZONE': return t('deck_transfer_zone_error', { detail: err.message });
        case 'DUPLICATE': return t('deck_transfer_duplicate_error', { detail: err.message });
        default: return t('deck_transfer_invalid');
      }
    }
    return t('deck_transfer_network');
  }

  async function prepare() {
    if (inFlight.current || !catalog) return;
    const current = ++generation.current;
    const controller = new AbortController();
    inFlight.current = controller;
    setPreview(null); setError(''); setBusy(true);
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const trimmed = input.trim();
      const code = parseDeckLogCode(trimmed);
      let draft: TransferDraft;
      if (code) {
        const api = resolveApiBase({ platformOS: Platform.OS,
          webOrigin: typeof window !== 'undefined' ? window.location?.origin ?? null : null,
          envOverride: process.env.EXPO_PUBLIC_API_BASE_URL });
        const res = await fetch(api + '/decklog?code=' + encodeURIComponent(code), { signal: controller.signal });
        if (!res.ok) {
          if (generation.current === current) {
            setError(res.status === 429 ? t('deck_transfer_rate_limited')
              : res.status === 404 || res.status === 422 || res.status === 400 ? t('deck_transfer_invalid_deck')
              : t('deck_transfer_network'));
          }
          return;
        }
        const payload = await res.json() as DeckLogPayload;
        if (payload?.code !== code) throw new DeckTransferError('DECKLOG', 'wrong code');
        draft = draftFromDeckLog(payload, catalog.cards, catalog.priceRecords, existingNames);
      } else {
        draft = decodePortableDeck(trimmed, catalog.cards, existingNames);
      }
      if (generation.current === current) setPreview(draft);
    } catch (e) {
      if (generation.current === current) setError(handleError(e));
    } finally {
      clearTimeout(timer);
      if (generation.current === current) { setBusy(false); inFlight.current = null; }
    }
  }

  function editInput(text: string) {
    generation.current++;
    inFlight.current?.abort();
    inFlight.current = null;
    setInput(text); setPreview(null); setError(''); setBusy(false);
  }

  function confirm() {
    if (!preview || confirmedGeneration.current === generation.current) return;
    confirmedGeneration.current = generation.current;
    const value = preview;
    setPreview(null);
    onImport(value);
  }

  async function share() {
    try {
      if (Platform.OS === 'web') {
        if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
          setError(t('deck_transfer_select_fallback'));
          return;
        }
        await navigator.clipboard.writeText(shareText);
        setCopied(true);
      } else {
        await Share.share({ message: shareText });
      }
    } catch { setError(t('deck_transfer_select_fallback')); }
  }

  const zoneLabels: Record<DeckZone, string> = {
    oshi: t('deck_zone_oshi'), main: t('deck_zone_main'), yell: t('deck_zone_yell'),
  };
  const previewStats = preview && deckStats({ ...preview, id: 'preview', updatedAt: '' });
  return (
    <Modal visible={mode !== null} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} accessibilityViewIsModal testID="deck-transfer-sheet">
          <View style={styles.header}>
            <Text style={styles.title}>{t(mode === 'share' ? 'deck_transfer_share' : 'deck_transfer_import')}</Text>
            <TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel={t('common_cancel')} testID="deck-transfer-close">
              <Text style={styles.close}>✕</Text>
            </TouchableOpacity>
          </View>
          {mode === 'share' ? (
            <>
              <Text style={styles.hint}>{t('deck_transfer_share_hint')}</Text>
              <TouchableOpacity style={styles.action} onPress={()=>setShowQr(v=>!v)} testID="deck-transfer-qr-toggle" accessibilityRole="button">
                <Text style={styles.actionLabel}>{t(showQr?'deck_qr_show_text':'deck_qr_show')}</Text>
              </TouchableOpacity>
              {showQr ? (qr ? <View style={{alignItems:'center'}} testID="deck-transfer-qr-result">
                <Image source={{uri:qr.uri}} style={{width:Math.min(qr.width,300),height:Math.min(qr.width,300)}} resizeMode="contain" accessibilityLabel={t('deck_qr_show')} testID="deck-transfer-qr-image"/>
              </View>:<Text style={styles.error}>{t('deck_qr_too_large')}</Text>):null}
              {!showQr || !qr ? <TextInput multiline editable={false} value={shareText} style={styles.shareText} selectTextOnFocus
                accessibilityLabel={t('deck_transfer_share')} testID="deck-transfer-share-code" /> : null}
              {error ? <Text style={styles.error}>{error}</Text> : null}
              {copied ? <Text style={styles.success}>{t('deck_transfer_copied')}</Text> : null}
              <TouchableOpacity style={styles.action} accessibilityRole="button" onPress={share} testID="deck-transfer-copy">
                <Text style={styles.actionLabel}>{t(Platform.OS === 'web' ? 'deck_transfer_copy' : 'deck_transfer_share')}</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.hint}>{t('deck_transfer_import_hint')}</Text>
              <TouchableOpacity style={styles.action} onPress={()=>{scanningRef.current=!scanning;setScanning(!scanning);setError('');}} testID="deck-transfer-scan-qr" accessibilityRole="button">
                <Text style={styles.actionLabel}>{t(scanning?'deck_qr_cancel':'deck_qr_scan')}</Text>
              </TouchableOpacity>
              {scanning ? <DeckQrCamera onRead={scanned} onError={cameraError}/> : null}
              <TextInput value={input} onChangeText={editInput} multiline autoCapitalize="none" autoCorrect={false}
                maxLength={32768} style={styles.importText} placeholder={t('deck_transfer_placeholder')}
                placeholderTextColor={COLORS.textSecondary} testID="deck-transfer-input"
                accessibilityLabel={t('deck_transfer_placeholder')} />
              <TouchableOpacity style={[styles.action, (!input.trim() || busy || !catalog) && styles.disabled]}
                disabled={!input.trim() || busy || !catalog || scanning} onPress={prepare} accessibilityRole="button" testID="deck-transfer-preview">
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.actionLabel}>{t('deck_transfer_preview')}</Text>}
              </TouchableOpacity>
              {error ? <Text accessibilityRole="alert" style={styles.error} testID="deck-transfer-error">{error}</Text> : null}
              {preview && previewStats && (
                <View style={styles.preview} testID="deck-transfer-result">
                  <Text style={styles.title}>{preview.name}</Text>
                  <Text style={styles.hint}>{previewStats.oshi}/{previewStats.oshiTarget} · {previewStats.main}/{previewStats.mainTarget} · {previewStats.yell}/{previewStats.yellTarget}</Text>
                  {preview.defaultedPrintings > 0 && <Text style={styles.hint}>{t('deck_transfer_defaulted', { count: preview.defaultedPrintings })}</Text>}
                  {preview.unresolvedPrintings > 0 && <Text style={styles.hint}>{t('deck_transfer_unresolved', { count: preview.unresolvedPrintings })}</Text>}
                  <ScrollView style={styles.previewList}>
                    {ZONES.map((zone) => (
                      <View key={zone}>
                        <Text style={styles.section}>{zoneLabels[zone]}</Text>
                        {preview[zone].map(({ card, qty }) => (
                          <Text key={card.id} style={styles.hint}>{qty} × {card.cardNumber} {card.name} · {card.unresolvedPrinting ? t('deck_printing_unresolved') : card.printingLabel || card.printing}{card.sourceVersion ? ' · ' + t('deck_printing_source', { source: card.sourceVersion }) : ''}</Text>
                        ))}
                      </View>
                    ))}
                  </ScrollView>
                  <TouchableOpacity style={styles.action} onPress={confirm} accessibilityRole="button" testID="deck-transfer-confirm">
                    <Text style={styles.actionLabel}>{t('deck_transfer_confirm')}</Text>
                  </TouchableOpacity>
                </View>
              )}
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.65)', padding: 14 },
  sheet: { width: '100%', maxWidth: 520, maxHeight: '94%', backgroundColor: COLORS.surface, borderColor: COLORS.border, borderWidth: 1, borderRadius: 14, padding: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  title: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  close: { color: COLORS.text, fontSize: 20, padding: 8 },
  hint: { color: COLORS.textSecondary, fontSize: 13, lineHeight: 19, marginBottom: 6 },
  importText: { minHeight: 76, maxHeight: 100, color: COLORS.text, backgroundColor: COLORS.background, borderColor: COLORS.border, borderWidth: 1, borderRadius: 8, padding: 10, marginVertical: 8, textAlignVertical: 'top' },
  shareText: { minHeight: 170, maxHeight: 240, color: COLORS.text, backgroundColor: COLORS.background, borderColor: COLORS.border, borderWidth: 1, borderRadius: 8, padding: 10, marginVertical: 8, textAlignVertical: 'top' },
  action: { borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.primary, padding: 12, marginVertical: 6, minHeight: 44 },
  actionLabel: { color: '#fff', fontWeight: '700' },
  disabled: { opacity: 0.45 },
  error: { color: COLORS.error, fontSize: 14, marginVertical: 6 },
  success: { color: COLORS.success, fontSize: 14, marginVertical: 6 },
  preview: { flexShrink: 1, marginTop: 8, borderTopWidth: 1, borderColor: COLORS.border, paddingTop: 8 },
  previewList: { maxHeight: 180, flexShrink: 1 },
  section: { color: COLORS.text, fontWeight: '600', marginTop: 6 },
});
