// Unit tests for pool-timeline.js (port of the iOS app's PoolTimeline.swift).
// Run with: node --test tests/pool-timeline.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../pool-timeline.js');
const { PoolSession, PoolTimeline, PoolFormat, PoolProfileGeometry } = P;

const close = (actual, expected, eps = 1e-9) => assert.ok(Math.abs(actual - expected) < eps, `${actual} != ${expected}`);
const nodeAt = (session, distance) => session.nodes.find((n) => Math.abs(n.distance - distance) < 0.05);

test('demo matches the design example (50 m pool, 150 m in 2:28)', () => {
  const s = PoolSession.demo();
  assert.deepEqual(s.nodes.map((n) => [n.distance, n.kind, n.videoTime]),
    [[0, 'start', 2], [50, 'turn', 50], [100, 'turn', 100], [150, 'finish', 150]]);
  const t = new PoolTimeline(s);
  close(t.totalTime, 148);
  assert.equal(PoolFormat.speed(t.averageSpeed), '1.01');
  assert.equal(t.totalLaps, 3);
  assert.deepEqual(t.segments.map((x) => PoolFormat.speed(x.speed)), ['1.04', '1.00', '1.00']);
});

test('final distance that is not a whole pool length keeps the finish time', () => {
  const s = PoolSession.demo();
  s.setFinalDistance(137.5);
  assert.deepEqual(s.nodes.map((n) => [n.distance, n.kind, n.videoTime]),
    [[0, 'start', 2], [50, 'turn', 50], [100, 'turn', 100], [137.5, 'finish', 150]]);
  const t = new PoolTimeline(s);
  assert.equal(t.totalLaps, 3);
  assert.equal(PoolFormat.distance(t.reading(150).distance), '137.5');
  s.setFinalDistance(5000);
  assert.equal(s.finalDistance, 1000);
  s.setFinalDistance(0);
  assert.equal(s.finalDistance, 1);
  s.setFinalDistance(Number.NaN);
  assert.equal(s.finalDistance, 1);
  s.setFinalDistance(42.26);
  assert.equal(s.finalDistance, 42.3);
});

test('changing the pool length regenerates turns and keeps matching times', () => {
  const s = PoolSession.demo();
  s.setPoolLength(25);
  assert.deepEqual(s.nodes.map((n) => [n.distance, n.videoTime]),
    [[0, 2], [25, null], [50, 50], [75, null], [100, 100], [125, null], [150, 150]]);
  s.setPoolLength(33);
  assert.equal(s.poolLength, 25);
  assert.equal(new PoolTimeline(s).totalLaps, 6);
});

test('setTime rounds to 0.01 s and clamps at 0', () => {
  const s = PoolSession.demo();
  const start = s.nodes[0];
  s.setTime(1.23456, start.id);
  assert.equal(start.videoTime, 1.23);
  s.setTime(-4, start.id);
  assert.equal(start.videoTime, 0);
  s.setTime(Infinity, start.id);
  assert.equal(start.videoTime, null);
  s.clearAllTimes();
  assert.equal(s.hasAnyTime, false);
});

test('timeline errors match the app messages', () => {
  const s = PoolSession.demo();
  s.setTime(null, s.nodes[0].id);
  assert.throws(() => new PoolTimeline(s), { code: 'missingStart', message: '請先標記「0 m 出發」的影片時間。' });
  const s2 = PoolSession.demo();
  s2.setTime(null, s2.nodes[3].id);
  assert.throws(() => new PoolTimeline(s2), { code: 'missingFinish', message: '請標記「結束出水」的影片時間。' });
  const s3 = PoolSession.demo();
  s3.setTime(40, nodeAt(s3, 100).id);
  assert.throws(() => new PoolTimeline(s3), { code: 'timeNotIncreasing', message: '100.0 m 的時間必須晚於前一個節點。' });
  // A turn without a time is skipped: distance is interpolated across it.
  const s4 = PoolSession.demo();
  s4.setTime(null, nodeAt(s4, 50).id);
  const t4 = new PoolTimeline(s4);
  assert.equal(t4.segments.length, 2);
  const result = PoolTimeline.tryCreate(s);
  assert.equal(result.timeline, null);
  assert.equal(result.error.code, 'missingStart');
});

test('formatting matches Swift String(format:)', () => {
  assert.equal(PoolFormat.clock(148.9), '02:28');
  assert.equal(PoolFormat.clock(-3), '00:00');
  assert.equal(PoolFormat.clock(6000), '100:00');
  assert.equal(PoolFormat.preciseClock(100.46), '01:40.5');
  assert.equal(PoolFormat.preciseClock(59.96), '01:00.0');
  assert.equal(PoolFormat.distance(0.25), '0.2');   // exact tie rounds to even, like printf
  assert.equal(PoolFormat.distance(0.75), '0.8');
  assert.equal(PoolFormat.distance(137.5), '137.5');
  assert.equal(PoolFormat.speed(1.125), '1.12');
  assert.equal(PoolFormat.speed(1.375), '1.38');
  assert.equal(PoolFormat.speed(1.0135135), '1.01');
});

test('readings before, during and after the swim (marks stay exact)', () => {
  const t = new PoolTimeline(PoolSession.demo());
  assert.deepEqual(t.reading(1), { videoTime: 1, phase: 'beforeStart', distance: 0, elapsedSeconds: 0, speed: 0, lap: 1, totalLaps: 3 });
  close(t.reading(50).distance, 50, 1e-6);
  close(t.reading(100).distance, 100, 1e-6);
  const mid = t.reading(26);
  assert.equal(mid.phase, 'swimming');
  assert.ok(Math.abs(mid.distance - 25) < 1.5, String(mid.distance));
  close(mid.elapsedSeconds, 24);
  assert.equal(PoolFormat.lap(mid), '01 / 03');
  assert.equal(t.reading(50).lap, 2);
  assert.equal(t.reading(125).lap, 3);
  const end = t.reading(150);
  assert.equal(end.phase, 'finished');
  assert.equal(end.distance, 150);
  assert.equal(end.elapsedSeconds, 148);
  assert.equal(end.speed, 0);
  assert.equal(t.reading(Number.NaN).phase, 'beforeStart');
});

test('speed profile: 0.1 s steps, simulated variation, each segment keeps its marked distance', () => {
  const t = new PoolTimeline(PoolSession.demo());
  assert.equal(t.steps.length, 480 + 500 + 500);
  t.segments.forEach((seg) => {
    const steps = t.steps.filter((s) => s.startTime >= seg.startTime - 1e-9 && s.startTime < seg.endTime - 1e-9);
    const distance = steps.reduce((sum, s) => sum + s.speed * (s.endTime - s.startTime), 0);
    close(distance, seg.distance, 1e-6);
    for (const s of steps) assert.ok(Math.abs(s.speed - seg.speed) <= 0.23, `${s.speed} vs ${seg.speed}`);
  });
  assert.deepEqual(t.segmentSources, ['simulated', 'simulated', 'simulated']);
  assert.equal(t.aiSegmentCount, 0);
  assert.equal(PoolFormat.speed(t.maximumSpeed), '1.17');
});

test('AI motion signal shapes the speed; a flat signal still varies a little', () => {
  const s = PoolSession.demo();
  const times = [], values = [];
  for (let x = 2; x <= 150; x += 0.2) { times.push(x); values.push(1 + 0.5 * Math.sin(x)); }
  const t = new PoolTimeline(s, new P.PoolMotionSignal(times, values, 0.8));
  assert.equal(t.aiSegmentCount, 3);
  close(t.reading(100).distance, 100, 1e-6);
  const flat = new PoolTimeline(s, new P.PoolMotionSignal(times, times.map(() => 1), 0.8));
  assert.equal(flat.aiSegmentCount, 3);
  assert.ok(flat.maximumSpeed > 1.05);
  const partial = new PoolTimeline(s, new P.PoolMotionSignal([10, 20], [1, 2], 0.5));
  assert.equal(partial.aiSegmentCount, 0);
});

test('checkpoints: add, reject duplicates / out of range, survive rebuild, remove', () => {
  const s = PoolSession.demo();
  assert.equal(s.addCheckpoint(75, 75), true);
  assert.equal(s.addCheckpoint(75), false);
  assert.equal(s.addCheckpoint(0), false);
  assert.equal(s.addCheckpoint(150), false);
  assert.equal(s.addCheckpoint(-3), false);
  assert.equal(s.addCheckpoint(50.02), false);
  const t = new PoolTimeline(s);
  assert.equal(t.segments.length, 4);
  close(t.reading(75).distance, 75, 1e-6);
  s.setPoolLength(25);
  assert.equal(nodeAt(s, 75).kind, 'turn');
  const s3 = PoolSession.demo();
  s3.addCheckpoint(60);
  const cp = nodeAt(s3, 60);
  s3.removeNode(nodeAt(s3, 50).id);
  assert.ok(nodeAt(s3, 50));
  s3.removeNode(cp.id);
  assert.equal(nodeAt(s3, 60), undefined);
});

test('parseTime accepts the same inputs as the app (1.5.1)', () => {
  assert.equal(PoolFormat.parseTime('150'), 150);
  assert.equal(PoolFormat.parseTime('2:30'), 150);
  assert.equal(PoolFormat.parseTime('02:30.5'), 150.5);
  assert.equal(PoolFormat.parseTime('1:02:30'), 3750);
  assert.equal(PoolFormat.parseTime(' 01：40.5 '), 100.5);
  assert.equal(PoolFormat.parseTime('.5'), 0.5);
  assert.equal(PoolFormat.parseTime('1:'), 60);
  assert.equal(PoolFormat.parseTime('２分３０秒'), 150);
  assert.equal(PoolFormat.parseTime('12，5'), 12.5);
  assert.equal(PoolFormat.parseTime('00:12:30', 40), 12.3);
  assert.equal(PoolFormat.parseTime('00:12:30'), 750);
  for (const bad of ['', 'abc', ':30', '1:2:3:4', '-5', '1:-2', 'nan', 'inf']) assert.equal(PoolFormat.parseTime(bad), null, bad);
});

test('chart geometry: axis limits follow the speed profile', () => {
  const t = new PoolTimeline(PoolSession.demo());
  const g = new PoolProfileGeometry(t, 1000, 200);
  assert.equal(g.distanceLimit, 150);
  assert.equal(g.speedLimit, Math.max(0.5, Math.ceil(t.maximumSpeed * 1.2 * 2) / 2));
  close(g.xForTime(2), 120);
  close(g.xForTime(999), 880);
  close(g.yForDistance(150), 16);
  assert.ok(g.speedPoints.length <= 401 && g.distancePoints.length <= 402);
});

test('HUD fields (app 1.7): 9 items, values and labels in one block', () => {
  assert.deepEqual(P.HUD_ITEMS.map((i) => i.id), ['hudClock', 'identityGroup', 'distanceValue', 'elapsedValue', 'lapValue', 'speedValue', 'profileTitle', 'profileBlock', 'averageSpeed']);
  assert.deepEqual(P.DEFAULT_POSITIONS.speedValue, { x: 82, y: 68.5 });
  assert.equal(P.DEFAULT_VISIBILITY.averageSpeed, false);
  assert.equal(P.HUD_SCHEMA.extraDefaults.discipline, 'DYNB');
  assert.equal(P.HUD_SCHEMA.originalColor('lapValue'), 'white');
  assert.equal(P.HUD_SCHEMA.originalColor('profileTitle'), 'muted');
});

test('finish can be marked after raising the final distance past a turn (150 → 158 m)', () => {
  const s = new PoolSession(50, 150);
  s.setFinalDistance(158);
  const ids = s.nodes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, 'node ids must be unique');
  s.setTime(30, nodeAt(s, 150).id);
  s.setTime(44.9, nodeAt(s, 158).id);
  assert.equal(nodeAt(s, 150).videoTime, 30);
  assert.equal(nodeAt(s, 158).videoTime, 44.9);
  assert.equal(nodeAt(s, 158).kind, 'finish');
  // Back to 150 m and to a shorter last length: still unique, and the finish keeps its time.
  for (const d of [150, 137.5, 200]) {
    s.setFinalDistance(d);
    const again = s.nodes.map((n) => n.id);
    assert.equal(new Set(again).size, again.length, `ids unique at ${d} m`);
  }
  assert.equal(s.nodes.find((n) => n.kind === 'finish').videoTime, 44.9);
});
