// Native artwork adapter: existing Android Expo module. Old binaries and iOS without
// the optional sampler still use the exact printing chooser; never upload a photo.
import type { CardInfo } from './cardRecognition';
import { artworkVector, type ArtVector } from './localArtworkMath';
import { artworkGrid, descriptor, exactRecommendation, queryVectors, rankArtwork, type Artwork, type RobustVector } from './robustArtwork';
import { referencePath } from './localArtworkReference';
import { PRODUCTION_ORIGIN } from '../config/apiOrigin';

type RawPixels = { width: number; height: number; pixels: number[] };
type DetailedPixels = { width: number; height: number; rgbaB64: string };
type Sampler = { sampleArtwork(uri: string): Promise<RawPixels | null>; sampleArtworkDetailed?(uri:string):Promise<DetailedPixels|null> };
type NativeIo = {
  sampler: Sampler | null;
  // Public official reference only; photo URI never enters this function.
  loadReference(path: string, signal: AbortSignal): Promise<RobustVector | null>;
};
function nativeSampleArtwork(sample: RawPixels | null): Artwork | null {
  if (!sample || sample.width !== 72 || sample.height !== 101 || !Array.isArray(sample.pixels)
    || sample.pixels.length !== 72 * 101 * 4 || sample.pixels.some(p => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return {width: 72, height: 101, pixels: Uint8Array.from(sample.pixels)};
}
export function nativeDetailedSampleArtwork(sample:DetailedPixels|null):Artwork|null{
 if(!sample||sample.width!==300||sample.height!==420||typeof sample.rgbaB64!=='string')return null;
 const expected=300*420*4, text=sample.rgbaB64;
 if(text.length!==4*Math.ceil(expected/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(text))return null;
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
 const lookup=new Int16Array(128).fill(-1);
 for(let i=0;i<alphabet.length;i++)lookup[alphabet.charCodeAt(i)]=i;
 const pixels=new Uint8Array(expected);let v=0,bits=0,k=0;
 for(let i=0;i<text.length;i++){const code=text.charCodeAt(i);const d=code<128?lookup[code]:-1;if(d<0)break;
   v=(v<<6)|d;bits+=6;if(bits>=8){bits-=8;if(k>=expected)return null;pixels[k++]=(v>>>bits)&255;}}
 return k===expected?{width:300,height:420,pixels}:null;
}
export function nativeSampleVector(sample: RawPixels | null): ArtVector | null {
  const art=nativeSampleArtwork(sample); return art && artworkVector(art);
}
export function nativeReferenceVector(sample:RawPixels | null):RobustVector|null{
  const art=nativeSampleArtwork(sample); const grid=art && artworkGrid(art); return grid && descriptor(grid);
}
export async function matchNativeArtwork(uri: string, cards: CardInfo[], io: NativeIo, signal?: AbortSignal): Promise<string | null> {
  if (!io.sampler || !/^(file|content):/.test(uri) || cards.length < 2 || cards.length > 8 || signal?.aborted) return null;
  const paths = cards.map(c => referencePath(c.imageUrl));
  if (paths.some(p => !p) || new Set(paths).size !== cards.length) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 5500);
  try {
    const result = await Promise.race([
      new Promise<null>(resolve => controller.signal.addEventListener('abort', () => resolve(null), {once:true})),
      (async () => {
        const photo = nativeSampleArtwork(await io.sampler!.sampleArtwork(uri));
        if (!photo || controller.signal.aborted) return null;
        const q=queryVectors(photo); if(!q.length)return null;
        const refs = await Promise.all(cards.map(async (c,i) => {const vector=await io.loadReference(paths[i]!,controller.signal);return vector && {id:c.id,number:c.cardNumber,vector};}));
        return controller.signal.aborted || refs.some(r=>!r) ? null : exactRecommendation(rankArtwork(q,refs.filter(r=>r!==null)),true);
      })()
    ]);
    return result;
  } catch { return null; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); controller.abort(); }
}
const refs = new Map<string, RobustVector>();
let sequence = 0;
export async function matchLocalArtwork(uri: string, cards: CardInfo[], signal?: AbortSignal): Promise<string | null> {
  try {
    const core = require('expo-modules-core');
    const candidate = core?.requireOptionalNativeModule?.('HoloHunterOcrGeometry') as unknown as Partial<Sampler> | null;
    if (typeof candidate?.sampleArtwork !== 'function') return null;
    const fs = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    const sampler = candidate as Sampler;
    return matchNativeArtwork(uri,cards,{
      sampler,
      async loadReference(path, abortSignal) {
        if (refs.has(path)) return refs.get(path)!;
        if (!fs.cacheDirectory || abortSignal.aborted) return null;
        const temp = fs.cacheDirectory + 'hh-art-' + Date.now() + '-' + (++sequence) + '.img';
        const task = fs.createDownloadResumable(PRODUCTION_ORIGIN + '/api/image?officialPath=' + encodeURIComponent(path),temp,{});
        const stop = () => { void task.pauseAsync().catch(() => {}); };
        abortSignal.addEventListener('abort',stop,{once:true});
        try {
          const reply = await task.downloadAsync();
          if (abortSignal.aborted || reply?.status !== 200) return null;
          const info = await fs.getInfoAsync(temp);
          if (!info.exists || !('size' in info) || info.size > 3 * 1024 * 1024) return null;
          const vector = nativeReferenceVector(await sampler.sampleArtwork(temp));
          if (vector && !abortSignal.aborted) {
            if (refs.size >= 100) refs.delete(refs.keys().next().value!);
            refs.set(path,vector);
          }
          return vector;
        } catch { return null; }
        finally {
          abortSignal.removeEventListener('abort',stop);
          await fs.deleteAsync(temp,{idempotent:true}).catch(() => {});
        }
      },
    }, signal);
  } catch { return null; }
}

export async function suggestArtworkCandidates(uri: string, signal?: AbortSignal, _preview?: import('./robustArtworkSuggestions').PreviewArtworkGeometry): Promise<import('./robustArtworkSuggestions').LocalArtworkSuggestion[]> {
  if (!/^(file|content):/.test(uri) || signal?.aborted) return [];
  try {
    const core = require('expo-modules-core');
    const sampler = core?.requireOptionalNativeModule?.('HoloHunterOcrGeometry') as unknown as Partial<Sampler> | null;
    if (typeof sampler?.sampleArtwork !== 'function') return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (()=>void) | undefined;
    let stopped=false;
    try {
      const work=async()=>{
        const a=nativeSampleArtwork(await sampler.sampleArtwork!(uri));
        if(!a||stopped||signal?.aborted)return [];
        const {localArtworkSuggestions,refreshArtworkIndex}=await import('./robustArtworkSuggestions');
        refreshArtworkIndex();
        const first=localArtworkSuggestions(a);
        if(first.length||stopped||signal?.aborted||typeof sampler.sampleArtworkDetailed!=='function')return stopped?[]:first;
        const detailed=nativeDetailedSampleArtwork(await sampler.sampleArtworkDetailed(uri));
        return detailed&&!stopped&&!signal?.aborted?localArtworkSuggestions(detailed):[];
      };
      return await Promise.race([
        work(),
        new Promise<[]>(resolve=>{abort=()=>{stopped=true;resolve([])};timer=setTimeout(abort,2500);signal?.addEventListener('abort',abort,{once:true});})
      ]);
    } finally {
      stopped=true;
      if (timer) clearTimeout(timer);
      if (abort) signal?.removeEventListener('abort',abort);
    }
  } catch { return []; }
}

export async function candidatePixels(uri:string,signal:AbortSignal):Promise<Artwork|null>{
  if(!/^(file|content):/.test(uri)||signal.aborted)return null;
  const sampler=require('expo-modules-core').requireOptionalNativeModule?.('HoloHunterOcrGeometry') as Sampler|null;
  if(!sampler?.sampleArtwork)return null;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([
      sampler.sampleArtworkDetailed ? sampler.sampleArtworkDetailed(uri).then(nativeDetailedSampleArtwork)
        :sampler.sampleArtwork(uri).then(nativeSampleArtwork),
      new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),650);}),
    ]);
  }finally{clearTimeout(timer);}
}
