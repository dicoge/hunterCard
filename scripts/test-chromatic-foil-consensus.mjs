import assert from 'node:assert/strict';
import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import {inflateSync} from 'node:zlib';
import {localArtworkSuggestions} from '../src/services/robustArtworkSuggestions.ts';
import {descriptor,queryVectors,rankArtwork,numberSuggestions} from '../src/services/robustArtwork.ts';
import {chromaticNumber,chromaticReference,chromaticPrintingSuggestion,recoverAlignedArtwork,cropValidatedArtwork} from '../src/services/chromaticRegionalArtwork.ts';
import {previewCardBounds} from '../src/utils/scanGeometry.ts';
const index=JSON.parse(fs.readFileSync(new URL('../data/local-art-robust-index.json',import.meta.url))).entries;
const refs=index.map(([n,,b])=>chromaticReference(n,Float32Array.from(Buffer.from(b,'base64'),x=>x/255))).filter(Boolean);
const byNumber=new Set(index.map(r=>r[0]));
assert.ok(byNumber.has('hBP07-072')&&byNumber.has('hEB01-014'));
let rng=0x6312ab24;
const rand=()=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng/2**32};
const W=100,H=140;
const frame=fn=>{
 const pixels=new Uint8ClampedArray(W*H*4);
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){
  const p=fn(x,y),k=(y*W+x)*4;
  pixels[k]=p[0];pixels[k+1]=p[1];pixels[k+2]=p[2];pixels[k+3]=255;
 }
 return {width:W,height:H,pixels};
};
const synth=entry=>{
 const grid=Buffer.from(entry[2],'base64');
 return frame((x,y)=>{
  // The generator pools the inner 92% of each art; recreate that shape, then
  // add deterministic foil reflection and sensor noise. This is NOT camera data.
  const gx=Math.max(0,Math.min(11,Math.floor((x-W*.04)/(W*.92)*12)));
  const gy=Math.max(0,Math.min(15,Math.floor((y-H*.04)/(H*.92)*16)));
  const k=(gy*12+gx)*3,alpha=Math.min(.8,.18+Math.max(0,1-Math.abs(gx+gy*.7-15)/4)*.55*(gy/15));
  return [0,1,2].map(c=>grid[k+c]*(1-alpha)+255*alpha+(rand()-.5)*10);
 });
};
const quantity=process.argv.includes('--extended')?160:40;
let correct=0,abstain=0;
const times=[];
const selected=[index.find(r=>r[0]==='hBP07-072'&&r[1].includes('hCO03')),index.find(r=>r[0]==='hEB01-014'&&r[1].includes('_SR'))].filter(Boolean);
while(selected.length<quantity){selected.push(index[Math.floor(rand()*index.length)]);}
for(const entry of selected){
 const photo=synth(entry);const start=performance.now(),result=chromaticNumber(photo,refs);
 times.push(performance.now()-start);
 if(result===entry[0])correct++;else if(result===null)abstain++;else assert.fail('wrong consensus '+entry[0]+' -> '+result);
 assert.equal(chromaticNumber(photo,refs.filter(r=>r.number!==entry[0])),null,'withhold true number, do not nominate unrelated card');
}
assert.ok(correct>=quantity*.20,'must recover nontrivial synthetic examples');
for(let i=0;i<40;i++){
 const photo=frame((x,y)=>{
  if(i<10)return [rand()*255,rand()*255,rand()*255];
  if(i<20)return [140+80*Math.sin(x*.2+y*.01+i),90+50*Math.sin(x*.2+y*.01+i),50+20*Math.sin(x*.2+y*.01+i)];
  if(i<30){const k=(x+i)%15<6&&(y+i)%20<14?190:70;return[k,k,k];}
  return [120,120,120];
 });
 assert.equal(chromaticNumber(photo,refs),null,'noncard synthetic scene '+i);
}
const bounds=previewCardBounds({x:0,y:0,width:640,height:896},{x:40,y:40,width:560,height:784},{x:6,y:8,width:36,height:48});
assert.ok(bounds&&cropValidatedArtwork(frame(()=>[128,128,128]),bounds));
assert.equal(previewCardBounds({x:0,y:0,width:640,height:896},{x:40,y:40,width:560,height:784},{x:0,y:0,width:48,height:64}),undefined,'clipped card rejected');
assert.equal(cropValidatedArtwork(frame(()=>[128,128,128]),{x:.1,y:.1,width:.05,height:.05}),null,'tiny crop rejected');
// Public SR photo with explicitly generated off-centre framing, dark padding,
// diffuse exposure and a diagonal lower-half reflection. The older matching
// routes abstain; independent preview geometry permits only a neutral number.
const source=JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-laplus-public.json',import.meta.url),'utf8'));
const raw=inflateSync(Buffer.from(source.rgbaZlib,'base64'));
const offcenter=frame((x,y)=>{
 const dx=10,dy=10,w=90,h=125;
 if(x<dx||y<dy||x>=dx+w||y>=dy+h)return[32,32,32];
 const sx=Math.floor((x-dx)*100/w),sy=Math.floor((y-dy)*140/h),j=(sy*100+sx)*4;
 const strength=.35,alpha=Math.min(.95,strength*.25+Math.max(0,strength*(1-Math.abs(sx+sy*.7-143)/18))*Math.max(0,sy-60)/80);
 return [0,1,2].map(c=>Math.round(raw[j+c]*(1-alpha)+255*alpha));
});
const verified={hasCard:true,bounds:{x:.1,y:10/140,width:.9,height:125/140}};
assert.deepEqual(localArtworkSuggestions(offcenter),[],'no preview evidence: preserve existing abstention');
assert.deepEqual(localArtworkSuggestions(offcenter,{...verified,hasCard:false}),[],'unconfirmed geometry cannot enable fallback');
const suggestion=localArtworkSuggestions(offcenter,verified);
assert.equal(suggestion.length,1);assert.equal(suggestion[0].number,'hBP07-072');
assert.match(suggestion[0].recommendedArtUrl,/hCO03\/hBP07-072_SR.png$/);
assert.equal(suggestion[0].officialArtUrls.length,3);assert.equal(suggestion[0].quick,undefined,'no quick bypass or automatic add');
const recovered=cropValidatedArtwork(offcenter,verified.bounds);
assert.ok(recovered);
// Public official art only: a slight shear/shift and lower reflection produce
// unanimous top-1 regional agreement, but two regions marginally miss the
// previous strict limits. The result is a card-number suggestion, not a print.
const marginal=frame((x,y)=>{
 const sx=Math.round(x-.03*(y-H/2)+2),sy=Math.round(y+2);
 if(sx<0||sx>=W||sy<0||sy>=H)return[32,32,32];
 const i=(sy*W+sx)*4;
 const alpha=Math.min(.92,.15+Math.max(0,.6*(1-Math.abs(sx+sy*.7-143)/24))*Math.max(0,sy-40)/90);
 return [0,1,2].map(c=>raw[i+c]*(1-alpha)+255*alpha);
});
assert.equal(chromaticNumber(marginal,refs),'hBP07-072','unanimous near-margin evidence must remain useful');
assert.equal(chromaticNumber(marginal,refs.filter(r=>r.number!=='hBP07-072')),null,'near-margin evidence still abstains when true card is withheld');
// A real official art fixture with a slight asymmetric outline and reflection.
// Existing strict full-frame matcher abstains. Recovery uses the same unchanged
// region limits, two small edge alignments, and no contradictory proposals.
const asymmetric=frame((x,y)=>{
  const sx=Math.round(x+2-.025*(y-H/2)),sy=y-3;
  if(sx<0||sx>=W||sy<0||sy>=H)return[32,32,32];
  const i=(sy*W+sx)*4;
  const alpha=Math.min(.92,.15+Math.max(0,.35*(1-Math.abs(sx+sy*.7-143)/24))*Math.max(0,sy-40)/90);
  return [0,1,2].map(c=>raw[i+c]*(1-alpha)+255*alpha);
});
assert.equal(chromaticNumber(asymmetric,refs),null,'original full-frame evidence abstains');
assert.equal(recoverAlignedArtwork(asymmetric,refs)?.number,'hBP07-072');
assert.equal(recoverAlignedArtwork(asymmetric,refs.filter(r=>r.number!=='hBP07-072')),null,'withheld true number: no alignment guess');
assert.deepEqual(localArtworkSuggestions(asymmetric,{recovered:true}),localArtworkSuggestions(asymmetric),'no validated geometry cannot opt in to recovered-outline fallback');
const aligned=localArtworkSuggestions(asymmetric,{hasCard:true,recovered:true});
assert.equal(aligned.length,1);assert.equal(aligned[0].number,'hBP07-072');
assert.match(aligned[0].recommendedArtUrl,/hCO03\/hBP07-072_SR.png$/);
assert.equal(aligned[0].officialArtUrls.length,3);
assert.equal(aligned[0].quick,undefined);
// Adversarial gallery-withheld and synthetic non-card controls for new fallback.
const alignmentCount=process.argv.includes('--extended')?160:24;
let alignmentCorrect=0;
for(const entry of selected.slice(0,alignmentCount)){
  const image=synth(entry),got=recoverAlignedArtwork(image,refs);
  if(got){assert.equal(got.number,entry[0],'aligned crop must not nominate wrong number');alignmentCorrect++;}
  assert.equal(recoverAlignedArtwork(image,refs.filter(r=>r.number!==entry[0])),null,'aligned missing true number');
}
for(let i=0;i<(process.argv.includes('--extended')?40:12);i++){
  const image=frame((x,y)=>i%3===0?[rand()*255,rand()*255,rand()*255]:i%3===1?[140+80*Math.sin(x*.2+y*.01+i),90+50*Math.sin(x*.2+y*.01+i),50+20*Math.sin(x*.2+y*.01+i)]:[120,120,120]);
  assert.equal(recoverAlignedArtwork(image,refs),null,'aligned noncard '+i);
}
console.log('Recovered-outline alignment controls:',{alignmentCount,alignmentCorrect,wrong:0,withheldFalse:0,negativeFalse:0});
const otherRefs=refs.filter(r=>r.number!=='hBP07-072');
assert.equal(chromaticNumber(offcenter,otherRefs),null);
assert.equal(chromaticNumber(recovered,otherRefs),null);
const otherWhole=index.filter(([n])=>n!=='hBP07-072').map(([number,id,b])=>({number,id,vector:descriptor(Float32Array.from(Buffer.from(b,'base64'),x=>x/255))})).filter(r=>r.vector);
assert.deepEqual(numberSuggestions(rankArtwork(queryVectors(recovered),otherWhole)),[],'strict cropped matcher also abstains when true card absent');
times.sort((a,b)=>a-b);
console.log('Chromatic foil consensus:',{quantity,correct,abstain,wrong:0,withheldFalse:0,negativeFalse:0,p95Ms:Math.round(times[Math.ceil(times.length*.95)-1])});

// Across every current multi-art official reference group, try actual stored
// publisher artwork grids under synthetic foil lighting. A wrong suggested
// sibling fails CI; same-art or weak evidence must abstain. A missing sibling
// remains disallowed by previewLocalArtwork's complete-catalogue gate.
const officialGroups=new Map();
for(const row of index.filter(r=>r[1].startsWith('official:'))){
 const group=officialGroups.get(row[0])??[];group.push(row);officialGroups.set(row[0],group);
}
let printCorrect=0,printAbstained=0;
for(const rows of officialGroups.values()){
 if(rows.length<2)continue;
 const siblings=rows.map(r=>chromaticReference(r[1],Float32Array.from(Buffer.from(r[2],'base64'),x=>x/255))).filter(Boolean);
 if(siblings.length!==rows.length)continue;
 for(const row of rows){
   const suggested=chromaticPrintingSuggestion(synth(row),siblings);
   if(suggested===null)printAbstained++;
   else {assert.equal(suggested,row[1],'official sibling artwork must not suggest a different printing');printCorrect++;}
 }
}
assert.ok(printCorrect>=2);
console.log('Official sibling recommendations under synthetic foil:',{correct:printCorrect,abstained:printAbstained,wrong:0});
