import assert from 'node:assert/strict';
import fs from 'node:fs';import crypto from 'node:crypto';import {JSDOM} from 'jsdom';
import {parseCardPage} from './scrape-effects.js';
const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://holohunter.dicoge.com/',pretendToBeVisual:true});
globalThis.window=dom.window;globalThis.document=dom.window.document;
for(const key of Object.getOwnPropertyNames(dom.window))if(!(key in globalThis)){try{globalThis[key]=dom.window[key]}catch{}}
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});globalThis.IS_REACT_ACT_ENVIRONMENT=true;
class NoopResizeObserver{observe(){}unobserve(){}disconnect(){}}globalThis.ResizeObserver=NoopResizeObserver;dom.window.ResizeObserver=NoopResizeObserver;
Object.defineProperty(document.documentElement,'clientWidth',{value:390,configurable:true});Object.defineProperty(document.documentElement,'clientHeight',{value:844,configurable:true});
const {adaptDatabase}=await import('../src/utils/deckCardData.ts');
const {openingPopulation,openingClasses,probabilityAtLeast}=await import('../src/utils/openingHand.ts');
const {RULES,eligibleZone,isDeckLegal}=await import('../src/utils/deckRules.ts');
const {encodePortableDeck,decodePortableDeck}=await import('../src/utils/deckTransfer.ts');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const number='hBP07-009';
const audit=read('docs/audits/official-hbp07-009-type.json');
const jp=read('data/effects-jp.json')[number];
const zh=read('data/effects-zh.json')[number];
const official=read('data/official/all-cards.json');
assert.equal(jp.cardType,'ホロメン');
for(const s of audit.sources){
 const row=official.find(r=>r.id===s.id&&r.cardNumber===number&&r.imageUrl===s.imageUrl);
 assert.ok(row);assert.equal(row.cardType,'Holomen');assert.equal(row.bloomLevel,'Debut');
 const excerpt=fs.readFileSync('scripts/fixtures/official-detail-watame/'+s.id+'.html');
 assert.equal(crypto.createHash('sha256').update(excerpt).digest('hex'),s.excerptSha256);
 assert.deepEqual(parseCardPage(excerpt.toString(),row),jp);
 assert.match(excerpt.toString(),/<dt>Bloomレベル<\/dt>\s*<dd>Debut<\/dd>/s);
}
for(const p of ['data/database.json','public/data/database.json']){
 const rows=Object.values(read(p).cards).filter(r=>r.cardNumber===number);
 assert.ok(rows.length>=3);for(const r of rows){assert.equal(r.type,'Holomen');assert.equal(r.bloomLevel,'Debut');assert.deepEqual(r.skillsJp,jp);assert.deepEqual(r.skillsZh,zh)}
}
// Malformed or missing JP type can fall back to catalog evidence, but
// recognized contradictions and absent stage information still fail closed.
const malformed={cardNumber:'a',type:'Holomen',bloomLevel:'Debut',skillsJp:{cardType:'ホロ��ン'}};
assert.equal(openingClasses([malformed]).get('a'),'debut');
assert.equal(openingClasses([{...malformed,type:'garbled'}]).get('a'),'unknown');
assert.equal(openingClasses([{...malformed,bloomLevel:''}]).get('a'),'unknown');
assert.equal(openingClasses([{...malformed,skillsJp:{cardType:'サポート'}}]).get('a'),'unknown');
assert.equal(openingClasses([malformed,{...malformed,skillsJp:{cardType:'サポート'}}]).get('a'),'unknown');
const raw=read('public/data/database.json');
const db=adaptDatabase(Object.values(raw.cards));
const watame=db.cards.filter(c=>c.cardNumber==='hBP07-009');
assert.equal(watame.length,3);assert.equal(db.openingHandClasses.get(number),'debut');
const support=[...new Map(db.cards.filter(c=>db.openingHandClasses.get(c.cardNumber)==='support' && eligibleZone(c)==='main'&& !(c.cardNumber in RULES.restrictedCards)).map(c=>[c.cardNumber,c])).values()].slice(0,12);
const deck={id:'watame-probability-test',name:'QA Watame Debut 4',updatedAt:'2026-12-27T02:04:00Z',oshi:[{card:db.cards.find(c=>eligibleZone(c)==='oshi'&&!c.unresolvedPrinting),qty:1}],main:[...watame.map((card,i)=>({card,qty:i===0?2:1})),...support.map((card,i)=>({card,qty:i===11?2:4}))],yell:[{card:db.cards.find(c=>eligibleZone(c)==='yell'&&!c.unresolvedPrinting),qty:20}]};
assert.ok(isDeckLegal(deck));let imported=decodePortableDeck(encodePortableDeck(deck),db.cards,[]);assert.ok(isDeckLegal(imported));const population=openingPopulation(imported,db.openingHandClasses);
assert.equal(population.length,50);assert.equal(population.filter(c=>c.kind==='debut').length,4);
assert.equal(population.filter(c=>c.kind==='unknown').length,0);assert.equal((100*probabilityAtLeast(50,4,7,1)).toFixed(2),'46.41');
assert.deepEqual(imported.main.filter(s=>s.card.cardNumber===number).map(s=>[s.card.printing,s.qty]),deck.main.filter(s=>s.card.cardNumber===number).map(s=>[s.card.printing,s.qty]));
const React=(await import('react')).default;const {act}=await import('react');const {createRoot}=await import('react-dom/client');const Sheet=(await import('../src/components/OpeningHandSheet.tsx')).default;
const root=createRoot(document.body.appendChild(document.createElement('div')));await act(async()=>root.render(React.createElement(Sheet,{deck,classes:db.openingHandClasses,onClose:()=>{}})));
let val=document.querySelector('[data-testid="opening-hand-probability"]').textContent;
try{
 assert.equal(val,'46.41%');assert.ok(!document.querySelector('[data-testid="opening-hand-unknown"]'));
 const click=async id=>{let e=document.querySelector('[data-testid="'+id+'"]');assert.ok(e,id);await act(async()=>e.dispatchEvent(new window.MouseEvent('click',{bubbles:true})));};
 await click('opening-filter-selected');await click('opening-select-hBP07-009');
 assert.equal(document.querySelector('[data-testid="opening-hand-probability"]').textContent,'46.41%');
 assert.equal(document.querySelector('[data-testid="opening-hand-joint"]').textContent,'46.41%');
 console.log('PASS official Watame U/S/P source, fallback/conflicts, unchanged exact mixed-print counts and real mobile calculator 46.41%');
}finally{await act(async()=>root.unmount());}
