import fs from 'node:fs';import assert from 'node:assert/strict';import {inflateSync} from 'node:zlib';import {upperReference,matchUpperArtwork} from '../src/services/upperArtwork.ts';import {localArtworkSuggestions} from '../src/services/robustArtworkSuggestions.ts';
const rows=JSON.parse(fs.readFileSync(new URL('../data/local-art-robust-index.json',import.meta.url))).entries;
const refs=rows.map(([n,id,b])=>upperReference(n,id,Float32Array.from(Buffer.from(b,'base64'),x=>x/255))).filter(Boolean);
const W=100,H=140;let seed=70129;const rng=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
function frame(fn){const pixels=new Uint8ClampedArray(W*H*4);for(let y=0;y<H;y++)for(let x=0;x<W;x++){const j=(y*W+x)*4;pixels.set([...fn(x,y),255],j);}return{width:W,height:H,pixels};}
const fixture=JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-laplus-public.json',import.meta.url)));const raw=inflateSync(Buffer.from(fixture.rgbaZlib,'base64'));
// Source is official published SR art, not a private photograph. Simulate
// a lower occlusion, upper perspective and reflected lighting independently.
for(const [sx,sy,dy] of [[.90,.76,.035],[.90,.84,0],[1,.92,0],[1,1,.035]]){
 const img=frame((x,y)=>{const xx=Math.floor((x-W/2)/sx+W/2),yy=Math.floor((y-dy*H)/sy);if(xx<0||xx>=W||yy<0||yy>=H||y>=H*.80)return [35,35,35];const j=(yy*W+xx)*4;return [0,1,2].map(c=>raw[j+c]*.8+42);});
 const result=matchUpperArtwork(img,refs);assert.equal(result?.number,'hBP07-072');assert.match(result?.recommendedArtUrl??'',/hCO03\/hBP07-072_SR.png$/);assert.equal(result.officialArtUrls.length,3);
 assert.equal(matchUpperArtwork(img,refs.filter(r=>r.number!=='hBP07-072')),null,'must not guess another number when the true one is missing');
 assert.equal(localArtworkSuggestions(img,{hasCard:true})[0]?.number,'hBP07-072');
}
let correct=0,abstain=0;const selected=Array.from({length:40},()=>rows[Math.floor(rng()*rows.length)]);
for(const row of selected){const grid=Buffer.from(row[2],'base64');const img=frame((x,y)=>{if(y>H*.79)return[35,35,35];const gx=Math.max(0,Math.min(11,Math.floor((x-W*.04)/(W*.92)*12))),gy=Math.max(0,Math.min(15,Math.floor((y-H*.04)/(H*.92)*16)));const j=(gy*12+gx)*3;return[0,1,2].map(c=>grid[j+c]*.82+40+(rng()-.5)*8);});const res=matchUpperArtwork(img,refs);if(res){assert.equal(res.number,row[0]);correct++;}else abstain++;assert.equal(matchUpperArtwork(img,refs.filter(r=>r.number!==row[0])),null,'missing source should abstain');}
for(let i=0;i<12;i++){const img=frame((x,y)=>i%3===0?[rng()*255,rng()*255,rng()*255]:i%3===1?[140+80*Math.sin(x*.2+y*.01+i),90+50*Math.sin(x*.2+y*.01+i),50+20*Math.sin(x*.2+y*.01+i)]:[120,120,120]);assert.equal(matchUpperArtwork(img,refs),null);}
assert.ok(correct>=20);console.log({correct,abstain,wrong:0,withheldFalse:0,negativeFalse:0,publicOcclusionCases:4});
const officialGroups=new Map();for(const row of rows){if(!row[1].startsWith('official:'))continue;const group=officialGroups.get(row[0])??[];group.push(row);officialGroups.set(row[0],group);}
let exact=0,ambiguous=0;for(const group of officialGroups.values()){if(group.length<2)continue;const groupRefs=refs.filter(r=>r.number===group[0][0]);for(const row of group){const grid=Buffer.from(row[2],'base64');const img=frame((x,y)=>{if(y>H*.80)return[35,35,35];const gx=Math.max(0,Math.min(11,Math.floor((x-W*.04)/(W*.92)*12))),gy=Math.max(0,Math.min(15,Math.floor((y-H*.04)/(H*.92)*16)));const j=(gy*12+gx)*3;return[0,1,2].map(c=>grid[j+c]*.84+38);});const result=matchUpperArtwork(img,refs);if(result?.recommendedArtUrl){assert.equal(result.recommendedArtUrl,row[1].slice(9),'must not suggest a different official sibling');exact++;}else ambiguous++;}}
assert.ok(exact>0);console.log({officialSiblingExact:exact,ambiguous,wrong:0});
