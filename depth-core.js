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
  const HUD_ITEMS = [
    { id: 'hudBrand', title: '品牌文字' },
    { id: 'hudClock', title: '影片時間' },
    { id: 'identityGroup', title: '姓名、國旗與潛水種類' },
    { id: 'depthValue', title: '即時深度數值與單位' },
    { id: 'elapsedValue', title: '潛水時間數值' },
    { id: 'elapsedLabel', title: '潛水時間標籤' },
    { id: 'tempValue', title: '水溫數值' },
    { id: 'tempLabel', title: '水溫標籤' },
    { id: 'speedValue', title: '深度變化速度數值' },
    { id: 'speedLabel', title: '深度變化速度標籤' },
    { id: 'profileTitle', title: '深度曲線標題' },
    { id: 'profileBlock', title: '深度曲線圖' },
    { id: 'depthGauge', title: '垂直深度指示計' },
    { id: 'footerBrand', title: '裝置名稱' },
    { id: 'maxDepth', title: '最大深度' },
  ];
  /** Shown only while the recorded dive covers the current video time. */
  const LIVE_IDS = new Set(['hudClock', 'depthValue', 'elapsedValue', 'elapsedLabel', 'tempValue', 'tempLabel', 'speedValue', 'speedLabel']);
  const DIVE_TYPES = ['CWTB', 'CNF', 'CWT', 'FIM', 'VWT', 'DPV'];
  const COUNTRIES = ['roc', 'hongkong', 'china', 'southkorea', 'malaysia', 'japan', 'chinesetaipei'];
  const HUD_SCHEMA = {
    storageKey: 'depthstudio.web.hud-settings.v2',
    presetKeys: { 1: 'depthstudio.web.hud-default-layout.v1', 2: 'depthstudio.web.hud-layout-preset2.v1' },
    items: HUD_ITEMS,
    positions: {
      hudBrand: { x: 16, y: 3 }, hudClock: { x: 88, y: 3 }, identityGroup: { x: 25, y: 76 },
      depthValue: { x: 20, y: 18 }, elapsedValue: { x: 55, y: 21 }, elapsedLabel: { x: 55, y: 15 },
      tempValue: { x: 82, y: 21 }, tempLabel: { x: 82, y: 15 }, speedValue: { x: 82, y: 71 },
      speedLabel: { x: 82, y: 78 }, profileTitle: { x: 30, y: 82 }, profileBlock: { x: 50, y: 89 },
      depthGauge: { x: 86, y: 46 }, footerBrand: { x: 17, y: 96 }, maxDepth: { x: 83, y: 96 },
    },
    visibility: {
      hudBrand: false, hudClock: false, identityGroup: true, depthValue: true, elapsedValue: true,
      elapsedLabel: true, tempValue: true, tempLabel: true, speedValue: true, speedLabel: true,
      profileTitle: false, profileBlock: true, depthGauge: true, footerBrand: false, maxDepth: false,
    },
    extraDefaults: { displayName: 'name', country: 'chinesetaipei', divingType: 'CWTB' },
    sanitizeExtra(r, src) {
      r.displayName = typeof src.displayName === 'string' ? Array.from(src.displayName).slice(0, 30).join('') : 'name';
      r.country = COUNTRIES.includes(src.country) ? src.country : 'chinesetaipei';
      r.divingType = DIVE_TYPES.includes(src.divingType) ? src.divingType : 'CWTB';
    },
    originalColor(id) {
      return ['hudBrand', 'elapsedLabel', 'tempLabel', 'speedLabel', 'profileTitle', 'footerBrand', 'maxDepth'].includes(id) ? 'muted' : 'white';
    },
  };

  const fixed = (v, d) => (Pool ? Pool.formatFixed(v, d) : Number(v).toFixed(d));
  const timeLabel = (s) => { const v = Math.max(0, Math.floor(s)); return pad2(Math.floor(v / 60)) + ':' + pad2(v % 60); };

  /** Text of each depth HUD field: static text, look name, live text from a reading, unit. */
  function textSpec(id, maximumDepth, deviceName) {
    switch (id) {
      case 'hudBrand': return { text: '● FREEDIVE / MISSION 02', look: 'brand' };
      case 'hudClock': return { text: '00:00', look: 'clock', live: (r) => timeLabel(r.elapsedSeconds) };
      case 'depthValue': return { text: '--.-', look: 'depthValue', live: (r) => fixed(r.depthMeters, 1), unit: 'M' };
      case 'elapsedValue': return { text: '--:--', look: 'value', live: (r) => timeLabel(r.elapsedSeconds) };
      case 'elapsedLabel': return { text: 'DIVE TIME', look: 'label' };
      case 'tempValue': return { text: '--', look: 'value', live: (r) => (r.temperatureCelsius === null || r.temperatureCelsius === undefined || !Number.isFinite(r.temperatureCelsius) ? '--' : fixed(r.temperatureCelsius, 1) + '°') };
      case 'tempLabel': return { text: 'WATER TEMP', look: 'label' };
      case 'speedValue': return { text: '0.0 m/s', look: 'speed', live: (r) => fixed(r.verticalSpeed ?? 0, 1) + ' m/s' };
      case 'speedLabel': return { text: 'DEPTH / SEC', look: 'label' };
      case 'profileTitle': return { text: 'DEPTH PROFILE  /  0 M ↓ MAX DEPTH', look: 'title' };
      case 'footerBrand': return { text: deviceName ? String(deviceName).toUpperCase() : 'DEPTH STUDIO', look: 'small' };
      case 'maxDepth': return { text: `MAX ${fixed(maximumDepth, 1)} M`, look: 'small' };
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
  /** DiveDataInterpolator: linear interpolation; null outside the recorded interval. */
  class Interpolator {
    constructor(samples) { this.samples = prepareSamples(samples); }
    speed(i) {
      const s = this.samples;
      if (s.length < 2 || i < 0 || i + 1 >= s.length) return null;
      return (s[i + 1].d - s[i].d) / (s[i + 1].t - s[i].t);
    }
    reading(t) {
      const s = this.samples;
      if (!Number.isFinite(t) || !s.length || t < s[0].t || t > s[s.length - 1].t) return null;
      const last = s[s.length - 1];
      const temp = (v) => (Number.isFinite(v) ? v : null);
      if (t === last.t) return { elapsedSeconds: t, depthMeters: last.d, temperatureCelsius: temp(last.temp), verticalSpeed: this.speed(s.length - 2) };
      let low = 0, high = s.length - 1;
      while (low + 1 < high) { const mid = (low + high) >> 1; if (s[mid].t <= t) low = mid; else high = mid; }
      const a = s[low], b = s[Math.min(low + 1, s.length - 1)];
      const f = (t - a.t) / (b.t - a.t);
      let tc;
      if (Number.isFinite(a.temp) && Number.isFinite(b.temp)) tc = a.temp + (b.temp - a.temp) * f;
      else tc = Number.isFinite(a.temp) ? a.temp : (Number.isFinite(b.temp) ? b.temp : null);
      return { elapsedSeconds: t, depthMeters: a.d + (b.d - a.d) * f, temperatureCelsius: tc, verticalSpeed: (b.d - a.d) / (b.t - a.t) };
    }
  }

  const DEMO_DEPTHS = [0, 2.3, 3, 3.3, 3.4, 3.9, 5, 5.7, 6.5, 7.7, 8.3, 8.8, 9.1, 9.9, 10.5, 11.2, 11.5, 11.9, 11.9, 11.9, 11.9, 11.2, 10.8, 10.1, 9.5, 8.8, 8.2, 7.5, 6.8, 5.9, 5.2, 4.3, 3.5, 2.7, 1.8, 0.9, 0];
  function demoRecord() {
    return {
      manufacturer: 'ATMOS', computerModel: 'ATMOS MISSION 2', serialNumber: null, dateTime: null,
      durationSeconds: 36, maximumDepthMeters: 11.9, averageDepthMeters: 6.9,
      samples: DEMO_DEPTHS.map((d, i) => ({ t: i, d, temp: 29.4 })),
    };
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
  class DepthProfileGeometry {
    constructor(samples, maximumDepth, w, h, unit) {
      this.samples = samples; this.maximumDepth = maximumDepth; this.w = w; this.h = h; this.unit = unit;
      this.plot = { x: w * 0.135, y: h * 0.06, width: w * 0.84, height: h * 0.70 };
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

  /* ---------------- Depth gauge geometry (DepthGauge.swift) ---------------- */
  const GAUGE_TABLE = [[10, 1], [20, 2], [30, 5], [40, 5], [50, 5], [60, 10], [80, 10], [100, 10], [120, 20], [150, 25], [200, 20], [300, 50]];
  function gaugeScale(maximumDepth) {
    const depth = Number.isFinite(maximumDepth) ? Math.max(0, maximumDepth) : 0;
    for (const [limit, step] of GAUGE_TABLE) if (depth <= limit + 1e-9) return { limit, step };
    const limit = Math.ceil(depth / 50) * 50;
    return { limit, step: Math.max(50, Math.ceil(limit / 100) * 10) };
  }
  class DepthGaugeGeometry {
    constructor(unit, maximumDepth) {
      this.unit = unit; this.maximumDepth = maximumDepth;
      this.factor = unit * 0.56 / 400;
      const d = (v) => v * this.factor;
      this.d = d;
      this.size = { width: d(170), height: d(400) };
      this.panel = { x: d(52), y: d(1), w: d(100), h: d(398) };
      this.panelCorner = d(14); this.panelBorderWidth = d(1.5);
      this.titleX = d(64); this.titleCenterY = d(18); this.titleFontSize = d(10); this.titleTracking = d(1.3);
      this.bar = { x: d(64), y: d(34), w: d(18), h: d(348) };
      this.barCorner = this.bar.w / 2; this.barBorderWidth = d(1);
      this.scaleTop = d(44); this.scaleBottom = d(372);
      this.tickStart = d(87); this.majorTickEnd = d(99); this.minorTickEnd = d(94);
      this.majorTickWidth = d(1.6); this.minorTickWidth = d(1);
      this.labelX = d(104); this.labelFontSize = d(23);
      this.badgeHeight = d(30); this.badgeBodyWidth = d(50); this.badgeTipLength = d(12); this.badgeCorner = d(6);
      this.badgeStrokeWidth = d(1.5); this.badgeFontSize = d(22);
      this.badgeTipX = this.bar.x + d(3);
      this.badgeWidth = this.badgeBodyWidth + this.badgeTipLength;
      this.scale = gaugeScale(maximumDepth);
    }
    y(depth) {
      const f = clamp((Number.isFinite(depth) ? depth : 0) / this.scale.limit, 0, 1);
      return this.scaleTop + f * (this.scaleBottom - this.scaleTop);
    }
    get majorDepths() { const { limit, step } = this.scale; const r = []; for (let i = 0; i <= Math.round(limit / step); i++) r.push(i * step); return r; }
    get minorDepths() { const { limit, step } = this.scale; return this.majorDepths.map((v) => v + step / 2).filter((v) => v < limit); }
    badgeText(depth) { return String(Math.round(Number.isFinite(depth) ? Math.max(0, depth) : 0)); }
    get maximumText() { return this.badgeText(this.maximumDepth); }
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
  };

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
    HUD_ITEMS, LIVE_IDS, DIVE_TYPES, COUNTRIES, HUD_SCHEMA, textSpec, timeLabel,
    Interpolator, prepareSamples, demoRecord, DEMO_DEPTHS,
    SYNC_MODES, MAXIMUM_EVENTS, SYNC_POINTS, LEVEL_TEXT, landmarks, SyncState, syncClock, signedSeconds, describeDelay, parseDelay, checkLevel,
    DepthProfileGeometry, DepthGaugeGeometry, gaugeScale, GAUGE_COLORS, sampleTimes, quantize,
  };
});
