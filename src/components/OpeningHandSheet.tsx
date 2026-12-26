import React, { useEffect, useMemo, useState } from 'react';
import { Image, Linking, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { COLORS } from '../constants';
import { useTranslation, type TranslationKey } from '../i18n';
import { deckStats, isDeckLegal, type Deck } from '../utils/deckRules';
import { isOfficialCardImage, type DeckArtworkResolver } from '../utils/officialPrintingImages';
import { OPENING_HAND_SIZE, OPENING_RULE_URL, openingPopulation, drawOpeningHand, probabilityAtLeast, probabilityBoth, type OpeningClass, type OpeningCopy } from '../utils/openingHand';

type Props={deck:Deck|null;classes?:ReadonlyMap<string,OpeningClass>;artworkFor?:DeckArtworkResolver;onClose:()=>void};
type Filter='debut'|'1st'|'2nd'|'spot'|'support'|'selected';
const FILTERS:Filter[]=['debut','1st','2nd','spot','support','selected'];
const labels:Record<Filter,TranslationKey>={debut:'deck_hand_debut','1st':'deck_hand_first','2nd':'deck_hand_second',spot:'deck_hand_spot',support:'deck_hand_support',selected:'deck_hand_selected'};
const percent=(x:number|null)=>x==null?'—':(x*100).toFixed(2)+'%';

export default function OpeningHandSheet({deck,classes,artworkFor,onClose}:Props) {
  const {t}=useTranslation();
  const [hand,setHand]=useState<OpeningCopy[]|null>(null);
  const [attempts,setAttempts]=useState(0);
  const [filter,setFilter]=useState<Filter>('debut');
  const [selected,setSelected]=useState<string[]>([]);
  const [threshold,setThreshold]=useState(1);
  const pool=useMemo(()=>deck?openingPopulation(deck,classes):null,[deck,classes]);
  useEffect(()=>{setHand(null);setAttempts(0);setFilter('debut');setSelected([]);setThreshold(1);},[deck?.id,deck?.updatedAt]);
  const options=useMemo(()=>{
    const unique=new Map<string,{card:OpeningCopy['card'];count:number}>();
    for(const c of pool??[]){const previous=unique.get(c.card.cardNumber);unique.set(c.card.cardNumber,{card:c.card,count:(previous?.count??0)+1});}
    return [...unique.values()];
  },[pool]);
  const matches=(c:OpeningCopy)=>filter==='selected'?selected.includes(c.card.cardNumber):c.kind===filter;
  const unknown=pool?.filter(c=>c.kind==='unknown').length??0;
  const count=pool?.filter(matches).length??0;
  const ready=!!pool&&pool.length>=OPENING_HAND_SIZE;
  const exact=ready&&pool&&(filter!=='selected'||selected.length>0)?probabilityAtLeast(pool.length,count,OPENING_HAND_SIZE,threshold):null;
  const uncertain=filter!=='selected'&&unknown>0;
  const upper=uncertain&&ready&&pool?probabilityAtLeast(pool.length,count+unknown,OPENING_HAND_SIZE,threshold):null;
  const selectedMatch=(c:OpeningCopy)=>selected.includes(c.card.cardNumber);
  const joint=ready&&pool&&selected.length>0?probabilityBoth(pool,c=>c.kind==='debut',selectedMatch,1,threshold):null;
  const jointUpper=unknown>0&&ready&&pool&&selected.length>0?probabilityBoth(pool,c=>c.kind==='debut'||c.kind==='unknown',selectedMatch,1,threshold):null;
  const stats=deck?deckStats(deck):null;
  const retry=()=>{
    if(!pool||!ready)return;
    const next=drawOpeningHand(pool);
    if(next){setHand(next);setAttempts(n=>n+1);}
  };
  if(!deck)return null;
  return <Modal transparent visible={!!deck} animationType="fade" onRequestClose={onClose}>
    <View style={styles.overlay}>
      <View style={styles.panel} testID="opening-hand-sheet" accessibilityViewIsModal>
        <View style={styles.heading}>
          <View style={{flex:1}}><Text style={styles.title}>{t('deck_hand_title')}</Text><Text style={styles.hint}>{deck?.name}</Text></View>
          <TouchableOpacity style={styles.button} accessibilityRole="button" accessibilityLabel={t('common_cancel')} testID="opening-hand-close" onPress={onClose}><Text style={styles.title}>✕</Text></TouchableOpacity>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled">
          <Text style={styles.hint}>{t('deck_hand_intro')}</Text>
          <Text style={styles.subtitle} testID="opening-hand-population">{t('deck_hand_main_count',{count:pool?.length??0,target:stats?.mainTarget??50})}</Text>
          {pool===null?<Text style={styles.warning}>{t('deck_hand_invalid')}</Text>:!ready?<Text style={styles.warning}>{t('deck_hand_short')}</Text>:pool.length!==(stats?.mainTarget??50)?<Text style={styles.warning} testID="opening-hand-incomplete">{t('deck_hand_incomplete')}</Text>:!isDeckLegal(deck)?<Text style={styles.warning}>{t('deck_hand_illegal')}</Text>:null}
          <View style={styles.buttons}>
            <TouchableOpacity style={[styles.primary,!ready&&styles.disabled]} disabled={!ready} accessibilityRole="button" testID="opening-hand-draw" onPress={retry}><Text style={styles.primaryText}>{t(hand?'deck_hand_retry':'deck_hand_draw')}</Text></TouchableOpacity>
            <TouchableOpacity style={styles.button} accessibilityRole="button" testID="opening-hand-reset" onPress={()=>{setHand(null);setAttempts(0);}}><Text style={styles.link}>{t('deck_hand_reset')}</Text></TouchableOpacity>
          </View>
          {hand?<View testID="opening-hand-result">
            <Text style={styles.subtitle} testID="opening-hand-attempts">{t('deck_hand_attempts',{count:attempts})}</Text>
            <Text style={styles.hint} testID="opening-hand-debut-result">{t('deck_hand_drawn_debut',{count:hand.filter(c=>c.kind==='debut').length})}{hand.some(c=>c.kind==='unknown')?' · '+t('deck_hand_unknown',{count:hand.filter(c=>c.kind==='unknown').length}):''}</Text>
            <View style={styles.hand}>
              {hand.map(({card,kind},index)=>{const imageUrl=artworkFor?artworkFor(card):!card.unresolvedPrinting&&isOfficialCardImage(card.exactImageUrl)?card.exactImageUrl:undefined;return <View key={index} style={styles.card} testID={'opening-hand-card-'+index}>
                {imageUrl?<Image source={{uri:imageUrl}} style={styles.image} resizeMode="contain"/>:null}
                <Text style={styles.cardName} numberOfLines={2}>{card.name}</Text>
                <Text style={styles.hint}>{card.cardNumber}</Text>
                <Text style={styles.hint}>{kind==='unknown'?t('deck_hand_unknown',{count:1}):t(labels[kind])}</Text>
              </View>})}
            </View>
          </View>:null}
          <View style={styles.divider}/>
          <Text style={styles.title}>{t('deck_hand_probability')}</Text>
          <Text style={styles.hint}>{t('deck_hand_exact_explain')}</Text>
          <View style={styles.buttons}>{FILTERS.map(f=><TouchableOpacity key={f} style={[styles.chip,filter===f&&styles.selected]} accessibilityRole="button" accessibilityState={{selected:filter===f}} testID={'opening-filter-'+f} onPress={()=>setFilter(f)}><Text style={styles.chipText}>{t(labels[f])}</Text></TouchableOpacity>)}</View>
          {filter==='selected'&&<View>
            <Text style={styles.hint}>{t('deck_hand_select_hint')}</Text>
            {options.map(({card,count})=><TouchableOpacity key={card.cardNumber} accessibilityRole="checkbox" accessibilityState={{checked:selected.includes(card.cardNumber)}} style={[styles.option,selected.includes(card.cardNumber)&&styles.selected]} testID={'opening-select-'+card.cardNumber} onPress={()=>setSelected(s=>s.includes(card.cardNumber)?s.filter(x=>x!==card.cardNumber):[...s,card.cardNumber])}>
              <Text style={styles.chipText}>{selected.includes(card.cardNumber)?'☑':'□'} {card.cardNumber} · {card.name} ×{count}</Text>
            </TouchableOpacity>)}
          </View>}
          <Text style={styles.hint}>{t('deck_hand_threshold')}</Text>
          <View style={styles.buttons}>{Array.from({length:7},(_,i)=>i+1).map(n=><TouchableOpacity key={n} style={[styles.chip,threshold===n&&styles.selected]} accessibilityRole="button" accessibilityState={{selected:threshold===n}} testID={'opening-threshold-'+n} onPress={()=>setThreshold(n)}><Text style={styles.chipText}>{n}</Text></TouchableOpacity>)}</View>
          <Text style={styles.subtitle}>{t('deck_hand_matching',{count,draw:OPENING_HAND_SIZE})}</Text>
          <Text style={styles.probability} testID="opening-hand-probability">{percent(exact)}{upper!=null&&exact!=null&&upper>exact?' – '+percent(upper):''}</Text>
          {uncertain?<Text style={styles.warning} testID="opening-hand-unknown">{t('deck_hand_unknown_range',{count:unknown})}</Text>:null}
          {filter==='selected'&&selected.length===0?<Text style={styles.hint}>{t('deck_hand_select_hint')}</Text>:null}
          {filter==='selected'&&joint!=null?<View style={styles.joint}>
            <Text style={styles.subtitle}>{t('deck_hand_joint',{count:threshold})}</Text>
            <Text style={styles.probability} testID="opening-hand-joint">{percent(joint)}{jointUpper!=null&&jointUpper>joint?' – '+percent(jointUpper):''}</Text>
            {unknown>0?<Text style={styles.warning}>{t('deck_hand_unknown_range',{count:unknown})}</Text>:null}
          </View>:null}
          <TouchableOpacity onPress={()=>Linking.openURL(OPENING_RULE_URL).catch(()=>{})} accessibilityRole="link" style={styles.button}><Text style={styles.link}>{t('deck_hand_rule_source')}</Text></TouchableOpacity>
        </ScrollView>
      </View>
    </View>
  </Modal>;
}
const styles=StyleSheet.create({
 overlay:{flex:1,justifyContent:'center',alignItems:'center',backgroundColor:'rgba(0,0,0,0.65)',padding:12},
 panel:{width:'100%',maxWidth:600,maxHeight:'95%',backgroundColor:COLORS.surface,borderRadius:14,borderWidth:1,borderColor:COLORS.border,padding:14},
 heading:{flexDirection:'row',alignItems:'center',marginBottom:8},
 title:{fontWeight:'700',fontSize:19,color:COLORS.text,marginVertical:4},
 subtitle:{fontWeight:'600',fontSize:15,color:COLORS.text,marginVertical:6},
 hint:{fontSize:13,color:COLORS.textSecondary,lineHeight:19},
 warning:{color:'#f5b95d',fontSize:13,lineHeight:19,marginVertical:6},
 probability:{fontSize:26,fontWeight:'700',color:COLORS.primary,marginVertical:4},
 buttons:{flexDirection:'row',flexWrap:'wrap',gap:7,marginVertical:8,alignItems:'center'},
 button:{padding:10,minHeight:44,justifyContent:'center'},
 primary:{borderRadius:8,backgroundColor:COLORS.primary,padding:12,minHeight:44,justifyContent:'center',flexGrow:1},
 primaryText:{color:'#fff',fontWeight:'700',textAlign:'center'},
 disabled:{opacity:.4},
 link:{color:COLORS.primary,fontWeight:'600'},
 divider:{height:1,backgroundColor:COLORS.border,marginVertical:12},
 chip:{borderRadius:8,borderWidth:1,borderColor:COLORS.border,padding:10,minHeight:44,justifyContent:'center'},
 selected:{borderColor:COLORS.primary,backgroundColor:COLORS.background},
 chipText:{fontSize:14,color:COLORS.text},
 option:{padding:10,minHeight:44,borderRadius:7,borderWidth:1,borderColor:COLORS.border,marginVertical:3,justifyContent:'center'},
 hand:{flexDirection:'row',flexWrap:'wrap',gap:6,marginTop:8},
 card:{width:'31.7%',flexGrow:1,backgroundColor:COLORS.background,borderRadius:6,padding:5,minWidth:90},
 image:{width:'100%',height:96},
 cardName:{fontWeight:'600',fontSize:13,color:COLORS.text},
 joint:{borderTopWidth:1,borderColor:COLORS.border,marginTop:8,paddingTop:8},
});
