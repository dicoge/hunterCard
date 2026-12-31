// Compare only the high-frequency printed differences at the bottom.
// Choose the same residual alignment for both sources using shared text;
// conflicting or insufficient detail must remain a version choice.
const CW = 400,
  CH = 559,
  X0 = 276,
  X1 = 395,
  Y0 = 527,
  Y1 = 552,
  RW = X1 - X0,
  RH = Y1 - Y0,
  OX = 260,
  OY = 510,
  PW = 151,
  PH = 58,
  R = 4,
  SIGMA = 1.15;
const kernel = Array.from({
  length: 2 * R + 1
}, (_, i) => Math.exp(-((i - R) ** 2) / (2 * SIGMA ** 2)));
const sum = kernel.reduce((a, b) => a + b, 0);
for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
const clamp = (x, l, h) => Math.min(h, Math.max(l, x));
function bilinear(a, w, h, x, y) {
  x = clamp(x, 0, w - 1);
  y = clamp(y, 0, h - 1);
  let X = Math.floor(x),
    Y = Math.floor(y),
    u = x - X,
    v = y - Y,
    Z = Math.min(w - 1, X + 1),
    Q = Math.min(h - 1, Y + 1);
  return (a[Y * w + X] * (1 - u) + a[Y * w + Z] * u) * (1 - v) + (a[Q * w + X] * (1 - u) + a[Q * w + Z] * u) * v;
}
export function hpPatch(im) {
  if (!im || im.width < 200 || im.height < 280 || im.width / im.height < .67 || im.width / im.height > .79) return null;
  const w = im.width,
    h = im.height,
    p = im.pixels,
    gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const a = p[4 * i + 3] / 255;
    gray[i] = ((.299 * p[4 * i] + .587 * p[4 * i + 1] + .114 * p[4 * i + 2]) * a + 255 * (1 - a)) / 255;
  }
  const q = new Float32Array(PW * PH),
    blur = new Float32Array(q.length),
    out = new Float32Array(q.length);
  for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) q[y * PW + x] = bilinear(gray, w, h, (OX + x + .5) * w / CW - .5, (OY + y + .5) * h / CH - .5);
  for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
    let s = 0;
    for (let k = -R; k <= R; k++) s += kernel[k + R] * q[y * PW + clamp(x + k, 0, PW - 1)];
    blur[y * PW + x] = s;
  }
  for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
    let s = 0;
    for (let k = -R; k <= R; k++) s += kernel[k + R] * blur[clamp(y + k, 0, PH - 1) * PW + x];
    out[y * PW + x] = q[y * PW + x] - s;
  }
  return out;
}
export function footerRef(im) {
  const p = hpPatch(im);
  if (!p) return null;
  const a = new Float32Array(RW * RH);
  for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) a[y * RW + x] = p[(Y0 + y - OY) * PW + (X0 + x - OX)];
  return a;
}
function weights(a, b) {
  const n = a.length,
    d = new Float32Array(n),
    m = new Uint8Array(n),
    common = [],
    diff = [];
  for (let i = 0; i < n; i++) {
    d[i] = Math.abs(a[i] - b[i]);
    if (d[i] > .06) {
      let x = i % RW,
        y = Math.floor(i / RW);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > 1) continue;
        let xx = x + dx,
          yy = y + dy;
        if (xx >= 0 && xx < RW && yy >= 0 && yy < RH) m[yy * RW + xx] = 1;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (m[i]) diff.push([i, Math.min(1, d[i] / .04 + .15)]);else {
      const w = Math.min(1, Math.abs((a[i] + b[i]) / 2) / .07);
      if (w > .0001) common.push([i, w]);
    }
  }
  return {
    common,
    diff
  };
}
function corr(a, b, weights) {
  let sw = 0,
    sa = 0,
    sb = 0,
    saa = 0,
    sbb = 0,
    sab = 0;
  for (const [i, w] of weights) {
    let x = a[i],
      y = b[i];
    sw += w;
    sa += w * x;
    sb += w * y;
    saa += w * x * x;
    sbb += w * y * y;
    sab += w * x * y;
  }
  const aa = Math.max(0, saa - sa * sa / sw),
    bb = Math.max(0, sbb - sb * sb / sw);
  return {
    c: (sab - sa * sb / sw) / Math.max(1e-8, Math.sqrt(aa * bb)),
    contrast: Math.sqrt(aa / sw)
  };
}
function base(p, a, b) {
  if (!p || !a || !b || a.length !== RW * RH || b.length !== a.length) return null;
  const {
    common,
    diff
  } = weights(a, b);
  if (common.length < 8 || diff.length < 12) return null;
  const mean = Float32Array.from(a, (v, i) => (v + b[i]) / 2),
    v = new Float32Array(a.length);
  const cx = (X0 + X1 - 1) / 2,
    cy = (Y0 + Y1 - 1) / 2;
  let best = -Infinity,
    align = null;
  for (const scale of [.99, 1, 1.01]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    for (const [i] of common) {
      const x = i % RW + X0,
        y = Math.floor(i / RW) + Y0;
      v[i] = bilinear(p, PW, PH, cx + (x - cx) * scale + dx - OX, cy + (y - cy) * scale + dy - OY);
    }
    const c = corr(v, mean, common).c;
    if (c > best) {
      best = c;
      align = [scale, dx, dy];
    }
  }
  if (!align) return null;
  const [sc, dx, dy] = align;
  for (const [i] of diff) {
    const x = i % RW + X0,
      y = Math.floor(i / RW) + Y0;
    v[i] = bilinear(p, PW, PH, cx + (x - cx) * sc + dx - OX, cy + (y - cy) * sc + dy - OY);
  }
  const c = corr(v, a, diff),
    d = corr(v, b, diff),
    margin = Math.abs(c.c - d.c),
    top = Math.max(c.c, d.c);
  return {
    common: best,
    best: top,
    margin,
    contrast: c.contrast,
    chosen: c.c > d.c ? 0 : 1,
    accepted: best >= .72 && top >= .75 && margin >= .12 && c.contrast >= .035
  };
}

// Camera sampling blurs the printed glyphs. Match optical blur to the
// identical region of the footer, not to either variant's unique details.
function blur(v,t){
 if(!v) return null;
 const w=119,h=25,t1=1-2*t;
 const a=new Float32Array(v.length),b=new Float32Array(v.length);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;a[i]=v[i]*t1+t*(v[i-(x>0?1:0)]+v[i+(x+1<w?1:0)]);}
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;b[i]=a[i]*t1+t*(a[i-(y>0?w:0)]+a[i+(y+1<h?w:0)]);}
 return b;
}
export function matchFooter(image,a,b){
 const p=hpPatch(image);
 const candidates=[base(p,a,b),... [.14,.22].map(t=>base(p,blur(a,t),blur(b,t)))].filter(Boolean);
 if(!candidates.length)return null;
 const winner=candidates.reduce((u,v)=>u.common>=v.common?u:v);
 if(candidates.some(m=>m.chosen!==winner.chosen))return {...winner,accepted:false};
 return winner;
}
