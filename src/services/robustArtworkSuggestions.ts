import {descriptor,queryVectors,rankArtwork,numberSuggestions,exactRecommendation,type Artwork,type Reference} from './robustArtwork';
// Production integration use static JSON import: fallback index only. To include
// newly published artwork without app rebuild, publish as catalog-linked verified
// asset and replace cache only after manifest integrity checks.
import indexJson from '../../data/local-art-robust-index.json';
import {regionalNumber,regionalReference,type RegionalReference} from './regionalArtwork';
import {matchUpperArtwork,upperReference,type UpperReference} from './upperArtwork';
import {chromaticNumber,chromaticReference,chromaticPrintingSuggestion,recoverAlignedArtwork,cropValidatedArtwork,type ArtworkBounds,type ChromaticReference} from './chromaticRegionalArtwork';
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
let upperCache:UpperReference[]|null=null;
let activeIndex=indexJson as Index;
let activeSha:string|null=null;
const platform=artworkIndexPlatform();
export function applyArtworkIndex(index:Index,sha:string):void{
 if(activeSha===sha)return;
 activeIndex=index;activeSha=sha;cached=null;regionalCache=null;chromaticCache=null;upperCache=null;
}
const loader=platform?createArtworkIndexRefresh(platform,applyArtworkIndex,Date.now,indexJson.entries.length,{
 index:indexJson as Index,onDigest:sha=>{if(activeIndex===indexJson&&activeSha===null)activeSha=sha;},
}):null;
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
export type PreviewArtworkGeometry={hasCard?:true;bounds?:ArtworkBounds;visualNumber?:string;recovered?:true;manualCapture?:true};
// A known local card number is independent evidence. For live frames with
// validated geometry/visual identity, compare EVERY distinct official sibling
// even if global descriptor matches the number but cannot separate its prints.
function previewSiblingArtwork(a:Artwork,number:string,preview?:PreviewArtworkGeometry,crop?:Artwork|null):LocalArtworkSuggestion|null{
 if(preview?.hasCard!==true&&preview?.visualNumber!==number)return null;
 const siblings=activeIndex.entries.filter(([n,id])=>n===number&&id.startsWith('official:'));
 const official=siblings.map(([,id,b])=>chromaticReference(id.slice(9),Float32Array.from(decode(b),v=>v/255))).filter((r):r is ChromaticReference=>!!r);
 if(official.length!==siblings.length||official.length<2)return null;
 const cropped=crop??(preview?.bounds?cropValidatedArtwork(a,preview.bounds):null);
 const first=chromaticPrintingSuggestion(a,official),second=cropped?chromaticPrintingSuggestion(cropped,official):null;
 const recommendation=first&&second&&first!==second?null:first??second;
 return recommendation?{number,officialArtUrls:official.map(r=>r.number),recommendedArtUrl:recommendation}:null;
}
export function localArtworkSuggestions(a:Artwork,preview?:PreviewArtworkGeometry,rank:typeof rankArtwork=rankArtwork):LocalArtworkSuggestion[]{
 const q=queryVectors(a);
 cached??=prepare(activeIndex);
 const ranked=rank(q,cached);
 const matches=numberSuggestions(ranked);
 if(!matches.length){
   // Bottom occlusion or reflected text can make the luminance-only regional
   // matcher agree on an unrelated card. Try a strictly separated upper-art
   // colour/shape result first, with independently validated live geometry.
   if(preview?.hasCard===true||preview?.visualNumber||preview?.manualCapture===true){
     upperCache??=activeIndex.entries.map(([n,id,b])=>upperReference(n,id,Float32Array.from(decode(b),v=>v/255))).filter((r):r is UpperReference=>!!r);
     const upper=matchUpperArtwork(a,upperCache);
     if(upper&&(!preview.visualNumber||upper.number===preview.visualNumber)){
       if(!upper.recommendedArtUrl){
         const sibling=previewSiblingArtwork(a,upper.number,preview);
         if(sibling)return [sibling];
       }
       return [{number:upper.number,officialArtUrls:upper.officialArtUrls,recommendedArtUrl:upper.recommendedArtUrl}];
     }
   }
   regionalCache??=prepareRegional(activeIndex);
   let number=regionalNumber(a,regionalCache);
   if(preview?.visualNumber&&number!==preview.visualNumber)number=null;
   let crop:Artwork|null=null;
   // Only the live padded preview can authorize this extra candidate-only
   // path. Album and native retain their original behavior. Bounds are mapped
   // from the independently detected card outline, not guessed from its art.
   if(!number&&(preview?.hasCard===true||preview?.visualNumber)){
     const cropped=preview.bounds&&cropValidatedArtwork(a,preview.bounds);
     crop=cropped||null;
     if(cropped){
       const croppedMatches=numberSuggestions(rankArtwork(queryVectors(cropped),cached));
       if(croppedMatches.length===1)number=croppedMatches[0].ref.number;
     }
     if(!number){
       chromaticCache??=prepareChromatic(activeIndex);
       const original=chromaticNumber(a,chromaticCache);
       const refined=cropped?chromaticNumber(cropped,chromaticCache):null;
       number=original&&refined&&original!==refined?null:original??refined;
       if(preview.visualNumber&&number!==preview.visualNumber)number=null;
       // Only a validated whole-card recovery may try bounded asymmetric
       // alignment. Conflicting original/refined evidence stays neutral.
       if(!number&&!original&&!refined&&preview.recovered&&preview.hasCard){
         const aligned=recoverAlignedArtwork(a,chromaticCache);
         if(aligned&&(!preview.visualNumber||aligned.number===preview.visualNumber)){
           number=aligned.number;crop=aligned.art;
           console.info('[scan] recovered outline alignment matched artwork');
         }
       }
     }
   }
   if(!number||(preview?.visualNumber&&number!==preview.visualNumber))return [];
   const sibling=previewSiblingArtwork(a,number,preview,crop);
   if(sibling)return [sibling];
   return [{number,officialArtUrls:[]}];
 }
 if(preview?.visualNumber&&!matches.some(m=>m.ref.number===preview.visualNumber))return [];
 return matches.map(({ref})=>{
   const group=ranked.filter(m=>m.ref.number===ref.number);
   const officialGroup=group.filter(m=>m.ref.id.startsWith('official:'));
   const officialArtUrls=officialGroup.map(m=>m.ref.id.slice(9));
   // Generic thumbnail evidence may find a card number, but cannot vote on
   // printing identity. The picker still requires every current official art.
   const recommendation=preview?.visualNumber&&preview.visualNumber!==ref.number?null:exactRecommendation(officialGroup,true);
   const sibling=matches.length===1&&!recommendation?previewSiblingArtwork(a,ref.number,preview):null;
   if(sibling)return sibling;
   // A fast visual-only result is always a candidate sheet, never a confirmed
   // result. Strict distance + separation is required before bypassing slow OCR.
   const peer=ranked.find(m=>m.ref.number!==ref.number);
   const best=group[0];
   const quick=(!preview?.visualNumber||preview.visualNumber===ref.number)&&best===ranked[0] && best.distance<.023 && !!peer && peer.distance-best.distance>.025;
   return {number:ref.number,officialArtUrls,...(quick?{quick:true}:{}),...(recommendation?{recommendedArtUrl:recommendation.slice(9)}:{})};
 });
}
export function localArtworkNumberSuggestions(a:Artwork):string[]{
 return localArtworkSuggestions(a).map(m=>m.number);
}

/** Fallback for stable web preview where reflective edges hide the outline.
 * Capture only on agreement of successive actual low-resolution art probes.
 * Never add a card, perform OCR, or upload from this path. */
export function previewArtworkNumber(a:Artwork):string|null{
  cached??=prepare(activeIndex);
  const ranked=rankArtwork(queryVectors(a),cached);
  const candidates=numberSuggestions(ranked);
  if(candidates.length===1){
    const top=ranked[0],other=ranked.find(m=>m.ref.number!==top.ref.number);
    if(top.distance<=.031&&other&&other.distance-top.distance>=.018)return top.ref.number;
  }
  chromaticCache??=prepareChromatic(activeIndex);
  const chromatic=chromaticNumber(a,chromaticCache);
  if(chromatic)return chromatic;
  // Geometry may never stabilize when the lower card edge is obscured. A
  // bounded upper-art probe can trigger only on two stable successive matches
  // in ScanScreen. Never use this preview to directly add a card.
  upperCache??=activeIndex.entries.map(([n,id,b])=>upperReference(n,id,Float32Array.from(decode(b),v=>v/255))).filter((r):r is UpperReference=>!!r);
  return matchUpperArtwork(a,upperCache,true)?.number??null;
}

/** A visually indistinguishable pair, never a stale subset of a larger group. */
export function currentIdenticalPair(number:string) {
  const refs = activeIndex.entries.filter(([n,id])=>n===number && id.startsWith('official:'));
  if (refs.length!==2 || refs[0][2]!==refs[1][2] || refs[0][1]===refs[1][1]) return null;
  return {number,urls:refs.map(([,id])=>id.slice(9)).sort(),grid:refs[0][2]};
}

/** Use the active, integrity-checked catalogue, including newly synced cards.
 * Thumbnail keys are number-only; never use them for a printing recommendation. */
export function candidateGrids(options: {card:{cardNumber:string;imageUrl:string}}[]){
  const wanted = new Map(options.map(({card}) => [card.imageUrl, card.cardNumber.toLowerCase()]));
  const refs = [];
  for (const [number,id,encoded] of activeIndex.entries) {
    if (!id.startsWith('official:')) continue;
    const url = id.slice(9);
    if (wanted.get(url) !== number.toLowerCase()) continue;
    wanted.delete(url);
    const bytes = decode(encoded);
    if (bytes.length === 576) refs.push({url,grid:Float32Array.from(bytes,x=>x/255)});
  }
  return refs;
}
