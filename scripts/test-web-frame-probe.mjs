import assert from 'node:assert/strict';
import fs from 'node:fs';
import { analyzePixels, frameDistance, analyzeFrameWithStability, resetAutoScan } from '../src/services/autoScanService.ts';
import { mapViewportRectToSource } from '../src/utils/scanGeometry.ts';
const samples=JSON.parse(fs.readFileSync(new URL('./fixtures/local-artwork-hbp10-066.json',import.meta.url),'utf8'));
function sample(card,contrast=1,offset=0,dx=0){
 const original=Buffer.from(card.rgba,'base64'),p=new Uint8ClampedArray(48*64*4);
 for(let y=0;y<64;y++)for(let x=0;x<48;x++){
   const ox=Math.max(0,Math.min(card.width-1,Math.round(x*card.width/48)+dx));
   const oy=Math.min(card.height-1,Math.round(y*card.height/64));
   for(let c=0;c<3;c++)p[(y*48+x)*4+c]=original[(oy*card.width+ox)*4+c]*contrast+offset;
   p[(y*48+x)*4+3]=255;
 }
 return p;
}
const normal=analyzePixels(sample(samples[1]));
const foil=analyzePixels(sample(samples[1],.5,64));
const jitter=analyzePixels(sample(samples[1],1,0,1));
const other=analyzePixels(sample(samples[0]));
assert.ok(normal.hasCard,'source-backed card textured');
assert.ok(foil.hasCard,'low contrast / reflective art can trigger');
assert.ok(jitter.hasCard && frameDistance(normal.signature,jitter.signature)<.075,'minor hand jitter stable');
assert.equal(analyzePixels(new Uint8ClampedArray(48*64*4).fill(128)).hasCard,false,'flat absence not a candidate');
assert.ok(frameDistance(normal.signature,other.signature)>.075,'changed official artwork re-arms');
const r=mapViewportRectToSource({x:0,y:0,width:390,height:844},{width:1920,height:1080},{x:50,y:200,width:290,height:405},{});
assert.ok(r.x>50 && r.width!==290 && r.y>=0 && r.y+r.height<=1080,'cover fit uses camera pixels, not CSS');
let allocations=0,draws=0,drawArgs;
globalThis.document={createElement:()=>{allocations++;return {width:0,height:0,getContext:()=>({drawImage:(...args)=>{draws++;drawArgs=args},getImageData:()=>({data:sample(samples[1])})})}}};
const video={};
resetAutoScan();
assert.equal(analyzeFrameWithStability(video,r).isStable,false);
assert.equal(analyzeFrameWithStability(video,r).isStable,false);
assert.equal(analyzeFrameWithStability(video,r).isStable,true);
assert.equal(allocations,1,'probe canvas reused');
assert.equal(draws,3);
assert.deepEqual(drawArgs.slice(1),[r.x,r.y,r.width,r.height,0,0,48,64]);
console.log('Source image foil / jitter / presence / geometry, stable 3 samples, canvas reuse: PASS');
