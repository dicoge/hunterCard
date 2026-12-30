/** Deterministic synthetic SOURCE-GRID audit. This deliberately reconstructs
 * from already indexed public grids (in-sample, not camera or raw images).
 * Its purpose is to detect incorrect direct previews and identify unresolved
 * printings, NOT to claim a real-world accuracy percentage. */
import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import {localArtworkSuggestions} from '../src/services/robustArtworkSuggestions.ts';
import {previewLocalArtwork} from '../src/services/localScan.ts';
import {resolvePrintingByCardNumber} from '../src/services/cardRecognition.ts';
import {provenanceFromRow} from '../src/utils/printingQuotes.ts';
const db=JSON.parse(fs.readFileSync('data/database.json')).cards;
const index=JSON.parse(fs.readFileSync('data/local-art-robust-index.json')).entries;
const cards=Object.values(db).map(r=>({...r,imageUrl:r.officialImage,provenance:provenanceFromRow(r)}));
const n=Number(process.argv[2]||index.length);
if(!Number.isSafeInteger(n)||n<1)throw Error('invalid source count');
const sources=index.filter(([,id])=>id.startsWith('official:')).slice(-n);
const report={sourceGridCases:sources.length,numberFirst:0,correctDirect:0,neutral:0,wrongDirect:0,wrongNumberFirst:0,noResult:0,wrong:[],p95Ms:null};
const times=[];
for(const [number,id,b64] of sources){
 const w=100,h=140,pixels=new Uint8ClampedArray(w*h*4),g=Buffer.from(b64,'base64');
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const gx=Math.max(0,Math.min(11,Math.floor((x-w*.04)/(w*.92)*12))),gy=Math.max(0,Math.min(15,Math.floor((y-h*.04)/(h*.92)*16)));
  const k=(gy*12+gx)*3,j=(y*w+x)*4;
  pixels.set([...g.subarray(k,k+3),255],j);
 }
 const start=performance.now();
 const matches=localArtworkSuggestions({width:w,height:h,pixels},{hasCard:true});
 const presentation=previewLocalArtwork(matches,n=>resolvePrintingByCardNumber(cards,n));
 times.push(performance.now()-start);
 if(matches[0]?.number===number)report.numberFirst++;
 else if(matches.length)report.wrongNumberFirst++;
 else report.noResult++;
 if(presentation?.card?.cardNumber===number&&presentation.card.imageUrl===id.slice(9))report.correctDirect++;
 else if(presentation){report.wrongDirect++;report.wrong.push({number,source:id.slice(9),actual:presentation.card.cardNumber,actualSource:presentation.card.imageUrl});}
 else report.neutral++;
}
times.sort((a,b)=>a-b);report.p95Ms=Math.round(times[Math.ceil(times.length*.95)-1]);
console.log(JSON.stringify(report,null,2));
if(report.wrongDirect)process.exitCode=1; // incorrect recommendation is a release blocker
