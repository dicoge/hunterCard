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
