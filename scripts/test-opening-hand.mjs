#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://holohunter.dicoge.com/',pretendToBeVisual:true});
globalThis.window=dom.window;globalThis.document=dom.window.document;
for(const key of Object.getOwnPropertyNames(dom.window)){if(key in globalThis)continue;try{globalThis[key]=dom.window[key]}catch{}}
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;class NoopResizeObserver{observe(){}unobserve(){}disconnect(){}}
globalThis.ResizeObserver=NoopResizeObserver;dom.window.ResizeObserver=NoopResizeObserver;
Object.defineProperty(document.documentElement,'clientWidth',{value:390,configurable:true});
Object.defineProperty(document.documentElement,'clientHeight',{value:844,configurable:true});

const {openingPopulation,drawOpeningHand,probabilityAtLeast,probabilityBoth,openingClasses}=await import('../src/utils/openingHand.ts');
const {adaptDatabase}=await import('../src/utils/deckCardData.ts');
const {cardsFromDecklog}=await import('../src/utils/tournamentReport.ts');
const {draftFromDeckLog}=await import('../src/utils/deckTransfer.ts');
const raw=JSON.parse(fs.readFileSync('public/data/database.json','utf8'));
const db=adaptDatabase(Object.values(raw.cards));
const source=JSON.parse(fs.readFileSync('scripts/fixtures/decklog-x9552-art-slots.json','utf8')).deck;
const draft=draftFromDeckLog({code:'X9552',title:'Opening test',cards:cardsFromDecklog(source)},db.cards,db.priceRecords,[]);
const deck={...draft,id:'opening-test',updatedAt:'2026-12-26T09:30:00Z'};
const pool=openingPopulation(deck,db.openingHandClasses);
assert.equal(pool.length,50);
assert.ok(pool.some(c=>c.kind==='debut'));
assert.ok(pool.some(c=>c.kind==='support'));
assert.ok(pool.every(c=>!deck.oshi.some(s=>s.card.cardNumber===c.card.cardNumber)&&!deck.yell.some(s=>s.card.cardNumber===c.card.cardNumber)));
const before=JSON.stringify(pool);
const sample=drawOpeningHand(pool,7,()=>0);
assert.equal(sample.length,7);
assert.equal(before,JSON.stringify(pool));
assert.ok(sample.every(c=>pool.includes(c)));
for(const card of new Set(sample.map(c=>c.card.id)))assert.ok(sample.filter(c=>c.card.id===card).length<=pool.filter(c=>c.card.id===card).length);
assert.equal(drawOpeningHand(pool.slice(0,6),7),null);
assert.equal(drawOpeningHand(pool,7,()=>1),null);
assert.equal(openingPopulation({...deck,main:[{...deck.main[0],qty:-1}]},db.openingHandClasses),null);
assert.equal(openingPopulation({...deck,main:deck.oshi},db.openingHandClasses),null);
assert.equal(openingPopulation({...deck,main:[]},db.openingHandClasses).length,0);
// Boundaries and independent brute-force population enumeration (choose 3 of 6).
assert.equal(probabilityAtLeast(50,0,7,1),0);
assert.equal(probabilityAtLeast(50,50,7,7),1);
assert.equal(probabilityAtLeast(50,12,7,0),1);
assert.equal(probabilityAtLeast(6,4,7,1),null);
assert.equal(probabilityAtLeast(50,5,7,6),0);
assert.equal(probabilityAtLeast(50,1,7,1),7/50);
assert.equal(probabilityAtLeast(0,0,0,0),1);
const small=pool.slice(0,6).map((c,i)=>({...c,n:i}));
const a=c=>[0,1,2].includes(c.n), b=c=>[2,3,4].includes(c.n);
const combinations=[];
for(let i=0;i<6;i++)for(let j=i+1;j<6;j++)for(let k=j+1;k<6;k++)combinations.push([small[i],small[j],small[k]]);
for(let m=0;m<=3;m++)for(let n=0;n<=3;n++){
 const expected=combinations.filter(c=>c.filter(a).length>=m&&c.filter(b).length>=n).length/combinations.length;
 assert.ok(Math.abs(probabilityBoth(small,a,b,m,n,3)-expected)<1e-12);
}
assert.equal(openingClasses([{cardNumber:'a',type:'Holomen',bloomLevel:'Debut'},{cardNumber:'a',type:'Holomen',bloomLevel:'1st'}]).get('a'),'unknown');
assert.equal(openingClasses([{cardNumber:'a',type:'SupportItem'}]).get('a'),'support');
console.log('✓ without-replacement exact quantities, pool excludes oshi/yell, metadata, exact tails including overlapping predicates');

const realFetch=globalThis.fetch;
globalThis.fetch=async()=>Response.json(raw);
const React=(await import('react')).default;
const {act}=await import('react');
const {createRoot}=await import('react-dom/client');
const Screen=(await import('../src/screens/DeckEditorScreen.tsx')).default;
const {useDeckStore}=await import('../src/store/deckStore.ts');
const container=document.createElement('div');document.body.append(container);
const root=createRoot(container);useDeckStore.setState({decks:[deck],activeDeckId:null,collection:{}});
const by=id=>document.querySelector('[data-testid="'+id+'"]');
const flush=()=>act(async()=>{await new Promise(r=>setTimeout(r,0));});
async function click(id){const el=by(id);assert.ok(el,id);await act(async()=>el.dispatchEvent(new window.MouseEvent('click',{bubbles:true})));await flush();}
const expected=(hit,k)=> (probabilityAtLeast(pool.length,hit,7,k)*100).toFixed(2)+'%';
try{
 await act(async()=>root.render(React.createElement(Screen)));await flush();
 // Real phone-width deck library/editor action.
 await click('deck-open-opening-test');
 await click('deck-mobile-appbar-overflow');await click('deck-menu-opening-hand');
 assert.ok(by('opening-hand-sheet'));
 assert.match(by('opening-hand-population').textContent,/50.*50/);
 assert.ok(by('opening-hand-probability').textContent.startsWith(expected(pool.filter(c=>c.kind==='debut').length,1)));
 await click('opening-hand-draw');
 assert.equal(document.querySelectorAll('[data-testid^="opening-hand-card-"]').length,7);
 assert.match(by('opening-hand-attempts').textContent,/1/);
 await click('opening-hand-draw');assert.match(by('opening-hand-attempts').textContent,/2/);
 await click('opening-hand-reset');assert.ok(!by('opening-hand-result'));
 await click('opening-filter-selected');
 assert.equal(by('opening-hand-probability').textContent,'—');
 const chosen=pool.find(c=>c.kind==='debut').card.cardNumber;
 await click('opening-select-'+chosen);
 assert.equal(by('opening-hand-probability').textContent,expected(pool.filter(c=>c.card.cardNumber===chosen).length,1));
 // Chosen card is a Debut, so conjunction equals selected-card probability.
 assert.ok(by('opening-hand-joint').textContent.startsWith(by('opening-hand-probability').textContent));
 await click('opening-threshold-2');
 assert.equal(by('opening-hand-probability').textContent,expected(pool.filter(c=>c.card.cardNumber===chosen).length,2));
 const second=pool.find(c=>c.kind==='support').card.cardNumber;
 await click('opening-select-'+second);
 const union=pool.filter(c=>[chosen,second].includes(c.card.cardNumber)).length;
 assert.equal(by('opening-hand-probability').textContent,expected(union,2));
 const jointExpected=probabilityBoth(pool,c=>c.kind==='debut',c=>[chosen,second].includes(c.card.cardNumber),1,2);
 assert.ok(by('opening-hand-joint').textContent.startsWith((jointExpected*100).toFixed(2)+'%'));
 await click('opening-hand-close');
 assert.ok(!by('opening-hand-sheet'));
 assert.deepEqual(useDeckStore.getState().decks,[deck],'simulation must not modify stored deck');
 // Incomplete and empty drafts have honest numerical behavior.
 await act(async()=>useDeckStore.setState({decks:[{...deck,main:[],updatedAt:'empty'}]}));await flush();
 await click('deck-mobile-appbar-overflow');await click('deck-menu-opening-hand');
 assert.equal(by('opening-hand-probability').textContent,'—');
 assert.equal(by('opening-hand-draw').getAttribute('aria-disabled'),'true');
 await click('opening-hand-close');
 await act(async()=>useDeckStore.setState({decks:[{...deck,main:deck.main.slice(0,4),updatedAt:'partial'}]}));await flush();
 await click('deck-mobile-appbar-overflow');await click('deck-menu-opening-hand');
 assert.ok(by('opening-hand-incomplete'));
 assert.notEqual(by('opening-hand-probability').textContent,'—');
 console.log('✓ real mobile-width deck menu → draw/retry/reset, exact probability, multi-filter joint, empty/partial and no stored deck mutation');
}finally{await act(async()=>root.unmount());container.remove();globalThis.fetch=realFetch;}
