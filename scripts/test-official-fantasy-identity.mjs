#!/usr/bin/env node
// Official detail body, not filename, is the card identity. This regression
// protects both the four FANTASY printings and Nerissa's legitimately odd HR
// publisher filename, including exact art, classification and saved ownership.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {parseCardPage} from './scrape-effects.js';
import {cardNumberDeclaredOnPage} from './enrich-official-effects.mjs';
import {adaptDatabase} from '../src/utils/deckCardData.ts';
import {buildCanonicalCardIndex} from '../src/utils/canonicalCardRecord.ts';
import {RULES,ownershipKey,resolveExactPrice} from '../src/utils/deckRules.ts';
import {officialDeckToken} from '../src/utils/officialDeckPrintings.ts';
import {useDeckStore} from '../src/store/deckStore.ts';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const evidence=read('docs/audits/official-hbp02-085-identity.json');
const official=read('data/official/all-cards.json'),jp=read('data/effects-jp.json'),zh=read('data/effects-zh.json');
const FANTASY='hBP02-085',NERISSA='hBP02-065',GHOST=evidence.retiredLegacyRow;
const sources=[...evidence.fantasy,evidence.nerissa];
const image=source=>source.imageUrl;
for(const s of sources){
 const row=official.find(r=>r.id===s.id&&r.cardNumber===s.cardNumber&&r.imageUrl===s.imageUrl);
 assert.ok(row,s.id+' exact official row');const file=fs.readFileSync('scripts/fixtures/official-detail-fantasy/'+s.id+'.html');
 assert.equal(crypto.createHash('sha256').update(file).digest('hex'),s.excerptSha256);
 assert.equal(cardNumberDeclaredOnPage(file.toString(),s.cardNumber),true);
 assert.deepEqual(parseCardPage(file.toString(),row),jp[s.cardNumber],s.id+' exact official effects');
}
const collision=fs.readFileSync('scripts/fixtures/official-detail-fantasy/1373.html','utf8');
assert.throws(()=>parseCardPage(collision,{cardNumber:FANTASY,name:'HOLOLIVE FANTASY'}),/card-number mismatch/);
assert.throws(()=>parseCardPage('<html>no anchor</html>',{cardNumber:FANTASY}),/card-number mismatch/);
const legacy=read('data/official/ent07.json').filter(r=>r.id==='1373'&&r.imageUrl===evidence.nerissa.imageUrl);
assert.equal(legacy.length,1);assert.equal(legacy[0].cardNumber,NERISSA);
// When a sparse aggregate row uses the same publisher detail ID AND image,
// the richer source must agree on the printed number. Filename prefixes do
// not constitute identity evidence.
const identity=new Map();
for(const r of official){
 const k=r.id+'|'+r.imageUrl, numbers=identity.get(k)??new Set();
 numbers.add(r.cardNumber);identity.set(k,numbers);
}
for(const r of read('data/official/ent07.json')){
 const nums=identity.get(r.id+'|'+r.imageUrl);
 if(nums?.size===1)assert.ok(nums.has(r.cardNumber),r.id+' aggregate card-number conflict');
}

assert.equal(jp[FANTASY].cardType,'サポート・イベント・LIMITED');assert.equal(zh[FANTASY].cardType,'支援·事件·LIMITED');
for(const text of [jp[FANTASY],zh[FANTASY]]){assert.equal(text.color,'');assert.equal(text.arts,undefined);assert.equal(text.keywords,undefined);assert.match(text.abilityText,/6.*4/s);assert.match(text.abilityText,/#3期生/);assert.match(text.abilityText,/LIMITED/);}
assert.match(zh[FANTASY].abilityText,/每回合只能使用1張/);assert.doesNotMatch(zh[FANTASY].abilityText,/任意張數放入牌組/);
assert.ok(!RULES.unlimitedCopyCards.cardNumbers.includes(FANTASY)&&!Object.hasOwn(RULES.restrictedCards,FANTASY));assert.ok(RULES.unlimitedCopyCards.cardNumbers.includes(NERISSA));
const canonical=read('data/database.json'),native=read('public/data/database.json');
const expected=evidence.fantasy.map(image).sort();
for(const d of [canonical,native]){
 assert.equal(d.totalCards,Object.keys(d.cards).length);
 assert.ok(!Object.hasOwn(d.cards,GHOST.id),'no wrong-number alias in new catalog');
 const valid=Object.values(d.cards).filter(r=>r.cardNumber===FANTASY);
 assert.equal(valid.length,4);assert.deepEqual(valid.map(r=>r.officialImage).sort(),expected);
 for(const r of valid){assert.deepEqual(r.skillsJp,jp[FANTASY]);assert.deepEqual(r.skillsZh,zh[FANTASY]);}
 const hr=d.cards[evidence.nerissa.correctRow];assert.equal(hr.cardNumber,NERISSA);assert.equal(hr.officialImage,evidence.nerissa.imageUrl);
 assert.deepEqual(hr.skillsJp,jp[NERISSA]);assert.deepEqual(hr.skillsZh,zh[NERISSA]);
 // If later prices change, verify the live listing points to the correct
 // exact row rather than pinning a historical yen amount.
 assert.ok(hr.prices?.every(p=>p.imageUrl?.includes('/hbp05/')),'Nerissa HR retains its exact product quote');
}
const officialByImage=new Map();
for(const r of official){if(!r.imageUrl)continue;const nums=officialByImage.get(r.imageUrl)??new Set();nums.add(r.cardNumber);officialByImage.set(r.imageUrl,nums);}
for(const r of Object.values(canonical.cards)){
 const nums=officialByImage.get(r.officialImage);
 if(nums?.size===1)assert.ok(nums.has(r.cardNumber),r.id+' wrong-number row on verified publisher image');
}
const raw=Object.values(native.cards),db=adaptDatabase(raw);
assert.equal(db.openingHandClasses.get(FANTASY),'support');assert.equal(db.openingHandClasses.get(NERISSA),'debut');
const fantasyCards=db.cards.filter(c=>c.cardNumber===FANTASY);
assert.equal(fantasyCards.length,4);assert.deepEqual(fantasyCards.map(c=>c.exactImageUrl).sort(),expected);
const index=buildCanonicalCardIndex(raw,read('data/series-names.json'));
for(const c of fantasyCards){const p=index.resolve(FANTASY,c.printing);assert.equal(p.status,'ok');assert.equal(p.card.imageUrl,c.exactImageUrl);assert.deepEqual(p.card.skillsZh,zh[FANTASY]);}
const hr=db.cards.find(c=>c.cardNumber===NERISSA&&c.exactImageUrl===evidence.nerissa.imageUrl);
assert.ok(hr);const resolved=index.resolve(NERISSA,hr.printing);assert.equal(resolved.status,'ok');assert.equal(resolved.card.imageUrl,evidence.nerissa.imageUrl);assert.deepEqual(resolved.card.skillsZh,zh[NERISSA]);
const oldToken=officialDeckToken({id:GHOST.id,cardNumber:FANTASY,rarity:'HR',sourceProduct:'ent07',officialImage:evidence.nerissa.imageUrl});
assert.equal(index.resolve(FANTASY,oldToken).status,'unresolved');
assert.notEqual(resolveExactPrice(FANTASY,oldToken,db.priceRecords).status,'ok');
useDeckStore.setState({decks:[],activeDeckId:null,collection:{[ownershipKey(FANTASY,oldToken)]:3}});
assert.equal(useDeckStore.getState().getOwned(FANTASY,oldToken),3);
assert.equal(useDeckStore.getState().getOwned(NERISSA,hr.printing),0,'never silently migrate a stored key to another card');
console.log('PASS official body identity, four FANTASY printings and support class, Nerissa HR, legacy saved counts untouched');
