#!/usr/bin/env node
/**
 * v42 CR fea33de geometry gate: preview / analysis / still must share ONE field of view.
 * The native view binds Preview + ImageAnalysis + ImageCapture as a CameraX UseCaseGroup
 * with the PreviewView's ViewPort, so each analysed frame carries the visible crop rect
 * (sensor-buffer coordinates) and the still is cropped to it. These checks exercise the
 * real JS mapping (visibleUprightRect, frameCropInFrame) against an INDEPENDENT reference:
 * corner points rotated one by one, for every rotation, off-centre crops and an
 * aspect-ratio fallback buffer. Pure math — no camera.
 */
import assert from 'node:assert/strict';

const { visibleUprightRect, frameCropInFrame } = await import('../src/utils/frameGeometry.ts');
const { planNativeCrop, CROP_PAD, computeScanFrameSize, scanOverlayLayout, FRAME_RESERVED, CARD_ASPECT, isCompactScanLayout } = await import('../src/utils/scanFrame.ts');

let passed = 0;
const test = (label, fn) => { try { fn(); passed += 1; console.log(`  ✓ ${label}`); } catch (e) { process.exitCode = 1; console.error(`  ✗ ${label} — ${e.message}`); } };

// Reference: turn a buffer point upright by `rot` degrees clockwise (buffer W×H).
const rotatePoint = (x, y, W, H, rot) => {
  switch (rot) {
    case 90: return [H - y, x];
    case 180: return [W - x, H - y];
    case 270: return [y, W - x];
    default: return [x, y];
  }
};
const reference = (c, W, H, rot) => {
  const pts = [[c.x, c.y], [c.x + c.width, c.y], [c.x, c.y + c.height], [c.x + c.width, c.y + c.height]].map(([x, y]) => rotatePoint(x, y, W, H, rot));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
};

const crops = [
  { name: '4:3 buffer, centred crop', W: 1280, H: 960, c: { x: 166, y: 0, width: 948, height: 960 } },
  { name: '4:3 buffer, off-centre crop', W: 1280, H: 960, c: { x: 100, y: 50, width: 1100, height: 544 } },
  { name: '16:9 fallback buffer, off-centre crop', W: 1920, H: 1080, c: { x: 300, y: 120, width: 1500, height: 742 } },
];
for (const { name, W, H, c } of crops) {
  for (const rot of [0, 90, 180, 270]) {
    test(`${name}, rotation ${rot}: visible rect = reference corner rotation`, () => {
      const upright = rot % 180 === 0 ? { width: W, height: H } : { width: H, height: W };
      const got = visibleUprightRect({ ...upright, rotation: rot, bufferWidth: W, bufferHeight: H, cropRect: c, seq: 1, blocks: [] });
      assert.deepEqual(got, reference(c, W, H, rot));
      assert.ok(got.x >= 0 && got.y >= 0 && got.x + got.width <= upright.width && got.y + got.height <= upright.height, 'inside the upright frame');
    });
  }
}

test('no crop rect (older native) → the whole upright frame (previous behaviour)', () => {
  assert.deepEqual(visibleUprightRect({ width: 960, height: 1280, seq: 1, blocks: [] }), { x: 0, y: 0, width: 960, height: 1280 });
});

// The on-screen geometry: preview box and scan frame in window coordinates.
const PREVIEW = { x: 0, y: 56, width: 390, height: 788 };
const FRAME = { x: 28, y: 150, width: 335, height: 468 };
for (const { name, W, H, c } of crops.slice(1)) {
  for (const rot of [90, 270]) {
    test(`${name}, rotation ${rot}: the scan frame's centre and size land where the preview shows them (independent proportion)`, () => {
      const ev = { width: H, height: W, rotation: rot, bufferWidth: W, bufferHeight: H, cropRect: c, seq: 1, blocks: [] };
      const vis = reference(c, W, H, rot);
      const plan = frameCropInFrame(PREVIEW, FRAME, ev);
      assert.ok(plan.ok);
      // Independent: the preview shows exactly `vis`, uniformly scaled (same aspect → cover = exact).
      const sx = vis.width / PREVIEW.width, sy = vis.height / PREVIEW.height;
      assert.ok(Math.abs(sx - sy) / sx < 0.01, `view-port aspect equals the preview's (${sx.toFixed(4)} vs ${sy.toFixed(4)})`);
      const cx = vis.x + (FRAME.x + FRAME.width / 2 - PREVIEW.x) * sx;
      const cy = vis.y + (FRAME.y + FRAME.height / 2 - PREVIEW.y) * sy;
      assert.ok(Math.abs(plan.crop.x + plan.crop.width / 2 - cx) <= 2, `centre x ${plan.crop.x + plan.crop.width / 2} vs ${cx}`);
      assert.ok(Math.abs(plan.crop.y + plan.crop.height / 2 - cy) <= 2, `centre y ${plan.crop.y + plan.crop.height / 2} vs ${cy}`);
      assert.ok(Math.abs(plan.crop.width - FRAME.width * sx * (1 + 2 * CROP_PAD.padXRatio)) <= 3, 'width = frame + pad');
      // ...and it differs from treating the whole frame as the preview (the fea33de assumption).
      const naive = planNativeCrop(PREVIEW, FRAME, { width: ev.width, height: ev.height }).crop;
      assert.ok(Math.abs(naive.x - plan.crop.x) > 20 || Math.abs(naive.y - plan.crop.y) > 20, 'an off-centre view port is NOT the full-frame cover-fit');
    });
  }
}

// The real overlay measures its bottom panel (including all localized wrap,
// gallery, shutter and list controls); this budget must win over minimum frame
// width. Safe-area bottom is passed separately, exactly once.
for (const [width, height, top, bottom] of [[390, 844, 47, 34], [390, 660, 47, 34], [320, 568, 20, 0], [320, 500, 20, 0]]) {
  for (const consent of [false, true]) {
    test(`scan layout ${width}×${height} safe ${top}/${bottom} consent=${consent}: measured controls fit first`, () => {
      const viewport = { width, height };
      const insets = { top, bottom };
      const layout = scanOverlayLayout(viewport, insets, consent);
      assert.equal(layout.bottomGap, 12);
      if (height < 700) assert.equal(layout.tight, true);
      const controls = layout.estimatedControlsHeight;
      const frame = computeScanFrameSize(viewport, insets, controls);
      assert.ok(frame.height <= height - top - bottom - FRAME_RESERVED.top - controls + 1);
      assert.ok(frame.height > 0 && Math.abs(frame.height / frame.width - CARD_ASPECT) < 0.06);
      const larger = computeScanFrameSize(viewport, insets, controls + 24);
      assert.ok(larger.height <= frame.height, 'wrapped text / extra controls may shrink frame, never clip the shutter');
    });
  }
}
test('normal 390×844 visible frame still fills the card-sized target with a measured 230px bottom panel', () => {
  const frame = computeScanFrameSize({ width: 390, height: 844 }, { top: 47, bottom: 34 }, 230);
  assert.ok(frame.width >= 320 && frame.height >= 445, JSON.stringify(frame));
});

test('short landscape camera pane after sidebar uses a usable side-by-side frame', () => {
  const viewport = { width: 560, height: 390 };
  assert.equal(isCompactScanLayout(viewport), true);
  const frame = computeScanFrameSize(viewport);
  assert.ok(frame.width >= 200 && frame.height >= 280, JSON.stringify(frame));
  assert.equal(isCompactScanLayout({ width: 390, height: 540 }), false);
});

if ((process.exitCode ?? 0) === 0) console.log(`\n✅ scan-frame-geometry: ${passed} checks passed`);
else console.error('\n❌ scan-frame-geometry failed');
