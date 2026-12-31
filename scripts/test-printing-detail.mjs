import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {detailKey,tryPrintingDetail} from '../src/services/printingDetail.web.ts';
import {currentIdenticalPair} from '../src/services/robustArtworkSuggestions.ts';
import {recommend} from '../public/printing-v1/matcher.js';
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const manifest=read('src/services/printingEvidence.json');
const gallery=read('data/official-art-grid-sample.json');
const db=Object.values(read('data/database.json').cards);
for(const [number,digest] of Object.entries(manifest)) {
  assert.match(digest,/^[a-f0-9]{64}$/);
  const bytes=fs.readFileSync('public/printing-v1/'+digest+'.json');
  assert.ok(bytes.length<=100000);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),digest);
  const pair=JSON.parse(bytes), key=currentIdenticalPair(number);
  assert.equal(pair.schema,1);assert.equal(pair.number,number);assert.equal(pair.grid,key.grid);
  assert.deepEqual(pair.refs.map(r=>r.url),key.urls);
  assert.equal(new Set(pair.refs.map(r=>r.detail)).size,2);
  assert.equal(new Set(pair.refs.map(r=>r.sha256)).size,2);
  assert.equal(Buffer.from(pair.body,'base64').length,56000);
  assert.equal(db.filter(c=>c.cardNumber===number).length,2);
  assert.deepEqual([...new Set(db.filter(c=>c.cardNumber===number).map(c=>c.officialImage))].sort(),key.urls);
  for(const r of pair.refs) {
    assert.equal(Buffer.from(r.detail,'base64').length,5950);
    assert.ok(gallery.some(row=>row.number===number&&row.source===r.url&&row.sha256===r.sha256&&row.grid===pair.grid));
  }
}
const n='hBP03-101',key=currentIdenticalPair(n), a={number:n,quick:true,officialArtUrls:key.urls};
assert.ok(manifest[n]);
assert.deepEqual(detailKey([a],[a],currentIdenticalPair),key);
assert.equal(detailKey([a],[a],currentIdenticalPair,'hBP03-102'),null);
assert.equal(detailKey([a],[{...a,number:'hBP03-102'}],currentIdenticalPair),null);
assert.equal(detailKey([a],[a,a],currentIdenticalPair),null);
assert.equal(detailKey([a],[{...a,officialArtUrls:[key.urls[0]]}],currentIdenticalPair),null);
assert.equal(detailKey([a],[a],()=>null),null);
assert.equal(detailKey([a],[{...a,recommendedArtUrl:key.urls[0]}],currentIdenticalPair),null);
assert.equal(currentIdenticalPair('hSD06-005'),null);
const pair=read('public/printing-v1/'+manifest[n]+'.json');
const image={width:400,height:559,pixels:new Uint8ClampedArray(400*559*4).fill(255)};
assert.equal(recommend(image,pair,key),null);
assert.equal(recommend(image,pair,{...key,grid:'wrong'}),null);
assert.equal(recommend(image,pair,{...key,urls:[...key.urls].reverse()}),null);
assert.equal(await tryPrintingDetail(key,async()=>image,currentIdenticalPair),null);
let workers=0,terminated=0,reply=key.urls[0];
globalThis.Worker=class {
  constructor(url,opts){assert.equal(url,'/printing-v1/worker.js');assert.equal(opts.type,'module');workers++;}
  postMessage(data){assert.equal(data.digest,manifest[n]);if(reply!==null)queueMicrotask(()=>this.onmessage({data:reply}));}
  terminate(){terminated++;}
};
const call=(live=currentIdenticalPair,signal)=>tryPrintingDetail(key,async()=>image,live,signal,300);
assert.equal(await call(),key.urls[0]);
assert.equal(await call(()=>({...key,grid:'new'})),null);
reply='unrelated';assert.equal(await call(),null);
reply=null;assert.equal(await call(),null);
const c=new AbortController(),pending=call(currentIdenticalPair,c.signal);
c.abort();assert.equal(await pending,null);
assert.equal(workers,terminated);
delete globalThis.Worker;
console.log('PASS verified printing data, complete siblings, conflict, stale index, timeout, abort and no worker:',Object.keys(manifest).length);

// The web-only early exit must leave every possible number, every sibling
// and both preview confidence checks identical to a full gallery scan.
import {scanShortlist} from '../src/services/scanShortlist.web.ts';
import {rankArtwork, numberSuggestions, exactRecommendation, descriptor} from '../src/services/robustArtwork.ts';
const contract = ranked => numberSuggestions(ranked).map(m => {
  const peers = ranked.filter(r => r.ref.number === m.ref.number);
  const other = ranked.find(r => r.ref.number !== m.ref.number);
  return [m.ref.number, peers.map(r => [r.ref.id,r.distance]), exactRecommendation(peers,true),
    m === ranked[0] && m.distance < .023 && !!other && other.distance-m.distance > .025,
    m === ranked[0] && m.distance <= .031 && !!other && other.distance-m.distance >= .018];
});
const parity = (q,refs) => assert.deepEqual(contract(scanShortlist(q,refs)),contract(rankArtwork(q,refs)));
const zeros = new Float32Array(1124);
for (const distance of [0,.022999,.023,.03,.031,.035,.04,.049,.05,.055,.056,.08]) {
  const refs = [distance, .6, .055, .9, .7, .75, .95].map((v,i) => ({
    vector:zeros.map(()=>v),number:String(i>>1),id:String(i),
  }));
  parity([zeros],refs);
  parity([zeros],refs.slice(0,2));
  parity([zeros],refs.slice(0,3));
}
const actual = read('data/local-art-robust-index.json').entries.map(([number,id,g])=>({
  number,id,vector:descriptor(Float32Array.from(Buffer.from(g,'base64'),v=>v/255))
})).filter(r=>r.vector);
for(let i=0;i<8;i++) {
  const q = Array.from({length:6},(_,j)=>actual[(i*83+j*173)%actual.length].vector
    .map((v,k)=>v+Math.sin(k)*(.012*i+.06*j)));
  parity(q,actual);
}
console.log('PASS same candidate order, distant siblings, preview margins and full gallery parity');
