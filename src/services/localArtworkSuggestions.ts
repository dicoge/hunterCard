import type { ArtVector } from './localArtworkMath';
import indexJson from '../../data/local-art-suggestions.json';

const index: string[][] = indexJson;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function decode(s: string): number[] {
  let value = 0, bits = 0;
  const output: number[] = [];
  for (const c of s) {
    const d = alphabet.indexOf(c);
    if (d < 0) continue;
    value = (value << 6) | d; bits += 6;
    if (bits >= 8) { bits -= 8; output.push((value >>> bits) & 255); }
  }
  return output;
}
function thumbnail(vector: ArtVector): number[] {
  const out: number[] = [];
  for (let y=0;y<8;y++) for(let x=0;x<8;x++) {
    const sums=[0,0,0];
    for(let dy=0;dy<4;dy++) for(let dx=0;dx<3;dx++) {
      const pos=((y*4+dy)*24+x*3+dx)*3;
      for(let c=0;c<3;c++) sums[c]+=vector.rgb[pos+c];
    }
    out.push(...sums.map(s=>s*255/12));
  }
  return out;
}
// Suggestions only. A coarse number-keyed thumbnail is never printing evidence.
export function suggestLocalCardNumbers(vector: ArtVector | null): string[] {
  if (!vector) return [];
  const image = thumbnail(vector);
  const result = index.map(([number, encoded]) => {
    const reference=decode(encoded);
    const distance=reference.length===image.length ? reference.reduce((sum,v,i)=>sum+Math.abs(v-image[i]),0)/(image.length*255) : 1;
    return {number,distance};
  }).sort((a,b)=>a.distance-b.distance);
  return result.filter(x=>x.distance<=.11 && x.distance<=result[0].distance+.035).slice(0,3).map(x=>x.number);
}
