import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inflateSync } from 'node:zlib';
import { analyzePixels, frameDistance, analyzeFrameWithStability, resetAutoScan } from '../src/services/autoScanService.ts';
import { previewArtworkNumber } from '../src/services/robustArtworkSuggestions.ts';
import { mapViewportRectToSource, chooseWebOverlayRect, recoverPaddedCardCrop } from '../src/utils/scanGeometry.ts';
import { frame, sceneWithCard, W,H } from './lib/web-scan-pixels.mjs';
const samples=JSON.parse(fs.readFileSync(new URL('./fixtures/local-artwork-hbp10-066.json',import.meta.url),'utf8'));
const normal=analyzePixels(sceneWithCard(samples[1]));
const foil=analyzePixels(sceneWithCard(samples[1],{contrast:.5,offset:64,glare:true}));
const jitter=analyzePixels(sceneWithCard(samples[1],{dx:1}));
const other=analyzePixels(sceneWithCard(samples[0]));
assert.ok(normal.hasCard,'source-backed card with visible boundary');
assert.ok(foil.hasCard,'low contrast / reflective art can trigger');
assert.ok(jitter.hasCard && frameDistance(normal.signature,jitter.signature)<.075,'minor hand jitter stable');
assert.ok(other.hasCard,'alternate official art also detected');
assert.ok(frameDistance(normal.signature,other.signature)>.075,'changed official artwork re-arms immediately');
const negative = {
  'blank':frame(()=>128),
  'dark':frame((x,y)=>6+(x*y)%5),
  'bright':frame((x,y)=>250+(x*y)%5),
  'wood horizontal irregular grain':frame((x,y)=>[110+50*Math.sin(y*.6+x*.055),66+40*Math.sin(y*.6+x*.055),36+20*Math.sin(y*.6+x*.055)]),
  'wood vertical irregular grain':frame((x,y)=>[120+70*Math.sin(x*.7+y*.04),90+40*Math.sin(x*.7+y*.04),50+20*Math.sin(x*.7+y*.04)]),
  'random speckled surface':frame((x,y)=>80+((Math.imul(x+33,y+29)*18317)>>>8)%150),
  'wall checker tiles':frame((x,y)=>(Math.floor(x/8)+Math.floor(y/8))%2?175:60),
  'wall horizontal grout':frame((x,y)=>y%12===0?45:180),
  'wall diagonal light shafts':frame((x,y)=>65+100*(Math.sin((x+y)*.55)>.1)),
  'landscape picture':frame((x,y)=>x>4&&x<43&&y>20&&y<44?80+100*Math.sin(x*.3+y*.4)**2:30),
  'portrait phone 9:19 screen':frame((x,y)=>x>10&&x<37&&y>2&&y<61?((x>13&&x<34&&y>6&&y<58)?85+90*Math.sin(y*.3+x*.2)**2:9):50),
  'rounded hand silhouette with fingers':frame((x,y)=>(((x-25)/15)**2+((y-39)/20)**2<1 || (y>7&&y<40&&(x%7)<4&&x>10&&x<40))?[176,128,96]:[47,48,50]),
  'open rectangle three borders':frame((x,y)=>((x===6||x===41)&&y>5&&y<59)||(y===5&&x>=6&&x<=41)?240:35),
  'small card far away':frame((x,y)=>x>19&&x<28&&y>23&&y<37?160:36),
  'two side-by-side objects':frame((x,y)=>((x>2&&x<20||x>28&&x<45)&&y>16&&y<45)?155:35),
  'keyboard keys':frame((x,y)=>x%10>1&&x%10<8&&y%10>1&&y%10<8?95+(x*y)%40:24),
};
for(let seed=1;seed<=8;seed++){
  let state=seed;
  negative['varied random tabletop '+seed]=frame(()=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return 30+(state%190);
  });
}
for(const [name,pixels] of Object.entries(negative)){
  assert.equal(analyzePixels(pixels).hasCard,false,name+' should not trigger');
  assert.equal(previewArtworkNumber({width:W,height:H,pixels}),null,name+' should not trigger with visual fallback either');
}
for(const art of samples){
 const pixels=Uint8Array.from(Buffer.from(art.rgba,'base64'));
 assert.equal(previewArtworkNumber({width:art.width,height:art.height,pixels}),'hBP10-066','real official art semantic probe');
}
const additional=JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-thumbnails.json',import.meta.url),'utf8'));
let recognized=0;
for(const t of additional)for(const background of [12,34,90,180,230])if(analyzePixels(sceneWithCard(t,{background})).hasCard)recognized++;
assert.ok(recognized>=24,`held-out source thumbnails on varied backgrounds: ${recognized}/25`);
const r=mapViewportRectToSource({x:0,y:0,width:390,height:844},{width:1920,height:1080},{x:50,y:200,width:290,height:405},{padXRatio:.08,padYRatio:.08});
assert.ok(r.x>50 && r.width!==290 && r.y>=0 && r.y+r.height<=1080,'cover fit uses camera pixels, not CSS');
let allocations=0,draws=0,drawArgs;
globalThis.document={createElement:()=>{allocations++;return {width:0,height:0,getContext:()=>({drawImage:(...args)=>{draws++;drawArgs=args},getImageData:()=>({data:sceneWithCard(samples[1])})})}}};
const video={};
resetAutoScan();
assert.equal(analyzeFrameWithStability(video,r).isStable,false);
assert.equal(analyzeFrameWithStability(video,r).isStable,false);
assert.equal(analyzeFrameWithStability(video,r).isStable,true);
assert.equal(allocations,1,'probe canvas reused');
assert.equal(draws,3);
assert.deepEqual(drawArgs.slice(1),[r.x,r.y,r.width,r.height,0,0,48,64]);
// Off-centre Marine artwork under changing exposure: the three real preview
// samples still contain the same card, but uncompensated luma distance exceeds
// the old .075 gate. The artwork here is the public fixture, never a user photo.
const marine=JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-marine-glare.json',import.meta.url),'utf8'));
marine.rgba=inflateSync(Buffer.from(marine.rgbaZlib[0],'base64')).toString('base64');
const exposureFrames=[.86,1,1].map(contrast=>sceneWithCard(marine,{contrast,dx:1,dy:3}));
const exposureAnalysis=exposureFrames.map(analyzePixels);
assert.ok(exposureAnalysis.every(r=>r.hasCard),'geometry must independently pass for every exposure');
assert.ok(frameDistance(exposureAnalysis[0].signature,exposureAnalysis[2].signature)>.075,'reproduces old auto-only stall');
let nextFrame=0;
globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage:()=>{},getImageData:()=>({data:exposureFrames[nextFrame++]})})})};
resetAutoScan();
const exposureVideo={};
assert.equal(analyzeFrameWithStability(exposureVideo,r).isStable,false);
assert.equal(analyzeFrameWithStability(exposureVideo,r).isStable,false);
assert.equal(analyzeFrameWithStability(exposureVideo,r).isStable,true,'exposure change does not prevent the normal automatic shutter gate');
const replaceFrames=[sceneWithCard(samples[0]),sceneWithCard(samples[0]),sceneWithCard(samples[1])];
nextFrame=0;
globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage:()=>{},getImageData:()=>({data:replaceFrames[nextFrame++]})})})};
resetAutoScan();
const replacementVideo={};
assert.equal(analyzeFrameWithStability(replacementVideo,r).isStable,false);
assert.equal(analyzeFrameWithStability(replacementVideo,r).isStable,false);
assert.equal(analyzeFrameWithStability(replacementVideo,r).isStable,false,'different artwork does not pass as a stationary card');
console.log('Public Marine off-centre changing exposure and replacement artwork: PASS');
console.log('Source-image boundary, foil, jitter, '+Object.keys(negative).length+' negative scenes, '+recognized+'/25 held-out positive scenes; stable 3 samples, canvas reuse: PASS');

// A viewfinder transform and mode layout can move without RN onLayout. Prefer the
// measured DOM rectangle, not a stale snapshot that clips the top of a card.
const v={x:0,y:0,width:390,height:844}, stale={x:25,y:166,width:340,height:475}, live={x:27,y:156,width:336,height:469};
assert.deepEqual(chooseWebOverlayRect(v,[{x:0,y:0,width:0,height:0},{...live,y:-600},live],stale),live);
assert.deepEqual(chooseWebOverlayRect(v,[{...live,width:0}],stale),stale);
const freshCrop=mapViewportRectToSource(v,{width:780,height:1688},live);
assert.equal(freshCrop.y,312);assert.equal(freshCrop.height,938);
console.log('Live visible viewfinder measurement wins over stale layout snapshot: PASS');

// One missed edge sample from autofocus or specular reflection may intervene.
// Real public card pixels are still required for each of the three votes.
const positive=sceneWithCard(samples[1]);
const flicker=[positive,negative.blank,positive,negative.blank,positive];
nextFrame=0;
globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage:()=>{},getImageData:()=>({data:flicker[nextFrame++]})})})};
resetAutoScan();
const flickerVideo={};
assert.deepEqual(flicker.map(()=>analyzeFrameWithStability(flickerVideo,r).isStable),[false,false,false,false,true],'an intermittent reflection must not starve stable auto capture');
const removal=[positive,positive,negative.blank,negative.blank,positive];nextFrame=0;
globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage:()=>{},getImageData:()=>({data:removal[nextFrame++]})})})};
resetAutoScan();
const removedVideo={};
assert.deepEqual(removal.map(()=>analyzeFrameWithStability(removedVideo,r).isStable),[false,false,false,false,false],'actual removal discards history');
console.log('Intermittent boundary loss re-arms only same positive card; actual removal clears streak: PASS');

const padded={x:0,y:0,width:480,height:672},frameCrop={x:35,y:45,width:410,height:574};
const restored=recoverPaddedCardCrop(padded,frameCrop,{x:2,y:2,width:44,height:60});
assert.ok(restored&&restored.width>frameCrop.width&&restored.height>frameCrop.height,'recover the true card extending beyond the viewfinder');
assert.equal(recoverPaddedCardCrop(padded,frameCrop,{x:0,y:0,width:48,height:64}),undefined,'clipped probe edge is not a full card');
assert.equal(recoverPaddedCardCrop(padded,frameCrop,{x:5,y:7,width:38,height:50}),undefined,'card already within the frame is not recropped');

// The same real publisher artwork with a three-level background contrast
// change loses its geometric outline for one sample. Its separately sampled
// scene remains continuous and eligible for two semantic preview probes.
const rawFlicker=[39,42,39].map(background=>sceneWithCard(samples[1],{background}));
assert.deepEqual(rawFlicker.map(p=>analyzePixels(p).hasCard),[true,false,true]);
nextFrame=0;
globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage:()=>{},getImageData:()=>({data:rawFlicker[nextFrame++]})})})};
resetAutoScan();
const rawVideo={};
const rawVotes=rawFlicker.map(()=>analyzeFrameWithStability(rawVideo,r));
assert.deepEqual(rawVotes.map(x=>x.isStable),[false,false,false]);
assert.deepEqual(rawVotes.map(x=>x.sceneStable),[false,false,true]);
console.log('Raw preview continuity survives real outline jitter without permitting texture-only capture: PASS');
