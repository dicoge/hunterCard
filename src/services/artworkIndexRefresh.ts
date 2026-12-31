/** The app makes no recognition call to this endpoint. It only downloads
 * public publisher-derived signatures. Photo bytes/URIs are never parameters. */
import {MANIFEST_PATH,LIMITS,utf8ByteLength} from './catalog/catalogContract';
import {parseArtworkIndexManifest,verifyArtworkIndex,validArtworkIndex,type ArtworkIndex} from './artworkIndexContract';
export interface ArtworkRefreshPlatform{
 origin:string;
 fetch:(url:string,opts:{method:"GET";headers:Record<string,string>;signal?:AbortSignal})=>Promise<{ok:boolean;status:number;url?:string;redirected?:boolean;headers?:{get(name:string):string|null};text():Promise<string>}>;
 sha256:(text:string)=>Promise<string>;
 readCache?:()=>Promise<string|null>;
 writeCache?:(text:string)=>Promise<void>;
}
export function createArtworkIndexRefresh(platform:ArtworkRefreshPlatform,install:(index:ArtworkIndex,sha:string)=>void,now=Date.now,minRows=1,bundled?:{index:ArtworkIndex;onDigest?:(sha:string)=>void}){
 let sequence=0,activeSha:string|null=null,lastCheck=-Infinity,inflight:Promise<string>|null=null,restored=false,refused=false;
 async function fetchText(path:string,max:number,ms:number):Promise<string|null>{
  const url=platform.origin+path;const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const stop=new Promise<null>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},ms)});
  try{
   const work=(async()=>{
    const response=await platform.fetch(url,{method:'GET',headers:{Accept:'application/json','Cache-Control':'no-cache'},signal:controller.signal});
    if([401,403,451].includes(response.status)){refused=true;return null}
    if(!response.ok||response.status!==200||response.redirected||(response.url&&response.url!==url))return null;
    const declared=response.headers?.get('content-length');if(declared!==null&&declared!=='undefined'&&declared!==undefined&&Number(declared)>max)return null;
    const mime=response.headers?.get('content-type');if(mime&&!/json/i.test(mime))return null;
    const text=await response.text();return utf8ByteLength(text)<=max?text:null;
   })();
   return await Promise.race([work,stop]);
  }catch{return null}finally{if(timer)clearTimeout(timer)}
 }
 async function adopt(manifestText:string,indexText:string){
  const m=parseArtworkIndexManifest(manifestText);if(!m||m.sequence<sequence)return false;
  const index=await verifyArtworkIndex(indexText,m,platform.sha256);if(!index||index.entries.length<minRows||m.sequence<sequence)return false;
  if(m.asset.sha256!==activeSha)install(index,m.asset.sha256);
  activeSha=m.asset.sha256;sequence=m.sequence;return true;
 }
 async function run(force=false){
  if(!restored){
   restored=true;
   try{
    const cached=await platform.readCache?.();
    if(cached&&cached.length<10*1024*1024){const c=JSON.parse(cached);if(typeof c.manifestText==='string'&&typeof c.indexText==='string')await adopt(c.manifestText,c.indexText);}
   }catch{/* corrupt or evicted public cache; bundled fallback */}
  }
  if(refused)return 'refused';
  if(!force&&now()-lastCheck<30*60*1000)return 'skipped';
  lastCheck=now();
  const manifestText=await fetchText(MANIFEST_PATH,LIMITS.manifestBytes,6000);
  if(!manifestText)return 'unavailable';
  const m=parseArtworkIndexManifest(manifestText);
  if(!m||m.sequence<sequence)return 'unavailable';
  if(m.asset.sha256===activeSha){sequence=m.sequence;return 'unchanged'}
  // The bundle already contains the exact canonical public index in many cold
  // web sessions. Only reuse it for a manifest-verified digest and byte count,
  // never by row count, revision, or an assumed matching deployment.
  if(activeSha===null&&bundled){
   try{
    const i=bundled.index;
    const text=JSON.stringify({version:i.version,width:i.width,height:i.height,entries:i.entries});
    if(utf8ByteLength(text)===m.asset.bytes&&i.entries.length>=minRows&&
       validArtworkIndex(i,!m.expanded)&&await platform.sha256(text)===m.asset.sha256){
     bundled.onDigest?.(m.asset.sha256);
     activeSha=m.asset.sha256;sequence=m.sequence;return 'unchanged';
    }
   }catch{/* digest unavailable or mismatched; retain the full verified fetch */}
  }
  const indexText=await fetchText(m.asset.path,m.asset.bytes,15000);
  if(!indexText||!(await adopt(manifestText,indexText)))return 'unavailable';
  try{await platform.writeCache?.(JSON.stringify({manifestText,indexText}))}catch{/* re-downloadable data */}
  return 'updated';
 }
 return {refresh(force=false){if(inflight)return inflight;inflight=run(force).catch(()=> 'unavailable').finally(()=>{inflight=null});return inflight}};
}
