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
const artText=release.assets.find(a=>'/'+a.rel=== (release.manifest.assets.artworkIndexExpanded??release.manifest.assets.artworkIndex).path).text;
const manifest=parseArtworkIndexManifest(manifestText);
assert.ok(manifest&&validArtworkIndex(JSON.parse(artText)));
assert.ok(parseCatalogManifest(manifestText).ok,'old core catalog contract remains compatible');
assert.ok(await verifyArtworkIndex(artText,manifest,sha));
assert.equal(await verifyArtworkIndex(artText+' ',manifest,sha),null);
const tampered=JSON.parse(manifestText);(tampered.assets.artworkIndexExpanded??tampered.assets.artworkIndex).path='https://attacker.invalid/asset.json';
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
manifestPayload=JSON.stringify(growth.manifest);indexPayload=growth.assets.find(x=>'/'+x.rel===(growth.manifest.assets.artworkIndexExpanded??growth.manifest.assets.artworkIndex).path).text;clock+=31*60000;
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
 // Make the negative fixture explicitly incomplete instead of depending on
 // the current production coverage gap forever. Once all siblings have been
 // indexed, a genuine direct suggestion must still be the exact source.
 if(picked[0]?.evidence)assert.equal(picked[0].card.imageUrl,photo.sourceUrl,'complete gallery may suggest only the true official print');
 const omitted=resolution.printings.find(c=>c.imageUrl!==photo.sourceUrl);
 if(omitted){
  const incomplete={...result[0],officialArtUrls:result[0].officialArtUrls.filter(url=>url!==omitted.imageUrl)};
  assert.ok(rankLocalPrintingSuggestions(resolution.printings,incomplete).every(c=>!c.evidence),'incomplete official sibling gallery stays neutral');
 }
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

// Additive art contract: old readers still receive a strict legacy subset;
// the updated reader sees all future-series/no-set refs with no canonical loss.
const syntheticNumber='hZZ001-001',novelId=syntheticNumber+'_U';
const mixedDb={...db,cards:{...db.cards,[novelId]:{...prior,id:novelId,cardNumber:syntheticNumber}}};
const mixed={...bundled,entries:[...bundled.entries,[syntheticNumber,'thumbnail:'+syntheticNumber,original[2]]]};
if(!mixed.entries.some(r=>r[0]==='hPR-001')){
 const p=Object.values(db.cards).find(c=>c.cardNumber==='hPR-001');
 assert.ok(p);
 mixed.entries.push(['hPR-001','official:'+p.officialImage,original[2]]); // contract-only fixture, not a real ref
}
const mixedRelease=buildNativeCatalogRelease({canonical:mixedDb,seriesNames:names,now:NOW,artworkIndex:mixed});
const legacyRef=mixedRelease.manifest.assets.artworkIndex,expandedRef=mixedRelease.manifest.assets.artworkIndexExpanded;
assert.ok(legacyRef&&expandedRef);
const legacyArt=mixedRelease.assets.find(a=>'/'+a.rel===legacyRef.path).text;
const expandedArt=mixedRelease.assets.find(a=>'/'+a.rel===expandedRef.path).text;
assert.ok(validArtworkIndex(JSON.parse(legacyArt),true));
assert.equal(JSON.parse(legacyArt).entries.length,mixed.entries.filter(r=>/^h[A-Z]{1,3}\d{2}-\d{3}$/.test(r[0])).length);
assert.equal(JSON.parse(expandedArt).entries.length,mixed.entries.length);
const mixedManifest=JSON.stringify(mixedRelease.manifest);
const preferred=parseArtworkIndexManifest(mixedManifest);
assert.equal(preferred.expanded,true);
assert.equal(preferred.asset.sha256,expandedRef.sha256);
assert.ok(await verifyArtworkIndex(expandedArt,preferred,sha));
assert.ok(parseCatalogManifest(mixedManifest).ok);
assert.equal(await verifyArtworkIndex(legacyArt,preferred,sha),null,'legacy bytes cannot impersonate the expanded asset');
const malformed=structuredClone(mixedRelease.manifest);
malformed.assets.artworkIndexExpanded.path=legacyRef.path;
assert.equal(parseArtworkIndexManifest(JSON.stringify(malformed)),null,'never silently downgrade from malformed expanded metadata');
const overlong={...mixed,entries:[...mixed.entries,['hBP01-0100','thumbnail:hBP01-0100',original[2]]]};
assert.equal(validArtworkIndex(overlong),false);
assert.throws(()=>buildNativeCatalogRelease({canonical:mixedDb,seriesNames:names,now:NOW,artworkIndex:overlong}),/invalid row/);
const mixedActual=createArtworkIndexRefresh({...platform,readCache:undefined,fetch:async(url)=>({ok:true,status:200,url,text:async()=>url.endsWith('/manifest.json')?mixedManifest:expandedArt})},applyArtworkIndex,()=>clock,1);
assert.equal(await mixedActual.refresh(),'updated');
console.log('Dual artwork manifest preserves legacy rows, explicit three-digit/no-set refs, exact integrity, and rejects malformed extended metadata: PASS');

// A six-print source-backed same-grade reprint regression that used to have
// only a generic thumbnail. Reconstruct the verified public 12x16 signatures
// as 100x140 synthetic card images (not camera photographs). U and P have
// nearly identical art; the distinct U reprint must not inherit U/P pricing.
const {previewLocalArtwork}=await import('../src/services/localScan.ts');
applyArtworkIndex(bundled,'current-verified-sibling-gallery');
const soraz='hBP05-080';
const sorazRefs=bundled.entries.filter(([n,id])=>n===soraz&&id.startsWith('official:'));
const sorazExpected=['hBP05-080_SEC.png','hBP05-080_SR.png','hBP05-080_U.png','hBP05-080_SR_02.png','hBP05-080_U_t02.png','hBP05-080_P.png'];
assert.ok(sorazExpected.every(name=>sorazRefs.some(r=>r[1].endsWith('/'+name))));
const sorazResolution=resolvePrintingByCardNumber(rows,soraz);
assert.equal(sorazResolution.status,'ambiguous');
const completeSoraz=sorazResolution.printings.every(c=>sorazRefs.some(r=>r[1]==='official:'+c.imageUrl));
function reconstructedGrid(b64){
 const w=100,h=140,pixels=new Uint8ClampedArray(w*h*4),g=Buffer.from(b64,'base64');
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const gx=Math.max(0,Math.min(11,Math.floor((x-w*.04)/(w*.92)*12))),gy=Math.max(0,Math.min(15,Math.floor((y-h*.04)/(h*.92)*16)));
  const k=(gy*12+gx)*3,j=(y*w+x)*4;
  pixels.set([...g.subarray(k,k+3),255],j);
 }
 return{width:w,height:h,pixels};
}
let sourceExact=0,sourceNeutral=0;
for(const [,id,b64] of sorazRefs.filter(r=>sorazExpected.some(name=>r[1].endsWith('/'+name)))){
 const result=localArtworkSuggestions(reconstructedGrid(b64),{hasCard:true});
 assert.equal(result[0]?.number,soraz);
 const preview=previewLocalArtwork(result,()=>sorazResolution);
 if(preview){
  assert.equal(preview.card.imageUrl,id.slice(9),'no incorrect direct variant');
  assert.equal(preview.suggested,true,'explicit confirmation is still required');
  sourceExact++;
 }else sourceNeutral++;
 if(id.endsWith('/hBP05-080_U.png')||id.endsWith('/hBP05-080_P.png'))assert.equal(preview,null,'near-identical U/P cannot be distinguished by this synthetic art-only fixture');
}
if(completeSoraz)assert.ok(sourceExact>=4);
console.log('Source-grid synthetic hBP05-080 regression:',{sourceExact,sourceNeutral,wrong:0},'(not physical camera accuracy)');

// Cold bundle equality: the manifest-serialized digest, not raw source bytes,
// determines whether a redundant public asset download/reinstall is needed.
{
 const makeSeedPlatform=(manifestPayload,indexPayload,hash=sha)=>{
  const calls=[];
  return {calls,platform:{origin:'https://holohunter.dicoge.com',sha256:hash,fetch:async(url,opts)=>{
   calls.push({url,method:opts.method});return {ok:true,status:200,url,headers:{get:key=>key==='content-type'?'application/json':null},
    text:async()=>url.endsWith('/manifest.json')?manifestPayload:indexPayload};
  }}};
 };
 const seed=JSON.parse(artText),equal=makeSeedPlatform(manifestText,artText),seeds=[],installs=[];
 const loader=createArtworkIndexRefresh(equal.platform,(idx,digest)=>installs.push(digest),()=>clock,seed.entries.length,{index:seed,onDigest:d=>seeds.push(d)});
 assert.deepEqual(await Promise.all([loader.refresh(),loader.refresh()]),['unchanged','unchanged']);
 assert.equal(equal.calls.length,1,'same canonical digest only downloads manifest, not bundled index');
 assert.equal(installs.length,0,'unchanged index does not clear warmed matcher caches');
 assert.deepEqual(seeds,[manifest.asset.sha256]);
 assert.equal(await loader.refresh(true),'unchanged');assert.equal(equal.calls.length,2);
 // Same byte size is not sufficient: change one valid grid character.
 const altered=structuredClone(seed);altered.entries[0][2]=(altered.entries[0][2][0]==='A'?'B':'A')+altered.entries[0][2].slice(1);
 const alteredText=JSON.stringify(altered);
 assert.equal(Buffer.byteLength(alteredText),Buffer.byteLength(artText));
 const alteredHash=await sha(alteredText);
 const alteredManifest=structuredClone(release.manifest);
 const asset=alteredManifest.assets.artworkIndexExpanded??alteredManifest.assets.artworkIndex;
 asset.path=asset.path.replace(asset.sha256,alteredHash);asset.sha256=alteredHash;
 const different=makeSeedPlatform(JSON.stringify(alteredManifest),alteredText),differentInstalls=[];
 const updated=createArtworkIndexRefresh(different.platform,(idx,digest)=>differentInstalls.push({idx,digest}),()=>clock,seed.entries.length,{index:seed,onDigest:()=>assert.fail('different digest seeded')});
 assert.equal(await updated.refresh(),'updated');assert.equal(different.calls.length,2);
 assert.equal(differentInstalls[0].digest,alteredHash);assert.deepEqual(differentInstalls[0].idx,altered);
 // If the local fingerprint operation fails, the original verified path still works.
 let hashes=0;const uncertain=makeSeedPlatform(manifestText,artText,async t=>{if(++hashes===1)throw Error('digest unavailable');return sha(t)}),uncertainInstalls=[];
 const fallback=createArtworkIndexRefresh(uncertain.platform,(idx,d)=>uncertainInstalls.push(d),()=>clock,seed.entries.length,{index:seed});
 assert.equal(await fallback.refresh(),'updated');assert.equal(uncertain.calls.length,2);assert.deepEqual(uncertainInstalls,[manifest.asset.sha256]);
 console.log('Cold bundle exact digest: one manifest GET / no reinstall; same-size different digest and failed local digest use verified fetch: PASS');
}
