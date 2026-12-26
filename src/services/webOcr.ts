/**\n * Web OCR Service\n * 在 web 版使用 Tesseract.js 替代 expo-ocr-kit\n *\n * Card number detection is handled server-side via Gemini Vision API.\n * Local Tesseract serves as fallback with fixed-position crop.\n */

import { findCardNumberTokens } from '../utils/cardNumberToken';

let Tesseract: any = null;

async function getTesseract() {
  if (!Tesseract) {
    Tesseract = await import('tesseract.js');
  }
  return Tesseract;
}

export async function recognizeTextWeb(imageUri: string): Promise<{ text: string }> {
  const t = await getTesseract();

  // data-uri 或 blob URL 皆可給 Tesseract
  const result = await t.recognize(imageUri, 'jpn+eng', {
    logger: (info: any) => {
      if (info.status === 'recognizing text') {
        console.log(`[webOcr] progress: ${Math.round(info.progress * 100)}%`);
      }
    },
  });

  return { text: result.data.text };
}

/**
 * 從圖片中裁切卡號區域（底部 20%，保留右側邊緣）
 * hololive 卡牌的卡號固定印在卡片右下角，裁切後送 OCR 可大幅減少雜訊干擾。
 * @returns data URI of the cropped region
 */
async function cropCardNumberArea(imageUri: string): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to load image for cropping'));
    image.src = imageUri;
  });

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get 2D context for cropping');

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  // 裁切區域：底部 20%，左右各裁 10%
  const cropX = Math.round(w * 0.03);
  const cropY = Math.round(h * 0.8);
  const cropW = w - cropX;
  const cropH = Math.round(h * 0.2);

  const scale = Math.min(4, 2048 / Math.max(cropW, cropH));
  canvas.width = Math.max(1, Math.round(cropW * scale));
  canvas.height = Math.max(1, Math.round(cropH * scale));

  ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, canvas.width, canvas.height);
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return imageUri;
  }
}

/**\n * 從裁切區 OCR 文字中提取卡號（支援 hBP04-005、BP04-005、NP04-005 等格式）
 */
function extractCardId(text: string): string | null {
  // Whole-token parse only (src/utils/cardNumberToken): `hBP04-0050` is not hBP04-005.
  return findCardNumberTokens(text)[0] ?? null;
}

/**
 * 卡號優先 OCR：先裁切底部區域找卡號，再 fallback 到全圖 OCR
 * @returns cardId 找到的卡號（如 hBP04-005），或 null；rawText 為 OCR 原始文字
 */
// Reuse one Latin worker between scans. A slow initial model download is shared
// rather than spawning another worker on each tap. Idle worker releases memory.
let latinWorker: Promise<any> | null = null;
let latinBusy = false;
let latinIdle: ReturnType<typeof setTimeout> | null = null;
function getLatinWorker(t: any): Promise<any> {
  if (latinIdle) { clearTimeout(latinIdle); latinIdle=null; }
  if (!latinWorker) {
    const created=t.createWorker('eng') as Promise<any>;
    latinWorker=created;
    void created.catch(()=>{if(latinWorker===created)latinWorker=null;});
  }
  return latinWorker;
}
function disposeLatinWorker(owner: Promise<any>): void {
  if(latinWorker!==owner)return;
  latinWorker=null;
  if(latinIdle){clearTimeout(latinIdle);latinIdle=null;}
  void owner.then(w=>w.terminate()).catch(()=>{});
}
function releaseLatinWorker(owner: Promise<any>): void {
  if(latinWorker!==owner)return;
  if(latinIdle)clearTimeout(latinIdle);
  latinIdle=setTimeout(()=>{if(!latinBusy)disposeLatinWorker(owner);},45000);
}
export async function recognizeCardNumber(imageUri: string, language = 'jpn+eng', signal?: AbortSignal): Promise<{ cardId: string | null; rawText: string }> {
  const t = await getTesseract();

  if (language === 'eng') {
    // Local-first card numbers are Latin. One crop/one cached worker, with bounded
    // cancellation and no second full-frame OCR pass on a miss.
    if(latinBusy || signal?.aborted)return {cardId:null,rawText:''};
    latinBusy=true;
    let owner:Promise<any>|undefined;
    let worker:any=null;
    let stopped=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let abort:(()=>void)|undefined;
    try {
      const work=async()=>{
        const cropped=await cropCardNumberArea(imageUri).catch(()=>imageUri);
        if(stopped||signal?.aborted)return {cardId:null,rawText:''};
        owner=getLatinWorker(t);
        worker=await owner;
        if(stopped||signal?.aborted)return {cardId:null,rawText:''};
        const result=await worker.recognize(cropped);
        return {cardId:extractCardId(result.data.text),rawText:result.data.text};
      };
      return await Promise.race([work(),new Promise<{cardId:null;rawText:string}>(resolve=>{
        abort=()=>{stopped=true;resolve({cardId:null,rawText:''});};
        timer=setTimeout(abort,6500);
        signal?.addEventListener('abort',abort,{once:true});
      })]);
    } catch {
      stopped=true;return {cardId:null,rawText:''};
    } finally {
      if(timer)clearTimeout(timer);
      if(abort)signal?.removeEventListener('abort',abort);
      latinBusy=false;
      // During active recognition, kill the timed-out worker. During model load
      // retain the pending initialization so the next tap does not start another.
      if(owner){
        if(stopped&&worker)disposeLatinWorker(owner);else releaseLatinWorker(owner);
      }
      stopped=true;
    }
  }

  // Step 1: 裁切底部區域，對裁切區跑 OCR
  let croppedUri: string;
  try {
    croppedUri = await cropCardNumberArea(imageUri);
  } catch (e) {
    console.warn('[webOcr] crop failed, falling back to full image:', e);
    const full = await t.recognize(imageUri, language);
    return { cardId: extractCardId(full.data.text), rawText: full.data.text };
  }

  const croppedResult = await t.recognize(croppedUri, language, {
    logger: (info: any) => {
      if (info.status === 'recognizing text') {
        console.log(`[webOcr][crop] progress: ${Math.round(info.progress * 100)}%`);
      }
    },
  });

  // Step 2: 從裁切區 OCR 結果提取卡號
  const cardId = extractCardId(croppedResult.data.text);
  if (cardId) {
    return { cardId, rawText: croppedResult.data.text };
  }

  // Step 3: Fallback — 對全圖做 OCR 並提取卡號
  console.log('[webOcr] no card number in cropped area, falling back to full image OCR');
  try {
    const fullResult = await t.recognize(imageUri, language);
    return { cardId: extractCardId(fullResult.data.text), rawText: fullResult.data.text };
  } catch (e) {
    console.warn('[webOcr] fallback OCR failed:', e);
    return { cardId: null, rawText: '' };
  }
}
