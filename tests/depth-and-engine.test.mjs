// Unit tests for hud-engine.js (sizing, snapping, styles, naming, presets) and depth-core.js
// (interpolation, Smart Sync, gauge, chart). Values follow the iOS app 1.5.1.
// Run with: node --test tests/depth-and-engine.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
};
const H = require('../hud-engine.js');
const D = require('../depth-core.js');
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('export size follows the source quality and the chosen shape', () => {
  const r = (aspect, w, h) => H.ExportSizing.renderSize(H.aspectRatio(aspect, w / h), w, h);
  assert.deepEqual(r('original', 3840, 2160), { width: 3840, height: 2160 });
  assert.deepEqual(r('vertical916', 3840, 2160), { width: 2160, height: 3840 });
  assert.deepEqual(r('square', 3840, 2160), { width: 2880, height: 2880 });
  assert.deepEqual(r('vertical916', 1920, 1080), { width: 1080, height: 1920 });
  assert.deepEqual(r('landscape169', 1080, 1920), { width: 1920, height: 1080 });
  assert.deepEqual(r('original', 7680, 4320), { width: 3840, height: 2160 }); // capped at 4K UHD pixels
  assert.equal(H.ExportSizing.qualityLabel(2160, 3840), '4K');
  assert.equal(H.ExportSizing.qualityLabel(1080, 1920), '1080P');
  assert.equal(H.ExportSizing.qualityLabel(720, 1280), '720P');
  assert.equal(H.aspectRatio('portrait45'), 0.8);
  assert.equal(H.aspectRatio('original', null), 9 / 16);
});

test('snapping (1.7): fixed 6 px pull in every output shape', () => {
  // 9:16 stage 405×720 px: 6 px = 1.48 % across, 0.83 % down.
  assert.deepEqual(H.snapFixed(51.2, 30, 0, [], 405, 720), { x: 50, y: 30 });
  assert.deepEqual(H.snapFixed(51.6, 30, 0, [], 405, 720), { x: 51.6, y: 30 });
  assert.deepEqual(H.snapFixed(30, 50.7, 0, [], 405, 720), { x: 30, y: 50 });
  assert.deepEqual(H.snapFixed(30, 51, 0, [], 405, 720), { x: 30, y: 51 });
  // 16:9 stage 720×405: the same 6 px.
  assert.deepEqual(H.snapFixed(50.7, 51.2, 0, [], 720, 405), { x: 50, y: 50 });
  assert.deepEqual(H.snapFixed(61, 21.5, 0, [{ x: 62, y: 21 }], 405, 720), { x: 62, y: 21 });
  assert.deepEqual(H.snapFixed(-3, 140, 0, [], 405, 720), { x: 1, y: 99 });
});

test('hit test: own frame first, then the nearest extra touch area', () => {
  const boxes = [
    { id: 'chart', cx: 100, cy: 100, angle: 0, k: 1, halfW: 80, halfH: 30, hitPad: 0 },
    { id: 'a', cx: 100, cy: 60, angle: 0, k: 1, halfW: 20, halfH: 5, hitPad: 18 },
    { id: 'b', cx: 100, cy: 40, angle: 0, k: 1, halfW: 20, halfH: 5, hitPad: 18 },
  ];
  assert.equal(H.hitTest(boxes, 100, 60), 'a');
  assert.equal(H.hitTest(boxes, 100, 48), 'b');      // 3 px from b, 7 px from a
  assert.equal(H.hitTest(boxes, 100, 52), 'a');
  assert.equal(H.hitTest(boxes, 100, 100), 'chart');
  assert.equal(H.hitTest(boxes, 300, 300), null);
  assert.equal(H.hitTest([{ id: 'r', cx: 0, cy: 0, angle: Math.PI / 2, k: 2, halfW: 20, halfH: 5, hitPad: 0 }], 0, 35), 'r');
});

test('output frame rate (ExportFrameRate, 1.6): keep the source rate up to 120, 60 for 4K', () => {
  const F = H.ExportFrameRate;
  assert.equal(F.label(F.snap(59.93)), '59.94 FPS');
  assert.equal(F.label(F.snap(60.02)), '60 FPS');
  assert.equal(F.label(F.snap(29.97)), '29.97 FPS');
  assert.equal(F.snap(43.1), 43.1);
  assert.deepEqual(F.plan(60, 1920, 1080), { source: 60, target: 60, reduced: false, reason: null, preferHEVC: false });
  assert.equal(F.plan(60, 3840, 2160).preferHEVC, true);
  assert.equal(F.plan(30, 3840, 2160).preferHEVC, false);
  assert.equal(F.plan(120, 1280, 720).target, 120);
  assert.equal(F.plan(120, 1920, 1080).preferHEVC, true);
  const p = F.plan(120, 3840, 2160);
  assert.equal(p.target, 60);
  assert.equal(p.reduced, true);
  assert.equal(p.reason, '3840×2160 的輸出最高 60 FPS');
  assert.equal(F.plan(240, 1280, 720).target, 120);
});

test('snapping: stage centre first, then other fields; 1–99 %', () => {
  assert.deepEqual(H.snap(49, 30, 0, [{ x: 48.5, y: 70 }]), { x: 50, y: 30 });
  assert.deepEqual(H.snap(30, 51, -10, []), { x: 30, y: 51 });       // shown at 41 %: not centred
  assert.deepEqual(H.snap(30, 59, -10, []), { x: 30, y: 60 });       // shown at 49 % → centre
  assert.deepEqual(H.snap(61, 21.5, 0, [{ x: 62, y: 21 }]), { x: 62, y: 21 });
  assert.deepEqual(H.snap(-5, 120, 0, []), { x: 1, y: 99 });
  assert.equal(H.normalizeRotation(-90), 270);
  assert.equal(H.normalizeRotation(355), 0);
  assert.equal(H.normalizeRotation(95, false), 95);
});

test('field style: colour, contrast, shadow (HUDItemStyle)', () => {
  const s = H.sanitizeStyle({ color: { red: 1, green: 0, blue: 0 }, shadow: 2, contrast: 9 });
  assert.equal(s.shadow, 1);
  assert.equal(s.contrast, 1.5);
  assert.deepEqual(H.styleText(H.sanitizeStyle({}), H.COLORS.cyan), H.COLORS.cyan);
  const red = H.styleText(H.sanitizeStyle({ color: { red: 1, green: 0, blue: 0 } }), H.withAlpha(H.COLORS.white, 0.5));
  assert.deepEqual([red.red, red.green, red.blue, red.alpha], [1, 0, 0, 0.5]);
  const contrasted = H.adjusted({ contrast: 1.5 }, { red: 0.75, green: 0.5, blue: 0.25, alpha: 1 });
  assert.deepEqual([contrasted.red, contrasted.green, contrasted.blue], [0.875, 0.5, 0.125]);
  close(H.glowOpacity({ contrast: 1.5 }, 0.95), 1);
  assert.deepEqual(H.dropShadow({ shadow: 1 }), { opacity: 0.85, radius: 6, offsetY: 4 });
  assert.equal(H.dropShadow({ shadow: 0 }), null);
  assert.ok(H.isDefaultStyle({ color: null, shadow: 0, contrast: 1 }));
});

test('text sizes follow the short side (HUDTextLook)', () => {
  close(H.fontSize(H.LOOKS.depthValue, 1080), 151.2);
  close(H.fontSize(H.LOOKS.depthValue, 100), 30 * 100 / 360 > 14 ? 30 * 100 / 360 : 14);
  close(H.fontSize(H.LOOKS.label, 2160), 2160 * 0.023);
  assert.equal(H.unitOf(2160, 3840), 2160);
  assert.equal(H.unitOf(3840, 2160), 2160);
});

test('export naming: new file every time, suffix not stacked', () => {
  store.clear();
  const N = H.ExportNaming;
  assert.equal(N.baseName('dive.MOV'), 'dive');
  assert.equal(N.baseName('dive_DepthStudio_03.mp4'), 'dive');
  assert.equal(N.baseName('a/b:c.mp4'), 'a_b_c');
  assert.equal(N.next('dive.MOV'), 'dive_DepthStudio.mp4');
  N.record('dive_DepthStudio.mp4', 'dive.MOV');
  assert.equal(N.next('dive.MOV'), 'dive_DepthStudio_02.mp4');
  N.record('dive_DepthStudio_02.mp4', 'dive.MOV');
  assert.equal(N.next('dive_DepthStudio_02.mp4'), 'dive_DepthStudio_03.mp4');
  assert.equal(N.next('other.mp4'), 'other_DepthStudio.mp4');
});

test('progress label with remaining time (ExportProgressClock)', () => {
  const now = 100000;
  assert.equal(H.progressLabel(0.01, now - 5000, now), '輸出進度 1%，正在估算剩餘時間…');
  assert.equal(H.progressLabel(0.5, now - 30000, now), '輸出進度 50%，預估剩餘 30 秒');
  assert.equal(H.progressLabel(0.25, now - 30000, now), '輸出進度 25%，預估剩餘 1 分 30 秒');
  assert.equal(H.progressLabel(0.999, now - 30000, now), '輸出進度 99%，正在檢查輸出影片…');
});

test('presets 1 and 2, restore default positions', () => {
  store.clear();
  const model = H.makeSettingsModel(D.HUD_SCHEMA);
  let s = model.builtIn();
  assert.deepEqual(model.savedSlots(), []);
  s.positions.depthValue = { x: 40, y: 40 };
  s.styles.depthValue = { color: { red: 1, green: 0, blue: 0, alpha: 1 }, shadow: 0.5, contrast: 1 };
  s.opacity = 0.5;
  model.savePreset(s, 1);
  s.positions.depthValue = { x: 70, y: 70 };
  model.savePreset(s, 2);
  assert.deepEqual(model.savedSlots(), [1, 2]);
  let fresh = model.builtIn();
  fresh = model.applyPreset(fresh, 1);
  assert.deepEqual(fresh.positions.depthValue, { x: 40, y: 40 });
  assert.equal(fresh.opacity, 0.5);
  assert.equal(fresh.styles.depthValue.shadow, 0.5);
  fresh.positions.depthValue = { x: 10, y: 10 };
  fresh = model.restoreDefaultPositions(fresh);
  assert.deepEqual(fresh.positions.depthValue, { x: 40, y: 40 });
  model.clearPreset(1);
  assert.deepEqual(model.restoreDefaultPositions(fresh).positions.depthValue, { x: 20, y: 18 });
  assert.equal(model.applyPreset(fresh, 1), null);
  const merged = model.merge({ positions: { depthUnit: { x: 1, y: 1 } }, opacity: 7, divingType: 'XYZ', country: 'mars' });
  assert.equal(merged.positions.depthUnit, undefined);       // the separate unit field is gone
  assert.equal(merged.opacity, 1);
  assert.equal(merged.divingType, 'CWTB');
  assert.equal(merged.country, 'chinesetaipei');
});

test('depth fields (app 1.7): 7 items, values and labels in one block', () => {
  assert.deepEqual(D.HUD_ITEMS.map((i) => i.id), ['identityGroup', 'depthValue', 'elapsedValue', 'tempValue', 'speedValue', 'profileBlock', 'depthGauge']);
  assert.deepEqual(D.HUD_SCHEMA.positions.elapsedValue, { x: 55, y: 18 });
  assert.deepEqual(D.HUD_SCHEMA.positions.speedValue, { x: 82, y: 74 });
  assert.ok(Object.values(D.HUD_SCHEMA.visibility).every(Boolean));
  assert.equal(D.textSpec('depthValue').unit, 'M');
  assert.equal(D.textSpec('depthValue').live({ depthMeters: 9.04 }), '9.0');
  assert.equal(D.textSpec('elapsedValue').label, 'DIVE TIME');
  assert.equal(D.textSpec('tempValue').label, 'WATER TEMP');
  assert.equal(D.textSpec('speedValue').label, 'DEPTH / SEC');
  assert.equal(D.textSpec('speedValue').labelFirst, false);
  assert.equal(D.textSpec('tempValue').live({ temperatureCelsius: null }), '--');
  assert.equal(D.textSpec('maxDepth'), null);
  assert.equal(D.HUD_SCHEMA.originalColor('tempValue'), 'white');
  // Old settings: removed fields are dropped.
  store.clear();
  const model = H.makeSettingsModel(D.HUD_SCHEMA);
  const merged = model.merge({ positions: { hudBrand: { x: 1, y: 1 }, elapsedLabel: { x: 2, y: 2 } }, visibility: { maxDepth: true } });
  assert.equal(merged.positions.hudBrand, undefined);
  assert.equal(merged.visibility.maxDepth, undefined);
});

test('Garmin session split into single dives (DiveSessionSplitter, 1.7)', () => {
  // Three dives (8 m, 23 m, 15 m) with surface intervals, 1 sample per second.
  const samples = [];
  let t = 0;
  const dive = (max, len) => { for (let i = 0; i <= len; i++) samples.push({ t: t++, d: Math.sin(Math.PI * i / len) * max, temp: 28 }); };
  const surface = (len) => { for (let i = 0; i < len; i++) samples.push({ t: t++, d: 0.1, temp: 28 }); };
  surface(5); dive(8, 30); surface(60); dive(23, 70); surface(60); dive(15, 50); surface(5);
  samples.push({ t: t++, d: 0.9, temp: 28 }); samples.push({ t: t++, d: 0.2, temp: 28 }); // surface noise, not a dive
  const record = { computerModel: 'Garmin', dateTime: '2026-11-20T10:00:00Z', samples };
  const dives = D.Splitter.dives(record);
  assert.equal(dives.length, 3);
  assert.deepEqual(dives.map((d) => Math.round(d.record.maximumDepthMeters)), [8, 23, 15]);
  assert.equal(D.Splitter.defaultIndex(dives), 1);
  const deepest = dives[1];
  assert.equal(deepest.record.samples[0].t, 0);                    // rebased to the dive's own start
  assert.ok(deepest.record.samples[0].d < 0.6 && deepest.record.samples.at(-1).d < 0.6); // surface before and after
  assert.match(D.Splitter.title(deepest), /^第 2 潛・最大 23\.0 m・01:1\d$/);
  assert.equal(deepest.record.dateTime, new Date(Date.parse('2026-11-20T10:00:00Z') + deepest.startOffset * 1000).toISOString());
  // A single dive (ATMOS) is used as it is.
  assert.deepEqual(D.Splitter.dives(D.demoRecord()), []);
  const lm = D.landmarks(deepest.record.samples);
  assert.ok(lm.descentStartTime !== null && lm.surfaceTime !== null);
});

test('interpolation is null outside the recorded dive (DiveDataInterpolator)', () => {
  const r = D.demoRecord();
  const i = new D.Interpolator(r.samples);
  assert.equal(i.reading(-0.1), null);
  assert.equal(i.reading(36.1), null);
  const m = i.reading(11.8);
  close(m.depthMeters, 9.04);
  // 1.8: sample speeds from both neighbours (11 s: 0.4, 12 s: 0.55), interpolated → 0.52.
  close(m.verticalSpeed, 0.4 + (0.55 - 0.4) * 0.8, 1e-9);
  assert.equal(i.reading(36).depthMeters, 0);
});

test('Smart Sync: delay from the maximum-depth time, checks, manual, two points', () => {
  const lm = D.landmarks(D.demoRecord().samples);
  assert.deepEqual([lm.maximumDepth, lm.firstMaximumTime, lm.lastMaximumTime, lm.descentStartTime, lm.surfaceTime], [11.9, 17, 20, 0, 36]);
  const s = new D.SyncState();
  s.set('maximum', 24.3, lm);
  assert.equal(s.delay, 7.3);
  assert.equal(s.watchTime(24.3), 17);
  assert.equal(D.signedSeconds(s.delay), '+7.3 秒');
  assert.equal(D.describeDelay(s.delay), '數據延後 7.3 秒顯示');
  s.setMaximumEvent('ascentStart', lm);
  assert.equal(s.delay, 4.3);
  s.setMaximumEvent('firstArrival', lm);
  // Advanced checks
  s.select('advanced');
  s.set('descentStart', 7.8, lm);
  s.set('surface', 45.5, lm);
  const checks = s.checks(lm);
  assert.deepEqual(checks.map((c) => c.level), ['good', 'good', 'adjust']);
  assert.equal(checks[2].error, 2.2);
  s.set('surface', 47, lm);
  assert.equal(s.checks(lm)[2].level, 'recheck');
  assert.equal(s.problem(30, 'descentStart', 60), '開始下潛時間必須早於抵達最大深度時間（00:24.3）。');
  assert.equal(s.problem(99, 'surface', 60), '時間 01:39.0 超過影片長度 01:00.0。');
  assert.equal(s.problem(20, 'surface', 60), '回到水面時間必須晚於抵達最大深度時間（00:24.3）。');
  // Manual: offsets do not change the anchors; switching back shows the pending calculation.
  s.select('manual');
  s.nudge(1);
  assert.equal(s.delay, 8.3);
  s.select('smart');
  assert.equal(s.pendingCalculation(lm), 7.3);
  assert.equal(s.applyCalculation(lm), true);
  assert.equal(s.delay, 7.3);
  s.set('point', 30, lm);
  s.setPointWatchTime(20.5);
  assert.equal(s.applyPoint(), true);
  assert.equal(s.delay, 9.5);
  s.setDelay(99999);
  assert.equal(s.delay, 3600);
  s.reset();
  assert.equal(s.delay, 0);
  assert.equal(s.mode, 'smart');
  assert.equal(D.parseDelay('＋7.3秒'), 7.3);
  assert.equal(D.parseDelay('−12'), -12);
  assert.equal(D.parseDelay('abc'), null);
  assert.equal(D.parseDelay('5000'), null);
  assert.equal(D.syncClock(-2.04), '−00:02.0');
});

test('depth gauge scale and geometry (DepthGauge.swift)', () => {
  assert.deepEqual(D.gaugeScale(11.9), { limit: 20, step: 2 });
  assert.deepEqual(D.gaugeScale(87), { limit: 100, step: 10 });
  assert.deepEqual(D.gaugeScale(10), { limit: 10, step: 1 });
  assert.deepEqual(D.gaugeScale(320), { limit: 350, step: 50 });
  const g = new D.DepthGaugeGeometry(1080, 11.9);
  close(g.size.height, 1080 * 0.56);
  close(g.y(0), g.scaleTop);
  close(g.y(20), g.scaleBottom);
  assert.equal(g.majorDepths.length, 11);
  assert.equal(g.minorDepths.length, 10);
  assert.equal(g.maximumText, '12');
});

test('depth chart geometry and export sample times', () => {
  const r = D.demoRecord();
  const g = new D.DepthProfileGeometry(D.prepareSamples(r.samples), 11.9, 910, 180, 1000);
  assert.equal(g.depthLimit, 20);
  assert.deepEqual(g.depthGrid, [10, 20]);
  assert.equal(g.timeLabel(3), '00:36');
  close(g.x(0), 910 * 0.135);
  assert.deepEqual(D.sampleTimes(1, 1.35, 0.1).map((v) => +v.toFixed(2)), [1, 1.1, 1.2, 1.3, 1.35]);
  assert.equal(D.quantize(1.27, D.sampleTimes(1, 1.35, 0.1)).toFixed(2), '1.20');
});
