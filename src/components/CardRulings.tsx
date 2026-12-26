import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Modal, Platform, ScrollView, TextInput, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PALETTE, SEMANTIC } from '../theme/tokensV2';
import { findCardRulings, OFFICIAL_FAQ, OFFICIAL_RULES, officialRulingSearch } from '../data/cardRulings';
import { openUrl } from '../utils/openUrl';

type Props = { navigation: any; cardNumber?: string };
/** Reuse one complete rule browser in tutorial and card detail, so there is no
 * navigational dead end; the existing card search route also resolves all art. */
export default function CardRulings({ navigation, cardNumber }: Props) {
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const [allCards, setAllCards] = useState(false);
  const { width } = useWindowDimensions();
  const relatedCount = findCardRulings('', cardNumber).length;
  const scope = allCards ? '' : cardNumber;
  const rows = useMemo(() => findCardRulings(query, scope), [query, scope]);
  const close = () => { setVisible(false); };
  const open = () => { setQuery(''); setAllCards(false); setVisible(true); };
  const openCard = (number: string) => { close(); navigation.navigate('SearchResults', { query: number }); };
  const sourceSearch = () => {
    // Official search understands JP/card identifiers; do not pretend that
    // our Chinese summaries or translations exist on the publisher website.
    const text = query.trim();
    const exactCard = text.normalize('NFKC').match(/^([a-z]+\d+)-?(\d{3})$/i);
    const officialKeyword = scope || (exactCard ? `${exactCard[1]}-${exactCard[2]}` : /[\u3040-\u30ff]/.test(text) ? text : '');
    void openUrl(officialRulingSearch(officialKeyword));
  };
  return <>
    <TouchableOpacity style={styles.entry} onPress={open} accessibilityRole="button" testID="card-rulings-entry">
      <View style={styles.entryBody}>
        <Text style={styles.entryTitle}>卡牌裁定 Q&A</Text>
        <Text style={styles.muted}>{cardNumber ? (relatedCount ? `${relatedCount} 則已查證繁中摘要 · 官方問答` : '尚未收錄本卡繁中摘要 · 仍可查閱官方問答') : `${relatedCount} 則已查證繁中摘要 · 依卡號或名稱查詢`}</Text>
      </View>
      <Text style={styles.arrow}>›</Text>
    </TouchableOpacity>
    <Modal visible={visible} animationType={Platform.OS === 'web' ? 'none' : 'slide'} presentationStyle="fullScreen" onRequestClose={close}>
      <SafeAreaView style={styles.screen} testID="card-rulings-browser">
        <View style={[styles.column, width >= 768 && styles.desktop]}>
          <View style={styles.header}>
            <View style={styles.entryBody}>
              <Text style={styles.heading}>卡牌裁定 Q&A</Text>
              <Text style={styles.muted}>{scope || '全部已收錄裁定'}</Text>
            </View>
            <TouchableOpacity style={styles.control} onPress={close} accessibilityRole="button" accessibilityLabel="關閉卡牌裁定" testID="card-rulings-close"><Text style={styles.accent}>關閉 ✕</Text></TouchableOpacity>
          </View>
          <View style={styles.searchRow}>
            <TextInput value={query} onChangeText={setQuery} placeholder="卡號、卡名、裁定編號、規則關鍵字" placeholderTextColor={SEMANTIC.onBgMuted}
              autoCapitalize="none" autoCorrect={false} accessibilityLabel="搜尋卡牌裁定" style={styles.input} testID="card-rulings-search" />
            {!!query && <TouchableOpacity style={styles.control} onPress={() => setQuery('')} accessibilityRole="button" testID="card-rulings-clear"><Text style={styles.accent}>清除</Text></TouchableOpacity>}
          </View>
          {cardNumber && <TouchableOpacity onPress={() => { setAllCards(!allCards); setQuery(''); }} style={styles.control} accessibilityRole="button" testID="card-rulings-scope"><Text style={styles.accent}>{allCards ? `只看 ${cardNumber}` : '查看全部已收錄裁定'}</Text></TouchableOpacity>}
          <ScrollView style={styles.scroll} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
            <Text style={styles.explainer}>官方日文裁定的獨立繁中摘要（非官方中文版），並非完整問答資料庫。最新裁定與比賽判決以官方來源為準。</Text>
            <View style={styles.links}>
              <TouchableOpacity style={styles.control} onPress={sourceSearch} accessibilityRole="link" testID="card-rulings-official-search"><Text style={styles.accent}>官方裁定搜尋 ↗</Text></TouchableOpacity>
              <TouchableOpacity style={styles.control} onPress={() => void openUrl(OFFICIAL_FAQ)} accessibilityRole="link" testID="card-rulings-official-faq"><Text style={styles.accent}>常見規則 ↗</Text></TouchableOpacity>
              <TouchableOpacity style={styles.control} onPress={() => void openUrl(OFFICIAL_RULES)} accessibilityRole="link" testID="card-rulings-official-rulebook"><Text style={styles.accent}>官方規則書 ↗</Text></TouchableOpacity>
            </View>
            <Text style={styles.muted} testID="card-rulings-result-count">{rows.length} 則摘要</Text>
            {!rows.length && <View style={styles.card} testID="card-rulings-empty">
              <Text style={styles.title}>尚無符合的已收錄摘要</Text>
              <Text style={styles.body}>這不表示官方沒有裁定。請改用卡號或日文卡名，或點選上方的官方裁定搜尋。</Text>
            </View>}
            {rows.map((row) => <View style={styles.card} key={row.id} testID={`card-ruling-${row.id}`}>
              <View style={styles.metaRow}><Text style={styles.accent}>{row.id} · {row.topic}</Text><Text style={styles.muted}>{row.date}</Text></View>
              <Text style={styles.title}>{row.situation}</Text>
              <Text style={styles.body}>{row.resolution}</Text>
              <Text style={styles.muted}>相關卡牌（按卡號開啟卡表）</Text>
              <View style={styles.links}>{row.cards.map((card) => <TouchableOpacity key={card.number} style={styles.chip} accessibilityRole="button" onPress={() => openCard(card.number)} testID={`card-ruling-${row.id}-related-${card.number}`}>
                <Text style={styles.chipLabel}>{card.number} {card.nameZh}</Text>
              </TouchableOpacity>)}</View>
              <TouchableOpacity style={styles.control} accessibilityRole="link" onPress={() => void openUrl(row.source)} testID={`card-ruling-${row.id}-source`}><Text style={styles.accent}>官方原始問答 {row.id} ↗</Text></TouchableOpacity>
              <Text style={styles.muted}>來源核對：{row.verifiedOn}</Text>
            </View>)}
          </ScrollView>
        </View>
      </SafeAreaView>
    </Modal>
  </>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: PALETTE.appBg },
  column: { flex: 1, width: '100%', alignSelf: 'center' }, desktop: { maxWidth: 760 },
  entry: { backgroundColor: PALETTE.appSurface, borderColor: PALETTE.accent + '50', borderWidth: 1, borderRadius: 14, padding: 14, minHeight: 66, flexDirection: 'row', gap: 12, alignItems: 'center', marginBottom: 12 },
  entryBody: { flex: 1, minWidth: 0, gap: 4 }, entryTitle: { color: SEMANTIC.onBg, fontWeight: '700', fontSize: 15 },
  arrow: { fontSize: 24, color: SEMANTIC.brand }, heading: { color: SEMANTIC.onBg, fontSize: 21, fontWeight: '700' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
  searchRow: { flexDirection: 'row', marginHorizontal: 16, gap: 6, alignItems: 'center' },
  input: { flex: 1, color: SEMANTIC.onBg, fontSize: 15, minHeight: 46, backgroundColor: PALETTE.appElev, borderRadius: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: PALETTE.border },
  scroll: { flex: 1 }, list: { paddingHorizontal: 16, paddingVertical: 12, gap: 12, paddingBottom: 40 },
  card: { backgroundColor: PALETTE.appSurface, padding: 14, borderRadius: 12, gap: 10, borderColor: PALETTE.border, borderWidth: 1 },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', gap: 4 },
  title: { color: SEMANTIC.onBg, lineHeight: 22, fontSize: 15, fontWeight: '700' }, body: { color: SEMANTIC.onBg, fontSize: 15, lineHeight: 23 },
  muted: { color: SEMANTIC.onBgMuted, fontSize: 12, lineHeight: 18 }, explainer: { color: SEMANTIC.onBgMuted, fontSize: 13, lineHeight: 19 },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 }, control: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 9 },
  accent: { color: PALETTE.accent2, fontSize: 13, fontWeight: '600', lineHeight: 19 },
  chip: { backgroundColor: PALETTE.appElev, minHeight: 44, borderRadius: 8, justifyContent: 'center', paddingHorizontal: 8, maxWidth: '100%' },
  chipLabel: { color: SEMANTIC.onBg, fontSize: 12, lineHeight: 18 },
});
