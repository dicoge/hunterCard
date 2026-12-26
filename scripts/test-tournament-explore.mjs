import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tournamentDataUrl } from '../src/utils/tournamentDataUrl.ts';
import { PRODUCTION_ORIGIN } from '../src/config/apiOrigin.ts';
for (const path of ['/data/tournaments/index.json', '/data/tournaments/2026-10.json']) {
  assert.equal(tournamentDataUrl('web', path), path, 'preview uses same-origin public report');
  assert.equal(tournamentDataUrl('android', path), PRODUCTION_ORIGIN + path, 'Android must use absolute HTTPS');
  assert.equal(tournamentDataUrl('ios', path), PRODUCTION_ORIGIN + path, 'iOS must use absolute HTTPS');
}
for (const invalid of ['https://example.com/data/tournaments/index.json','/data/tournaments/../index.json','/data/tournaments/2026-13.json','/data/tournaments/index.json?x=1']) assert.throws(() => tournamentDataUrl('android', invalid));
assert.match(fs.readFileSync('src/screens/TournamentReportScreen.tsx','utf8'), /fetch\(tournamentDataUrl\(Platform\.OS, url\)/, 'actual mounted screen must use URL contract');
import { filterTournamentReports, observedTournamentCoverage, NO_TOURNAMENT_FILTERS } from '../src/utils/tournamentExplore.ts';
import { buildBushiSource } from './intake-bushi-navi-event.mjs';
import { cardsFromDecklog, verifyDeckCards } from '../src/utils/tournamentReport.ts';
const reports = JSON.parse(fs.readFileSync('public/data/tournaments/index.json','utf8')).months.map(({month}) =>
  JSON.parse(fs.readFileSync(`public/data/tournaments/${month}.json`,'utf8')));
const fullDecember = reports.find(r => r.month==='2026-12');
const fixtureIds = new Set(['1845470','1852659','1862663','1847144','1848697','1850366','1854877'].map(id=>'bushi-navi-'+id));
const december = {...fullDecember,events:fullDecember.events.filter(e=>fixtureIds.has(e.eventId))};
assert.equal(december.events.length,7);
assert.equal(december.events.reduce((sum,e) => sum+e.entrants,0),153);
assert.equal(december.events.flatMap(e=>e.decks).length,56);
for (const event of december.events) {
  assert.equal(event.decks.length,8);
  assert.deepEqual(event.decks.map(d=>d.rank).sort((a,b)=>a-b), [1,2,3,4,5,6,7,8]);
  assert.match(event.sourceUrl,/^https:\/\/www\.bushi-navi\.com\/event\/result\/\d+$/);
}
const scoped = observedTournamentCoverage(december.events);
assert.equal(scoped.latestDate,'2026-12-26');
assert.equal(scoped.events,7);
assert.equal(scoped.ranked,56);
assert.equal(scoped.codes,4);
assert.equal(scoped.verified,4);
assert.equal(scoped.placementShare.find(r=>r.oshi==='AZKi').count,4);
assert.equal(scoped.placementShare.find(r=>r.oshi==='AZKi').share,4/56);
const sh = filterTournamentReports([december], {...NO_TOURNAMENT_FILTERS,query:'1VKAME'}).flatMap(r=>r.events);
assert.equal(sh.length,1);
assert.equal(sh[0].decks.length,1);
assert.equal(sh[0].decks[0].rank,1);
assert.equal(sh[0].decks[0].cards.reduce((n,c)=>n+c.count,0),71);
const champions = filterTournamentReports([december], {...NO_TOURNAMENT_FILTERS,placement:'champion'}).flatMap(r=>r.events);
assert.equal(observedTournamentCoverage(champions).ranked,7);
assert.equal(observedTournamentCoverage(champions).verified,2);
const all=observedTournamentCoverage(reports.flatMap(r=>r.events));
assert.ok(all.events>=21);
assert.ok(all.verified>=65);
assert.ok(all.ranked>=99);
const newlyVerified = december.events.filter(e=>e.date==='2026-12-26');
assert.deepEqual(newlyVerified.map(e=>[e.eventId,e.entrants,e.decks[0].oshi]).sort(),[
 ['bushi-navi-1847144',33,'儒烏風亭らでん'],['bushi-navi-1848697',22,'儒烏風亭らでん'],
 ['bushi-navi-1850366',21,'常闇トワ'],['bushi-navi-1854877',28,'鷹嶺ルイ'],
]);
assert.equal(newlyVerified.flatMap(e=>e.decks).find(d=>d.decklogCode==='QQZXJ').cards.reduce((n,c)=>n+c.count,0),71);
assert.ok(reports.find(r=>r.month==='2026-05').events.filter(e=>e.eventId.startsWith('wgp25-26-fukuoka-')).flatMap(e=>e.decks).length>=13,'separate winner report and showcase for same events both preserved');
assert.ok(reports.find(r=>r.month==='2026-11').events.filter(e=>e.eventId.startsWith('wgp2026-tokyo-')).flatMap(e=>e.decks).filter(d=>d.rank===1).length>=15,'Tokyo winners deduplicated with featured deck');
const input={eventId:'1862663',sourceUrl:'https://www.bushi-navi.com/event/result/1862663',date:'2026-12-24',name:'test transcription',entrants:9,rows:[{rank:1,oshi:'常闇トワ',decklogCode:'1VKAME'}]};
const source=buildBushiSource(input);
assert.equal(source.events[0].decks[0].decklogCode,'1VKAME');
assert.deepEqual(source.events[0].decks[0].cards,[]);
assert.throws(()=>buildBushiSource({...input,sourceUrl:'https://example.com/'}));
assert.throws(()=>buildBushiSource({...input,rows:[...input.rows,...input.rows]}));
assert.throws(()=>buildBushiSource({...input,rows:[{rank:20}]}));
const prev=JSON.parse(fs.readFileSync('data/tournaments/sources/2026-12-bushi-navi-1862663.json','utf8'));
const merged=buildBushiSource(input,prev);
assert.equal(merged.events[0].decks.length,8);
assert.ok(merged.events[0].decks[0].cards.length>0);
assert.throws(()=>buildBushiSource({...input,rows:[{rank:1,oshi:'made up',decklogCode:'1VKAME'}]},prev));
// Live checked 1ZP888 publishes C and S artworks with distinct IDs and matching images.
const raw={p_list:[{card_number:'oshi',num:1,type:3}],list:[
  {card_number:'hBP09-079',num:3,type:1,id:3321,img:'hBP09/hBP09-079_C.png',rare:'C'},
  {card_number:'hBP09-079',num:1,type:1,id:3466,img:'hBP09/hBP09-079_S.png',rare:'S'},
  {card_number:'other',num:46,type:1}],sub_list:[{card_number:'yell',num:20,type:2}]};
const cards=cardsFromDecklog(raw,{allowMixedPublishedArtSlots:true});
assert.deepEqual(cards.find(c=>c.cardNumber==='hBP09-079'), {zone:'main',cardNumber:'hBP09-079',version:null,count:4});
assert.ok(verifyDeckCards(cards,new Set(['oshi','hBP09-079','other','yell'])).cardsVerified);
assert.ok(!verifyDeckCards(cardsFromDecklog(raw),new Set(['oshi','hBP09-079','other','yell'])).cardsVerified);
raw.list[1].id=3321;
assert.ok(!verifyDeckCards(cardsFromDecklog(raw,{allowMixedPublishedArtSlots:true}),new Set(['oshi','hBP09-079','other','yell'])).cardsVerified);
console.log('Tournament explore, official source intake and mixed-art proof passed');
