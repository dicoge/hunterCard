/** Optional, content-addressed visual reference index. Old native clients
 * ignore this asset; a failure never blocks their canonical card catalog. */
import {parseCatalogManifest,utf8ByteLength,type CatalogAssetRef} from './catalog/catalogContract';
export const ART_INDEX_MAX_BYTES=8*1024*1024;
export type ArtworkIndex={version:number;width:number;height:number;entries:string[][]};
export type ArtworkIndexManifest={sequence:number;revision:string;asset:CatalogAssetRef};
const NUMBER=/^h[A-Z]{1,3}\d{2}-\d{3}$/;
const OFFICIAL=/^official:https:\/\/hololive-official-cardgame\.com\/wp-content\/images\/cardlist\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(?:png|jpe?g)$/i;
const ASSET=/^\/data\/catalog\/v1\/art-index\.([0-9a-f]{64})\.json$/;
export function validArtworkIndex(raw:unknown):raw is ArtworkIndex{
 if(!raw||typeof raw!=='object')return false;
 const r=raw as ArtworkIndex;
 if(r.version!==1||r.width!==12||r.height!==16||!Array.isArray(r.entries)||r.entries.length<1||r.entries.length>8000)return false;
 const seen=new Set<string>();
 for(const row of r.entries){
  if(!Array.isArray(row)||row.length!==3||row.some(x=>typeof x!=='string'))return false;
  const [number,id,grid]=row;
  if(!NUMBER.test(number)||id.length>240||!(id==='thumbnail:'+number||OFFICIAL.test(id))||seen.has(id)||grid.length!==768||!/^[A-Za-z0-9+/]{768}$/.test(grid))return false;
  seen.add(id);
 }
 return true;
}
export function parseArtworkIndexManifest(text:string):ArtworkIndexManifest|null{
 const catalog=parseCatalogManifest(text);if(!catalog.ok)return null;
 try{
  const raw=JSON.parse(text);const a=raw.assets?.artworkIndex;
  if(!a||typeof a.path!=='string'||typeof a.sha256!=='string'||!Number.isSafeInteger(a.bytes)||a.bytes<=0||a.bytes>ART_INDEX_MAX_BYTES)return null;
  const m=ASSET.exec(a.path);
  if(!m||m[1]!==a.sha256)return null;
  return {sequence:catalog.value.sequence,revision:catalog.value.revision,asset:{path:a.path,bytes:a.bytes,sha256:a.sha256}};
 }catch{return null}
}
export async function verifyArtworkIndex(text:string,manifest:ArtworkIndexManifest,sha256:(t:string)=>Promise<string>):Promise<ArtworkIndex|null>{
 if(typeof text!=='string'||utf8ByteLength(text)!==manifest.asset.bytes||text.length>ART_INDEX_MAX_BYTES)return null;
 try{
  if(await sha256(text)!==manifest.asset.sha256)return null;
  const raw=JSON.parse(text);return validArtworkIndex(raw)?raw:null;
 }catch{return null}
}
