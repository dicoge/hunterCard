import assert from 'node:assert/strict';
import fs from 'node:fs';
import { matchNativeArtwork, nativeSampleVector, nativeReferenceVector } from '../src/services/localArtwork.ts';
import imageHandler from '../api/image.ts';
import { artworkVector, chooseArtwork } from '../src/services/localArtworkMath.ts';
import { recognizeLocalScan, rankLocalPrintingSuggestions, collectLocalPrintingCandidates, previewLocalArtwork, LOCAL_ART_EVIDENCE, raceLocalEvidence } from '../src/services/localScan.ts';
import { LOCAL_OCR_EVIDENCE } from '../src/services/scanPresentation.ts';

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/local-artwork-hbp10-066.json', import.meta.url),'utf8'));
const images = fixtures.map(f => ({ id:f.id,width:f.width,height:f.height,pixels:new Uint8Array(Buffer.from(f.rgba,'base64')) }));
const refs = images.map(a=>({ id:a.id, vector:artworkVector(a) }));
assert.equal(refs.length,2);
assert.ok(refs.every(r => r.vector));
for (const image of images) {
  assert.equal(chooseArtwork(artworkVector(image), refs), image.id, 'official art selects same printing');
  const transformed = { ...image, pixels: Uint8Array.from(image.pixels, (p,i) => i%4===3 ? p : Math.max(0, Math.min(255, Math.round(p*.91+8)))) };
  assert.equal(chooseArtwork(artworkVector(transformed), refs), image.id, 'brightness adjusted photo still resolves exact print');
}
const flat = { ...images[0], pixels: new Uint8Array(images[0].pixels.length).fill(100) };
assert.equal(chooseArtwork(artworkVector(flat), refs), null, 'flat frame no match');
assert.equal(chooseArtwork(artworkVector(images[0]), [refs[0], {...refs[0],id:'different printing same art'}]), null, 'same art cannot disambiguate');
assert.equal(chooseArtwork(artworkVector(images[0]), [refs[0], {...refs[1],vector:null}]), null, 'missing rival ref => no guess');
assert.equal(artworkVector({...images[0],width:101,height:72}),null,'non portrait => picker');
const db = JSON.parse(fs.readFileSync(new URL('../public/data/database.json',import.meta.url),'utf8')).cards;
const actual = images.map(a=>({...db[a.id],imageUrl:db[a.id].officialImage}));
const io = { readNumber:async()=> 'hBP10-066',resolveNumber:async()=>({status:'ambiguous',cardNumber:'hBP10-066',printings:actual}),matchArtwork:async()=>chooseArtwork(artworkVector(images[1]),refs) };
let result=await recognizeLocalScan('local-photo',io);
assert.equal(result.kind,'identity');
assert.equal(result.card.id,actual[1].id);
assert.equal(result.card.sellPrice,null);
assert.equal(result.source,'local_ocr');
assert.ok(result.printings[0].evidence.includes(LOCAL_ART_EVIDENCE));
assert.ok(result.printings[0].evidence.includes(LOCAL_OCR_EVIDENCE));
assert.deepEqual(result.printings.map(c=>c.card.id),[actual[1].id,actual[0].id]);
result=await recognizeLocalScan('local-photo',{...io,matchArtwork:async()=>null});
assert.equal(result.kind,'identity');
assert.equal(result.card.sellPrice,null);
assert.equal(result.card.buyPrice,null);
assert.deepEqual(result.printings.map(c=>[c.card.id,c.card.sellPrice]),actual.map(c=>[c.id,c.sellPrice]));
for(const text of ['hBP10-0660','hBP10-066 hBP10-067','unreliable name','']) {
  let calls=0;
  assert.equal(await recognizeLocalScan('local-photo',{...io,readNumber:async()=>text,resolveNumber:async()=>{calls++; return {status:'none'};}}),null);
  assert.equal(calls,0,'cannot search guesses or ambiguous OCR');
}
const stop=new AbortController();stop.abort();
assert.equal(await recognizeLocalScan('local-photo',io,stop.signal),null);
console.log('local-first scan: publisher R/SR fixture + brightness transforms, missing rival/conflicting numbers, no automatic exact-print price, cancel passed');

const raw = i => ({width:images[i].width,height:images[i].height,pixels:Array.from(images[i].pixels)});
let pathsRequested=[];
assert.equal(await matchNativeArtwork('file:///private/photo.jpg',actual,{
  sampler:{sampleArtwork:async uri=>{assert.equal(uri,'file:///private/photo.jpg');return raw(1)}},
  loadReference:async(path)=>{pathsRequested.push(path);return nativeReferenceVector(raw(actual.findIndex(c=>c.imageUrl.endsWith(path))))}
}),actual[1].id);
assert.equal(pathsRequested.length,2);
assert.ok(pathsRequested.every(p=>p.startsWith('/wp-content/images/cardlist/')));
assert.equal(await matchNativeArtwork('file:///private/photo.jpg',actual,{sampler:null,loadReference:async()=>{throw Error('old binary must not fetch')}}),null);
assert.equal(nativeSampleVector({...raw(1),pixels:[1,2,3]}),null);
assert.equal(await matchNativeArtwork('https://fake-photo.invalid',actual,{sampler:{sampleArtwork:async()=>{throw Error('network URI forbidden')}},loadReference:async()=>null}),null);
const kt = fs.readFileSync(new URL('../modules/holohunter-ocr-geometry/android/src/main/java/com/holohunter/ocrgeometry/HoloHunterOcrGeometryModule.kt',import.meta.url),'utf8');
assert.match(kt,/AsyncFunction\("sampleArtwork"\)/);
assert.match(kt,/withContext\(Dispatchers.IO\)/);
assert.match(kt,/Bitmap.createScaledBitmap\(upright, 72, 101, true\)/);
assert.match(kt,/resized.getPixels/);
const fetchOrig = globalThis.fetch;
let fetched=[];
globalThis.fetch=async(uri,opt)=>{fetched.push([uri,opt]);return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}})};
try {
 const request=path=>new Request('https://holohunter.dicoge.com/api/image?officialPath='+encodeURIComponent(path));
 const path = new URL(actual[1].imageUrl).pathname;
 assert.equal((await imageHandler(request(path))).status,200);
 assert.equal(fetched[0][0],actual[1].imageUrl);
 assert.equal(fetched[0][1].redirect,'error');
 assert.equal((await imageHandler(request('https://bad.invalid/image.png'))).status,400);
 assert.equal((await imageHandler(request('/wp-content/images/cardlist/../foo.png'))).status,400);
 assert.equal(fetched.length,1);
} finally {globalThis.fetch=fetchOrig;}
console.log('Native optional sampler adapter, old-binary fail closed, source contract, public exact-art proxy: PASS');

const { suggestLocalCardNumbers } = await import('../src/services/localArtworkSuggestions.ts');
const thumbnails = JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-thumbnails.json',import.meta.url),'utf8'));
for (const t of thumbnails) {
  const pixels=new Uint8Array(Buffer.from(t.rgba,'base64'));
  const vector=artworkVector({width:t.width,height:t.height,pixels});
  const suggestions=suggestLocalCardNumbers(vector);
  assert.ok(suggestions.includes(t.number),t.number+' must be among local suggestions: '+suggestions);
}
assert.deepEqual(suggestLocalCardNumbers(null),[]);
console.log('Existing 1,386-number thumbnail index, 5 source image suggestion checks: PASS');

const {localArtworkNumberSuggestions}=await import('../src/services/robustArtworkSuggestions.ts');
const rotate180=a=>{
 const pixels=new Uint8Array(a.pixels.length);
 for(let i=0;i<pixels.length;i+=4)pixels.set(a.pixels.subarray(a.pixels.length-i-4,a.pixels.length-i),i);
 return {...a,pixels}
};
const dim=a=>({...a,pixels:Uint8Array.from(a.pixels,(v,i)=>i%4===3?v:Math.round(v*.62))});
for(const a of [...images,...thumbnails.map(t=>({id:t.number,width:t.width,height:t.height,pixels:new Uint8Array(Buffer.from(t.rgba,'base64'))}))]){
 const number=a.id.split('_')[0];
 for(const q of [a,rotate180(a),dim(a)])assert.ok(localArtworkNumberSuggestions(q).includes(number),'robust visual number suggestions: '+number);
}
assert.deepEqual(localArtworkNumberSuggestions(flat),[],'flat image not suggested');
console.log('Robust index: local publisher variants + old thumbnails, rotation/exposure, flat rejection: PASS');

const {localArtworkSuggestions}=await import('../src/services/robustArtworkSuggestions.ts');
for(const im of images){
 const match=localArtworkSuggestions(im).find(m=>m.number==='hBP10-066');
 assert.ok(match);
 const rows=rankLocalPrintingSuggestions(actual,match);
 assert.equal(rows[0].card.id,im.id,'visual-only exact art recommendation ranks correct official printing first');
 assert.ok(rows[0].evidence?.includes(LOCAL_ART_EVIDENCE),'recommendation requires complete sibling gallery');
 assert.equal(rows.length,2);
 const missing=[...actual,{...actual[0],id:'new-unindexed',imageUrl:'https://hololive-official-cardgame.com/wp-content/images/cardlist/hBP10/new.png'}];
 assert.ok(rankLocalPrintingSuggestions(missing,match).every(c=>!c.evidence),'new or unseen art must not highlight any sibling');
 const sameArt=[...actual,{...actual[0],id:'same-art'}];
 assert.ok(rankLocalPrintingSuggestions(sameArt,match).every(c=>!c.evidence),'same artwork never highlights a specific printing');
}
// A distinctly recommended complete publisher gallery answers with the actual
// printing preview, not a generic picker; add remains an explicit UI action.
for(const im of images){
 const matches=localArtworkSuggestions(im);
 const resolution={status:'ambiguous',cardNumber:'hBP10-066',printings:actual};
 const preview=previewLocalArtwork(matches,()=>resolution);
 assert.equal(preview?.kind,'best');assert.equal(preview?.suggested,true);assert.equal(preview?.card.id,im.id);
 assert.equal(preview?.alternatives.length,1);
 assert.equal(previewLocalArtwork(matches,()=>({...resolution,printings:[...actual,{...actual[0],id:'unindexed',imageUrl:'https://example.test/new.png'}]})),null);
 assert.equal(previewLocalArtwork(matches,()=>({...resolution,printings:[...actual,{...actual[0],id:'same-art'}]})),null);
 assert.equal(previewLocalArtwork([...matches,{number:'hBP10-067',officialArtUrls:[]}],()=>resolution),null);
 assert.equal(previewLocalArtwork(matches,()=>resolution,{kind:'none',reason:'number_name_conflict',suggestions:[]}),null);
}
assert.equal(previewLocalArtwork([{number:'hBP10-066',officialArtUrls:[]}],()=>({status:'unique',card:actual[0]}))?.card.id,actual[0].id,'a single current printing skips redundant picker but remains suggested');
console.log('Bundled R and SR recommendation order, direct explicitly-confirmed preview, missing/same-art/conflict refusal: PASS');
// Actual popular reprint number has more than eight rows; the old ScanScreen
// silently skipped all candidates on this art-only path and truncated OCR's
// full printing picker. Keep every resolved exact printing and own price.
const many=Object.values(db).filter(c=>c.cardNumber==='hBP01-104').map(c=>({...c,imageUrl:c.officialImage}));
assert.ok(many.length>8,'regression fixture must exceed the old UI cap');
const shippedRefs=JSON.parse(fs.readFileSync(new URL('../data/local-art-robust-index.json',import.meta.url),'utf8')).entries;
const indexedSources=new Set(shippedRefs.filter(([n,id])=>n==='hBP01-104'&&id.startsWith('official:')).map(([,id])=>id.slice(9)));
assert.ok(many.every(c=>indexedSources.has(c.officialImage)),'all exact official art for this previously missed popular reprint must be indexed');

const full=collectLocalPrintingCandidates([{number:'hBP01-104',officialArtUrls:[]}],()=>({status:'ambiguous',cardNumber:'hBP01-104',printings:many}));
assert.deepEqual(full.map(c=>[c.card.id,c.card.sellPrice]),many.map(c=>[c.id,c.sellPrice]));
assert.ok(full.every(c=>c.confidence===0&&!c.evidence),'no false exact-art recommendation');
const scanSource=fs.readFileSync(new URL('../src/screens/ScanScreen.tsx',import.meta.url),'utf8');
assert.match(scanSource,/candidates: preservePrintings \? candidates : candidates\.slice\(0, 8\)/);
assert.match(scanSource,/matchSheet\.kind === 'identity' \|\| matchSheet\.source === 'local_ocr'/);
assert.doesNotMatch(scanSource,/options\.length \+ suggestions\.length <= 8/);
console.log('All exact printings preserved for a popular reprint: PASS',many.length);


let cancelled=false;
const fast=await raceLocalEvidence(signal=>new Promise(resolve=>signal.addEventListener('abort',()=>{cancelled=true;resolve(null)},{once:true})),async()=>[{number:'hBP10-066',officialArtUrls:[],quick:true}],new AbortController().signal);
assert.ok(cancelled,'fast visual choice cancels pending OCR');
assert.equal(fast.presentation,null,'visual-only candidate never self-confirms');
assert.equal(fast.matches[0].number,'hBP10-066');
const exact=await raceLocalEvidence(async()=>({kind:'identity',card:actual[0],printings:[]}),async()=>[{number:'hBP10-066',officialArtUrls:[],quick:false}],new AbortController().signal);
assert.equal(exact.presentation.kind,'identity','strict OCR path proceeds when art not strong');
const weak=await raceLocalEvidence(async()=>null,async()=>[{number:'hBP10-066',officialArtUrls:[],quick:false}],new AbortController().signal);
assert.equal(weak.matches.length,1,'weak visual suggestion retained only after OCR miss');
const wrong={...actual[0],cardNumber:'hBP10-067',id:'wrong'};
const conflict=await raceLocalEvidence(async()=>({kind:'best',card:wrong,evidence:[],alternatives:[]}),async()=>{await new Promise(r=>setTimeout(r,20));return [{number:'hBP10-066',officialArtUrls:[],quick:true}]},new AbortController().signal);
assert.equal(conflict.presentation,null,'warm but wrong OCR must not hide delayed independent visual evidence');
assert.equal(conflict.matches[0].number,'hBP10-066');
assert.equal(conflict.conflictingOcr.card.id,'wrong');
const corroborated=await raceLocalEvidence(async()=>({kind:'best',card:actual[0],evidence:[],alternatives:[]}),async()=>{await new Promise(r=>setTimeout(r,20));return [{number:'hBP10-066',officialArtUrls:[]}]},new AbortController().signal);
assert.equal(corroborated.presentation.card.id,actual[0].id);
let slowCancelled=false;
const brief=Date.now();
const slow=await raceLocalEvidence(signal=>new Promise(resolve=>signal.addEventListener('abort',()=>{slowCancelled=true;resolve(null)},{once:true})),async()=>[{number:'hBP10-066',officialArtUrls:[]}],new AbortController().signal);
assert.equal(slow.presentation,null);
assert.equal(slow.matches[0].number,'hBP10-066');
assert.ok(slowCancelled&&Date.now()-brief<2500,'visual candidate must be usable without blocking on slow OCR');
console.log('Parallel local evidence: delayed visual contradiction never confirms wrong warm OCR; matching evidence and fast visual remain usable: PASS');

// Synthetic glare over an official publisher reference, not a user's private photo.
const {inflateSync}=await import('node:zlib');
const {localArtworkSuggestions:glareSuggestions}=await import('../src/services/robustArtworkSuggestions.ts');
const {regionalNumber,regionalReference}=await import('../src/services/regionalArtwork.ts');
const {descriptor,queryVectors,rankArtwork,numberSuggestions}=await import('../src/services/robustArtwork.ts');
const {nativeDetailedSampleArtwork}=await import('../src/services/localArtwork.ts');
const marine=JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-marine-glare.json',import.meta.url),'utf8'));
const index=JSON.parse(fs.readFileSync(new URL('../data/local-art-robust-index.json',import.meta.url),'utf8')).entries;
const gallery=index.map(([number,id,b64])=>({number,id,vector:descriptor(Float32Array.from(Buffer.from(b64,'base64'),v=>v/255))})).filter(r=>r.vector);
const withheld=index.filter(([number])=>number!==marine.number).map(([number,,b64])=>regionalReference(number,Float32Array.from(Buffer.from(b64,'base64'),v=>v/255))).filter(Boolean);
for(const packed of marine.rgbaZlib){
 const photo={width:marine.width,height:marine.height,pixels:Uint8Array.from(inflateSync(Buffer.from(packed,'base64')))};
 assert.deepEqual(numberSuggestions(rankArtwork(queryVectors(photo),gallery)),[],'whole-image match intentionally misses heavy synthetic glare');
 assert.deepEqual(glareSuggestions(photo),[{number:marine.number,officialArtUrls:[]}],'regional fallback only proposes number, no printing or quick OCR bypass');
 assert.equal(regionalNumber(photo,withheld),null,'withhold true number: do not suggest another card');
}
// Exact official SR artwork must be in the current catalog gallery. Unlike
// generic thumbnail evidence, this source is the distinct hCO03 illustration.
const laplus=JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-laplus-public.json',import.meta.url),'utf8'));
assert.ok(index.some(([number,id])=>number===laplus.number&&id==='official:'+laplus.source));
const laplusPixels=inflateSync(Buffer.from(laplus.rgbaZlib,'base64'));
const noLaplusGallery=gallery.filter(r=>r.number!==laplus.number);
const noLaplusRegional=index.filter(([number])=>number!==laplus.number).map(([number,,b64])=>regionalReference(number,Float32Array.from(Buffer.from(b64,'base64'),v=>v/255))).filter(Boolean);
for(const strength of [0,.35,.75]){
 const pixels=Uint8Array.from(laplusPixels,(v,k)=>{
  if(k%4===3)return v;
  const x=(k>>2)%laplus.width,y=Math.floor((k>>2)/laplus.width);
  const alpha=Math.min(.95,strength*.25+Math.max(0,strength*(1-Math.abs(x+y*.7-143)/18))*Math.max(0,y-60)/80);
  return Math.round(v*(1-alpha)+255*alpha);
 });
 const photo={width:laplus.width,height:laplus.height,pixels};
 assert.deepEqual(glareSuggestions(photo).map(r=>r.number),[laplus.number],'source-backed Laplus card under synthetic foil reflection');
 assert.deepEqual(numberSuggestions(rankArtwork(queryVectors(photo),noLaplusGallery)),[],'withhold true number: no false whole-image candidate');
 assert.equal(regionalNumber(photo,noLaplusRegional),null,'withhold true number: no false regional candidate');
}
console.log('Exact official Laplus SR artwork and synthetic lower-half glare (three levels, withheld controls): PASS');
const detailBytes=Buffer.alloc(300*420*4,129);
const detail={width:300,height:420,rgbaB64:detailBytes.toString('base64')};
assert.deepEqual(nativeDetailedSampleArtwork(detail)?.pixels,new Uint8Array(detailBytes),'bounded packed native image roundtrip');
assert.equal(nativeDetailedSampleArtwork({...detail,rgbaB64:'not pixels'}),null);
assert.match(kt,/AsyncFunction\("sampleArtworkDetailed"\)/);
assert.match(kt,/Base64\.encodeToString\(rgba, android\.util\.Base64\.NO_WRAP\)/);
console.log('Regional foil-glare recovery: 3 official synthetic images, 3 withheld controls, neutral number-only candidates, packed native sample: PASS');

// Source integrity and cancellation for the optional same-art web worker.
await import('./test-printing-detail.mjs');

// Unresolved results: a candidate's position in an API response is not visual evidence.
// Use existing public catalogue grids only, never user photos or a network request.
{
  const {previewClosest}=await import('../src/services/candidateArtwork.ts');
  const {candidateGrids}=await import('../src/services/robustArtworkSuggestions.ts');
  const {presentMatch}=await import('../src/services/scanPresentation.ts');
  for(const n of ['hBP03-029','hBP01-051']){
    const options=Object.values(db).filter(c=>c.cardNumber===n&&!c.id.includes('_ent07')).map(c=>({card:{...c,imageUrl:c.officialImage},confidence:0}));
    assert.equal(options.length,5);
    const refs=candidateGrids(options);
    assert.equal(refs.length,5);
    for(const {url,grid} of refs){
      const width=120,height=168,pixels=new Uint8ClampedArray(width*height*4);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const col=Math.floor(((x/width-.5)/.76+.5)*12),row=Math.floor(((y/height-.5)/.76+.5)*16);
        for(let c=0;c<3;c++)pixels[(y*width+x)*4+c]=col>=0&&row>=0&&col<12&&row<16?grid[(row*12+col)*3+c]*180+24:30;
        pixels[(y*width+x)*4+3]=255;
      }
      const image={width,height,pixels};
      const target=options.find(c=>c.card.imageUrl===url);
      const list=[...options.filter(c=>c!==target),target];
      const local={kind:'none',suggestions:list,source:'local_ocr',reason:'no_card_number'};
      for(const original of [local,...['identity_only','no_match'].map(status=>presentMatch({match:{status,alternatives:list,reason:'low_evidence'}}))]){
        // Keep every candidate but remove the true reference. Even a
        // visually close sibling must never win by default. Restore the
        // full index immediately afterwards and verify all corrections.
        const others=refs.filter(r=>r.url!==url);
        for(const count of [2,3,4]){
          const partial=()=>others.slice(0,count);
          assert.equal(previewClosest(original,image,partial),original,'missing true art: '+count);
        }
        const unusable=()=>[...others,{url,grid:new Float32Array(576)}];
        assert.equal(previewClosest(original,image,unusable),original,'flat reference');
        const stale=()=>[...others,{url:url+'-stale',grid}];
        assert.equal(previewClosest(original,image,stale),original,'wrong reference URL');
        const result=previewClosest(original,image,candidateGrids);
        assert.equal(result.kind,'best',target.card.id);
        assert.equal(result.suggested,true);
        assert.equal(result.source,original.source);
        assert.equal(result.card.id,target.card.id);
        assert.equal(result.alternatives[0].card.id,target.card.id);
        assert.deepEqual(result.alternatives.map(c=>c.card.id).sort(),options.map(c=>c.card.id).sort());
        assert.equal(previewClosest(result,image,()=>{throw Error('direct preview must not be rescored');}),result);
      }
      assert.equal(previewClosest(local,image,()=>[refs[0]]),local);
      assert.equal(previewClosest(local,image,()=>refs.map(r=>({...r,grid}))),local);
      pixels.fill(125);
      assert.equal(previewClosest(local,image,candidateGrids),local);
    }
  }
  console.log('PASS partial gallery: 90 withheld, 30 flat and 30 stale; complete gallery restored');
  console.log('PASS five-way art preview: all 10 official variants, local and cloud, no arbitrary fallback');
}
