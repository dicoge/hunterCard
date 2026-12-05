/**
 * Card-region detector for the Android automatic scan (v44 P0, user: "the camera is on
 * the card and steady, but it never scans").
 *
 * v42/v43 only triggered after the on-device text reader had parsed a whole card number
 * inside the frame — a card whose small number print the reader could not read never
 * triggered at all. The automatic trigger now comes from the PREVIEW PIXELS: the native
 * view (HoloHunterCardScannerView, CardFrameLuma.kt) sends a small luminance grid of the
 * visible frame with every analysed frame, and this module finds ONE card-shaped region
 * in it. src/services/autoCapture then requires that region to stay put on consecutive
 * frames before the single still is taken. Card numbers are still read only by the
 * normal recognition of that still (strict token rules unchanged).
 *
 * What counts as a card here (dependency-free, deterministic):
 *   • background = the median luminance of the grid's outer ring; a cell is "object"
 *     when it differs from it by more than max(22, 4 × the ring's median deviation);
 *   • objects are 4-connected components; one that is portrait card-shaped (height /
 *     width 1.2–1.7), solid (≥ 60 % of its bounding box), large (≥ 25 % of the scan
 *     frame) and inside the scan crop (frame + its pad) is the card;
 *   • two or more large objects = ambiguous (no card), as is nothing at all.
 * A uniform scene therefore never yields a card, however long it stays still.
 *   • 2026-12-05: the card CORE of an object (rows / columns at least 60 % of its widest /
 *     tallest) is what is measured, so fingers or a hand holding the card do not count;
 *     a core may pass the crop edge by 3 % (a card slightly larger than the guide); a core
 *     whose luminance barely varies (a palm, blank paper) is not a card, and any other large
 *     object in view (≥ 35 % of the card) still makes the scene ambiguous.
 * Limits (UNTESTED on devices): a card whose colours match the table, a card filling
 * the whole view, or a landscape-held card is not detected — the shutter still works.
 */

/** Sampling grid: the long side of the visible frame gets this many cells. */
export const LUMA_GRID_LONG_SIDE = 64;

export interface LumaGrid { width: number; height: number; data: ArrayLike<number> }
export interface GridRect { x: number; y: number; width: number; height: number }
export type CardRegionStatus = 'card' | 'none' | 'multiple' | 'outside' | 'small' | 'shape';
export interface CardRegion {
  status: CardRegionStatus;
  /** the card's box normalised to the crop (0..1), only for status 'card' */
  box?: GridRect;
}

const MIN_DIFF = 22;
const ASPECT_MIN = 1.2;
const ASPECT_MAX = 1.7;
const MIN_FILL = 0.6;
const MIN_FRAME_SHARE = 0.25;
const SIGNIFICANT_FRAME_SHARE = 0.08;
/** A row / column belongs to the card core when it is at least this share of the widest / tallest one. */
const CORE_RATIO = 0.6;
/** How far (share of the crop) a card core may pass the crop edge: grid border growth + a card a little larger than the guide. */
const CROP_TOLERANCE = 0.03;
/** Minimum luminance spread inside a card core (printed face vs a flat object). */
const MIN_FACE_SD = 10;   // all 1398 official card images: min 15.4, median 41 (2026-12-05)
/** Another object at least this share of the card's box makes the scene ambiguous. */
const COMPETING_SHARE = 0.35;

/** Grid size for a visible frame of this size (same rule as CardFrameLuma.kt). */
export function lumaGridSize(visibleWidth: number, visibleHeight: number): { width: number; height: number } {
  if (visibleWidth >= visibleHeight) {
    return { width: LUMA_GRID_LONG_SIDE, height: Math.max(1, Math.round(LUMA_GRID_LONG_SIDE * visibleHeight / visibleWidth)) };
  }
  return { width: Math.max(1, Math.round(LUMA_GRID_LONG_SIDE * visibleWidth / visibleHeight)), height: LUMA_GRID_LONG_SIDE };
}

/**
 * Reference sampler for an UPRIGHT RGBA image (tests, and the contract CardFrameLuma.kt
 * implements on the camera's Y plane): each cell = the mean of 2 × 2 sample points at
 * ((cell + (s + 0.5) / 2) × size / cells), luminance ≈ BT.601.
 */
export function lumaGridFromRgba(rgba: ArrayLike<number>, width: number, height: number): LumaGrid {
  const { width: gw, height: gh } = lumaGridSize(width, height);
  const data = new Array<number>(gw * gh);
  for (let gy = 0; gy < gh; gy += 1) {
    for (let gx = 0; gx < gw; gx += 1) {
      let sum = 0;
      for (let sy = 0; sy < 2; sy += 1) {
        for (let sx = 0; sx < 2; sx += 1) {
          const u = Math.min(width - 1, Math.floor(((gx + (sx + 0.5) / 2) * width) / gw));
          const v = Math.min(height - 1, Math.floor(((gy + (sy + 0.5) / 2) * height) / gh));
          const i = (v * width + u) * 4;
          sum += (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
        }
      }
      data[gy * gw + gx] = sum >> 2;
    }
  }
  return { width: gw, height: gh, data };
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
};

/**
 * Find the one card in `grid`. `crop` is the scan crop (frame + pad) and `frame` the
 * scan frame, both in grid cells.
 */
export function detectCardRegion(grid: LumaGrid, crop: GridRect, frame: GridRect): CardRegion {
  const { width: W, height: H, data } = grid;
  if (W < 4 || H < 4 || data.length < W * H) return { status: 'none' };
  const ring: number[] = [];
  for (let x = 0; x < W; x += 1) { ring.push(data[x], data[(H - 1) * W + x]); }
  for (let y = 1; y < H - 1; y += 1) { ring.push(data[y * W], data[y * W + W - 1]); }
  const bg = median(ring);
  const mad = median(ring.map((v) => Math.abs(v - bg)));
  const threshold = Math.max(MIN_DIFF, 4 * mad);
  const raw = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i += 1) raw[i] = Math.abs(data[i] - bg) > threshold ? 1 : 0;
  // A card whose face is close to the table tone still shows its border. Close 1-cell gaps
  // (a thin border can fall between sample points), then count everything ENCLOSED by an
  // object as part of it: the background is what is reachable from the grid edge.
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let on = 0;
      for (let dy = -1; dy <= 1 && !on; dy += 1) {
        for (let dx = -1; dx <= 1 && !on; dx += 1) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < W && yy < H && raw[yy * W + xx]) on = 1;
        }
      }
      mask[y * W + x] = on;
    }
  }
  const outside = new Uint8Array(W * H);
  const flood: number[] = [];
  for (let i = 0; i < W * H; i += 1) {
    const x = i % W, y = (i - x) / W;
    if ((x === 0 || y === 0 || x === W - 1 || y === H - 1) && !mask[i]) { outside[i] = 1; flood.push(i); }
  }
  while (flood.length) {
    const i = flood.pop() as number;
    const x = i % W, y = (i - x) / W;
    for (const n of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
      if (n >= 0 && !mask[n] && !outside[n]) { outside[n] = 1; flood.push(n); }
    }
  }
  for (let i = 0; i < W * H; i += 1) if (!outside[i]) mask[i] = 1;

  const frameArea = Math.max(1, frame.width * frame.height);
  const seen = new Uint8Array(W * H);
  const label = new Int32Array(W * H).fill(-1);
  const objects: Array<{ x0: number; y0: number; x1: number; y1: number; cells: number; id: number }> = [];
  const stack: number[] = [];
  let nextId = 0;
  for (let start = 0; start < W * H; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const id = nextId++;
    let x0 = W, y0 = H, x1 = -1, y1 = -1, cells = 0;
    stack.push(start); seen[start] = 1;
    while (stack.length) {
      const i = stack.pop() as number;
      const x = i % W, y = (i - x) / W;
      label[i] = id;
      cells += 1;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const near = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1];
      for (const n of near) if (n >= 0 && mask[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
    }
    if ((x1 - x0 + 1) * (y1 - y0 + 1) >= SIGNIFICANT_FRAME_SHARE * frameArea) objects.push({ x0, y0, x1, y1, cells, id });
  }
  if (objects.length === 0) return { status: 'none' };

  // 2026-12-05 (v52 user report "automatic scan still needs the shutter"): a card held in a
  // hand is ONE object with the fingers / hand attached, so its outer box reached past the
  // crop ('outside') or lost the card shape ('shape') and nothing ever triggered. Each
  // object is now reduced to its CARD CORE: the longest run of rows that are at least
  // CORE_RATIO as wide as its widest row, then, within those rows, the longest run of
  // columns at least CORE_RATIO as tall as its tallest column. Fingers, a thumb or a hand
  // reaching the view edge are narrower bands and fall away; the card body stays. The
  // core must still be one large, solid, portrait card inside the crop (with a small
  // tolerance for the grid's own one-cell border growth and a card a little larger than
  // the guide). Two card cores = ambiguous, as before.
  const tolX = Math.max(0.5, CROP_TOLERANCE * crop.width);
  const tolY = Math.max(0.5, CROP_TOLERANCE * crop.height);
  const longestRun = (flags: boolean[]): [number, number] | null => {
    let best: [number, number] | null = null;
    let s = -1;
    for (let i = 0; i <= flags.length; i += 1) {
      if (i < flags.length && flags[i]) { if (s < 0) s = i; continue; }
      if (s >= 0 && (!best || i - 1 - s > best[1] - best[0])) best = [s, i - 1];
      s = -1;
    }
    return best;
  };
  const core = (o: { x0: number; y0: number; x1: number; y1: number; id: number }) => {
    const rowCount: number[] = [];
    for (let y = o.y0; y <= o.y1; y += 1) {
      let n = 0;
      for (let x = o.x0; x <= o.x1; x += 1) if (label[y * W + x] === o.id) n += 1;
      rowCount.push(n);
    }
    const maxRow = Math.max(...rowCount);
    const rows = longestRun(rowCount.map((n) => n >= CORE_RATIO * maxRow));
    if (!rows) return null;
    const cy0 = o.y0 + rows[0], cy1 = o.y0 + rows[1];
    const colCount: number[] = [];
    for (let x = o.x0; x <= o.x1; x += 1) {
      let n = 0;
      for (let y = cy0; y <= cy1; y += 1) if (label[y * W + x] === o.id) n += 1;
      colCount.push(n);
    }
    const maxCol = Math.max(...colCount);
    const cols = longestRun(colCount.map((n) => n >= CORE_RATIO * maxCol));
    if (!cols) return null;
    const cx0 = o.x0 + cols[0], cx1 = o.x0 + cols[1];
    let cells = 0;
    for (let y = cy0; y <= cy1; y += 1) for (let x = cx0; x <= cx1; x += 1) if (label[y * W + x] === o.id) cells += 1;
    return { x0: cx0, y0: cy0, x1: cx1, y1: cy1, cells };
  };
  const verdicts = objects.map((o): CardRegion => {
    const c = core(o);
    if (!c) return { status: 'shape' };
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    // A core whose body lies ON the view edge (raw cells, before the one-cell closing) is a
    // card cut off by the view: its true size and shape are unknown → outside.
    const edgeShare = (cells: number, span: number) => cells >= Math.max(2, 0.3 * span);
    let left = 0, right = 0, top = 0, bottom = 0;
    for (let y = c.y0; y <= c.y1; y += 1) {
      if (raw[y * W] && label[y * W] === o.id) left += 1;
      if (raw[y * W + W - 1] && label[y * W + W - 1] === o.id) right += 1;
    }
    for (let x = c.x0; x <= c.x1; x += 1) {
      if (raw[x] && label[x] === o.id) top += 1;
      if (raw[(H - 1) * W + x] && label[(H - 1) * W + x] === o.id) bottom += 1;
    }
    if ((c.x0 === 0 && edgeShare(left, bh)) || (c.x1 === W - 1 && edgeShare(right, bh))
      || (c.y0 === 0 && edgeShare(top, bw)) || (c.y1 === H - 1 && edgeShare(bottom, bw))) {
      return { status: 'outside' };
    }
    if (c.x0 < crop.x - tolX || c.y0 < crop.y - tolY || c.x1 + 1 > crop.x + crop.width + tolX || c.y1 + 1 > crop.y + crop.height + tolY) {
      return { status: 'outside' };
    }
    if (bw * bh < MIN_FRAME_SHARE * frameArea) return { status: 'small' };
    const aspect = bh / bw;
    if (aspect < ASPECT_MIN || aspect > ASPECT_MAX || c.cells / (bw * bh) < MIN_FILL) return { status: 'shape' };
    // An object that continues out of the view (something attached reaches the view edge:
    // a hand, an arm) is a held CARD only if the core's interior carries print. A palm with
    // its forearm is card-sized and flat (review 2026-12-05); a printed card face is not.
    // The two outer cell rings (closing + mixed edge samples) are left out of the measure.
    const touchesEdge = o.x0 === 0 || o.y0 === 0 || o.x1 === W - 1 || o.y1 === H - 1;
    if (touchesEdge) {
      let sum = 0, sum2 = 0, n = 0;
      for (let y = c.y0 + 2; y < c.y1 - 1; y += 1) for (let x = c.x0 + 2; x < c.x1 - 1; x += 1) { const v = data[y * W + x]; sum += v; sum2 += v * v; n += 1; }
      const sd = n > 0 ? Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)) : 0;
      if (sd < MIN_FACE_SD) return { status: 'shape' };
    }
    // The true box (it may pass 0..1 by the tolerance above). Not clipped: clipping a card
    // that slides out past the crop edge would shrink its apparent movement. The auto-capture
    // machine accepts the same margin (CARD_REGION_AUTO_CAPTURE.frameRegion).
    return {
      status: 'card',
      box: { x: (c.x0 - crop.x) / crop.width, y: (c.y0 - crop.y) / crop.height, width: bw / crop.width, height: bh / crop.height },
    };
  });
  const cards = verdicts.filter((v) => v.status === 'card');
  if (cards.length === 1) {
    // Another LARGE object beside the card (a second card half in view, a binder page) is
    // ambiguous, as before the card-core change (review 2026-12-05). Only small attached or
    // separate bits (fingers, a coin) are tolerated: an object counts as competing when its
    // outer box is at least COMPETING_SHARE of the card's box.
    const card = cards[0];
    const cardIndex = verdicts.indexOf(card);
    const cardArea = (card.box!.width * crop.width) * (card.box!.height * crop.height);
    const competing = objects.some((o, i) => i !== cardIndex && (o.x1 - o.x0 + 1) * (o.y1 - o.y0 + 1) >= COMPETING_SHARE * cardArea);
    return competing ? { status: 'multiple' } : card;
  }
  if (cards.length > 1 || objects.length > 1) return { status: 'multiple' };
  return verdicts[0];
}
