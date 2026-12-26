import {descriptor,queryVectors,rankArtwork,numberSuggestions,exactRecommendation,type Artwork,type Reference} from './robustArtwork';
// Production integration use static JSON import: fallback index only. To include
// newly published artwork without app rebuild, publish as catalog-linked verified
// asset and replace cache only after manifest integrity checks.
import indexJson from '../../data/local-art-robust-index.json';
import {regionalNumber,regionalReference,type RegionalReference} from './regionalArtwork';
import {chromaticNumber,chromaticReference,cropValidatedArtwork,type ArtworkBounds,type ChromaticReference} from './chromaticRegionalArtwork';
import type {ArtworkIndex as Index} from './artworkIndexContract';
import {createArtworkIndexRefresh} from './artworkIndexRefresh';
import {artworkIndexPlatform} from './artworkIndexPlatform';
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function decode(s:string):Uint8Array{
 const bytes=new Uint8Array(Math.floor(s.length*.75));let v=0,bits=0,k=0;
 for(const c of s){const d=alphabet.indexOf(c);if(d<0)continue;v=(v<<6)|d;bits+=6;if(bits>=8){bits-=8;bytes[k++]=(v>>>bits)&255}}
 return bytes.subarray(0,k);
}
let cached:Reference[]|null=null;
let regionalCache:RegionalReference[]|null=null;
let chromaticCache:ChromaticReference[]|null=null;
let activeIndex=indexJson as Index;
let activeSha:string|null=null;
const platform=artworkIndexPlatform();
export function applyArtworkIndex(index:Index,sha:string):void{
 if(activeSha===sha)return;
 activeIndex=index;activeSha=sha;cached=null;regionalCache=null;chromaticCache=null;
}
const loader=platform?createArtworkIndexRefresh(platform,applyArtworkIndex,Date.now,indexJson.entries.length):null;
/** Warm the public index asynchronously; never wait for network to scan. */
export function refreshArtworkIndex(force=false):void{void loader?.refresh(force)}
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
function prepareChromatic(i:Index):ChromaticReference[]{
 if(i.version!==1||i.width!==12||i.height!==16)return [];
 const out:ChromaticReference[]=[];
 for(const [number,,data] of i.entries){
  const bytes=decode(data);if(bytes.length!==576)continue;
  const ref=chromaticReference(number,Float32Array.from(bytes,v=>v/255));if(ref)out.push(ref);
 }
 return out;
}
export type LocalArtworkSuggestion={number:string;officialArtUrls:string[];recommendedArtUrl?:string;quick?:boolean};
export type PreviewArtworkGeometry={hasCard:true;bounds?:ArtworkBounds};
export function localArtworkSuggestions(a:Artwork,preview?:PreviewArtworkGeometry):LocalArtworkSuggestion[]{
 const q=queryVectors(a);
 cached??=prepare(activeIndex);
 const ranked=rankArtwork(q,cached);
 const matches=numberSuggestions(ranked);
 if(!matches.length){
   regionalCache??=prepareRegional(activeIndex);
   let number=regionalNumber(a,regionalCache);
   // Only the live padded preview can authorize this extra candidate-only
   // path. Album and native retain their original behavior. Bounds are mapped
   // from the independently detected card outline, not guessed from its art.
   if(!number&&preview?.hasCard===true){
     const cropped=preview.bounds&&cropValidatedArtwork(a,preview.bounds);
     if(cropped){
       const croppedMatches=numberSuggestions(rankArtwork(queryVectors(cropped),cached));
       if(croppedMatches.length===1)number=croppedMatches[0].ref.number;
     }
     if(!number){
       chromaticCache??=prepareChromatic(activeIndex);
       const original=chromaticNumber(a,chromaticCache);
       const refined=cropped?chromaticNumber(cropped,chromaticCache):null;
       number=original&&refined&&original!==refined?null:original??refined;
     }
   }
   // Glare evidence is number-only. No fast bypass, no printing preference.
   return number?[{number,officialArtUrls:[]}]:[];
 }
 return matches.map(({ref})=>{
   const group=ranked.filter(m=>m.ref.number===ref.number);
   const officialGroup=group.filter(m=>m.ref.id.startsWith('official:'));
   const officialArtUrls=officialGroup.map(m=>m.ref.id.slice(9));
   // Generic thumbnail evidence may find a card number, but cannot vote on
   // printing identity. The picker still requires every current official art.
   const recommendation=exactRecommendation(officialGroup,true);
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
