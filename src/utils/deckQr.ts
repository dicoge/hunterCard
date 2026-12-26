// Locally generated/decode QR, no account data or external QR service.
// qrcode-generator 2.0.4 (MIT, Kazuhiko Arase); jsQR 1.4.0 (Apache-2.0, Cozmo).
import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';
import type { Deck } from './deckRules';
import { UNRESOLVED_PRINTING } from './tournamentDeckImport';
import type { DeckZone } from './deckRules';
export const QR_PREFIX = 'HH1:';
const MAX_QR_BYTES = 1600;

export function compactDeckText(deck: Deck): string | null {
  const slots = (zone: DeckZone) => deck[zone].map(({card,qty}) => [
    card.cardNumber, card.unresolvedPrinting ? UNRESOLVED_PRINTING : card.printing, qty, card.defaultedPrinting ? 1 : 0, card.sourceVersion ?? '',
  ]);
  // ASCII byte mode avoids ambiguities across QR scanner character sets.
  const payload = QR_PREFIX + JSON.stringify([deck.name, slots('oshi'), slots('main'), slots('yell')])
    .replace(/[^\x00-\x7F]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0'));
  return payload.length <= MAX_QR_BYTES ? payload : null;
}

export function expandQrText(text: string): string {
  if (!text.startsWith(QR_PREFIX)) return text;
  if (text.length > MAX_QR_BYTES) throw Error('invalid QR size');
  const v = JSON.parse(text.slice(QR_PREFIX.length));
  if (!Array.isArray(v) || v.length !== 4) throw Error('invalid QR payload');
  const slots = (rows: unknown) => {
    if (!Array.isArray(rows) || rows.length > 100) throw Error('invalid QR rows');
    return rows.map(r => {
      if (!Array.isArray(r) || r.length !== 5 || ![0,1].includes(r[3]) || typeof r[4] !== 'string') throw Error('invalid QR slot');
      return { cardNumber: r[0], printing: r[1], qty: r[2], ...(r[3] ? {defaulted:true} : {}), ...(r[4] ? {sourceVersion:r[4]} : {}) };
    });
  };
  return JSON.stringify({ schema:'holohunter.deck.v1', name:v[0], oshi: slots(v[1]), main: slots(v[2]), yell: slots(v[3]) });
}

const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function encode64(b: number[]): string {
  let out = '';
  for (let i=0;i<b.length;i+=3) {
    const n=(b[i]<<16)|((b[i+1]??0)<<8)|(b[i+2]??0);
    out += base64[(n>>18)&63]+base64[(n>>12)&63]+(i+1<b.length?base64[(n>>6)&63]:'=')+(i+2<b.length?base64[n&63]:'=');
  }
  return out;
}
const be32 = (n: number) => [(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255];
function chunk(type: string, bytes: number[]): number[] {
  const body=Array.from(type,c=>c.charCodeAt(0)).concat(bytes);
  let crc=0xffffffff;
  for (const b of body) { crc^=b; for (let k=0;k<8;k++) crc=(crc>>>1)^((crc&1)?0xedb88320:0); }
  return [...be32(bytes.length), ...body, ...be32(crc^0xffffffff)];
}
// Lossless grayscale, one-bit PNG with stored DEFLATE blocks. A four-module
// quiet zone is always included. Supported as a static Image on native + web.
export function createDeckQr(text: string): { uri: string; width: number } | null {
  if (!text || text.length > MAX_QR_BYTES || /[^\x00-\x7F]/.test(text)) return null;
  try {
    const qr=qrcode(0,'M'); qr.addData(text,'Byte'); qr.make();
    const n=qr.getModuleCount(), scale=Math.max(2,Math.floor(288/(n+8))), size=(n+8)*scale;
    const packed: number[]=[];
    for (let y=0;y<size;y++) {
      packed.push(0);
      for (let x=0;x<size;x+=8) {
        let byte=0;
        for (let bit=0;bit<8;bit++) {
          const row=Math.floor(y/scale)-4, col=Math.floor((x+bit)/scale)-4;
          const dark=row>=0&&col>=0&&row<n&&col<n&&qr.isDark(row,col);
          if (!dark) byte|=1<<(7-bit);
        }
        packed.push(byte);
      }
    }
    let a=1,b=0;
    for(const v of packed){a=(a+v)%65521;b=(b+a)%65521;}
    const z=[0x78,0x01];
    for(let i=0;i<packed.length;i+=65535){
      const len=Math.min(65535,packed.length-i), inv=(~len)&65535;
      z.push(i+len===packed.length?1:0,len&255,len>>8,inv&255,inv>>8,...packed.slice(i,i+len));
    }
    z.push(...be32((b<<16)|a));
    const png=[137,80,78,71,13,10,26,10,...chunk('IHDR',[...be32(size),...be32(size),1,0,0,0,0]),...chunk('IDAT',z),...chunk('IEND',[])];
    return {uri:'data:image/png;base64,'+encode64(png),width:size};
  } catch { return null; }
}

export function decodeDeckQrPixels(data: Uint8ClampedArray,width: number,height: number): string | null {
  if (!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>2_000_000||data.length!==width*height*4) return null;
  return jsQR(data,width,height,{inversionAttempts:'attemptBoth'})?.data ?? null;
}
