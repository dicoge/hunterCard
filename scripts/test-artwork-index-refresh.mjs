import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {buildNativeCatalogRelease,publishNativeCatalog} from './lib/native-catalog-publish.mjs';
import {parseCatalogManifest} from '../src/services/catalog/catalogContract.ts';
import {parseArtworkIndexManifest,validArtworkIndex,verifyArtworkIndex} from '../src/services/artworkIndexContract.ts';
import {createArtworkIndexRefresh} from '../src/services/artworkIndexRefresh.ts';
import {applyArtworkIndex,localArtworkSuggestions} from '../src/services/robustArtworkSuggestions.ts';
const db=JSON.parse(fs.readFileSync('data/database.json','utf8'));
const names=JSON.parse(fs.readFileSync('data/series-names.json','utf8'));
const bundled=JSON.parse(fs.readFileSync('data/local-art-robust-index.json','utf8'));
const NOW=new Date('2026-12-26T06:00:00Z');
const sha=async text=>crypto.createHash('sha256').update(text,'utf8').digest('hex');
const release=buildNativeCatalogRelease({canonical:db,seriesNames:names,now:NOW,artworkIndex:bundled});
const manifestText=JSON.stringify(release.manifest);
const artText=release.assets.find(a=>a.rel.includes('/art-index.')).text;
const manifest=parseArtworkIndexManifest(manifestText);
assert.ok(manifest&&validArtworkIndex(JSON.parse(artText)));
assert.ok(parseCatalogManifest(manifestText).ok,'old core catalog contract remains compatible');
assert.ok(await verifyArtworkIndex(artText,manifest,sha));
assert.equal(await verifyArtworkIndex(artText+' ',manifest,sha),null);
const tampered=JSON.parse(manifestText);tampered.assets.artworkIndex.path='https://attacker.invalid/asset.json';
assert.equal(parseArtworkIndexManifest(JSON.stringify(tampered)),null);
assert.ok(parseCatalogManifest(JSON.stringify(tampered)).ok,'optional artwork error never blocks core data');
const bad=structuredClone(bundled);bad.entries[0][1]='official:https://example.invalid/foreign.png';
assert.throws(()=>buildNativeCatalogRelease({canonical:db,seriesNames:names,now:NOW,artworkIndex:bad}),/invalid row/);
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hh-art-index-'));try{
 fs.writeFileSync(path.join(tmp,'bad.json'),'{broken');
 const m=publishNativeCatalog({canonicalPath:'data/database.json',seriesNamesPath:'data/series-names.json',artworkIndexPath:path.join(tmp,'bad.json'),distDir:path.join(tmp,'dist'),now:NOW});
 assert.equal(m.assets.artworkIndex,undefined,'bad optional art file cannot block card table publish');assert.ok(m.assets.database);
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
let clock=0,cache=null,requests=[],installed=[];
let manifestPayload=manifestText,indexPayload=artText,available=true;
const platform={origin:'https://holohunter.dicoge.com',sha256:sha,readCache:async()=>cache,writeCache:async x=>{cache=x},fetch:async(url,opts)=>{
 requests.push({url,method:opts.method});
 if(!available)throw Error('offline');
 const text=url.endsWith('/manifest.json')?manifestPayload:indexPayload;
 return {ok:true,status:200,url,headers:{get:key=>key==='content-type'?'application/json':null},text:async()=>text};
}};
const target=createArtworkIndexRefresh(platform,(idx,digest)=>installed.push({idx,digest}),()=>clock,1);
assert.deepEqual(await Promise.all([target.refresh(),target.refresh()]),['updated','updated'],'single flight');
assert.equal(requests.length,2);assert.equal(installed.length,1);assert.ok(cache);
assert.equal(await target.refresh(),'skipped');assert.equal(requests.length,2);
available=false;clock+=31*60000;
const restart=createArtworkIndexRefresh(platform,(idx,digest)=>installed.push({idx,digest}),()=>clock,1);
assert.equal(await restart.refresh(),'unavailable');assert.equal(installed.length,2,'verified public index restores offline');
const corrupted=JSON.parse(cache);corrupted.indexText=corrupted.indexText.slice(0,-1)+'x';cache=JSON.stringify(corrupted);
const corrupt=createArtworkIndexRefresh(platform,()=>{throw Error('corrupt accepted')},()=>clock,1);
assert.equal(await corrupt.refresh(),'unavailable');
available=true;clock+=31*60000;manifestPayload=JSON.stringify(tampered);assert.equal(await target.refresh(),'unavailable');assert.equal(installed.length,2);
clock+=31*60000;manifestPayload=manifestText;indexPayload=artText;
assert.equal(await target.refresh(),'unchanged','verified unchanged asset is not downloaded again');
// A genuinely new number in an updated immutable public index can be resolved
// on a running client without reloading module or rebuilding native binary.
// The new-number row is test-only, generated from the existing public R pixels.
const fixture=JSON.parse(fs.readFileSync('scripts/fixtures/local-artwork-hbp10-066.json','utf8'))[0];
const photo={width:fixture.width,height:fixture.height,pixels:Uint8Array.from(Buffer.from(fixture.rgba,'base64'))};
assert.ok(localArtworkSuggestions(photo).some(x=>x.number==='hBP10-066'));
const testNumber='hZZ99-001';const original=bundled.entries.find(r=>r[0]==='hBP10-066'&&r[1].includes('_R.png'));
const grown={...bundled,entries:bundled.entries.filter(r=>r[0]!=='hBP10-066').concat([[testNumber,'thumbnail:'+testNumber,original[2]]])};
const grownDb=structuredClone(db);const prior=Object.values(db.cards)[0];const id=testNumber+'_hZZ99_U_'+testNumber+'_U';
grownDb.cards[id]={...prior,id,cardNumber:testNumber};
grownDb.totalCards=Object.keys(grownDb.cards).length;
const growth=buildNativeCatalogRelease({canonical:grownDb,seriesNames:names,now:new Date(NOW.getTime()+1000),artworkIndex:grown});
manifestPayload=JSON.stringify(growth.manifest);indexPayload=growth.assets.find(x=>x.rel.includes('/art-index.')).text;clock+=31*60000;
const actual=createArtworkIndexRefresh(platform,applyArtworkIndex,()=>clock,1);
assert.equal(await actual.refresh(),'updated');
assert.ok(localArtworkSuggestions(photo).some(x=>x.number===testNumber),'same running matcher picks remotely added number');
assert.ok(!localArtworkSuggestions(photo).some(x=>x.number==='hBP10-066'),'old number removed from updated test index');
assert.ok(requests.every(x=>x.method==='GET'&&x.url.startsWith(platform.origin+'/data/catalog/')),'no photograph, no POST, fixed public catalog origin');
console.log('Artwork index: manifest compatibility, integrity, cache restore, offline/corruption, single flight, same-process new-card adoption, no photo traffic: PASS');
const {inflateSync}=await import('node:zlib');
const real=JSON.parse(fs.readFileSync('scripts/fixtures/local-art-dynamic-hbp10.json','utf8'));
const realPhoto={width:real.width,height:real.height,pixels:Uint8Array.from(inflateSync(Buffer.from(real.rgbaZlib,'base64')))};
const previousIndex={...bundled,entries:bundled.entries.filter(r=>!['hBP10-001','hBP10-002'].includes(r[0]))};
applyArtworkIndex(previousIndex,'prior-visual-index');
assert.ok(!localArtworkSuggestions(realPhoto).some(x=>x.number===real.number),'previous index misses this exact current official source');
manifestPayload=manifestText;indexPayload=artText;clock+=31*60000;cache=null;
const current=createArtworkIndexRefresh(platform,applyArtworkIndex,()=>clock,previousIndex.entries.length);
assert.equal(await current.refresh(),'updated');
assert.ok(localArtworkSuggestions(realPhoto).some(x=>x.number===real.number),'verified remote reference makes real hBP10-001 recognizable in same running matcher without reinstall');
console.log('Real hBP10-001 publisher fixture: previous index misses, remote reference adopted and card number recognized: PASS');

const deniedRequests=[];const denied=createArtworkIndexRefresh({...platform,readCache:undefined,fetch:async(url)=>{deniedRequests.push(url);return {ok:false,status:403,text:async()=>''}}},()=>{throw Error('blocked response installed')},()=>clock);
assert.equal(await denied.refresh(),'unavailable');clock+=31*60000;assert.equal(await denied.refresh(true),'refused');assert.equal(deniedRequests.length,1,'explicit denial does not cause repeated requests');

// Public publisher images for newly indexed promo artwork, including two
// distinct P printings with the same number. The old gallery is deliberately
// incomplete; only exact source coverage can improve number recovery.
const {rankLocalPrintingSuggestions,recognizeLocalScan}=await import('../src/services/localScan.ts');
const {resolvePrintingByCardNumber}=await import('../src/services/cardRecognition.ts');
const {provenanceFromRow}=await import('../src/utils/printingQuotes.ts');
const promoFixtures=JSON.parse(fs.readFileSync('scripts/fixtures/local-art-promo-focus.json','utf8'));
const focusUrls=new Set(promoFixtures.map(f=>f.sourceUrl));
const older={...bundled,entries:bundled.entries.filter(r=>!focusUrls.has(r[1].slice(9))&&!r[1].endsWith('/hBP10-061_P.png'))};
const promoPhotos=promoFixtures.map(f=>({...f,pixels:Uint8Array.from(inflateSync(Buffer.from(f.rgbaZlib,'base64')))}));
applyArtworkIndex(older,'prior-focus-gallery');
assert.ok(!localArtworkSuggestions(promoPhotos.find(f=>f.number==='hBP10-036')).some(m=>m.number==='hBP10-036'),'new number absent from old visual gallery');
applyArtworkIndex(bundled,'new-focus-gallery');
const rows=Object.values(db.cards).map(r=>({...r,imageUrl:r.officialImage,provenance:provenanceFromRow(r)}));
for(const photo of promoPhotos){
 const result=localArtworkSuggestions(photo);
 assert.equal(result[0]?.number,photo.number);
 assert.ok(result[0].officialArtUrls.includes(photo.sourceUrl));
 const resolution=resolvePrintingByCardNumber(rows,photo.number);
 assert.equal(resolution.status,'ambiguous');
 const picked=rankLocalPrintingSuggestions(resolution.printings,result[0]);
 assert.ok(picked.some(c=>c.card.imageUrl===photo.sourceUrl),'exact promo is independently selectable');
 // The currently incomplete reference gallery must not mark even a clean image
 // as a confident exact-print match (or inherit prices from other artwork).
 assert.ok(picked.every(c=>!c.evidence),'incomplete official sibling gallery stays neutral');
 const identity=await recognizeLocalScan('fixture',{readNumber:async()=>photo.number,resolveNumber:async()=>resolution,matchArtwork:async()=>null});
 assert.equal(identity.kind,'identity');
 assert.equal(identity.card.sellPrice,null);
 // Price belongs to the selected print, not the number or rarity.
 if(photo.number==='hSD06-005'){
  const old=picked.find(c=>c.card.imageUrl.endsWith('/hSD06-005_P.png')&&c.card.sellPrice===420);
  const fresh=picked.find(c=>c.card.imageUrl.endsWith('/hSD06-005_P_02.png'));
  assert.ok(old&&fresh);assert.equal(fresh.card.sellPrice,null);
 }
}
console.log('Real public new promo references: hBP10-036 now recovered; same-number different P artwork selectable; old ¥420/new unquoted; incomplete gallery neutral: PASS');

// Owner-reported Spotlight Laplus cheer: use a downsample of the actual
// publisher art, never the owner's private photograph. The older index has
// no reference; a verified dynamic index must place the correct number first.
const spotlight=JSON.parse(fs.readFileSync('scripts/fixtures/local-art-spotlight-laplus.json','utf8'));
const spotlightPhoto={width:spotlight.width,height:spotlight.height,pixels:Uint8Array.from(inflateSync(Buffer.from(spotlight.rgbaZlib,'base64')))};
applyArtworkIndex({...bundled,entries:bundled.entries.filter(r=>r[0]!==spotlight.number)},'prior-spotlight-gallery');
assert.ok(!localArtworkSuggestions(spotlightPhoto).some(x=>x.number===spotlight.number));
applyArtworkIndex(bundled,'updated-spotlight-gallery');
const spotlightMatches=localArtworkSuggestions(spotlightPhoto);
assert.equal(spotlightMatches[0]?.number,spotlight.number);
assert.ok(spotlightMatches[0]?.officialArtUrls.includes(spotlight.sourceUrl));
const artworkLabels=JSON.parse(fs.readFileSync('data/official-artwork-labels.json','utf8'));
for(const l of Object.values(artworkLabels))assert.ok(bundled.entries.some(r=>r[0]===l.cardNumber&&r[1]==='official:'+l.officialImage),l.cardNumber);
for(const row of Object.values(db.cards).filter(r=>r.sourceProduct==='hSS01'))assert.ok(bundled.entries.some(r=>r[0]===row.cardNumber&&r[1]==='official:'+row.officialImage),row.id);
console.log('Spotlight official art now ranks Laplus first and all 12 campaign/3 Christmas printings have source-backed refs: PASS');
