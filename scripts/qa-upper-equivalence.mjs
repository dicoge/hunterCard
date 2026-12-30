import fs from 'node:fs';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {upperReference,matchUpperArtwork} from '../src/services/upperArtwork.ts';import {matchUpperArtwork as legacy} from './fixtures/upperArtworkLegacy.ts';
import {inflateSync} from 'node:zlib';
const rows=JSON.parse(fs.readFileSync(new URL('../data/local-art-robust-index.json',import.meta.url))).entries;
const refs=rows.map(([n,id,b])=>upperReference(n,id,Float32Array.from(Buffer.from(b,'base64'),x=>x/255))).filter(Boolean);
const W=100,H=140;let seed=70129;const rng=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
function frame(fn){const pixels=new Uint8ClampedArray(W*H*4);for(let y=0;y<H;y++)for(let x=0;x<W;x++){const j=(y*W+x)*4;pixels.set([...fn(x,y),255],j);}return{width:W,height:H,pixels};}
const cases=[];
const fixture=JSON.parse(fs.readFileSync(new URL('./fixtures/local-art-laplus-public.json',import.meta.url)));const raw=inflateSync(Buffer.from(fixture.rgbaZlib,'base64'));
for(const [sx,sy,dy] of [[.90,.76,.035],[.90,.84,0],[1,.92,0],[1,1,.035]]){
 const img=frame((x,y)=>{const xx=Math.floor((x-W/2)/sx+W/2),yy=Math.floor((y-dy*H)/sy);if(xx<0||xx>=W||yy<0||yy>=H||y>=H*.80)return [35,35,35];const j=(yy*W+xx)*4;return [0,1,2].map(c=>raw[j+c]*.8+42);});
 cases.push({img,refs,label:'laplus'}, {img,refs:refs.filter(r=>r.number!=='hBP07-072'),label:'withheld'});
}
const selected=Array.from({length:process.argv.includes('--extended')?40:12},()=>rows[Math.floor(rng()*rows.length)]);
for(const row of selected){const grid=Buffer.from(row[2],'base64');const img=frame((x,y)=>{if(y>H*.79)return[35,35,35];const gx=Math.max(0,Math.min(11,Math.floor((x-W*.04)/(W*.92)*12))),gy=Math.max(0,Math.min(15,Math.floor((y-H*.04)/(H*.92)*16)));const j=(gy*12+gx)*3;return[0,1,2].map(c=>grid[j+c]*.82+40+(rng()-.5)*8);});cases.push({img,refs,label:'source'},{img,refs:refs.filter(r=>r.number!==row[0]),label:'withheld'});}
for(let i=0;i<12;i++){const img=frame((x,y)=>i%3===0?[rng()*255,rng()*255,rng()*255]:i%3===1?[140+80*Math.sin(x*.2+y*.01+i),90+50*Math.sin(x*.2+y*.01+i),50+20*Math.sin(x*.2+y*.01+i)]:[120,120,120]);cases.push({img,refs,label:'negative'});}
const timings={legacy:[],optimized:[]};
for(const c of cases)for(const fast of [false,true]){
 const t=performance.now(),a=legacy(c.img,c.refs,fast),middle=performance.now(),b=matchUpperArtwork(c.img,c.refs,fast),end=performance.now();assert.deepEqual(b,a,c.label+' '+fast);timings.legacy.push(middle-t);timings.optimized.push(end-middle);
}
const stats=x=>{x.sort((a,b)=>a-b);return{median:Math.round(x[x.length>>1]),p95:Math.round(x[Math.ceil(x.length*.95)-1]),total:Math.round(x.reduce((a,b)=>a+b,0))}};
console.log({cases:cases.length*2,refs:refs.length,legacy:stats(timings.legacy),optimized:stats(timings.optimized),same:true});
