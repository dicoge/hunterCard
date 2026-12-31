// Estimate one shared homography from the center of the card, never
// from the label that decides its printing. Normalized coordinates and a
// robust loss limit the impact of foil reflections. All work stays in a worker.
const W = 400,
  H = 559;
const clamp = (v, l, h) => Math.min(h, Math.max(l, v));
function sample(a, w, h, x, y) {
  x = clamp(x, 0, w - 1);
  y = clamp(y, 0, h - 1);
  const i = x | 0,
    j = y | 0,
    u = x - i,
    v = y - j;
  const k = Math.min(i + 1, w - 1),
    l = Math.min(j + 1, h - 1);
  return (a[j * w + i] * (1 - u) + a[j * w + k] * u) * (1 - v) + (a[l * w + i] * (1 - u) + a[l * w + k] * u) * v;
}
function grayscale(im) {
  const src = new Float32Array(im.width * im.height),
    p = im.pixels;
  for (let i = 0; i < src.length; i++) {
    const a = p[4 * i + 3] / 255;
    src[i] = ((.299 * p[4 * i] + .587 * p[4 * i + 1] + .114 * p[4 * i + 2]) * a + 255 * (1 - a)) / 255;
  }
  const a = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = sample(src, im.width, im.height, (x + .5) * im.width / W - .5, (y + .5) * im.height / H - .5);
  return a;
}
function gauss(a, sigma) {
  const r = Math.ceil(sigma * 3),
    k = Array.from({
      length: 2 * r + 1
    }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  let s = k.reduce((a, b) => a + b, 0);
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(a.length),
    out = new Float32Array(a.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let d = -r; d <= r; d++) v += a[y * W + clamp(x + d, 0, W - 1)] * k[d + r];
    tmp[y * W + x] = v;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let d = -r; d <= r; d++) v += tmp[clamp(y + d, 0, H - 1) * W + x] * k[d + r];
    out[y * W + x] = v;
  }
  return out;
}
function normalize(a) {
  let mean = 0;
  for (let i=0; i<a.length; i++) mean += a[i];
  mean /= a.length;
  let sd = 0;
  for (let i=0; i<a.length; i++) sd += (a[i] - mean) ** 2;
  sd = Math.max(Math.sqrt(sd / a.length), .04);
  for (let i=0; i<a.length; i++) a[i] = (a[i] - mean) / sd;
  return a;
}
function solve(A, b) {
  const n = b.length,
    t = A.map((row, i) => Array.from(row).concat(b[i]));
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(t[j][i]) > Math.abs(t[p][i])) p = j;
    if (Math.abs(t[p][i]) < 1e-12) return null;
    [t[i], t[p]] = [t[p], t[i]];
    const q = t[i][i];
    for (let k = i; k <= n; k++) t[i][k] /= q;
    for (let j = 0; j < n; j++) if (j !== i) {
      const z = t[j][i];
      for (let k = i; k <= n; k++) t[j][k] -= z * t[i][k];
    }
  }
  return t.map(row => row[n]);
}
const lo = [.86, -.12, -.17, -.12, .86, -.17, -.075, -.075],
  hi = [1.14, .12, .17, .12, 1.14, .17, .075, .075];
function coords(p, x, y) {
  const [a, b, c, d, e, f, g, h] = p;
  const den = 1 + g * x + h * y;
  return [(a * x + b * y + c) / den, (d * x + e * y + f) / den];
}
function cost(r) {
  let sum = 0;
  for (const x of r) sum += .09 * (Math.sqrt(1 + (x / .3) ** 2) - 1);
  return sum / r.length;
}
// Damped Gauss-Newton with a shared, bounded transform. The coarse
// pass handles padding and perspective; the second refines the common body.
function stage(ref, q, p, nx, ny, sigma) {
  const R = gauss(ref, sigma),
    Q = gauss(q, sigma),
    xs = [],
    ys = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    xs.push(-.84 + 1.68 * i / (nx - 1));
    ys.push(-.79 + 1.56 * j / (ny - 1));
  }
  const N = xs.length,
    rr = normalize(Float64Array.from(xs, (x, i) => sample(R, W, H, (x + 1) * (W - 1) / 2, (ys[i] + 1) * (H - 1) / 2)));
  function residual(p) {
    const [a, b, c, d, e, f, g, h] = p;
    const v = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const x = xs[i],
        y = ys[i],
        den = 1 + g * x + h * y;
      v[i] = sample(Q, W, H, ((a * x + b * y + c) / den + 1) * (W - 1) / 2, ((d * x + e * y + f) / den + 1) * (H - 1) / 2);
    }
    const s = normalize(v);
    for (let i=0; i<N; i++) s[i] = rr[i] - s[i];
    return s;
  }
  let r = residual(p),
    val = cost(r),
    lambda = .03;
  for (let it = 0; it < 28; it++) {
    const jac = [],
      eps = .0008;
    for (let k = 0; k < 8; k++) {
      const v = p.slice();
      v[k] = clamp(v[k] + eps, lo[k], hi[k]);
      let h = v[k] - p[k];
      if (Math.abs(h) < 1e-8) {
        v[k] = clamp(v[k] - eps, lo[k], hi[k]);
        h = v[k] - p[k];
      }
      const R = residual(v);
      for (let i=0; i<N; i++) R[i] = (R[i] - r[i]) / h;
      jac.push(R);
    }
    const a = Array.from({
        length: 8
      }, () => new Float64Array(8)),
      b = new Float64Array(8);
    for (let i = 0; i < N; i++) {
      const weight = 1 / Math.sqrt(1 + (r[i] / .3) ** 2);
      for (let j = 0; j < 8; j++) {
        const v = jac[j][i] * weight;
        b[j] -= v * r[i];
        for (let k = 0; k <= j; k++) a[j][k] += v * jac[k][i];
      }
    }
    for (let j = 0; j < 8; j++) {
      for (let k = 0; k < j; k++) a[k][j] = a[j][k];
      a[j][j] += lambda * (a[j][j] + 1e-8);
    }
    const delta = solve(a, b);
    if (!delta) break;
    const cand = p.map((v, k) => clamp(v + clamp(delta[k], -.08, .08), lo[k], hi[k]));
    const R2 = residual(cand),
      v2 = cost(R2);
    if (v2 < val) {
      const diff = val - v2;
      p = cand;
      r = R2;
      val = v2;
      lambda = Math.max(.0001, lambda * .55);
      if (diff < 1e-7) break;
    } else {
      lambda *= 4;
      if (lambda > 1e5) break;
    }
  }
  let s = 0;
  for (const z of r) s += Math.min(1, z * z);
  return {
    p,
    score: 1 - s / N
  };
}
export function sharedBody(first, second) {
  const a = grayscale(first),
    b = grayscale(second),
    ref = Float32Array.from(a, (v, i) => (v + b[i]) / 2);
  const w = 200,
    h = 280,
    body = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) body[y * w + x] = Math.round(sample(ref, W, H, (x + .5) * W / w - .5, (y + .5) * H / h - .5) * 255);
  return body;
}
export function registerWithBody(image, body) {
  const q = grayscale(image),
    ref = new Float32Array(W * H);
  if (body.length !== 56000) throw Error('bad body');
  const b = Float32Array.from(body, v => v / 255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ref[y * W + x] = sample(b, 200, 280, (x + .5) * 200 / W - .5, (y + .5) * 280 / H - .5);
  let result = stage(ref, q, [1, 0, 0, 0, 1, 0, 0, 0], 36, 48, 2.6);
  result = stage(ref, q, result.p, 64, 75, 1.05);
  const pixels = new Uint8ClampedArray(W * H * 4);
  let count = 0,
    valid = 0;
  // Only the high-pass window (260,510) + (151,58) is sampled by
  // hpPatch; its outer edge is clamped to the last available pixel.
  for (let y = 510; y < H; y++) for (let x = 260; x < W; x++) {
    const [u, v] = coords(result.p, 2 * x / (W - 1) - 1, 2 * y / (H - 1) - 1);
    if (x >= 276 && x < 395 && y >= 527 && y < 552) {
      count++;
      if (Math.abs(u) <= 1 && Math.abs(v) <= 1) valid++;
    }
    const i = (y * W + x) * 4,
      z = Math.round(sample(q, W, H, (u + 1) * (W - 1) / 2, (v + 1) * (H - 1) / 2) * 255);
    pixels[i] = pixels[i + 1] = pixels[i + 2] = z;
    pixels[i + 3] = 255;
  }
  return {
    image: {
      width: W,
      height: H,
      pixels
    },
    valid: valid / count,
    score: result.score,
    p: result.p
  };
}
