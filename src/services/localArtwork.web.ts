import { scanShortlist } from './scanShortlist.web';
import { detailKey, tryPrintingDetail } from './printingDetail.web';
import { artworkGrid, descriptor, exactRecommendation, queryVectors, rankArtwork, type Artwork, type RobustVector } from './robustArtwork';
import { referencePath } from './localArtworkReference';
import type { CardInfo } from './cardRecognition';

// Public reference vectors are cached. User photos are not uploaded or retained.
const cache = new Map<string, RobustVector>();
async function readArt(uri: string, signal?: AbortSignal, maxDimension=210, deadline=5000): Promise<Artwork | null> {
  if (signal?.aborted) return null;
  return new Promise(resolve => {
    const img = new Image();
    let done = false;
    const finish = (value: Artwork | null) => {
      if (done) return; done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      img.onload = null; img.onerror = null;
      resolve(value);
    };
    const abort = () => finish(null);
    const timer = setTimeout(abort, deadline);
    signal?.addEventListener('abort', abort, { once: true });
    img.onerror = abort;
    img.onload = () => {
      try {
        const { naturalWidth: w, naturalHeight: h } = img;
        if (!w || !h || w / h < .67 || w / h > .79) return finish(null);
        // Low-res area signature; bound canvas/readback work.
        const scale = Math.min(1, maxDimension / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return finish(null);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        finish({ width: canvas.width, height: canvas.height, pixels: ctx.getImageData(0,0,canvas.width,canvas.height).data });
      } catch { finish(null); }
    };
    img.src = uri;
  });
}
// Returns a recommendation ONLY, not a proven printing; localScan always shows
// the full printing picker without exact price when multiple printings exist.
export async function matchLocalArtwork(uri: string, cards: CardInfo[], signal?: AbortSignal): Promise<string | null> {
  if (cards.length < 2 || cards.length > 8 || signal?.aborted) return null;
  const paths = cards.map(c => referencePath(c.imageUrl));
  if (paths.some(p => !p) || new Set(paths).size !== cards.length) return null;
  const image = await readArt(uri, signal);
  if (!image || signal?.aborted) return null;
  const q = queryVectors(image);
  if (!q.length) return null;
  const refs = await Promise.all(cards.map(async (card, i) => {
    const path = paths[i]!;
    let vector = cache.get(path) ?? null;
    if (!vector) {
      const raw = await readArt('/api/image?officialPath=' + encodeURIComponent(path), signal);
      const g = raw && artworkGrid(raw);
      vector = g && descriptor(g);
      if (vector) {
        if (cache.size >= 100) cache.delete(cache.keys().next().value!);
        cache.set(path, vector);
      }
    }
    return vector && { id: card.id, number: card.cardNumber, vector };
  }));
  if (signal?.aborted || refs.some(r=>!r)) return null;
  return exactRecommendation(rankArtwork(q,refs.filter(r=>r!==null)),true);
}

export async function suggestArtworkCandidates(uri: string, signal?: AbortSignal, preview?: import('./robustArtworkSuggestions').PreviewArtworkGeometry): Promise<import('./robustArtworkSuggestions').LocalArtworkSuggestion[]> {
  const start = Date.now();
  const image = await readArt(uri,signal,420);
  if (!image || signal?.aborted) return [];
  const {refreshArtworkIndex,localArtworkSuggestions,currentIdenticalPair}=await import('./robustArtworkSuggestions');
  refreshArtworkIndex();
  const first=localArtworkSuggestions(image,preview,scanShortlist);
  if(signal?.aborted||(first.length===1&&first[0].recommendedArtUrl))return first;
  // Small resampling differences on a reflected/recropped card can move a
  // valid region just over its acceptance margin. Try a bounded second scale
  // on the SAME held photo, never another picture or network request.
  const detailed=await readArt(uri,signal,720);
  if(!detailed||signal?.aborted)return first;
  const refined=localArtworkSuggestions(detailed,preview,scanShortlist);
  if(!first.length)return refined;
  if(!refined.length)return first;
  const firstNumbers=new Set(first.map(m=>m.number));
  if(refined.length===1&&firstNumbers.has(refined[0].number)&&refined[0].recommendedArtUrl)return refined;
  if(refined.some(m=>!firstNumbers.has(m.number)))return [...first,...refined.filter(m=>!firstNumbers.has(m.number))].slice(0,3).map(m=>({number:m.number,officialArtUrls:[]}));
  const key = detailKey(first,refined,currentIdenticalPair,preview?.visualNumber);
  if (key) {
    const url = await tryPrintingDetail(key, s=>readArt(uri,s,1280), currentIdenticalPair, signal,
      2700 - (Date.now() - start));
    if (url && !signal?.aborted) return [{...first[0],recommendedArtUrl:url}];
  }
  return first;
}

export async function candidatePixels(uri:string,signal:AbortSignal):Promise<Artwork|null>{
  if(!/^(data:image\/|blob:)/i.test(uri))return null;
  return readArt(uri,signal,420,650);
}
