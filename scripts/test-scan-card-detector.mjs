#!/usr/bin/env node
/**
 * v44: the card-region detector (src/utils/cardRegionDetector) on decoded IMAGE PIXELS —
 * the 12 prepared number-free card images and synthetic edge scenes — through the
 * production reference sampler. The scan frame comes from the trace spec; nothing tells
 * the detector where a card is. Pure, offline.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { frameFromPng, frameFromRgba, sceneRgba } from './lib/card-frames.mjs';

const { detectCardRegion } = await import('../src/utils/cardRegionDetector.ts');
const DIR = new URL('./fixtures/v44-card-frames/', import.meta.url);
const SPEC = JSON.parse(fs.readFileSync(new URL('auto-frame-traces.json', DIR), 'utf8'));

let passed = 0;
function test(label, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${label}`); }
  catch (err) { process.exitCode = 1; console.error(`  ✗ ${label} — ${err.message}`); }
}
// scan frame (image px) → crop (frame + the 6 % / 4 % pad) and frame, in grid cells
const regions = (frame, f) => {
  const sx = frame.luma.width / frame.width, sy = frame.luma.height / frame.height;
  const px = 0.06 * f.width, py = 0.04 * f.height;
  return [
    { x: (f.x - px) * sx, y: (f.y - py) * sy, width: (f.width + 2 * px) * sx, height: (f.height + 2 * py) * sy },
    { x: f.x * sx, y: f.y * sy, width: f.width * sx, height: f.height * sy },
  ];
};
const detect = (frame, f = SPEC.initialState.scanFrame) => detectCardRegion(frame.luma, ...regions(frame, f));

const EXPECT = { blank: 'none', cardA: 'card', cardB: 'card', jitter: 'card', moveLeft: 'card', moveRight: 'card', outside: 'outside', twoCards: 'multiple', wrongAspect: 'shape', small: 'small', landscapePreview: 'card', tallPreview: 'card' };
for (const [name, asset] of Object.entries(SPEC.assets)) {
  test(`fixture ${name} (decoded PNG ${asset.size.join('×')}) → ${EXPECT[name]}`, () => {
    const f = SPEC.frameOverrides[name]?.scanFrame ?? SPEC.initialState.scanFrame;
    assert.equal(detect(frameFromPng(new URL(asset.path, DIR)), f).status, EXPECT[name]);
  });
}
test('hand jitter keeps the card box within the stability tolerance; a real move does not', () => {
  const a = detect(frameFromPng(new URL('images/cardA.png', DIR))).box;
  const j = detect(frameFromPng(new URL('images/jitter.png', DIR))).box;
  const m = detect(frameFromPng(new URL('images/moveRight.png', DIR))).box;
  const centre = (b) => [b.x + b.width / 2, b.y + b.height / 2];
  const d = (p, q) => Math.max(Math.abs(centre(p)[0] - centre(q)[0]), Math.abs(centre(p)[1] - centre(q)[1]));
  assert.ok(d(a, j) <= 0.03, `jitter ${d(a, j)}`);
  assert.ok(d(a, m) > 0.03, `move ${d(a, m)}`);
});

const W = 320, H = 480, F = SPEC.initialState.scanFrame;
const noisy = (cards, seed = 7) => {
  const rgba = sceneRgba(W, H, cards);
  let s = seed;
  for (let i = 0; i < rgba.length; i += 4) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const n = (s % 21) - 10;                                   // ±10 grain on the table
    for (let c = 0; c < 3; c += 1) rgba[i + c] = Math.max(0, Math.min(255, rgba[i + c] + n));
  }
  return frameFromRgba(rgba, W, H);
};
test('textured table (±10 grain), no card → none', () => assert.equal(detect(noisy([])).status, 'none'));
test('textured table with a card → card', () => assert.equal(detect(noisy([{ x: 70, y: 95, w: 180, h: 250 }])).status, 'card'));
test('bright uniform scene (white sheet) → none', () => {
  const rgba = Buffer.alloc(W * H * 4, 235);
  assert.equal(detect(frameFromRgba(rgba, W, H)).status, 'none');
});
test('a card larger than the scan crop (held too close) → outside, not a card', () => {
  assert.equal(detect(frameFromRgba(sceneRgba(W, H, [{ x: 5, y: 20, w: 310, h: 440 }]), W, H)).status, 'outside');
});
test('a small object next to the card (a coin) does not make it ambiguous', () => {
  const r = detect(frameFromRgba(sceneRgba(W, H, [{ x: 70, y: 95, w: 180, h: 250 }, { x: 270, y: 440, w: 20, h: 20 }]), W, H));
  assert.equal(r.status, 'card');
});
test('a card whose face is the same tone as the table is still found by its closed border (CR e8f14dc P2 #1)', () => {
  const rgba = sceneRgba(W, H, [{ x: 70, y: 95, w: 180, h: 250, color: [45, 48, 52] }]);
  assert.equal(detect(frameFromRgba(rgba, W, H)).status, 'card');
});
const outlineRgba = (sides) => {
  const rgba = sceneRgba(W, H, []);
  const x0 = 70, y0 = 95, x1 = 250, y1 = 345;
  const put = (x, y) => { const i = (y * W + x) * 4; rgba[i] = 240; rgba[i + 1] = 240; rgba[i + 2] = 245; };
  for (let t = 0; t < 4; t += 1) {
    for (let x = x0; x <= x1; x += 1) { if (sides.includes('top')) put(x, y0 + t); if (sides.includes('bottom')) put(x, y1 - t); }
    for (let y = y0; y <= y1; y += 1) { if (sides.includes('left')) put(x0 + t, y); if (sides.includes('right')) put(x1 - t, y); }
  }
  return frameFromRgba(rgba, W, H);
};
test('held-out shape: a dark card with only a closed white border (card-shaped, in frame) → card', () => {
  assert.equal(detect(outlineRgba(['top', 'bottom', 'left', 'right'])).status, 'card');
});
test('an OPEN outline (three sides, nothing enclosed) is not a card', () => {
  assert.notEqual(detect(outlineRgba(['top', 'left', 'right'])).status, 'card');
});

// 2026-12-05 (v52 user report: the automatic scan still needs the shutter). PHONE geometry:
// the preview fills a 390×844 portrait view and the scan frame is the guide the app draws
// (defaultScanFrameRect), so the crop spans ~97 % of the 30-cell-wide luma grid. Synthetic
// scenes (flat colours, labelled): what a held card / a card a little larger than the guide
// looks like to the detector. Not a device test.
{
  const { defaultScanFrameRect } = await import('../src/utils/scanFrame.ts');
  const { createAutoCaptureMachine, CARD_REGION_AUTO_CAPTURE, CARD_REGION_TOKEN } = await import('../src/services/autoCapture.ts');
  const PW = 390, PH = 844, PF = defaultScanFrameRect({ width: PW, height: PH }, {});
  const SKIN = [214, 170, 140];
  const phone = (cards, hands = [], bg) => {
    const rgba = sceneRgba(PW, PH, cards, bg);
    for (const h of hands) {
      for (let y = Math.max(0, Math.round(h.y)); y < Math.min(PH, Math.round(h.y + h.h)); y += 1) {
        for (let x = Math.max(0, Math.round(h.x)); x < Math.min(PW, Math.round(h.x + h.w)); x += 1) {
          const i = (y * PW + x) * 4; rgba[i] = SKIN[0]; rgba[i + 1] = SKIN[1]; rgba[i + 2] = SKIN[2];
        }
      }
    }
    return detect(frameFromRgba(rgba, PW, PH), PF);
  };
  const cardAt = (scale, dx = 0, dy = 0) => {
    const w = PF.width * scale, h = PF.height * scale;
    // A PRINTED face (light face, darker art band): a held card must show print — every one
    // of the 1398 official card images has a face luminance spread ≥ 15 (threshold 10).
    return { x: PF.x + PF.width / 2 - w / 2 + dx * PF.width, y: PF.y + PF.height / 2 - h / 2 + dy * PF.height, w, h, color: [230, 225, 215] };
  };
  test('phone: a card held by its sides (fingers reaching the view edge) → card', () => {
    const c = cardAt(0.9);
    const r = phone([c], [{ x: 0, y: c.y + c.h * 0.35, w: c.x + c.w * 0.08, h: c.h * 0.2 }, { x: c.x + c.w * 0.92, y: c.y + c.h * 0.4, w: PW, h: c.h * 0.2 }]);
    assert.equal(r.status, 'card');
  });
  test('phone: a card held from below (thumb + hand to the bottom edge) → card', () => {
    const c = cardAt(0.9);
    assert.equal(phone([c], [{ x: c.x + c.w * 0.3, y: c.y + c.h * 0.85, w: c.w * 0.45, h: PH }]).status, 'card');
  });
  test('phone: a card 6 % larger than the guide → card; one clearly past the view edge → outside', () => {
    assert.equal(phone([cardAt(1.06)]).status, 'card');
    assert.equal(phone([cardAt(0.9, -0.2)]).status, 'outside');
  });
  test('phone: a hand alone (no card) is never a card', () => {
    assert.notEqual(phone([], [{ x: 120, y: 300, w: 150, h: PH }]).status, 'card');
  });
  test('phone: two held cards are still ambiguous', () => {
    assert.equal(phone([cardAt(0.45, -0.25), cardAt(0.45, 0.25)].map((c) => ({ ...c, h: c.w * 1.4 }))).status !== 'card', true);
  });
  test('phone (review): a card plus a second card half in view below is ambiguous, not a card', () => {
    const c = cardAt(0.7, 0, -0.12);
    const second = { x: c.x, y: PH - c.h * 0.5, w: c.w, h: c.h };
    assert.notEqual(phone([c, second]).status, 'card');
  });
  test('phone (review): a palm with a forearm to the bottom edge and no card is not a card', () => {
    const palm = { x: PF.x + PF.width * 0.1, y: PF.y + PF.height * 0.1, w: PF.width * 0.8, h: PF.height * 0.75 };
    const arm = { x: palm.x + palm.w * 0.25, y: palm.y + palm.h, w: palm.w * 0.5, h: PH };
    assert.notEqual(phone([], [palm, arm]).status, 'card');
  });
  // Review 2026-12-05 (P2): the detector verdict alone is not enough — every accepted case
  // must actually TRIGGER through the production auto-capture machine, and every rejected
  // case must never trigger, over several identical frames.
  const triggersOn = (frames) => {
    const m = createAutoCaptureMachine(CARD_REGION_AUTO_CAPTURE);
    for (let i = 0; i < frames.length; i += 1) {
      const r = frames[i];
      if (r.status === 'card') {
        for (const v of [r.box.x, r.box.y, r.box.x + r.box.width, r.box.y + r.box.height]) assert.ok(v >= -0.035 && v <= 1.035, `box within the accepted margin (${v})`);
      }
      if (m.onProbe(r.status === 'card' ? [{ token: CARD_REGION_TOKEN, box: r.box }] : []) === 'trigger') return i + 1;
    }
    return 0;
  };
  const still = (r) => [r, r, r, r];
  test('phone chain: detector → auto machine TRIGGERS on the 2nd frame for 0.85 / 1.0 / 1.06 × the guide, held by the sides and from below', () => {
    for (const scale of [0.85, 1.0, 1.06]) assert.equal(triggersOn(still(phone([cardAt(scale)]))), 2, `scale ${scale}`);
    const c = cardAt(0.9);
    assert.equal(triggersOn(still(phone([c], [{ x: 0, y: c.y + c.h * 0.35, w: c.x + c.w * 0.08, h: c.h * 0.2 }, { x: c.x + c.w * 0.92, y: c.y + c.h * 0.4, w: PW, h: c.h * 0.2 }]))), 2, 'held by the sides');
    assert.equal(triggersOn(still(phone([c], [{ x: c.x + c.w * 0.3, y: c.y + c.h * 0.85, w: c.w * 0.45, h: PH }]))), 2, 'held from below');
  });
  test('phone chain: cut off by the view, a second card in view, a palm alone, and a sliding card NEVER trigger', () => {
    assert.equal(triggersOn(still(phone([cardAt(0.9, -0.2)]))), 0, 'cut off');
    const c = cardAt(0.7, 0, -0.12);
    assert.equal(triggersOn(still(phone([c, { x: c.x, y: PH - c.h * 0.5, w: c.w, h: c.h }]))), 0, 'second card');
    const palm = { x: PF.x + PF.width * 0.1, y: PF.y + PF.height * 0.1, w: PF.width * 0.8, h: PF.height * 0.75 };
    assert.equal(triggersOn(still(phone([], [palm, { x: palm.x + palm.w * 0.25, y: palm.y + palm.h, w: palm.w * 0.5, h: PH }]))), 0, 'palm');
    assert.equal(triggersOn([0, 1, 2, 3].map((i) => phone([cardAt(0.8, -0.1 + i * 0.1 * (i % 2 ? 1 : -1))]))), 0, 'sliding');
    assert.equal(triggersOn(still(phone([]))), 0, 'empty table');
  });
  test('phone: handheld jitter of ±1.5 % of the frame still counts as held still (trigger on the 2nd frame)', () => {
    const m = createAutoCaptureMachine(CARD_REGION_AUTO_CAPTURE);
    let at = -1;
    for (let i = 0; i < 6 && at < 0; i += 1) {
      const r = phone([cardAt(0.9, (i % 2 ? 1 : -1) * 0.015, (i % 3 ? -0.0075 : 0.015))]);
      if (m.onProbe(r.status === 'card' ? [{ token: CARD_REGION_TOKEN, box: r.box }] : []) === 'trigger') at = i;
    }
    assert.equal(at, 1);
  });
  test('phone: a card still sliding across the frame (≥10 % per frame) never triggers', () => {
    const m = createAutoCaptureMachine(CARD_REGION_AUTO_CAPTURE);
    for (let i = 0; i < 4; i += 1) {
      const r = phone([cardAt(0.8, -0.08 + i * 0.1 * (i % 2 ? 1 : -1))]);
      assert.equal(m.onProbe(r.status === 'card' ? [{ token: CARD_REGION_TOKEN, box: r.box }] : []), 'none');
    }
  });
}
void F;

if ((process.exitCode ?? 0) === 0) console.log(`\n✅ scan-card-detector: ${passed} checks passed`);
else console.error('\n❌ scan-card-detector failed');
