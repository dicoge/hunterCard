import { artworkVector, chooseArtwork, type ArtVector } from './localArtworkMath';
import { referencePath } from './localArtworkReference';
import type { CardInfo } from './cardRecognition';

// Only browser-local user photos and our exact public artwork references are read.
const cache = new Map<string, ArtVector>();
async function readArt(uri: string, signal?: AbortSignal): Promise<ArtVector | null> {
  if (signal?.aborted) return null;
  return new Promise(resolve => {
    const img = new Image();
    let done = false;
    const finish = (value: ArtVector | null) => {
      if (done) return; done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      img.onload = null; img.onerror = null;
      resolve(value);
    };
    const abort = () => finish(null);
    const timer = setTimeout(abort, 5000);
    signal?.addEventListener('abort', abort, { once: true });
    img.onerror = abort;
    img.onload = () => {
      try {
        const { naturalWidth: w, naturalHeight: h } = img;
        if (!w || !h || w / h < .67 || w / h > .79) return finish(null);
        // Canvas only, no network for the photo. Reference retrieval is same-origin GET.
        const scale = Math.min(1, 480 / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return finish(null);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        finish(artworkVector({ width: canvas.width, height: canvas.height, pixels: ctx.getImageData(0,0,canvas.width,canvas.height).data }));
      } catch { finish(null); }
    };
    img.src = uri;
  });
}
export async function matchLocalArtwork(uri: string, cards: CardInfo[], signal?: AbortSignal): Promise<string | null> {
  if (cards.length < 2 || cards.length > 8 || signal?.aborted) return null;
  const paths = cards.map(c => referencePath(c.imageUrl));
  if (paths.some(p => !p) || new Set(paths).size !== cards.length) return null;
  const image = await readArt(uri, signal);
  if (!image || signal?.aborted) return null;
  const refs = await Promise.all(cards.map(async (card, i) => {
    const path = paths[i]!;
    let vector = cache.get(path) ?? null;
    if (!vector) {
      vector = await readArt('/api/image?officialPath=' + encodeURIComponent(path), signal);
      if (vector) {
        if (cache.size >= 100) cache.delete(cache.keys().next().value!);
        cache.set(path, vector);
      }
    }
    return { id: card.id, vector };
  }));
  return signal?.aborted ? null : chooseArtwork(image, refs);
}

export async function suggestArtworkNumbers(uri: string, signal?: AbortSignal): Promise<string[]> {
  const vector = await readArt(uri,signal);
  if (signal?.aborted) return [];
  return (await import('./localArtworkSuggestions')).suggestLocalCardNumbers(vector);
}
