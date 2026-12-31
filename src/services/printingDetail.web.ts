import type { Artwork } from './robustArtwork';
import type { LocalArtworkSuggestion } from './robustArtworkSuggestions';
import manifest from './printingEvidence.json';

const evidence: Readonly<Record<string,string>> = manifest;
export type DetailKey = {number: string; urls: string[]; grid: string};
type CurrentKey = (number:string) => DetailKey | null;

// The two small-grid reads must agree on exactly one number and neither
// may already suggest a printing. Never promote other numbers from a footer.
export function detailKey(first: LocalArtworkSuggestion[], refined: LocalArtworkSuggestion[],
                          current: CurrentKey, visualNumber?: string): DetailKey | null {
  if (first.length !== 1 || refined.length !== 1) return null;
  const [a] = first, [b] = refined;
  if (a.recommendedArtUrl || b.recommendedArtUrl || a.number !== b.number ||
      (visualNumber && visualNumber !== a.number) ||
      // The worker independently verifies the high-resolution body before using any footer.
      !Object.prototype.hasOwnProperty.call(evidence, a.number)) return null;
  const key = current(a.number);
  if (!key || key.number !== a.number || key.urls.length !== 2 || key.urls[0] === key.urls[1]) return null;
  for (const m of [a,b]) {
    if (m.officialArtUrls.length !== 2 || !key.urls.every(u => m.officialArtUrls.includes(u))) return null;
  }
  return key;
}

// One cancellable local job. Short deadlines, missing assets, Worker/CSP
// restrictions or stale index all retain the original picker, not a scan miss.
export async function tryPrintingDetail(
  key: DetailKey, read: (signal:AbortSignal)=>Promise<Artwork|null>,
  current: CurrentKey, signal?:AbortSignal, budgetMs=1500,
): Promise<string|null> {
  if (signal?.aborted || budgetMs < 200 || typeof Worker === 'undefined') return null;
  const digest = evidence[key.number];
  if (!/^[a-f0-9]{64}$/.test(digest ?? '')) return null;
  return new Promise(resolve => {
    const controller = new AbortController();
    let worker:Worker|undefined, done=false;
    const finish=(value:string|null)=>{
      if (done) return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      controller.abort();
      worker?.terminate();
      resolve(value);
    };
    const cancel=()=>finish(null);
    const timer=setTimeout(cancel,Math.min(1500,budgetMs));
    signal?.addEventListener('abort',cancel,{once:true});
    void (async()=>{
      try {
        const image = await read(controller.signal);
        if (!image || done || signal?.aborted) return cancel();
        worker = new Worker('/printing-v1/worker.js', {type:'module'});
        worker.onerror = cancel;
        worker.onmessageerror = cancel;
        worker.onmessage = ({data})=>{
          const live = current(key.number);
          if (signal?.aborted || !live || live.grid !== key.grid ||
              live.urls.length !== 2 || !live.urls.every((u,i)=>u===key.urls[i]) ||
              typeof data !== 'string' || !key.urls.includes(data)) return cancel();
          finish(data);
        };
        worker.postMessage({image,key,digest});
      } catch {cancel();}
    })();
  });
}
