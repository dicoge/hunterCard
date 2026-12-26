import {descriptor,queryVectors,rankArtwork,numberSuggestions,type Artwork,type Reference} from './robustArtwork';
// Production integration use static JSON import: fallback index only. To include
// newly published artwork without app rebuild, publish as catalog-linked verified
// asset and replace cache only after manifest integrity checks.
import indexJson from '../../data/local-art-robust-index.json';
type Index={version:number;width:number;height:number;entries:string[][]};
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function decode(s:string):Uint8Array{
 const bytes=new Uint8Array(Math.floor(s.length*.75));let v=0,bits=0,k=0;
 for(const c of s){const d=alphabet.indexOf(c);if(d<0)continue;v=(v<<6)|d;bits+=6;if(bits>=8){bits-=8;bytes[k++]=(v>>>bits)&255}}
 return bytes.subarray(0,k);
}
let cached:Reference[]|null=null;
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
export function localArtworkNumberSuggestions(a:Artwork):string[]{
 const q=queryVectors(a);if(!q.length)return [];
 cached??=prepare(indexJson as Index);
 return numberSuggestions(rankArtwork(q,cached)).map(m=>m.ref.number);
}
