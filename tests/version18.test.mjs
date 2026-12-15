// iOS 1.8.0–1.8.3 parity: speed, temperature, manual nodes, average speeds, Early Turn, gauge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const D = require('../depth-core.js');
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test('speed: weighted neighbour slopes, a given speed wins, gaps are not smoothed', () => {
  const i = new D.Interpolator([{ t: 0, d: 0 }, { t: 1, d: 1 }, { t: 3, d: 5 }, { t: 20, d: 5 }]);
  close(i.reading(1).verticalSpeed, (2 * 1 + 1 * 2) / 3);
  close(i.reading(10).verticalSpeed, 0); // 17 s gap: plain slope
  const g = new D.Interpolator([{ t: 0, d: 0, speed: 0.7 }, { t: 1, d: 1, speed: 0.9 }]);
  close(g.reading(0.5).verticalSpeed, 0.8);
  assert.equal(D.HUDSpeedFormat.text(-1.19), '1.1 m/s');
  assert.equal(D.HUDSpeedFormat.text(0.7 - 1e-12), '0.7 m/s');
});

test('water temperature units', () => {
  close(D.waterCelsius(300.15, 'K'), 27);
  close(D.waterCelsius(80.6, '°F'), 27);
  assert.equal(D.waterCelsius(26, null), 26);
  assert.equal(D.waterCelsius(200, 'K'), null);
});

test('manual nodes: the 30 m example, problems and averages', () => {
  const n = new D.ManualNodes({ maximumDepth: 30, start: 10, bottom: 40, surface: 75 });
  const p = n.profile(120);
  close(p.depth(25), 15); close(p.speed(40), 0); close(p.depth(75), 0);
  assert.equal(p.depth(9), null);
  assert.equal(p.record.samples[0].t, 0);
  assert.equal(p.record.durationSeconds, 65);
  assert.equal(D.averageSpeedText(p.averageSpeeds.descent), '1.0 m/s');
  assert.equal(D.averageSpeedText(p.averageSpeeds.ascent), '0.9 m/s');
  assert.equal(D.averageSpeedText(null), '—');
  const bad = new D.ManualNodes({ maximumDepth: NaN, start: 40, bottom: 30 });
  assert.deepEqual(bad.problems(35).map((x) => x.message), [
    '最大深度須為大於 0 的數字。', '「開始下潛」超過影片長度 00:35。', '請標記或輸入「回到水面」的時間。', '「抵達最大深度」必須晚於「開始下潛」。',
  ]);
  assert.equal(bad.profile(35), null);
});

test('Early Turn: watch log and manual nodes', () => {
  const samples = [{ t: 0, d: 0 }, { t: 10, d: 10 }, { t: 20, d: 20 }, { t: 30, d: 0 }];
  const plan = D.watchPlan('25', '15', samples);
  assert.equal(plan.declaredDepth, 25); assert.equal(plan.turnDepth, 15); close(plan.turnLogTime, 15);
  assert.equal(D.showsTurn(plan, { elapsedSeconds: 14 }), false);
  assert.equal(D.showsTurn(plan, { elapsedSeconds: 29 }), true);
  assert.deepEqual(D.watchPlan('10', '15', samples).messages, ['Early Turn 深度應小於宣告深度 10 m；目前不顯示黃色標記。']);
  assert.deepEqual(D.watchPlan('', '30', samples).messages, ['本潛次未達設定深度（Early Turn 30 m），不顯示黃色標記。']);
  assert.equal(D.watchPlan('abc', '', samples).messages[0], '宣告深度須為大於 0 的數字（公尺），請修正。');
  const p = new D.ManualNodes({ maximumDepth: 28, start: 0, bottom: 30, surface: 60 }).profile(null);
  const m = D.manualPlan('30', p);
  assert.equal(m.turnDepth, 28); assert.equal(m.turnLogTime, 30);
  assert.deepEqual(D.manualPlan('25', p).messages, ['實際最大深度已達宣告深度，不顯示 Early Turn。']);
  assert.equal(D.depthText(29.95), '29.95 m');
  assert.equal(D.depthEntry('２９.９ m').value, 29.9);
});

test('gauge: declared depth widens the scale, mirrored layout', () => {
  const g = new D.DepthGaugeGeometry(1080, 28, { declaredDepth: 35, earlyTurnDepth: 20, mirrored: true });
  assert.deepEqual(g.scale, { limit: 40, step: 5 });
  assert.equal(g.hiddenLabelDepth, 35);
  assert.equal(g.earlyTurn, 20);
  const n = new D.DepthGaugeGeometry(1080, 28);
  close(g.labelX, n.size.width - n.labelX);
  assert.ok(g.badgeTipX > g.bar.x);
  assert.deepEqual(D.COUNTRIES.includes('roc'), false);
});
