/**
 * One photo through the device-local path. Only exact whole catalogue numbers are
 * accepted here; name guesses, conflicting OCR tokens and missing numbers cannot
 * invent a printing. An ambiguous print can be ranked by a conservative artwork
 * matcher but must be confirmed in the explicit picker. Unconfirmed art never inherits a sibling price.
 */
import type { CardInfo, RecognizedCandidate } from './cardRecognition';
import { findCardNumberTokens } from '../utils/cardNumberToken';
import { LOCAL_OCR_EVIDENCE, withoutPrintingPrice, type ScanPresentation } from './scanPresentation';
import type { PrintingResolution } from './cardRecognition';

export const LOCAL_ART_EVIDENCE = 'local official artwork suggestion';
export interface LocalScanIo {
  readNumber(uri: string): Promise<string>;
  resolveNumber(number: string): Promise<PrintingResolution>;
  matchArtwork?(uri: string, printings: CardInfo[], signal?: AbortSignal): Promise<string | null>;
}
async function bounded<T>(task: () => Promise<T>, signal?: AbortSignal, ms = 15000): Promise<T> {
  if (signal?.aborted) throw new Error('cancelled');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([task(),new Promise<T>((_, reject) => {
      abort = () => reject(new Error('local scan deadline'));
      timer = setTimeout(abort, ms);
      signal?.addEventListener('abort',abort,{once:true});
    })]);
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort',abort);
  }
}
export async function recognizeLocalScan(
  uri: string, io: LocalScanIo, signal?: AbortSignal,
): Promise<ScanPresentation | null> {
  if (signal?.aborted) return null;
  let text: string;
  try { text = await bounded(() => io.readNumber(uri), signal); } catch { return null; }
  if (signal?.aborted) return null;
  const numbers = findCardNumberTokens(text);
  if (numbers.length !== 1) return null;
  let resolution: PrintingResolution;
  try { resolution = await bounded(() => io.resolveNumber(numbers[0]), signal, 6000); } catch { return null; }
  if (signal?.aborted || resolution.status === 'none') return null;
  if (resolution.status === 'unique') {
    return { kind: 'best', card: resolution.card, evidence: [LOCAL_OCR_EVIDENCE], alternatives: [], source: 'local_ocr' };
  }
  const options: RecognizedCandidate[] = resolution.printings.map(card => ({
    card, confidence: 0, evidence: [LOCAL_OCR_EVIDENCE],
  }));
  let matched: string | null = null;
  try { matched = await io.matchArtwork?.(uri, resolution.printings, signal) ?? null; } catch { /* explicit picker */ }
  if (signal?.aborted) return null;
  const chosen = resolution.printings.find(card => card.id === matched);
  // A new unindexed or same-art variant can look like a confident sibling.
  // Recommendation orders the full picker but MUST NOT show sibling price as
  // the recognised card nor auto-select an exact printing.
  if (chosen) {
    const first=options.find(c=>c.card.id===chosen.id)!;
    return {kind:'identity',card:withoutPrintingPrice(chosen),printings:[{...first,evidence:[LOCAL_OCR_EVIDENCE,LOCAL_ART_EVIDENCE]},...options.filter(c=>c.card.id!==chosen.id)],source:'local_ocr'};
  }
  return { kind: 'identity', card: withoutPrintingPrice(resolution.printings[0]), printings: options, source: 'local_ocr' };
}

/** A bundled visual recommendation is only highlighted when every currently
 * known printing has its own available official reference; unknown/new/same-art
 * variants keep a neutral picker, never a sibling price or implied identity. */
export function rankLocalPrintingSuggestions(
  options:CardInfo[], suggestion:import('./robustArtworkSuggestions').LocalArtworkSuggestion,
):RecognizedCandidate[]{
  const urls=options.map(c=>c.imageUrl);
  const complete=urls.length>1 && new Set(urls).size===urls.length &&
    suggestion.officialArtUrls.length===urls.length &&
    urls.every(url=>suggestion.officialArtUrls.includes(url));
  const top=complete && options.find(c=>c.imageUrl===suggestion.recommendedArtUrl);
  const rows=options.map(card=>({card,confidence:0}));
  if(!top)return rows;
  return [{card:top,confidence:0,evidence:[LOCAL_ART_EVIDENCE]},...rows.filter(c=>c.card.id!==top.id)];
}

/** Run number OCR and the local image index concurrently. A very distinct visual
 * match may surface choices immediately, without waiting on a cold OCR worker.
 * It is deliberately NOT a confirmed card and never commits a price or quota. */
export async function raceLocalEvidence(
  readOcr:(signal:AbortSignal)=>Promise<ScanPresentation|null>,
  readArt:()=>Promise<import('./robustArtworkSuggestions').LocalArtworkSuggestion[]>,
  signal:AbortSignal,
):Promise<{presentation:ScanPresentation|null;matches:import('./robustArtworkSuggestions').LocalArtworkSuggestion[]}> {
  const ocrAbort=new AbortController();
  const stop=()=>ocrAbort.abort();
  signal.addEventListener('abort',stop,{once:true});
  if(signal.aborted)stop();
  const art=readArt().catch(()=>[]);
  const ocr=readOcr(ocrAbort.signal).catch(()=>null);
  try {
    const first=await Promise.race([
      ocr.then(presentation=>({kind:'ocr' as const,presentation})),
      art.then(matches=>matches[0]?.quick?{kind:'art' as const,matches}:new Promise<never>(()=>{})),
    ]);
    if(signal.aborted)return{presentation:null,matches:[]};
    if(first.kind==='art'){
      stop();
      return {presentation:null,matches:first.matches};
    }
    if(first.presentation)return {presentation:first.presentation,matches:[]};
    return {presentation:null,matches:await art};
  }finally{
    signal.removeEventListener('abort',stop);
    stop();
  }
}
