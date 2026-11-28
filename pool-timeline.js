/*
 * Depth Studio — 泳池平潛 (pool dynamic apnea) timeline, V1 basic mode.
 *
 * This is a line-by-line port of the iOS app's PoolTimeline.swift (app 1.5.1) and the data part of
 * PoolHUDSettings.swift (repository rs963258741-alt/DepthStudio-iOS). The web page and the
 * iPhone app must give the same distance, elapsed time, lap and speed for the same marks, so
 * any change here has to be made in the Swift file as well (and the shared test vectors in
 * tests/pool-timeline.test.mjs updated).
 *
 * Distances are metres. Times are seconds on the imported video's own clock (pool mode has
 * no watch, so there is no time offset to sync).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DepthStudioPool = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const POOL_LENGTHS = [25, 50];
  const FINAL_DISTANCE_RANGE = [1, 1000];
  const NODE_TITLES = { start: '出發', turn: '轉身', checkpoint: '校正點', finish: '結束出水' };

  let idCounter = 0;
  function newId() {
    idCounter += 1;
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'node-' + Date.now().toString(36) + '-' + idCounter;
  }

  const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
  /** Swift's Double.rounded() (schoolbook: halves away from zero). */
  const roundHalfAway = (value) => (value < 0 ? -Math.round(-value) : Math.round(value));

  /** One known (distance, video time) pair. */
  function makeNode(distance, videoTime, kind, id) {
    return { id: id || newId(), distance, videoTime: videoTime ?? null, kind };
  }
  function nodeTitle(node) { return NODE_TITLES[node.kind] || ''; }

  /**
   * The swim being edited: pool length, final distance and the timeline points.
   * Mirrors `struct PoolSession`; mutating methods change the instance in place.
   */
  class PoolSession {
    constructor(poolLength = 50, finalDistance = 150) {
      this.poolLength = POOL_LENGTHS.includes(poolLength) ? poolLength : 50;
      this.finalDistance = clamp(finalDistance, FINAL_DISTANCE_RANGE[0], FINAL_DISTANCE_RANGE[1]);
      this.nodes = [];
      this._rebuildNodes();
    }

    /** 50 m pool, 0 m at 00:02, turns at 00:50 and 01:40, surfacing at 150 m at 02:30. */
    static demo() {
      const session = new PoolSession(50, 150);
      const times = { 0: 2, 50: 50, 100: 100, 150: 150 };
      for (const node of session.nodes) {
        if (Object.prototype.hasOwnProperty.call(times, node.distance)) session.setTime(times[node.distance], node.id);
      }
      return session;
    }

    get hasAnyTime() { return this.nodes.some((n) => n.videoTime !== null); }

    setPoolLength(length) {
      if (!POOL_LENGTHS.includes(length) || length === this.poolLength) return;
      this.poolLength = length;
      this._rebuildNodes();
    }

    setFinalDistance(distance) {
      if (typeof distance !== 'number' || !Number.isFinite(distance)) return;
      const clamped = clamp(roundHalfAway(distance * 10) / 10, FINAL_DISTANCE_RANGE[0], FINAL_DISTANCE_RANGE[1]);
      if (clamped === this.finalDistance) return;
      this.finalDistance = clamped;
      this._rebuildNodes();
    }

    setTime(time, id) {
      const node = this.nodes.find((n) => n.id === id);
      if (!node) return;
      if (typeof time === 'number' && Number.isFinite(time)) node.videoTime = Math.max(0, roundHalfAway(time * 100) / 100);
      else node.videoTime = null;
    }

    clearAllTimes() { for (const node of this.nodes) node.videoTime = null; }

    /** Adds a checkpoint strictly between start and finish; false if out of range or duplicate. */
    addCheckpoint(distance, videoTime = null) {
      if (typeof distance !== 'number' || !Number.isFinite(distance)) return false;
      const rounded = roundHalfAway(distance * 10) / 10;
      if (!(rounded > 0 && rounded < this.finalDistance)) return false;
      if (this.nodes.some((n) => Math.abs(n.distance - rounded) < 0.05)) return false;
      this.nodes.push(makeNode(rounded, videoTime, 'checkpoint'));
      this.nodes.sort((a, b) => a.distance - b.distance);
      return true;
    }

    /** Only checkpoints can be removed; start, turns and finish follow the pool settings. */
    removeNode(id) { this.nodes = this.nodes.filter((n) => !(n.id === id && n.kind === 'checkpoint')); }

    _rebuildNodes() {
      const previous = this.nodes;
      const existing = (distance) => previous.find((n) => Math.abs(n.distance - distance) < 0.05 && n.kind !== 'checkpoint');
      const rebuilt = [];
      const oldStart = existing(0);
      rebuilt.push(makeNode(0, oldStart ? oldStart.videoTime : null, 'start', oldStart && oldStart.id));
      let turn = this.poolLength;
      while (turn < this.finalDistance - 0.05) {
        const old = existing(turn);
        rebuilt.push(makeNode(turn, old ? old.videoTime : null, 'turn', old && old.id));
        turn += this.poolLength;
      }
      // The finish keeps its time when only the final distance changes.
      const oldFinish = previous.find((n) => n.kind === 'finish');
      rebuilt.push(makeNode(this.finalDistance, oldFinish ? oldFinish.videoTime : null, 'finish', oldFinish && oldFinish.id));
      for (const checkpoint of previous) {
        if (checkpoint.kind !== 'checkpoint') continue;
        if (checkpoint.distance > 0 && checkpoint.distance < this.finalDistance &&
            !rebuilt.some((n) => Math.abs(n.distance - checkpoint.distance) < 0.05)) {
          rebuilt.push(checkpoint);
        }
      }
      this.nodes = rebuilt.sort((a, b) => a.distance - b.distance);
    }

    toJSON() {
      return { poolLength: this.poolLength, finalDistance: this.finalDistance, nodes: this.nodes.map((n) => ({ ...n })) };
    }
  }

  class PoolTimelineError extends Error {
    constructor(code, distance) {
      let message;
      if (code === 'missingStart') message = '請先標記「0 m 出發」的影片時間。';
      else if (code === 'missingFinish') message = '請標記「結束出水」的影片時間。';
      else message = `${formatFixed(distance, 1)} m 的時間必須晚於前一個節點。`;
      super(message);
      this.name = 'PoolTimelineError';
      this.code = code;
      this.distance = distance;
    }
  }

  function makeSegment(a, b) {
    const duration = b.time - a.time;
    const distance = b.distance - a.distance;
    return { startTime: a.time, endTime: b.time, startDistance: a.distance, endDistance: b.distance,
      duration, distance, speed: distance / duration };
  }

  /**
   * Distance and speed over time from the timed points. Between two known points the distance
   * changes linearly, so the speed in that segment is its average speed (分段平均速率).
   */
  /** AI motion signal (PoolMotionSignal): relative swimmer motion at times. */
  class PoolMotionSignal {
    constructor(times, values, detectionRate) { this.times = times; this.values = values; this.detectionRate = detectionRate; }
    value(time) {
      const { times, values } = this;
      if (times.length !== values.length || !times.length) return null;
      const first = times[0], last = times[times.length - 1];
      if (time < first - 0.25 || time > last + 0.25) return null;
      if (time <= first) return values[0];
      if (time >= last) return values[values.length - 1];
      let low = 0, high = times.length - 1;
      while (low + 1 < high) { const mid = (low + high) >> 1; if (times[mid] <= time) low = mid; else high = mid; }
      const span = times[high] - times[low];
      if (!(span > 0)) return values[low];
      return values[low] + (values[high] - values[low]) * (time - times[low]) / span;
    }
  }

  const STEP_DURATION = 0.1;
  function standardDeviation(values) {
    if (values.length < 2) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return Math.sqrt(values.reduce((a, v) => a + (v - mean) * (v - mean), 0) / values.length);
  }
  function aiWeights(times, motion) {
    if (!motion || !times.length) return null;
    const values = [];
    for (const t of times) {
      const v = motion.value(t);
      if (v === null || !Number.isFinite(v) || v < 0) return null;
      values.push(v);
    }
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    if (!(mean > 1e-6)) return null;
    return values.map((v) => Math.min(1.6, Math.max(0.5, v / mean)));
  }
  /** ±0.01–0.3 m/s natural variation around the segment average (same waves as the app). */
  function simulatedWeights(times, average, index) {
    const safeAverage = Math.max(average, 0.01);
    const amplitude = Math.min(0.22, Math.max(0.05, average * 0.12), safeAverage * 0.5);
    const phase1 = index * 1.7 + 0.4;
    const phase2 = index * 0.9 + 1.3;
    return times.map((t) => {
      const wave = 0.6 * Math.sin(2 * Math.PI * t / 1.4 + phase1) + 0.4 * Math.sin(2 * Math.PI * t / 3.3 + phase2);
      return Math.max(0.05, 1 + amplitude * wave / safeAverage);
    });
  }
  /** 0.1 s speed steps for one segment; the segment's distance stays equal to the marks. */
  function segmentProfile(segment, index, motion) {
    const count = Math.max(1, Math.ceil(segment.duration / STEP_DURATION - 1e-9));
    const dt = segment.duration / count;
    const mids = [];
    for (let k = 0; k < count; k++) mids.push(segment.startTime + (k + 0.5) * dt);
    const average = segment.speed;
    let source = 'simulated';
    let weights;
    const ai = aiWeights(mids, motion);
    if (ai) {
      source = 'ai';
      if (standardDeviation(ai) < 0.03) {
        const wiggle = simulatedWeights(mids, average, index);
        weights = ai.map((v, i) => v * wiggle[i]);
      } else weights = ai;
    } else weights = simulatedWeights(mids, average, index);
    let mean = weights.reduce((a, b) => a + b, 0) / weights.length;
    if (!(mean > 0) || !Number.isFinite(mean)) { weights = new Array(count).fill(1); mean = 1; }
    const steps = [];
    let distance = segment.startDistance;
    for (let k = 0; k < count; k++) {
      const speed = average * weights[k] / mean;
      const start = segment.startTime + k * dt;
      const end = k === count - 1 ? segment.endTime : start + dt;
      steps.push({ startTime: start, endTime: end, startDistance: distance, speed });
      distance += speed * dt;
    }
    return { steps, source };
  }

  class PoolTimeline {
    constructor(session, motion = null) {
      const timed = session.nodes.filter((n) => n.videoTime !== null).sort((a, b) => a.distance - b.distance);
      const first = timed[0];
      if (!first || first.kind !== 'start' || first.videoTime === null) throw new PoolTimelineError('missingStart');
      const last = timed[timed.length - 1];
      if (!last || last.kind !== 'finish' || last.videoTime === null) throw new PoolTimelineError('missingFinish');
      const points = [{ time: first.videoTime, distance: first.distance }];
      for (const node of timed.slice(1)) {
        if (!(node.videoTime > points[points.length - 1].time)) throw new PoolTimelineError('timeNotIncreasing', node.distance);
        points.push({ time: node.videoTime, distance: node.distance });
      }
      this.points = points;
      this.poolLength = session.poolLength;
      this.finalDistance = session.finalDistance;
      this.segments = [];
      for (let i = 0; i + 1 < points.length; i++) this.segments.push(makeSegment(points[i], points[i + 1]));
      this.steps = [];
      this.segmentSources = [];
      this.segments.forEach((segment, index) => {
        const profile = segmentProfile(segment, index, motion);
        this.steps.push(...profile.steps);
        this.segmentSources.push(profile.source);
      });
    }

    static tryCreate(session, motion = null) {
      try { return { timeline: new PoolTimeline(session, motion), error: null }; }
      catch (error) { return { timeline: null, error }; }
    }

    get startTime() { return this.points[0].time; }
    get finishTime() { return this.points[this.points.length - 1].time; }
    get totalTime() { return this.finishTime - this.startTime; }
    get averageSpeed() { return this.totalTime > 0 ? this.finalDistance / this.totalTime : 0; }
    get totalLaps() { return Math.max(1, Math.ceil(this.finalDistance / this.poolLength - 1e-9)); }
    get maximumSpeed() { let m = 0; for (const s of this.steps) if (s.speed > m) m = s.speed; return m; }
    get aiSegmentCount() { return this.segmentSources.filter((s) => s === 'ai').length; }
    get distanceSeries() {
      const series = this.steps.map((s) => ({ time: s.startTime, distance: s.startDistance }));
      series.push({ time: this.finishTime, distance: this.finalDistance });
      return series;
    }
    get speedSeries() { return this.steps.map((s) => ({ time: (s.startTime + s.endTime) / 2, speed: s.speed })); }

    reading(time) {
      const t = typeof time === 'number' && Number.isFinite(time) ? time : 0;
      const totalLaps = this.totalLaps;
      if (t < this.startTime) {
        return { videoTime: t, phase: 'beforeStart', distance: 0, elapsedSeconds: 0, speed: 0, lap: 1, totalLaps };
      }
      if (t >= this.finishTime) {
        return { videoTime: t, phase: 'finished', distance: this.finalDistance, elapsedSeconds: this.totalTime,
          speed: 0, lap: totalLaps, totalLaps };
      }
      const current = this._stepAt(t);
      const distance = current.startDistance + current.speed * (t - current.startTime);
      return { videoTime: t, phase: 'swimming', distance, elapsedSeconds: t - this.startTime,
        speed: current.speed, lap: this.lap(distance), totalLaps };
    }

    distance(time) { return this.reading(time).distance; }

    lap(distance) {
      if (distance >= this.finalDistance) return this.totalLaps;
      return Math.min(this.totalLaps, Math.max(1, Math.floor(distance / this.poolLength + 1e-9) + 1));
    }

    /** The 0.1 s step containing `time` (last step starting at or before it). */
    _stepAt(time) {
      let low = 0;
      let high = this.steps.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (this.steps[mid].startTime <= time) low = mid; else high = mid - 1;
      }
      return this.steps[low];
    }
  }

  /**
   * printf-style "%.Nf". JavaScript's toFixed rounds exact binary halves up while
   * String(format:) rounds them to even; this keeps the HUD text identical to the app.
   */
  function formatFixed(value, digits) {
    const v = Number(value);
    if (!Number.isFinite(v)) return v.toFixed(digits);
    const p = Math.pow(10, digits);
    const scaled = v * p;
    const floor = Math.floor(scaled);
    if (scaled - floor === 0.5 && (floor + 0.5) / p === v) {
      const even = floor % 2 === 0 ? floor : floor + 1;
      return (even / p).toFixed(digits);
    }
    return v.toFixed(digits);
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const PoolFormat = {
    clock(seconds) {
      const value = Math.max(0, Math.floor(seconds));
      return pad2(Math.floor(value / 60)) + ':' + pad2(value % 60);
    },
    /** mm:ss.s, used for marking points precisely. */
    preciseClock(seconds) {
      const tenths = Math.max(0, roundHalfAway(seconds * 10));
      return pad2(Math.floor(tenths / 600)) + ':' + pad2(Math.floor(tenths / 10) % 60) + '.' + (tenths % 10);
    },
    distance(metres) { return formatFixed(metres, 1); },
    speed(metresPerSecond) { return formatFixed(metresPerSecond, 2); },
    lap(reading) { return pad2(reading.lap) + ' / ' + pad2(reading.totalLaps); },
    durationTolerance: 0.05,
    /**
     * Parses "150", "2:30", "02:30.5", "1:02:30", full-width digits, 分／秒 and so on into
     * seconds. A three-part time that would be beyond the video (h:m:s) is read as m:s:fraction.
     */
    parseTime(text, videoDuration = null) {
      let n = String(text ?? '').normalize('NFKC').trim();
      for (const colon of ['：', '︰', '∶', '分', '′', "'"]) n = n.split(colon).join(':');
      for (const dec of ['，', ',', '。']) n = n.split(dec).join('.');
      for (const suffix of ['秒', '″', '"', ' ']) n = n.split(suffix).join('');
      if (n.endsWith(':')) n += '0';
      const parts = n.split(':');
      if (parts.length < 1 || parts.length > 3) return null;
      let total = 0;
      for (const part of parts) {
        if (!part || !/^\+?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(part)) return null;
        const value = Number(part);
        if (!(value >= 0) || !Number.isFinite(value)) return null;
        total = total * 60 + value;
      }
      if (!Number.isFinite(total)) return null;
      if (parts.length === 3 && videoDuration > 0 && total > videoDuration + this.durationTolerance &&
          /^\d+$/.test(parts[2]) && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
        const alternative = Number(parts[0]) * 60 + Number(parts[1]) + Number('0.' + parts[2]);
        if (alternative <= videoDuration + this.durationTolerance) return alternative;
      }
      return total;
    },
  };

  /* ---------------- HUD settings (PoolHUDSettings.swift) ---------------- */

  const HUD_ITEMS = [
    { id: 'hudBrand', title: '品牌文字' },
    { id: 'hudClock', title: '影片時間' },
    { id: 'identityGroup', title: '姓名、國旗與項目' },
    { id: 'distanceValue', title: '累積距離數值與單位' },
    { id: 'elapsedValue', title: '閉氣時間數值' },
    { id: 'elapsedLabel', title: '閉氣時間標籤' },
    { id: 'lapValue', title: '目前趟次數值' },
    { id: 'lapLabel', title: '目前趟次標籤' },
    { id: 'speedValue', title: '估算速率數值' },
    { id: 'speedLabel', title: '估算速率標籤' },
    { id: 'profileTitle', title: '距離／速率曲線標題' },
    { id: 'profileBlock', title: '距離／速率雙曲線圖' },
    { id: 'footerBrand', title: '蕉流自潛設計' },
    { id: 'totalDistance', title: '總距離' },
    { id: 'averageSpeed', title: '平均速率' },
  ];
  /** Fields whose text changes with the video time. */
  const LIVE_IDS = new Set(['hudClock', 'distanceValue', 'elapsedValue', 'lapValue', 'speedValue']);
  const DISCIPLINES = ['DYN', 'DYNB', 'DNF'];
  const COUNTRIES = ['roc', 'hongkong', 'china', 'southkorea', 'malaysia', 'japan', 'chinesetaipei'];
  const FOOTER_TEXT = '蕉流自潛設計';
  const DEFAULT_POSITIONS = {
    hudBrand: { x: 18, y: 3 },
    hudClock: { x: 88, y: 3 },
    identityGroup: { x: 27, y: 76 },
    distanceValue: { x: 24, y: 18 },
    elapsedValue: { x: 62, y: 21 },
    elapsedLabel: { x: 62, y: 15 },
    lapValue: { x: 85, y: 21 },
    lapLabel: { x: 85, y: 15 },
    speedValue: { x: 82, y: 71 },
    speedLabel: { x: 82, y: 66 },
    profileTitle: { x: 30, y: 82 },
    profileBlock: { x: 50, y: 89 },
    footerBrand: { x: 17, y: 96 },
    totalDistance: { x: 83, y: 96 },
    averageSpeed: { x: 82, y: 60 },
  };
  const DEFAULT_VISIBILITY = {
    hudBrand: false, hudClock: false, identityGroup: true,
    distanceValue: true, elapsedValue: true,
    elapsedLabel: true, lapValue: true, lapLabel: true,
    speedValue: true, speedLabel: true, profileTitle: false,
    profileBlock: true, footerBrand: true, totalDistance: false,
    averageSpeed: false,
  };
  /** Settings schema for DSHud.makeSettingsModel (PoolHUDSettings.swift). */
  const HUD_SCHEMA = {
    storageKey: 'depthstudio.web.pool-hud-settings.v2',
    presetKeys: { 1: 'depthstudio.web.pool-hud-default-layout.v1', 2: 'depthstudio.web.pool-hud-layout-preset2.v1' },
    items: HUD_ITEMS,
    positions: DEFAULT_POSITIONS,
    visibility: DEFAULT_VISIBILITY,
    extraDefaults: { displayName: 'name', country: 'chinesetaipei', discipline: 'DYNB' },
    sanitizeExtra(r, src) {
      r.displayName = typeof src.displayName === 'string' ? Array.from(src.displayName).slice(0, 30).join('') : 'name';
      r.country = COUNTRIES.includes(src.country) ? src.country : 'chinesetaipei';
      r.discipline = DISCIPLINES.includes(src.discipline) ? src.discipline : 'DYNB';
    },
    originalColor(id) {
      return ['hudBrand', 'elapsedLabel', 'lapLabel', 'speedLabel', 'profileTitle', 'footerBrand', 'totalDistance', 'averageSpeed']
        .includes(id) ? 'muted' : 'white';
    },
  };

  /* ---------------- Distance / speed chart geometry (PoolProfileGeometry) ---------------- */

  class PoolProfileGeometry {
    constructor(timeline, width, height) {
      this.timeline = timeline;
      this.width = width;
      this.height = height;
      this.plot = { x: width * 0.12, y: height * 0.08, width: width * 0.76, height: height * 0.66 };
      this.plot.minX = this.plot.x; this.plot.maxX = this.plot.x + this.plot.width;
      this.plot.minY = this.plot.y; this.plot.maxY = this.plot.y + this.plot.height;
      this.plot.midY = this.plot.y + this.plot.height / 2;
    }
    /** Distance axis top: the final distance rounded up to a whole pool length. */
    get distanceLimit() {
      const t = this.timeline;
      return Math.max(t.poolLength, Math.ceil(t.finalDistance / t.poolLength - 1e-9) * t.poolLength);
    }
    /** Speed axis top, in 0.5 m/s steps with some headroom. */
    get speedLimit() { return Math.max(0.5, Math.ceil(this.timeline.maximumSpeed * 1.2 * 2) / 2); }
    xForTime(time) {
      const span = Math.max(0.001, this.timeline.totalTime);
      const fraction = clamp((time - this.timeline.startTime) / span, 0, 1);
      return this.plot.minX + fraction * this.plot.width;
    }
    yForDistance(distance) { return this.plot.maxY - clamp(distance / this.distanceLimit, 0, 1) * this.plot.height; }
    yForSpeed(speed) { return this.plot.maxY - clamp(speed / this.speedLimit, 0, 1) * this.plot.height; }
    /** At most about 400 points per curve. */
    static thinned(items, limit = 400) {
      if (items.length <= limit) return items;
      const stride = Math.ceil(items.length / limit);
      const result = [];
      for (let i = 0; i < items.length; i += stride) result.push(items[i]);
      result.push(items[items.length - 1]);
      return result;
    }
    get distancePoints() { return PoolProfileGeometry.thinned(this.timeline.distanceSeries).map((p) => ({ x: this.xForTime(p.time), y: this.yForDistance(p.distance) })); }
    get speedPoints() { return PoolProfileGeometry.thinned(this.timeline.speedSeries).map((p) => ({ x: this.xForTime(p.time), y: this.yForSpeed(p.speed) })); }
  }
  PoolProfileGeometry.gridFractions = [0.25, 0.5, 0.75, 1.0];

  return {
    POOL_LENGTHS, FINAL_DISTANCE_RANGE, HUD_ITEMS, LIVE_IDS, DISCIPLINES, COUNTRIES, FOOTER_TEXT,
    DEFAULT_POSITIONS, DEFAULT_VISIBILITY, HUD_SCHEMA,
    PoolSession, PoolTimeline, PoolTimelineError, PoolFormat, PoolProfileGeometry, PoolMotionSignal, STEP_DURATION,
    nodeTitle, formatFixed,
  };
});
