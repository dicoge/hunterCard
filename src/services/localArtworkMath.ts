/**
 * Local matching compares only a rectified portrait card against known artwork.
 * No guess when any sibling reference is missing, duplicated, or too similar.
 * Mean-centred luminance structure plus colour distance; thresholds deliberately
 * conservative for clean/near-rectified photos, not a calibrated confidence score.
 */
export const ART_W = 24;
export const ART_H = 32;
const N = ART_W * ART_H;
export type Artwork = { pixels: Uint8ClampedArray | Uint8Array; width: number; height: number };
export type ArtVector = { rgb: number[]; structure: number[] };
export function artworkVector(a: Artwork): ArtVector | null {
  const { width: w, height: h, pixels } = a;
  if (w < 24 || h < 32 || pixels.length !== w * h * 4 || w / h < .67 || w / h > .79) return null;
  // Ignore outer 4% to tolerate a tiny crop; block means suppress JPEG noise.
  const rgb: number[] = [];
  const luma: number[] = [];
  for (let y = 0; y < ART_H; y++) for (let x = 0; x < ART_W; x++) {
    const x0 = Math.floor(w * (.04 + .92 * x / ART_W));
    const x1 = Math.max(x0 + 1, Math.floor(w * (.04 + .92 * (x + 1) / ART_W)));
    const y0 = Math.floor(h * (.04 + .92 * y / ART_H));
    const y1 = Math.max(y0 + 1, Math.floor(h * (.04 + .92 * (y + 1) / ART_H)));
    const sums = [0, 0, 0]; let n = 0;
    for (let iy = y0; iy < y1; iy++) for (let ix = x0; ix < x1; ix++) {
      const k = (iy * w + ix) * 4;
      const alpha = pixels[k + 3] / 255;
      for (let c = 0; c < 3; c++) sums[c] += pixels[k + c] * alpha + 255 * (1 - alpha);
      n++;
    }
    const r = sums[0] / n, g = sums[1] / n, b = sums[2] / n;
    rgb.push(r / 255, g / 255, b / 255);
    luma.push((r * .299 + g * .587 + b * .114) / 255);
  }
  const avg = luma.reduce((a, b) => a + b, 0) / N;
  const sd = Math.sqrt(luma.reduce((a,b) => a + (b-avg)**2, 0) / N);
  if (sd < .08) return null;
  return { rgb, structure: luma.map(x => (x - avg) / sd) };
}
function dist(a: ArtVector, b: ArtVector): number {
  const structure = a.structure.reduce((s, p, i) => s + (p - b.structure[i]) ** 2, 0) / N;
  const color = a.rgb.reduce((s, p, i) => s + Math.abs(p - b.rgb[i]), 0) / (3 * N);
  return Math.sqrt(structure) * .7 + color * .3;
}
export function chooseArtwork(
  photo: ArtVector | null, refs: { id: string; vector: ArtVector | null }[],
): string | null {
  if (!photo || refs.length < 2 || refs.some(r => !r.vector)) return null;
  const rank = refs.map(r => ({ id: r.id, distance: dist(photo, r.vector!) })).sort((a,b) => a.distance-b.distance);
  // Absolute alignment and margin to the NEXT printing are required independently.
  // Near-identical variants (including identical scans / stamped foil) must be picked.
  return rank[0].distance <= .145 && rank[1].distance - rank[0].distance >= .075 ? rank[0].id : null;
}
