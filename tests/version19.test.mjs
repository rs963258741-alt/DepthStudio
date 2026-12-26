// iOS 1.9.0 parity (DepthStudio-Claude-V2): depth chart width / height, 出水後隱藏所有數據, Reels 安全區.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const H = require('../hud-engine.js');
const P = require('../pool-timeline.js');
const D = require('../depth-core.js');
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const B = D.DepthProfileBox, R = H.HUDResize, S = D.DiveSurfacing, A = H.ReelsSafeArea;
const wide = { w: 10000, h: 10000 }, tiny = { w: 1, h: 1 };
const drag = (handle, start, point, t, frame, font = 1) => D.DepthProfileResize.apply(R, R.handle(handle), start, point, t, frame, font);

test('01 the brief example: 300×180 → 450×180 → 450×100 → 540×120', () => {
  let r = R.resize(R.handle('right'), { w: 300, h: 180 }, 0, { x: 150, y: 40 }, tiny, wide);
  assert.deepEqual(r.size, { w: 450, h: 180 }); close(r.shift.x, 75); close(r.shift.y, 0);
  r = R.resize(R.handle('bottom'), r.size, 0, { x: 33, y: -80 }, tiny, wide);
  assert.deepEqual(r.size, { w: 450, h: 100 }); close(r.shift.y, -40);
  r = R.resize(R.handle('bottomRight'), r.size, 0, { x: 90, y: 20 }, tiny, wide);
  close(r.size.w, 540); close(r.size.h, 120); close(r.factor, 1.2);
});

test('01 every handle keeps its opposite side or corner, also when rotated', () => {
  for (const degrees of [0, 30, 90, 180, 275]) {
    for (const h of H.RESIZE_HANDLES) {
      const size = { w: 300, h: 180 }, center = { x: 500, y: 400 };
      const move = R.screen({ x: h.dx * 40, y: h.dy * 24 }, degrees);
      const r = R.resize(h, size, degrees, move, tiny, wide);
      const next = { x: center.x + r.shift.x, y: center.y + r.shift.y };
      const opposite = { dx: -h.dx, dy: -h.dy };
      const before = R.point(opposite, center, size, degrees), after = R.point(opposite, next, r.size, degrees);
      close(after.x, before.x, 1e-6); close(after.y, before.y, 1e-6);
      if (h.dx && !h.dy) { close(r.size.w, 340); close(r.size.h, 180); }
      if (!h.dx && h.dy) { close(r.size.w, 300); close(r.size.h, 204); }
      if (h.dx && h.dy) close(r.size.w / r.size.h, 300 / 180, 1e-9);
    }
  }
});

test('01 limits: a side never passes the opposite one; corners stop at 30–300 %', () => {
  const frame = { w: 1080, h: 1920 }, start = { scale: 1, rotation: 0 }, point = { x: 50, y: 50 };
  close(drag('right', start, point, { x: -5000, y: 0 }, frame).transform.width, 0.455);
  close(drag('right', start, point, { x: 9000, y: 0 }, frame).transform.width, 2.73);
  close(drag('top', start, point, { x: 0, y: 5000 }, frame).transform.height, 0.09);
  close(drag('top', start, point, { x: 0, y: -9000 }, frame).transform.height, 0.54);
  close(drag('bottomRight', start, point, { x: 99999, y: 99999 }, frame).transform.scale, 3);
  close(drag('bottomRight', start, point, { x: -99999, y: -99999 }, frame).transform.scale, 0.3);
  // An edge leaves the scale and the other side alone; a corner leaves the stored box alone.
  const edge = drag('left', start, point, { x: -100, y: 30 }, frame).transform;
  assert.equal(edge.height, undefined); assert.equal(edge.scale, 1);
  const corner = drag('topLeft', { ...start, width: 0.5, height: 0.3 }, point, { x: -50, y: -50 }, frame).transform;
  assert.equal(corner.width, 0.5); assert.equal(corner.height, 0.3);
});

test('01 a resized chart has the same proportions in the preview and in 1080p / 4K exports', () => {
  const small = { w: 360, h: 640 };
  const a = drag('right', { scale: 1.4, rotation: 0 }, { x: 40, y: 60 }, { x: 36, y: 0 }, small, 0.9);
  const b = drag('right', { scale: 1.4, rotation: 0 }, { x: 40, y: 60 }, { x: 216, y: 0 }, { w: 2160, h: 3840 }, 0.9);
  close(a.transform.width, b.transform.width, 1e-12); close(a.point.x, b.point.x, 1e-9);
  const s = B.size(a.transform, small.w, small.h), l = B.size(a.transform, 2160, 3840);
  close(l.w / s.w, 6, 1e-9); close(l.h / s.h, 6, 1e-9);
});

test('01 old settings open at the old size; only the chart keeps a width / height; presets carry it', () => {
  const m = H.makeSettingsModel(D.HUD_SCHEMA);
  const old = m.merge({ transforms: { profileBlock: { scale: 1.5, rotation: 20 }, tempValue: { scale: 1, rotation: 0, width: 2, height: 2 } } });
  assert.deepEqual(old.transforms.profileBlock, { scale: 1.5, rotation: 20 });
  assert.deepEqual(old.transforms.tempValue, { scale: 1, rotation: 0 });
  const box = B.size(old.transforms.profileBlock, 1080, 1920);
  close(box.w, 1080 * 0.91); close(box.h, 1920 * 0.18);
  assert.equal(old.hidesAfterSurfacing, false); assert.equal(old.showsReelsSafeArea, false);
  const wideOne = m.merge({ transforms: { profileBlock: { scale: 1, rotation: 0, width: 99, height: 0.0001 } } });
  close(wideOne.transforms.profileBlock.width, 2.73); close(wideOne.transforms.profileBlock.height, 0.09);
  assert.equal(m.merge({ transforms: { profileBlock: { scale: 1, rotation: 0, width: null, height: 'x' } } }).transforms.profileBlock.width, undefined);
  const mine = m.merge({ transforms: { profileBlock: { scale: 0.8, rotation: 0, width: 0.6, height: 0.3 } } });
  m.savePreset(mine, 1);
  assert.deepEqual(m.applyPreset(m.builtIn(), 1).transforms.profileBlock, { scale: 0.8, rotation: 0, width: 0.6, height: 0.3 });
  assert.deepEqual(m.restoreDefaultPositions(m.builtIn()).transforms.profileBlock, { scale: 0.8, rotation: 0, width: 0.6, height: 0.3 });
  m.clearPreset(1);
  assert.deepEqual(m.restoreDefaultPositions(mine).transforms.profileBlock, { scale: 1, rotation: 0 });
  // Saved and loaded again.
  m.save(mine); assert.deepEqual(m.load().transforms.profileBlock, mine.transforms.profileBlock);
});

test('01 stretched geometry: same data range and label places, margins of the default box', () => {
  const samples = D.prepareSamples(D.demoRecord().samples);
  const plain = new D.DepthProfileGeometry(samples, 11.9, 910, 345.6, 1000);
  close(plain.plot.x, 910 * 0.135); close(plain.plot.width, 910 * 0.84, 1e-9); close(plain.plot.height, 345.6 * 0.70, 1e-9);
  close(plain.depthLabelX, 910 * 0.06); close(plain.timeLabelY, 345.6 * 0.91, 1e-9);
  const big = new D.DepthProfileGeometry(samples, 11.9, 1820, 700, 1000, { w: 910, h: 345.6 });
  close(big.plot.x, plain.plot.x); close(big.depthLabelX, plain.depthLabelX); close(big.h - big.timeLabelY, plain.h - plain.timeLabelY, 1e-9);
  assert.equal(big.depthLimit, plain.depthLimit); assert.equal(big.depthLabelFont, plain.depthLabelFont);
  const u = (g, t) => (g.x(t) - g.plot.minX) / g.plot.width, v = (g, d) => (g.y(d) - g.plot.minY) / g.plot.height;
  for (const s of samples) { close(u(big, s.t), u(plain, s.t), 1e-9); close(v(big, s.d), v(plain, s.d), 1e-9); }
});

const log = (pairs) => pairs.map(([t, d]) => ({ t, d }));
test('02 surfacing: after the deepest point, held for 1 s or to the end of the log', () => {
  assert.equal(S.logTime(log([[0, 0], [5, 10], [10, 20], [20, 0.4], [21, 0], [30, 0]])), 20);
  assert.equal(S.logTime(log([[0, 0], [5, 10], [10, 20], [20, 0.4]])), 20); // the log ends at the surface (split dives)
  assert.equal(S.logTime(log([[0, 0], [5, 10], [10, 20], [20, 0.4], [20.5, 3], [30, 0.2], [32, 0]])), 30); // noise
  assert.equal(S.logTime(log([[0, 0], [5, 10], [10, 20], [20, 0.4], [20.9999995, 0.4], [21.5, 3], [30, 2]])), 20); // 1 s, frame slack
  assert.equal(S.logTime(log([[0, 0], [5, 10], [10, 20], [30, 5]])), null); // ends under water
  assert.equal(S.logTime(log([[0, 0], [5, 0.9], [10, 0]])), null); // no descent
  assert.equal(S.logTime(log([[0, 0]])), null); assert.equal(S.logTime([]), null);
  assert.equal(S.logTime(log([[0, 0], [3, 0], [5, 10], [6, 30], [60, 12]])), null); // a gap is not 0 m; the start does not count
  assert.equal(S.logTime(D.demoRecord().samples), 36);
});

test('02 frames: hidden from 72.000 s on at 30 fps, through the sync offset', () => {
  const from = S.videoTime(log([[0, 0], [30, 25], [68.5, 0.3], [75, 0]]), 3.5);
  close(from, 72);
  assert.equal(S.hides(2159 / 30, from), false);
  assert.equal(S.hides(2160 / 30, from), true);
  assert.equal(S.hides(2161 / 30, from), true);
  assert.equal(S.hides(100, null), false); assert.equal(S.hides(NaN, from), false);
  assert.equal(S.clock(72), '01:12.000'); assert.equal(S.clock(36.0004), '00:36.000'); assert.equal(S.clock(-1.5), '−00:01.500');
});

test('03 Reels safe area: the L of an ordinary Reel (buttons only on the lower right); 9:16 only', () => {
  const r = A.rect(1080, 1920), n = A.notch(1080, 1920);
  close(r.x, 70, 1e-9); close(r.x + r.w, 1025, 1e-9); close(r.y, 250, 1e-9); close(r.y + r.h, 1500, 1e-9);
  close(n.x, 880, 1e-9); close(n.y, 860, 1e-9);
  assert.deepEqual(A.outline(1080, 1920).map((p) => [Math.round(p.x), Math.round(p.y)]), [[70, 250], [1025, 250], [1025, 860], [880, 860], [880, 1500], [70, 1500]]);
  assert.deepEqual(A.outline(2160, 3840).map((p) => Math.round(p.x)), [140, 2050, 2050, 1760, 1760, 140]); // same place at 4K
  assert.equal(A.applies(1080 / 1920), true); assert.equal(A.applies(2160 / 3840), true); assert.equal(A.applies(606 / 1080), true);
  for (const x of [1, 4 / 5, 16 / 9, 3 / 4, NaN]) assert.equal(A.applies(x), false);
  const inside = (x, y, w, h, deg = 0) => A.contains({ x, y }, { w, h }, deg, 1080, 1920);
  assert.equal(inside(547.5, 555, 955, 610), true);   // the whole upper part
  assert.equal(inside(475, 875, 810, 1250), true);    // the whole left part
  assert.equal(inside(547.5, 875, 955, 1250), false); // the outer rectangle reaches under the buttons
  assert.equal(inside(960, 700, 100, 50), true);      // right side above the buttons
  assert.equal(inside(960, 900, 100, 50), false);     // on the buttons
  assert.equal(inside(960, 840, 100, 50), false);     // half on them
  assert.equal(inside(500, 1460, 100, 60), true); assert.equal(inside(500, 1480, 100, 60), false);
  assert.equal(inside(500, 330, 300, 100), true); assert.equal(inside(500, 330, 300, 100, 90), false); // 300 tall when turned
  assert.equal(inside(840, 900, 300, 60, 45), false); // no corner on the buttons' corner, but an edge crosses it
  const out = A.outside([{ id: 'a', cx: 500, cy: 700, angle: 0, k: 2, halfW: 50, halfH: 20 }, { id: 'b', cx: 900, cy: 1240, angle: 0, k: 2, halfW: 50, halfH: 20 }], 1080, 1920);
  assert.deepEqual(out.map((b) => b.id), ['b']);
});

test('03 the check agrees with sampling every rotated box point by point', () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const free = (x, y) => x >= 70 && x <= 1025 && y >= 250 && y <= 1500 && !(x > 880 && y > 860);
  let yes = 0, no = 0;
  for (let i = 0; i < 4000; i++) {
    const c = { x: 60 + rnd() * 980, y: 240 + rnd() * 1280 }, size = { w: 20 + rnd() * 500, h: 20 + rnd() * 300 }, deg = rnd() * 360, a = deg * Math.PI / 180;
    let ok = true, margin = Infinity;
    for (let u = -20; u <= 20; u++) for (let v = -20; v <= 20; v++) {
      const dx = size.w / 40 * u, dy = size.h / 40 * v, x = c.x + dx * Math.cos(a) - dy * Math.sin(a), y = c.y + dx * Math.sin(a) + dy * Math.cos(a);
      if (!free(x, y)) ok = false;
      margin = Math.min(margin, Math.hypot(x - 880, y - 860));
    }
    const got = A.contains(c, size, deg, 1080, 1920, 0);
    if (got !== ok && margin < 15) continue; // the inner corner slips between two sample points
    assert.equal(got, ok, JSON.stringify({ c, size, deg }));
    if (ok) yes++; else no++;
  }
  assert.ok(yes > 300 && no > 300, `${yes} inside, ${no} outside`);
});

test('03 the switch is saved in both modes, default off', () => {
  for (const schema of [D.HUD_SCHEMA, P.HUD_SCHEMA]) {
    const m = H.makeSettingsModel(schema);
    assert.equal(m.builtIn().showsReelsSafeArea, false);
    assert.equal(m.merge({ showsReelsSafeArea: 'yes' }).showsReelsSafeArea, false);
    m.save(m.merge({ showsReelsSafeArea: true })); assert.equal(m.load().showsReelsSafeArea, true);
  }
  const m = H.makeSettingsModel(D.HUD_SCHEMA);
  assert.equal(m.merge({ hidesAfterSurfacing: true }).hidesAfterSurfacing, true);
});
