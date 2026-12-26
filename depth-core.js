/*
 * Depth Studio Web — 深度潛水 data and sync (no DOM).
 *
 * Port of the iOS app 1.5.1: HUDSettings.swift (fields and defaults), DiveDataInterpolator.swift,
 * DiveSync.swift (智慧／進階／手動同步: data time = video time − delay), the depth profile geometry
 * of DiveHUDOverlay.swift, DepthGauge.swift (geometry) and the text specs of DiveVideoExporter.
 */
(function (root, factory) {
  const api = factory(root.DepthStudioPool || (typeof require === 'function' ? require('./pool-timeline.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DepthCore = api;
})(typeof self !== 'undefined' ? self : this, function (Pool) {
  'use strict';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const roundHalfAway = (v) => (v < 0 ? -Math.round(-v) : Math.round(v));
  const pad2 = (n) => String(n).padStart(2, '0');

  /* ---------------- HUD fields (HUDSettings.swift) ---------------- */
  /* 1.7: values and their labels are one block; brand text, video time, chart title, device name
     and maximum depth were removed (old settings drop them). */
  const HUD_ITEMS = [
    { id: 'identityGroup', title: '姓名、國旗與潛水種類' },
    { id: 'depthValue', title: '即時深度數值與單位' },
    { id: 'elapsedValue', title: '潛水時間（數值與標籤）' },
    { id: 'tempValue', title: '水溫（數值與標籤）' },
    { id: 'speedValue', title: '深度變化速度（數值與標籤）' },
    { id: 'profileBlock', title: '深度曲線圖' },
    { id: 'depthGauge', title: '垂直深度指示計' },
  ];
  /** Shown only while the recorded dive covers the current video time. */
  const LIVE_IDS = new Set(['depthValue', 'elapsedValue', 'tempValue', 'speedValue']);
  const DIVE_TYPES = ['CWTB', 'CNF', 'CWT', 'FIM', 'VWT', 'DPV'];
  /* 1.7.1: 「中華民國」 was removed; a saved 'roc' falls back to 中華台北. */
  const COUNTRIES = ['hongkong', 'china', 'southkorea', 'malaysia', 'japan', 'chinesetaipei'];
  /**
   * 1.9 (DepthProfileBox): the depth chart's own width and height as fractions of the frame, before
   * 字體大小 × 大小. Settings without them keep the size the chart always had (0.91 × 0.18), so the
   * old 大小 is not applied twice. One side may be 0.5–3 times its default.
   */
  const DepthProfileBox = {
    id: 'profileBlock',
    defaultWidth: 0.91, defaultHeight: 0.18, minimumFactor: 0.5, maximumFactor: 3,
    get widthRange() { return [this.defaultWidth * this.minimumFactor, this.defaultWidth * this.maximumFactor]; },
    get heightRange() { return [this.defaultHeight * this.minimumFactor, this.defaultHeight * this.maximumFactor]; },
    clampedWidth(v) { return Number.isFinite(v) ? clamp(v, ...this.widthRange) : this.defaultWidth; },
    clampedHeight(v) { return Number.isFinite(v) ? clamp(v, ...this.heightRange) : this.defaultHeight; },
    /** { width, height } fractions of a transform (the defaults when not set). */
    fractions(t) { return { width: this.clampedWidth(t && t.width), height: this.clampedHeight(t && t.height) }; },
    size(t, W, H) { const f = this.fractions(t); return { w: W * f.width, h: H * f.height }; },
    /** The default size: the label column and the time row keep it when the box is stretched. */
    reference(W, H) { return { w: W * this.defaultWidth, h: H * this.defaultHeight }; },
  };
  const HUD_SCHEMA = {
    storageKey: 'depthstudio.web.hud-settings.v2',
    presetKeys: { 1: 'depthstudio.web.hud-default-layout.v1', 2: 'depthstudio.web.hud-layout-preset2.v1' },
    items: HUD_ITEMS,
    // A value with its label is placed by the block's centre.
    positions: {
      identityGroup: { x: 25, y: 76 }, depthValue: { x: 20, y: 18 }, elapsedValue: { x: 55, y: 18 },
      tempValue: { x: 82, y: 18 }, speedValue: { x: 82, y: 74 }, profileBlock: { x: 50, y: 89 }, depthGauge: { x: 86, y: 46 },
    },
    visibility: { identityGroup: true, depthValue: true, elapsedValue: true, tempValue: true, speedValue: true, profileBlock: true, depthGauge: true },
    extraDefaults: { displayName: 'name', country: 'chinesetaipei', divingType: 'CWTB', gaugeMirrored: false, hidesAfterSurfacing: false, showsReelsSafeArea: false },
    sanitizeExtra(r, src) {
      r.displayName = typeof src.displayName === 'string' ? Array.from(src.displayName).slice(0, 30).join('') : 'name';
      r.country = COUNTRIES.includes(src.country) ? src.country : 'chinesetaipei';
      r.divingType = DIVE_TYPES.includes(src.divingType) ? src.divingType : 'CWTB';
      r.gaugeMirrored = src.gaugeMirrored === true; // 1.8 「左右鏡像」
      r.hidesAfterSurfacing = src.hidesAfterSurfacing === true; // 1.9 「出水後隱藏所有數據」
      r.showsReelsSafeArea = src.showsReelsSafeArea === true; // 1.9 「顯示 Reels 安全區」
    },
    /** 1.9: only the depth chart keeps its own width / height, within their limits. */
    sanitizeTransform(id, r, src) {
      if (id !== DepthProfileBox.id) return;
      if (typeof src.width === 'number' && Number.isFinite(src.width)) r.width = DepthProfileBox.clampedWidth(src.width);
      if (typeof src.height === 'number' && Number.isFinite(src.height)) r.height = DepthProfileBox.clampedHeight(src.height);
    },
    originalColor() { return 'white'; },
  };

  const fixed = (v, d) => (Pool ? Pool.formatFixed(v, d) : Number(v).toFixed(d));
  const timeLabel = (s) => { const v = Math.max(0, Math.floor(s)); return pad2(Math.floor(v / 60)) + ':' + pad2(v % 60); };

  /** Text of each depth HUD field: placeholder, look, live text, unit, and (1.7) its label. */
  function textSpec(id) {
    switch (id) {
      case 'depthValue': return { text: '--.-', look: 'depthValue', live: (r) => fixed(r.depthMeters, 1), unit: 'M', label: 'DEPTH', labelFirst: true };
      case 'elapsedValue': return { text: '--:--', look: 'value', live: (r) => timeLabel(r.elapsedSeconds), label: 'DIVE TIME', labelFirst: true };
      case 'tempValue': return { text: '--', look: 'value', live: (r) => (r.temperatureCelsius === null || r.temperatureCelsius === undefined || !Number.isFinite(r.temperatureCelsius) ? '--' : fixed(r.temperatureCelsius, 1) + '°'), label: 'WATER TEMP', labelFirst: true };
      case 'speedValue': return { text: '0.0 m/s', look: 'speed', live: (r) => HUDSpeedFormat.text(r.verticalSpeed), label: 'DEPTH / SEC', labelFirst: false };
      default: return null;
    }
  }

  /* ---------------- Dive data ---------------- */
  /** Sorted, validated samples: [{t, d, temp}]; throws on invalid data. */
  function prepareSamples(samples) {
    const sorted = samples.filter((s) => Number.isFinite(s.t) && Number.isFinite(s.d)).slice().sort((a, b) => a.t - b.t);
    if (!sorted.length) throw new Error('沒有可用的深度樣本。');
    return sorted;
  }
  /** Sorted by time; of samples with the same time the last one is kept (1.8). */
  function normalizedSamples(samples) {
    const sorted = samples.map((s, i) => [s, i]).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]).map((x) => x[0]);
    const out = [];
    for (const s of sorted) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.t - s.t) < 1e-9) out[out.length - 1] = s; else out.push(s);
    }
    return out;
  }
  /**
   * DiveDataInterpolator (1.8): linear depth and temperature; null outside the recorded interval.
   * Speed: each sample has a signed vertical speed — the source's own (`speed`) when it gives one,
   * otherwise from the slopes to its two neighbours weighted for uneven spacing (a smooth turn reads
   * 0); between samples the speed is interpolated linearly; across a gap of more than 10 s nothing
   * is invented (the plain depth change over the gap).
   */
  class Interpolator {
    constructor(samples) {
      this.samples = normalizedSamples(prepareSamples(samples));
      this.speeds = Interpolator.sampleSpeeds(this.samples);
    }
    static sampleSpeeds(s) {
      const gap = Interpolator.MAXIMUM_GAP;
      return s.map((here, i) => {
        if (Number.isFinite(here.speed)) return here.speed;
        if (s.length < 2) return 0;
        const before = i > 0 && here.t - s[i - 1].t <= gap;
        const after = i + 1 < s.length && s[i + 1].t - here.t <= gap;
        if (before && after) {
          const a = s[i - 1], b = s[i + 1];
          const h1 = here.t - a.t, h2 = b.t - here.t;
          const s1 = (here.d - a.d) / h1, s2 = (b.d - here.d) / h2;
          return (h2 * s1 + h1 * s2) / (h1 + h2);
        }
        if (before) return (here.d - s[i - 1].d) / (here.t - s[i - 1].t);
        if (after) return (s[i + 1].d - here.d) / (s[i + 1].t - here.t);
        return 0;
      });
    }
    reading(t) {
      const s = this.samples;
      if (!Number.isFinite(t) || !s.length || t < s[0].t || t > s[s.length - 1].t) return null;
      const last = s[s.length - 1];
      const temp = (v) => (Number.isFinite(v) ? v : null);
      if (s.length === 1 || t === last.t) {
        return { elapsedSeconds: t, depthMeters: last.d, temperatureCelsius: temp(last.temp), verticalSpeed: s.length === 1 ? null : this.speeds[s.length - 1] };
      }
      let low = 0, high = s.length - 1;
      while (low + 1 < high) { const mid = (low + high) >> 1; if (s[mid].t <= t) low = mid; else high = mid; }
      const a = s[low], b = s[low + 1];
      const interval = b.t - a.t;
      const f = interval > 0 ? (t - a.t) / interval : 0;
      let tc;
      if (Number.isFinite(a.temp) && Number.isFinite(b.temp)) tc = a.temp + (b.temp - a.temp) * f;
      else tc = Number.isFinite(a.temp) ? a.temp : (Number.isFinite(b.temp) ? b.temp : null);
      const speed = interval > Interpolator.MAXIMUM_GAP
        ? (b.d - a.d) / interval
        : this.speeds[low] + (this.speeds[low + 1] - this.speeds[low]) * f;
      return { elapsedSeconds: t, depthMeters: a.d + (b.d - a.d) * f, temperatureCelsius: tc, verticalSpeed: speed };
    }
  }
  Interpolator.MAXIMUM_GAP = 10;

  /** The HUD's 深度變化速度 (1.8): the speed without its sign, cut (not rounded) to one decimal. */
  const HUDSpeedFormat = {
    tenths(speed) { return Number.isFinite(speed) ? Math.floor(Math.abs(speed) * 10 + 1e-6) / 10 : 0; },
    text(speed) { return fixed(this.tenths(speed), 1) + ' m/s'; },
  };

  /** Water temperature in °C from a value and its unit (1.8): K, °F or °C; null outside −10…60 °C. */
  function waterCelsius(value, units) {
    if (!Number.isFinite(value)) return null;
    const key = String(units ?? '').toLowerCase().replace(/[°º]/g, '').trim();
    let c = value;
    if (key === 'k' || key === 'kelvin') c = value - 273.15;
    else if (key === 'f' || key === 'degf' || key === 'fahrenheit') c = (value - 32) * 5 / 9;
    return c >= -10 && c <= 60 ? c : null;
  }

  const DEMO_DEPTHS = [0, 2.3, 3, 3.3, 3.4, 3.9, 5, 5.7, 6.5, 7.7, 8.3, 8.8, 9.1, 9.9, 10.5, 11.2, 11.5, 11.9, 11.9, 11.9, 11.9, 11.2, 10.8, 10.1, 9.5, 8.8, 8.2, 7.5, 6.8, 5.9, 5.2, 4.3, 3.5, 2.7, 1.8, 0.9, 0];
  function demoRecord() {
    return {
      manufacturer: 'ATMOS', computerModel: 'ATMOS MISSION 2', serialNumber: null, dateTime: null,
      durationSeconds: 36, maximumDepthMeters: 11.9, averageDepthMeters: 6.9,
      samples: DEMO_DEPTHS.map((d, i) => ({ t: i, d, temp: 29.4 })),
    };
  }

  /* ---------------- Garmin session → single dives (DiveSession.swift, 1.7) ---------------- */
  const Splitter = {
    startDepth: 1.2, surfaceDepth: 0.6, minimumMaximumDepth: 2.0, minimumDuration: 5.0,
    /** Single dives of a record, or [] when it holds at most one dive (the record is used as is). */
    dives(record) {
      const samples = record.samples.filter((s) => Number.isFinite(s.t) && Number.isFinite(s.d)).slice().sort((a, b) => a.t - b.t);
      if (samples.length < 3) return [];
      const ranges = [];
      let start = null;
      samples.forEach((s, index) => {
        if (start === null && s.d >= this.startDepth) {
          let first = index;
          while (first > 0 && samples[first - 1].d >= this.surfaceDepth) first--;
          start = first;
        } else if (start !== null && s.d < this.surfaceDepth) {
          ranges.push([start, index - 1]);
          start = null;
        }
      });
      if (start !== null) ranges.push([start, samples.length - 1]);
      const kept = [];
      for (const [lo, hi] of ranges) {
        const maximum = Math.max(...samples.slice(lo, hi + 1).map((s) => s.d));
        const lower = Math.max(0, lo - 1), upper = Math.min(samples.length - 1, hi + 1);
        if (maximum >= this.minimumMaximumDepth && samples[upper].t - samples[lower].t >= this.minimumDuration) kept.push([lower, upper]);
      }
      if (kept.length < 2) return [];
      return kept.map(([lower, upper], i) => {
        const part = samples.slice(lower, upper + 1);
        const origin = part[0].t;
        const rebased = part.map((s) => ({ t: s.t - origin, d: s.d, temp: s.temp }));
        return {
          number: i + 1, startOffset: origin - samples[0].t,
          record: {
            ...record, dateTime: shiftDate(record.dateTime, origin - samples[0].t),
            durationSeconds: rebased[rebased.length - 1].t, maximumDepthMeters: Math.max(...rebased.map((s) => s.d)),
            averageDepthMeters: averageDepth(rebased), samples: rebased,
          },
        };
      });
    },
    /** The dive shown first: the deepest one. */
    defaultIndex(dives) {
      let best = 0;
      dives.forEach((d, i) => { if (d.record.maximumDepthMeters > dives[best].record.maximumDepthMeters) best = i; });
      return best;
    },
    /** 「第 3 潛・最大 23.4 m・01:12」 */
    title(dive) {
      const sec = Math.max(0, Math.round(dive.record.durationSeconds));
      return `第 ${dive.number} 潛・最大 ${fixed(dive.record.maximumDepthMeters, 1)} m・${pad2(Math.floor(sec / 60))}:${pad2(sec % 60)}`;
    },
  };
  /** Time-weighted average depth. */
  function averageDepth(samples) {
    if (samples.length < 2) return samples.length ? samples[0].d : 0;
    let area = 0, elapsed = 0;
    for (let i = 1; i < samples.length; i++) {
      const dt = samples[i].t - samples[i - 1].t;
      if (!(dt > 0)) continue;
      area += (samples[i - 1].d + samples[i].d) / 2 * dt; elapsed += dt;
    }
    return elapsed > 0 ? area / elapsed : samples.reduce((a, s) => a + s.d, 0) / samples.length;
  }
  function shiftDate(text, seconds) {
    if (!text) return text;
    const date = new Date(text);
    if (Number.isNaN(date.getTime())) return text;
    return new Date(date.getTime() + seconds * 1000).toISOString();
  }

  /* ---------------- Smart Sync (DiveSync.swift) ---------------- */
  const SYNC_MODES = [
    { id: 'smart', title: '智慧同步', english: 'Smart Sync',
      audience: '適合一般使用者，擁有完整下潛至上升過程的影片，只需設定抵達最大深度的時間，即可快速完成影片與潛水數據同步。' },
    { id: 'advanced', title: '進階同步', english: 'Advanced Sync',
      audience: '適合擁有完整下潛至上升影片，並希望更精確呈現潛水數據的使用者，可透過多個時間點驗證同步結果。' },
    { id: 'manual', title: '手動同步', english: 'Manual Sync',
      audience: '適合不完整的潛水影片，例如下潛途中開始錄影、出水前停止錄影，或需要手動微調影片與潛水數據的使用者。' },
  ];
  const MAXIMUM_EVENTS = [
    { id: 'firstArrival', title: '首次抵達最大深度' },
    { id: 'ascentStart', title: '開始上升（最大深度停留結束）' },
  ];
  const SYNC_POINTS = {
    descentStart: '開始下潛時間', maximum: '抵達最大深度時間', surface: '回到水面時間', point: '影片時間點',
  };

  /** DiveLogLandmarks: moments read from the samples as recorded (null if no real dive). */
  function landmarks(rawSamples) {
    const samples = rawSamples.filter((s) => Number.isFinite(s.t) && Number.isFinite(s.d)).slice().sort((a, b) => a.t - b.t);
    if (samples.length < 2) return null;
    const maximum = Math.max(...samples.map((s) => s.d));
    if (!(maximum > 0.5)) return null;
    const atMax = (s) => s.d >= maximum - 0.05;
    const firstIndex = samples.findIndex(atMax);
    if (firstIndex < 0) return null;
    let lastIndex = firstIndex;
    while (lastIndex + 1 < samples.length && atMax(samples[lastIndex + 1])) lastIndex++;
    const firstDeep = samples.findIndex((s) => s.d > 0.5);
    const after = samples.slice(lastIndex + 1).find((s) => s.d <= 0.5);
    const lm = {
      maximumDepth: maximum,
      firstMaximumTime: samples[firstIndex].t,
      lastMaximumTime: samples[lastIndex].t,
      descentStartTime: firstDeep > 0 ? samples[firstDeep - 1].t : null,
      surfaceTime: after ? after.t : null,
      firstSampleTime: samples[0].t,
      lastSampleTime: samples[samples.length - 1].t,
    };
    lm.holdDuration = lm.lastMaximumTime - lm.firstMaximumTime;
    lm.maximumTime = (event) => (event === 'ascentStart' ? lm.lastMaximumTime : lm.firstMaximumTime);
    return lm;
  }

  const rounded = (v) => roundHalfAway(v * 100) / 100;
  const preciseClock = (s) => (Pool ? Pool.PoolFormat.preciseClock(s) : String(s));
  /** mm:ss.s (negative times get a leading −). */
  const syncClock = (s) => (s < -0.049 ? '−' : '') + preciseClock(Math.abs(s));
  /** "+7.3 秒" / "−2.0 秒". */
  function signedSeconds(v) {
    const r = roundHalfAway(v * 10) / 10;
    if (Math.abs(r) < 0.05) return '0.0 秒';
    return (r > 0 ? '+' : '−') + fixed(Math.abs(r), 1) + ' 秒';
  }
  function describeDelay(delay) {
    const r = roundHalfAway(delay * 10) / 10;
    if (Math.abs(r) < 0.05) return '數據與影片同時開始（未偏移）';
    return r > 0 ? `數據延後 ${fixed(r, 1)} 秒顯示` : `數據提前 ${fixed(-r, 1)} 秒顯示`;
  }
  /** Typed offset: "+7.3", "-12", "7.3秒", "－2". */
  function parseDelay(text) {
    let c = String(text ?? '').normalize('NFKC');
    for (const r of ['秒', 's', 'S', ' ']) c = c.split(r).join('');
    c = c.replace(/−/g, '-').replace(/,/g, '.');
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(c)) return null;
    const v = Number(c);
    return Number.isFinite(v) && Math.abs(v) <= SyncState.inputLimit ? v : null;
  }
  function checkLevel(error) {
    const size = Math.abs(error);
    if (size <= 1 + 1e-9) return 'good';
    if (size <= 3 + 1e-9) return 'adjust';
    return 'recheck';
  }
  const LEVEL_TEXT = {
    good: '同步良好', adjust: '建議微調', recheck: '建議重新確認定位時間，或影片是否經過剪輯、變速',
    notSet: '未設定（選填）', noData: '手錶資料不足，無法驗證',
  };

  class SyncState {
    constructor(mode = 'smart') {
      this.mode = mode;
      this.maximumEvent = 'firstArrival';
      this.videoDescentStart = null; this.videoMaximum = null; this.videoSurface = null;
      this.pointVideoTime = null; this.pointWatchTime = null;
      this.delay = 0;
    }
    watchTime(videoTime) { return videoTime - this.delay; }
    videoTime(watchTime) { return watchTime + this.delay; }
    videoTimeOf(anchor) {
      return { descentStart: this.videoDescentStart, maximum: this.videoMaximum, surface: this.videoSurface, point: this.pointVideoTime }[anchor] ?? null;
    }
    computedDelay(lm) {
      if (this.videoMaximum === null || !lm) return null;
      return rounded(this.videoMaximum - lm.maximumTime(this.maximumEvent));
    }
    pendingCalculation(lm) {
      const c = this.computedDelay(lm);
      return c !== null && Math.abs(c - this.delay) > 0.004 ? c : null;
    }
    residual(lm) { const c = this.computedDelay(lm); return c === null ? null : rounded(c - this.delay); }
    problem(time, anchor, videoDuration) {
      if (!Number.isFinite(time) || time < 0) return '時間格式不正確。';
      if (videoDuration > 0 && time > videoDuration + 0.05) return `時間 ${syncClock(time)} 超過影片長度 ${syncClock(videoDuration)}。`;
      const { videoDescentStart: d, videoMaximum: m, videoSurface: s } = this;
      if (anchor === 'descentStart') {
        if (m !== null && time >= m) return `開始下潛時間必須早於抵達最大深度時間（${syncClock(m)}）。`;
        if (s !== null && time >= s) return '開始下潛時間必須早於回到水面時間。';
      } else if (anchor === 'maximum') {
        if (d !== null && time <= d) return `抵達最大深度時間必須晚於開始下潛時間（${syncClock(d)}）。`;
        if (s !== null && time >= s) return `抵達最大深度時間必須早於回到水面時間（${syncClock(s)}）。`;
      } else if (anchor === 'surface') {
        if (m !== null && time <= m) return `回到水面時間必須晚於抵達最大深度時間（${syncClock(m)}）。`;
        if (d !== null && time <= d) return '回到水面時間必須晚於開始下潛時間。';
      }
      return null;
    }
    set(anchor, time, lm) {
      const value = time === null || time === undefined ? null : rounded(Math.max(0, time));
      if (anchor === 'descentStart') this.videoDescentStart = value;
      else if (anchor === 'maximum') {
        this.videoMaximum = value;
        if (this.mode !== 'manual') {
          const c = this.computedDelay(lm);
          if (c !== null) this.delay = c; else if (value === null) this.delay = 0;
        }
      } else if (anchor === 'surface') this.videoSurface = value;
      else if (anchor === 'point') this.pointVideoTime = value;
    }
    setPointWatchTime(t) { this.pointWatchTime = t === null || t === undefined ? null : rounded(Math.max(0, t)); }
    setMaximumEvent(event, lm) {
      this.maximumEvent = event;
      if (this.mode !== 'manual') { const c = this.computedDelay(lm); if (c !== null) this.delay = c; }
    }
    select(mode) { this.mode = mode; }
    setDelay(v) { if (Number.isFinite(v)) this.delay = rounded(clamp(v, -SyncState.inputLimit, SyncState.inputLimit)); }
    nudge(step) { this.setDelay(this.delay + step); }
    applyCalculation(lm) { const c = this.computedDelay(lm); if (c === null) return false; this.delay = c; return true; }
    applyPoint() {
      if (this.pointVideoTime === null || this.pointWatchTime === null) return false;
      this.setDelay(this.pointVideoTime - this.pointWatchTime);
      return true;
    }
    reset() { const mode = this.mode; Object.assign(this, new SyncState(mode)); }
    checks(lm) {
      const check = (anchor, watch, video) => {
        if (video === null) return { anchor, watchTime: watch, videoTime: null, difference: null, error: null, level: 'notSet' };
        if (watch === null || watch === undefined) return { anchor, watchTime: null, videoTime: video, difference: null, error: null, level: 'noData' };
        const difference = rounded(video - watch);
        const error = rounded(difference - this.delay);
        return { anchor, watchTime: watch, videoTime: video, difference, error, level: checkLevel(error) };
      };
      return [
        check('descentStart', lm ? lm.descentStartTime : null, this.videoDescentStart),
        check('maximum', lm ? lm.maximumTime(this.maximumEvent) : null, this.videoMaximum),
        check('surface', lm ? lm.surfaceTime : null, this.videoSurface),
      ];
    }
  }
  SyncState.sliderRange = [-120, 120];
  SyncState.inputLimit = 3600;

  /* ---------------- Depth profile geometry ---------------- */
  /** 1.9: `reference` {w, h} is the chart's default size; the margins (labels) keep it when the box is stretched. */
  class DepthProfileGeometry {
    constructor(samples, maximumDepth, w, h, unit, reference = { w, h }) {
      this.samples = samples; this.maximumDepth = maximumDepth; this.w = w; this.h = h; this.unit = unit;
      this.plot = { x: reference.w * 0.135, y: reference.h * 0.06, width: Math.max(1, w - reference.w * 0.16), height: Math.max(1, h - reference.h * 0.30) };
      this.depthLabelX = reference.w * 0.06;
      this.timeLabelY = h - reference.h * 0.09;
      this.plot.minX = this.plot.x; this.plot.maxX = this.plot.x + this.plot.width;
      this.plot.minY = this.plot.y; this.plot.maxY = this.plot.y + this.plot.height;
      this.first = samples.length ? samples[0].t : 0;
      this.last = Math.max(samples.length ? samples[samples.length - 1].t : 0, this.first + 0.001);
      this.depthLimit = Math.max(10, Math.ceil(maximumDepth / 10) * 10);
      this.point = unit / 360;
      this.depthLabelFont = Math.max(7 * this.point, unit * 0.0218);
      this.timeLabelFont = Math.max(6 * this.point, unit * 0.0182);
    }
    get depthGrid() { const g = []; for (let d = 10; d <= this.depthLimit + 1e-9; d += 10) g.push(d); return g; }
    x(time) { return this.plot.minX + clamp((time - this.first) / (this.last - this.first), 0, 1) * this.plot.width; }
    y(depth) { return this.plot.minY + Math.max(0, depth) / this.depthLimit * this.plot.height; }
    get curve() { return this.samples.map((s) => ({ x: this.x(s.t), y: this.y(s.d) })); }
    timeLabel(part) { return timeLabel((this.last - this.first) * part / 3); }
  }

  /**
   * 1.9 (DepthProfileResize): the depth chart after dragging one of its handles, in settings terms.
   * `start` {scale, rotation, width?, height?} and `point` {x, y} (percent) at the start of the drag;
   * `frame` {w, h} and `translation` {x, y} in screen pixels. Returns { transform, point }.
   */
  const DepthProfileResize = {
    scaleRange: [0.3, 3],
    apply(engine, handle, start, point, translation, frame, fontScale) {
      if (!(frame.w > 0 && frame.h > 0 && fontScale > 0 && start.scale > 0)) return { transform: { ...start }, point: { ...point } };
      const B = DepthProfileBox, k = fontScale * start.scale;
      const base = B.size(start, frame.w, frame.h);
      const bound = (i) => ({ w: frame.w * B.widthRange[i] * k, h: frame.h * B.heightRange[i] * k });
      const r = engine.resize(handle, { w: base.w * k, h: base.h * k }, start.rotation, translation, bound(0), bound(1),
        this.scaleRange.map((v) => v / start.scale));
      const transform = { ...start };
      if (handle.dx && handle.dy) transform.scale = clamp(start.scale * r.factor, ...this.scaleRange);
      else if (handle.dx) transform.width = B.clampedWidth(r.size.w / (frame.w * k));
      else transform.height = B.clampedHeight(r.size.h / (frame.h * k));
      return { transform, point: { x: point.x + r.shift.x / frame.w * 100, y: point.y + r.shift.y / frame.h * 100 } };
    },
  };

  /* ---------------- 1.9 出水後隱藏所有數據 (DiveSurfacing.swift) ---------------- */
  const DiveSurfacing = {
    surfaceDepth: 0.5, holdSeconds: 1, descentDepth: Splitter.startDepth, frameTolerance: 1e-6,
    switchTitle: '出水後隱藏所有數據',
    unknownMessage: '尚未確認出水時間，請檢查同步或出水節點',
    help: '開啟後，從出水時間起整組 HUD 立即消失，影片與原音繼續播放；各欄位的顯示勾選不變。',
    /**
     * The surfacing in the log time of one dive: after a descent to at least 1.2 m and the deepest
     * point, the first sample at 0.5 m or shallower whose shallow stretch lasts at least 1 s or
     * reaches the end of the log. Only recorded samples count (a gap is never 0 m). Else null.
     */
    logTime(unsorted) {
      const s = unsorted.filter((x) => Number.isFinite(x.t) && Number.isFinite(x.d)).slice().sort((a, b) => a.t - b.t);
      if (s.length < 2) return null;
      let deepest = 0;
      s.forEach((x, i) => { if (x.d > s[deepest].d) deepest = i; });
      if (!(s[deepest].d >= this.descentDepth)) return null;
      for (let i = deepest + 1; i < s.length; i++) {
        if (s[i].d > this.surfaceDepth) continue;
        let last = i;
        while (last + 1 < s.length && s[last + 1].d <= this.surfaceDepth) last++;
        if (last === s.length - 1 || s[last].t - s[i].t >= this.holdSeconds - this.frameTolerance) return s[i].t;
        i = last;
      }
      return null;
    },
    /** The watch log's surfacing in video time (`delay`: video time − log time). */
    videoTime(samples, delay) { const t = this.logTime(samples); return t === null ? null : t + delay; },
    /** True when a frame at `time` is hidden by a surfacing at `from` (null: never). */
    hides(time, from) { return Number.isFinite(from) && Number.isFinite(time) && time >= from - this.frameTolerance; },
    /** "01:12.000" */
    clock(seconds) {
      const ms = Math.round(Math.abs(seconds) * 1000);
      return (seconds < -0.0005 ? '−' : '') + `${pad2(Math.floor(ms / 60000))}:${pad2(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
    },
  };

  /* ---------------- Depth gauge geometry (DepthGauge.swift) ---------------- */
  const GAUGE_TABLE = [[10, 1], [20, 2], [30, 5], [40, 5], [50, 5], [60, 10], [80, 10], [100, 10], [120, 20], [150, 25], [200, 20], [300, 50]];
  function gaugeScale(maximumDepth) {
    const depth = Number.isFinite(maximumDepth) ? Math.max(0, maximumDepth) : 0;
    for (const [limit, step] of GAUGE_TABLE) if (depth <= limit + 1e-9) return { limit, step };
    const limit = Math.ceil(depth / 50) * 50;
    return { limit, step: Math.max(50, Math.ceil(limit / 100) * 10) };
  }
  /**
   * Geometry in a 170 × 400 design box (DepthGauge.swift). 1.8: `mirrored` swaps everything
   * left-right (texts still read normally); 1.8.1: `declaredDepth` (「宣告 X m」, the scale covers
   * it too) and `earlyTurnDepth` (the yellow mark; passed only while it shows).
   */
  class DepthGaugeGeometry {
    constructor(unit, maximumDepth, options = {}) {
      this.unit = unit; this.maximumDepth = maximumDepth;
      this.mirrored = !!options.mirrored;
      this.factor = unit * 0.56 / 400;
      const d = (v) => v * this.factor;
      this.d = d;
      this.size = { width: d(170), height: d(400) };
      const W = this.size.width;
      const mx = (x) => (this.mirrored ? W - x : x);
      const mrect = (x, y, w, h) => (this.mirrored ? { x: W - x - w, y, w, h } : { x, y, w, h });
      this.panel = mrect(d(52), d(1), d(100), d(398));
      this.panelCorner = d(14); this.panelBorderWidth = d(1.5);
      this.titleX = mx(d(64)); this.titleCenterY = d(18); this.titleFontSize = d(10); this.titleTracking = d(1.3);
      this.bar = mrect(d(64), d(34), d(18), d(348));
      this.barCorner = this.bar.w / 2; this.barBorderWidth = d(1);
      this.scaleTop = d(44); this.scaleBottom = d(372);
      this.tickStart = mx(d(87)); this.majorTickEnd = mx(d(99)); this.minorTickEnd = mx(d(94));
      this.majorTickWidth = d(1.6); this.minorTickWidth = d(1);
      this.labelX = mx(d(104)); this.labelFontSize = d(23);
      this.badgeHeight = d(30); this.badgeBodyWidth = d(50); this.badgeTipLength = d(12); this.badgeCorner = d(6);
      this.badgeStrokeWidth = d(1.5); this.badgeFontSize = d(22);
      this.badgeWidth = this.badgeBodyWidth + this.badgeTipLength;
      /** x of the badge's point, just over the bar's edge (left edge; mirrored, right edge). */
      this.badgeTipX = this.mirrored ? this.bar.x + this.bar.w - d(3) : this.bar.x + d(3);
      this.badgeLeft = this.mirrored ? this.badgeTipX : this.badgeTipX - this.badgeWidth;
      const local = this.badgeBodyWidth / 2 + d(1);
      this.badgeTextX = this.mirrored ? this.badgeLeft + this.badgeWidth - local : this.badgeLeft + local;
      const declared = options.declaredDepth;
      this.declared = Number.isFinite(declared) && declared > 0 ? declared : null;
      this.scale = gaugeScale(Math.max(maximumDepth, this.declared ?? 0));
      const turn = options.earlyTurnDepth;
      this.earlyTurn = Number.isFinite(turn) && turn > 0 && turn <= this.scale.limit + 1e-9 ? turn : null;
    }
    y(depth) {
      const f = clamp((Number.isFinite(depth) ? depth : 0) / this.scale.limit, 0, 1);
      return this.scaleTop + f * (this.scaleBottom - this.scaleTop);
    }
    get majorDepths() { const { limit, step } = this.scale; const r = []; for (let i = 0; i <= Math.round(limit / step); i++) r.push(i * step); return r; }
    get minorDepths() { const { limit, step } = this.scale; return this.majorDepths.map((v) => v + step / 2).filter((v) => v < limit); }
    badgeText(depth) { return String(Math.round(Number.isFinite(depth) ? Math.max(0, depth) : 0)); }
    get maximumText() { return this.badgeText(this.maximumDepth); }
    /** x in the badge for an x of the normal (point on the right) layout. */
    badgeX(localX) { return this.mirrored ? this.badgeLeft + this.badgeWidth - localX : this.badgeLeft + localX; }
    /** The scale label that 「宣告 X m」 replaces (the same depth). */
    get hiddenLabelDepth() { const dd = this.declared; return dd === null ? null : (this.majorDepths.find((v) => Math.abs(v - dd) < 1e-6) ?? null); }
    declaredLine(depth) {
      const y = this.y(depth), d = this.d;
      return [{ x: this.mirrored ? this.bar.x + this.bar.w + d(2) : this.bar.x - d(2), y }, { x: this.majorTickEnd, y }];
    }
    declaredTextCenterY(depth) {
      const d = this.d, target = this.y(depth), clearance = d(20);
      const others = this.majorDepths.filter((v) => Math.abs(v - depth) >= 1e-6).map((v) => this.y(v));
      let center = target;
      if (others.length) {
        const nearest = others.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
        if (Math.abs(nearest - target) < clearance) {
          const direction = target >= nearest ? 1 : -1;
          center = nearest + direction * clearance;
          if (center > this.size.height - d(10) || center < d(10)) center = nearest - direction * clearance;
        }
      }
      return Math.min(this.size.height - d(10), Math.max(d(10), center));
    }
    /** The box of 「宣告 X m」: in the label column to the gauge's edge. */
    declaredTextBox(centerY) {
      const d = this.d, h = d(18);
      return this.mirrored
        ? { left: d(1), right: this.labelX, top: centerY - h / 2, bottom: centerY + h / 2 }
        : { left: this.labelX, right: this.size.width - d(1), top: centerY - h / 2, bottom: centerY + h / 2 };
    }
    declaredLeader(depth) {
      const textY = this.declaredTextCenterY(depth), depthY = this.y(depth);
      if (Math.abs(textY - depthY) <= 0.5) return null;
      const edge = this.mirrored ? this.labelX + this.d(2) : this.labelX - this.d(2);
      return [{ x: this.majorTickEnd, y: depthY }, { x: edge, y: textY }];
    }
    earlyTurnLine(depth) {
      const y = this.y(depth), d = this.d;
      return [{ x: this.mirrored ? this.bar.x + this.bar.w + d(4) : this.bar.x - d(4), y }, { x: this.majorTickEnd, y }];
    }
    /** Centre y of the tag: at its depth, or moved clear of the maximum-depth badge. */
    earlyTurnTagCenterY(depth) {
      const target = this.y(depth), maximumY = this.y(this.maximumDepth), h = this.badgeHeight;
      const clearance = h + this.d(4);
      let center = target;
      if (Math.abs(target - maximumY) < clearance) {
        const above = maximumY - clearance;
        center = above - h / 2 >= 0 ? above : maximumY + clearance;
      }
      return Math.min(this.size.height - h / 2, Math.max(h / 2, center));
    }
    earlyTurnLeader(depth) {
      const tagY = this.earlyTurnTagCenterY(depth), depthY = this.y(depth);
      if (Math.abs(tagY - depthY) <= 0.5) return null;
      return [{ x: this.badgeTipX, y: tagY }, { x: this.mirrored ? this.bar.x + this.bar.w : this.bar.x, y: depthY }];
    }
  }

  const GAUGE_COLORS = {
    panelFill: { red: 0.03, green: 0.09, blue: 0.17, alpha: 0.80 },
    panelBorder: { red: 0.50, green: 0.74, blue: 0.96, alpha: 0.60 },
    title: { red: 1, green: 1, blue: 1, alpha: 0.88 },
    label: { red: 1, green: 1, blue: 1, alpha: 1 },
    tick: { red: 1, green: 1, blue: 1, alpha: 0.85 },
    barStops: [[0, { red: 0.95, green: 0.98, blue: 1.0, alpha: 1 }], [0.4, { red: 0.55, green: 0.80, blue: 0.94, alpha: 1 }], [1, { red: 0.10, green: 0.27, blue: 0.42, alpha: 1 }]],
    barBorder: { red: 1, green: 1, blue: 1, alpha: 0.30 },
    currentFill: { red: 0.42, green: 0.86, blue: 0.98, alpha: 1 },
    currentStroke: { red: 0.04, green: 0.22, blue: 0.38, alpha: 1 },
    maximumFill: { red: 0.97, green: 0.98, blue: 1.0, alpha: 1 },
    maximumStroke: { red: 0.45, green: 0.58, blue: 0.72, alpha: 1 },
    badgeText: { red: 0.02, green: 0.09, blue: 0.18, alpha: 1 },
    declared: { red: 0.36, green: 0.88, blue: 0.86, alpha: 1 },
    earlyTurnFill: { red: 1.0, green: 0.82, blue: 0.10, alpha: 1 },
    earlyTurnStroke: { red: 0.30, green: 0.22, blue: 0.0, alpha: 1 },
    earlyTurnText: { red: 0.10, green: 0.07, blue: 0.0, alpha: 1 },
  };

  /* ---------------- 1.8 手動節點（無需手錶）(DiveManualNodes.swift) ---------------- */
  const DATA_SOURCES = [
    { id: 'watch', title: '手錶數據' },
    { id: 'manual', title: '手動節點（無需手錶）' },
  ];
  const MANUAL_REMINDER = '手動節點模式無須匯入手錶數據。HUD 的深度與速率僅依你輸入的最大深度和三個時間節點推算，可能與實際潛水情況有誤差。';
  const MANUAL_FIELDS = { maximumDepth: '實際最大深度', start: '開始下潛', bottom: '抵達最大深度', surface: '回到水面' };
  const roundedAway = (v) => roundHalfAway(v);
  /** 「30」, 「29.5」. */
  function depthString(depth) { return depth === roundedAway(depth) ? String(roundedAway(depth)) : fixed(depth, 1); }
  /** 「15」, 「15.5」 (seconds, to a tenth). */
  function secondsString(seconds) { const r = roundedAway(seconds * 10) / 10; return r === roundedAway(r) ? String(roundedAway(r)) : fixed(r, 1); }

  /** The real maximum depth D and the three video times (nulls while not set). */
  class ManualNodes {
    constructor(src = {}) {
      this.maximumDepth = src.maximumDepth ?? null;
      this.start = src.start ?? null; this.bottom = src.bottom ?? null; this.surface = src.surface ?? null;
      this.declaredText = src.declaredText ?? '';
    }
    copy(change) { return new ManualNodes({ ...this, ...change }); }
    time(field) { return this[field] ?? null; }
    /** What is missing or wrong: D a finite number above 0, and 0 ≤ t₀ < t₁ < t₂ ≤ the video's length. */
    problems(videoDuration) {
      const result = [];
      const depth = this.maximumDepth;
      if (depth !== null) {
        if (!(Number.isFinite(depth) && depth > 0)) result.push({ field: 'maximumDepth', message: '最大深度須為大於 0 的數字。' });
      } else result.push({ field: 'maximumDepth', message: '請輸入實際最大深度（公尺）。' });
      const duration = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : null;
      for (const field of ['start', 'bottom', 'surface']) {
        const value = this.time(field), title = MANUAL_FIELDS[field];
        if (value === null) { result.push({ field, message: `請標記或輸入「${title}」的時間。` }); continue; }
        if (!Number.isFinite(value) || value < 0) result.push({ field, message: `「${title}」的時間不可小於 0。` });
        else if (duration !== null && value > duration + 1e-6) result.push({ field, message: `「${title}」超過影片長度 ${timeLabel(duration)}。` });
      }
      const { start: t0, bottom: t1, surface: t2 } = this;
      if (t0 !== null && t1 !== null && Number.isFinite(t0) && Number.isFinite(t1) && !(t0 < t1)) result.push({ field: 'bottom', message: '「抵達最大深度」必須晚於「開始下潛」。' });
      if (t1 !== null && t2 !== null && Number.isFinite(t1) && Number.isFinite(t2) && !(t1 < t2)) result.push({ field: 'surface', message: '「回到水面」必須晚於「抵達最大深度」。' });
      return result;
    }
    /** The worked-out dive, or null while anything is missing or wrong. */
    profile(videoDuration) {
      if (this.problems(videoDuration).length) return null;
      return new ManualProfile(this.maximumDepth, this.start, this.bottom, this.surface);
    }
  }

  /**
   * Depth and speed of a manual-node dive at a video time. Each part (down t₀→t₁, up t₁→t₂) uses
   * its progress u with F(u) = u − 0.10·sin(2πu)/(2π); speed (D / part's seconds)·(1 − 0.10·cos(2πu)).
   */
  class ManualProfile {
    constructor(maximumDepth, start, bottom, surface) {
      this.maximumDepth = maximumDepth; this.start = start; this.bottom = bottom; this.surface = surface;
    }
    static progress(u) { const x = clamp(u, 0, 1); return x - ManualProfile.WOBBLE * Math.sin(2 * Math.PI * x) / (2 * Math.PI); }
    static speedFactor(u) { return 1 - ManualProfile.WOBBLE * Math.cos(2 * Math.PI * clamp(u, 0, 1)); }
    get descentSeconds() { return this.bottom - this.start; }
    get ascentSeconds() { return this.surface - this.bottom; }
    depth(t) {
      if (!Number.isFinite(t) || t < this.start || t > this.surface) return null;
      if (t <= this.bottom) return this.maximumDepth * ManualProfile.progress((t - this.start) / this.descentSeconds);
      return this.maximumDepth * (1 - ManualProfile.progress((t - this.bottom) / this.ascentSeconds));
    }
    speed(t) {
      if (!Number.isFinite(t) || t < this.start || t > this.surface) return null;
      if (Math.abs(t - this.bottom) < 1e-9) return 0;
      if (t < this.bottom) return this.maximumDepth / this.descentSeconds * ManualProfile.speedFactor((t - this.start) / this.descentSeconds);
      return -this.maximumDepth / this.ascentSeconds * ManualProfile.speedFactor((t - this.bottom) / this.ascentSeconds);
    }
    /** The dive as a log: samples every 0.1 s from t₀ (log time 0) to t₂, plus the exact turn and surface. */
    get record() {
      if (this._record) return this._record;
      const times = [];
      for (let i = 0, t = this.start; t < this.surface; i++, t = this.start + i * ManualProfile.STEP) times.push(t);
      times.push(this.bottom, this.surface);
      const unique = [...new Set(times.map((t) => roundedAway(t * 1e6) / 1e6))].sort((a, b) => a - b);
      const samples = unique.map((t) => ({ t: t - this.start, d: Math.max(0, this.depth(t) ?? 0), temp: null, speed: this.speed(t) ?? 0 }));
      this._record = {
        manufacturer: null, computerModel: '手動節點（推算）', serialNumber: null, dateTime: null,
        durationSeconds: this.surface - this.start, maximumDepthMeters: this.maximumDepth, averageDepthMeters: averageDepth(samples), samples,
      };
      return this._record;
    }
    /** Log time = video time − t₀ (the sync's delay is t₀). */
    get delay() { return this.start; }
    get averageSpeeds() { return averageSpeeds(this.maximumDepth, this.start, this.bottom, this.surface); }
  }
  ManualProfile.WOBBLE = 0.10;
  ManualProfile.STEP = 0.1;

  /** 下潛、上升、整體平均速率: D/(t₁−t₀), D/(t₂−t₁), 2D/(t₂−t₀); null where the times are missing. */
  function averageSpeeds(depth, start, bottom, surface) {
    const rate = (distance, from, to) => (Number.isFinite(distance) && distance > 0 && Number.isFinite(from) && Number.isFinite(to) && to > from ? distance / (to - from) : null);
    return { descent: rate(depth, start, bottom), ascent: rate(depth, bottom, surface), overall: rate(Number.isFinite(depth) ? 2 * depth : null, start, surface) };
  }
  /** From a watch log: start of the descent, first arrival at the maximum and return to the surface. */
  function logAverageSpeeds(lm) {
    return lm ? averageSpeeds(lm.maximumDepth, lm.descentStartTime, lm.firstMaximumTime, lm.surfaceTime) : averageSpeeds(null, null, null, null);
  }
  /** "1.5 m/s" or "—". */
  function averageSpeedText(speed) { return Number.isFinite(speed) ? fixed(roundedAway(speed * 10) / 10, 1) + ' m/s' : '—'; }

  /* ---------------- 1.8.1 宣告深度與 Early Turn (EarlyTurn.swift) ---------------- */
  /** A typed depth: { kind: 'empty' | 'depth' | 'invalid', value }. */
  function depthEntry(text) {
    const t = String(text ?? '').normalize('NFKC').trim().replace(/,/g, '.').replace(/m/gi, '').trim();
    if (!t) return { kind: 'empty', value: null };
    const v = /^[+]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
    if (!Number.isFinite(v) || v <= 0) return { kind: 'invalid', value: null };
    return { kind: 'depth', value: v };
  }
  /** 「20 m」, 「29.9 m」, 「29.95 m」. */
  function depthText(depth) {
    const r = roundedAway(depth * 100) / 100;
    if (r === roundedAway(r)) return `${roundedAway(r)} m`;
    return fixed(r, 2).replace(/0+$/, '') + ' m';
  }
  const NO_PLAN = { declaredDepth: null, turnDepth: null, turnLogTime: null, messages: [] };
  /** Whether the yellow mark shows for a reading (from the turn to the end of the dive). */
  function showsTurn(plan, reading) {
    return !!(plan && reading && plan.turnDepth !== null && plan.turnLogTime !== null && reading.elapsedSeconds >= plan.turnLogTime - 1e-6);
  }
  /** The first log time the descent reaches `depth` (interpolated); null if it never gets there. */
  function firstReach(depth, unsorted) {
    if (!unsorted.length) return null;
    const s = normalizedSamples(unsorted);
    let deepest = 0;
    s.forEach((x, i) => { if (x.d > s[deepest].d) deepest = i; });
    if (s[deepest].d < depth - 1e-9) return null;
    for (let i = 0; i <= deepest; i++) {
      if (s[i].d < depth - 1e-9) continue;
      if (i === 0) return s[0].t;
      const a = s[i - 1], b = s[i];
      const span = b.d - a.d;
      if (span <= 0) return b.t;
      return a.t + (b.t - a.t) * clamp((depth - a.d) / span, 0, 1);
    }
    return null;
  }
  /** The watch log: the declared depth as typed; the Early Turn from the first moment the descent reaches it. */
  function watchPlan(declaredText, earlyTurnText, samples) {
    const plan = { declaredDepth: null, turnDepth: null, turnLogTime: null, messages: [] };
    const declared = depthEntry(declaredText), early = depthEntry(earlyTurnText);
    if (declared.kind === 'depth') plan.declaredDepth = declared.value;
    else if (declared.kind === 'invalid') plan.messages.push('宣告深度須為大於 0 的數字（公尺），請修正。');
    if (early.kind === 'invalid') plan.messages.push('Early Turn 深度須為大於 0 的數字（公尺），請修正；目前不顯示黃色標記。');
    else if (early.kind === 'depth') {
      const turn = early.value;
      const time = firstReach(turn, samples);
      if (plan.declaredDepth !== null && turn >= plan.declaredDepth) {
        plan.messages.push(`Early Turn 深度應小於宣告深度 ${depthText(plan.declaredDepth)}；目前不顯示黃色標記。`);
      } else if (time !== null) {
        plan.turnDepth = turn; plan.turnLogTime = time;
        const deepest = Math.max(0, ...samples.map((x) => x.d));
        if (deepest > turn + 0.3) plan.messages.push(`錶檔在 ${depthText(turn)} 之後繼續下潛到 ${depthText(roundedAway(deepest * 10) / 10)}，請核對 Early Turn 深度（仍依錶檔播放）。`);
      } else {
        plan.messages.push(`本潛次未達設定深度（Early Turn ${depthText(turn)}），不顯示黃色標記。`);
      }
    }
    return plan;
  }
  /** The manual nodes: when the real maximum is less than the declared depth, the mark is at the real maximum from the deepest node. */
  function manualPlan(declaredText, profile) {
    const declared = depthEntry(declaredText);
    if (declared.kind === 'invalid') return { ...NO_PLAN, messages: ['宣告深度須為大於 0 的數字（公尺），請修正。'] };
    if (declared.kind === 'empty') return NO_PLAN;
    const dd = declared.value;
    if (!profile) return { ...NO_PLAN, declaredDepth: dd };
    if (profile.maximumDepth < dd) {
      return { declaredDepth: dd, turnDepth: profile.maximumDepth, turnLogTime: profile.bottom - profile.start,
        messages: [`實際最大深度 ${depthText(profile.maximumDepth)} 小於宣告深度 ${depthText(dd)}：在最深節點顯示 Early Turn。`] };
    }
    return { ...NO_PLAN, declaredDepth: dd, messages: ['實際最大深度已達宣告深度，不顯示 Early Turn。'] };
  }

  /** Export sample times: start, start + step, … (multiplication, no drift), then end. */
  function sampleTimes(start, end, step) {
    const times = [];
    if (!(end > start)) return [start];
    const count = Math.floor((end - start) / step + 1e-9);
    for (let i = 0; i <= count; i++) times.push(start + i * step);
    if (end - times[times.length - 1] > 1e-6) times.push(end);
    return times;
  }
  /** The value of a discrete track at `time`: the sample time at or before it. */
  function quantize(time, times) {
    if (!times.length || time <= times[0]) return times[0];
    let low = 0, high = times.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (times[mid] <= time) low = mid; else high = mid - 1; }
    return times[low];
  }

  return {
    HUD_ITEMS, LIVE_IDS, DIVE_TYPES, COUNTRIES, HUD_SCHEMA, textSpec, timeLabel, Splitter, averageDepth,
    LARGE_IDS: new Set(['profileBlock', 'depthGauge']),
    Interpolator, prepareSamples, demoRecord, DEMO_DEPTHS,
    SYNC_MODES, MAXIMUM_EVENTS, SYNC_POINTS, LEVEL_TEXT, landmarks, SyncState, syncClock, signedSeconds, describeDelay, parseDelay, checkLevel,
    DepthProfileGeometry, DepthGaugeGeometry, gaugeScale, GAUGE_COLORS, sampleTimes, quantize,
    // 1.8 / 1.8.1
    normalizedSamples, HUDSpeedFormat, waterCelsius, DATA_SOURCES, MANUAL_REMINDER, MANUAL_FIELDS, depthString, secondsString,
    ManualNodes, ManualProfile, averageSpeeds, logAverageSpeeds, averageSpeedText,
    depthEntry, depthText, NO_PLAN, showsTurn, firstReach, watchPlan, manualPlan,
    // 1.9
    DepthProfileBox, DepthProfileResize, DiveSurfacing,
  };
});
