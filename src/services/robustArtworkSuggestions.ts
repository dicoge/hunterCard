import {descriptor,queryVectors,rankArtwork,numberSuggestions,exactRecommendation,type Artwork,type Reference} from './robustArtwork';
// Production integration use static JSON import: fallback index only. To include
// newly published artwork without app rebuild, publish as catalog-linked verified
// asset and replace cache only after manifest integrity checks.
import indexJson from '../../data/local-art-robust-index.json';
import {regionalNumber,regionalReference,type RegionalReference} from './regionalArtwork';
type Index={version:number;width:number;height:number;entries:string[][]};
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function decode(s:string):Uint8Array{
 const bytes=new Uint8Array(Math.floor(s.length*.75));let v=0,bits=0,k=0;
 for(const c of s){const d=alphabet.indexOf(c);if(d<0)continue;v=(v<<6)|d;bits+=6;if(bits>=8){bits-=8;bytes[k++]=(v>>>bits)&255}}
 return bytes.subarray(0,k);
}
let cached:Reference[]|null=null;
let regionalCache:RegionalReference[]|null=null;
function prepare(i:Index):Reference[]{
 if(i.version!==1||i.width!==12||i.height!==16)return [];
 const out:Reference[]=[];
 for(const row of i.entries){
   if(row.length!==3)continue;
   const [number,id,data]=row;const bytes=decode(data);
   if(bytes.length!==12*16*3)continue;
   const vector=descriptor(Float32Array.from(bytes,v=>v/255));if(vector)out.push({number,id,vector});
 }
 return out;
}
function prepareRegional(i:Index):RegionalReference[]{
 if(i.version!==1||i.width!==12||i.height!==16)return [];
 const out:RegionalReference[]=[];
 for(const [number,,data] of i.entries){
   const bytes=decode(data);if(bytes.length!==576)continue;
   const ref=regionalReference(number,Float32Array.from(bytes,v=>v/255));if(ref)out.push(ref);
 }
 return out;
}
export type LocalArtworkSuggestion={number:string;officialArtUrls:string[];recommendedArtUrl?:string;quick?:boolean};
export function localArtworkSuggestions(a:Artwork):LocalArtworkSuggestion[]{
 const q=queryVectors(a);
 cached??=prepare(indexJson as Index);
 const ranked=rankArtwork(q,cached);
 const matches=numberSuggestions(ranked);
 if(!matches.length){
   regionalCache??=prepareRegional(indexJson as Index);
   const number=regionalNumber(a,regionalCache);
   // Glare evidence is number-only. No fast bypass, no printing preference.
   return number?[{number,officialArtUrls:[]}]:[];
 }
 return matches.map(({ref})=>{
   const group=ranked.filter(m=>m.ref.number===ref.number);
   const allOfficial=group.every(m=>m.ref.id.startsWith('official:'));
   const officialArtUrls=allOfficial?group.map(m=>m.ref.id.slice(9)):[];
   const recommendation=allOfficial?exactRecommendation(group,true):null;
   // A fast visual-only result is always a candidate sheet, never a confirmed
   // result. Strict distance + separation is required before bypassing slow OCR.
   const peer=ranked.find(m=>m.ref.number!==ref.number);
   const best=group[0];
   const quick=best===ranked[0] && best.distance<.023 && !!peer && peer.distance-best.distance>.025;
   return {number:ref.number,officialArtUrls,...(quick?{quick:true}:{}),...(recommendation?{recommendedArtUrl:recommendation.slice(9)}:{})};
 });
}
export function localArtworkNumberSuggestions(a:Artwork):string[]{
 return localArtworkSuggestions(a).map(m=>m.number);
}
