/*
 * Depth Studio Web — 深度潛水 screen (app 1.5.1 ContentView + DiveSyncPanel).
 * 01 匯入素材 → 影像與 HUD 預覽 → 02 潛水紀錄摘要與時間同步 → 03 外觀 → 04 顯示 → 05 姓名 → 06 輸出.
 */
(function () {
  'use strict';
  const H = window.DSHud, D = window.DepthCore, P = window.DepthStudioPool;
  const { Studio, el, flagImage } = window.DSStudio;
  const $ = (id) => document.getElementById(id);
  const model = H.makeSettingsModel(D.HUD_SCHEMA);

  /* ---------- settings (first use: take the V8.18 web name/flag if present) ---------- */
  function initialSettings() {
    const saved = model.load();
    if (saved) return saved;
    const s = model.builtIn();
    const legacy = H.readJSON('depthstudio_identity_v2');
    if (legacy && typeof legacy === 'object') {
      if (typeof legacy.name === 'string' && legacy.name.trim()) s.displayName = legacy.name;
      if (D.COUNTRIES.includes(legacy.country)) s.country = legacy.country;
      if (Number.isFinite(Number(legacy.scale))) s.identityScale = Number(legacy.scale) / 100;
      if (D.DIVE_TYPES.includes(legacy.divingType)) s.divingType = legacy.divingType;
    }
    return model.merge(s);
  }

  /* ---------- state ---------- */
  let record = D.demoRecord();
  let samples = D.prepareSamples(record.samples);
  let interpolator = new D.Interpolator(samples);
  let lm = D.landmarks(samples);
  let samplesKey = 'demo';
  let sessionDives = [];
  let selectedDive = 0;
  let logFileName = 'V8.18 示範資料';
  const sync = new D.SyncState();
  // 1.8: 02 data source; the manual nodes and the watch log's 宣告深度／Early Turn (1.8.1).
  let dataSource = 'watch';
  let manualNodes = new D.ManualNodes();
  const watchTurn = { declaredText: '', earlyTurnText: '' };
  let manualCache = { key: null, profile: null, interpolator: null };
  let planCache = { key: null, plan: D.NO_PLAN };
  let errorMessage = null;
  let statusMessage = '已載入示範潛水資料。請匯入影片及你的 FIT／UDDF 紀錄。';
  let syncMessage = null, syncMessageError = false;
  let pickingWatchPoint = false;
  let frameDuration = null;
  let thumbnails = [];
  // Preview fields: at most 160 entries / 10 MP (about 40 MB of canvas memory).
  const fieldCache = new H.FieldCache(160, 10e6);
  window.addEventListener('ds-canvas-pressure', () => fieldCache.clear());

  /* ---------- 1.9 (V2 item 02): 出水後隱藏所有數據 ---------- */
  let surfacingCache = { samples: null, time: null };
  /** The surfacing in video time: the shown dive through the current sync, or the 「回到水面」 node; null when unknown. */
  function surfacingTime() {
    if (dataSource === 'manual') { const profile = manualProfile(); return profile ? profile.surface : null; }
    if (surfacingCache.samples !== samples) surfacingCache = { samples, time: D.DiveSurfacing.logTime(samples) };
    return surfacingCache.time === null ? null : surfacingCache.time + sync.delay;
  }
  /** From this video time on the whole HUD is hidden (preview and export); null: never. */
  const hudHideTime = () => (studio.settings.hidesAfterSurfacing ? surfacingTime() : null);

  const maximumDepth = () => (Number.isFinite(record.maximumDepthMeters) ? record.maximumDepthMeters : Math.max(...samples.map((s) => s.d), 10));
  const deviceName = () => record.computerModel || 'DEPTH STUDIO';

  /** The manual nodes' worked-out dive (null while incomplete or invalid, or in 手錶數據). */
  function manualProfile() {
    if (dataSource !== 'manual') return null;
    const duration = videoDuration();
    const key = JSON.stringify([manualNodes.maximumDepth, manualNodes.start, manualNodes.bottom, manualNodes.surface, duration]);
    if (manualCache.key !== key) {
      const profile = manualNodes.profile(duration);
      manualCache = { key, profile, interpolator: profile ? new D.Interpolator(profile.record.samples) : null };
    }
    return manualCache.profile;
  }
  /** What the HUD, chart, gauge and export show (1.8): the watch log, or the manual nodes' dive. */
  function hudSource() {
    if (dataSource === 'manual') {
      const profile = manualProfile();
      const pk = `m|${manualCache.key}|${manualNodes.declaredText}`;
      if (planCache.key !== pk) planCache = { key: pk, plan: D.manualPlan(manualNodes.declaredText, profile) };
      return {
        samples: profile ? manualCache.interpolator.samples : [], interpolator: manualCache.interpolator, delay: profile ? profile.delay : 0,
        maximumDepth: profile ? profile.maximumDepth : 10, samplesKey: `manual|${manualCache.key}`, plan: planCache.plan,
        hiddenIds: new Set(['tempValue']), deviceName: '手動節點（推算）',
      };
    }
    const pk = `w|${samplesKey}|${watchTurn.declaredText}|${watchTurn.earlyTurnText}`;
    if (planCache.key !== pk) planCache = { key: pk, plan: D.watchPlan(watchTurn.declaredText, watchTurn.earlyTurnText, samples) };
    return { samples, interpolator, delay: sync.delay, maximumDepth: maximumDepth(), samplesKey, plan: planCache.plan, hiddenIds: null, deviceName: deviceName() };
  }

  const studio = new Studio({
    prefix: 'depth', model, settings: initialSettings(), initialSelected: 'depthValue',
    emptyTitle: '匯入潛水影片以開始預覽',
    typeKey: 'divingType', typeTitle: '潛水種類', typeOptions: D.DIVE_TYPES, typeInIdentity: true,
    identityScaleTitle: '姓名、國旗與潛水種類共同大小',
    identityNote: '國旗、姓名及潛水種類會作為同一組一起移動、縮放與旋轉。',
    keepOnReset: () => ({}),
    onStatus: (t) => setStatus(t),
    onTime: () => { renderTimeReadouts(); if (sync.mode === 'manual') drawTimeline(); },
    onVideoReady: () => { renderSync(); renderAll(); },
    onVideoError: () => { errorMessage = '此瀏覽器無法播放這個影片檔，請改用 MP4（H.264／HEVC）或 MOV 影片。'; renderStatus(); },
    previewRenderer: (st) => {
      const src = hudSource();
      const reading = !src.interpolator ? null : (st.videoFile ? src.interpolator.reading(st.currentTime - src.delay) : src.interpolator.reading(11.8));
      return window.DepthHud.makeRenderer(st.settings, {
        samples: src.samples, samplesKey: src.samplesKey, maximumDepth: src.maximumDepth, deviceName: src.deviceName, reading, cache: fieldCache,
        flag: flagImage(st.settings.country, () => st.requestDraw()), plan: src.plan, hiddenIds: src.hiddenIds, maxChartPixels: 8e6,
      });
    },
    hidesHud: (st) => !!st.videoFile && D.DiveSurfacing.hides(st.currentTime, hudHideTime()),
    resizer: { id: D.DepthProfileBox.id, apply: (handle, transform, point, translation, frame, fontScale) => D.DepthProfileResize.apply(H.HUDResize, handle, transform, point, translation, frame, fontScale) },
    extraSwitches: () => [
      el('label', { class: 'toggle-row' }, el('input', { type: 'checkbox', id: 'depthHideAfterSurfacing', onchange: (e) => studio.setSetting('hidesAfterSurfacing', e.target.checked) }),
        el('span', { text: D.DiveSurfacing.switchTitle })),
      el('p', { class: 'sub tight help', text: D.DiveSurfacing.help }),
      el('p', { class: 'sub tight', id: 'depthSurfacingTime', hidden: true }),
      el('p', { class: 'warn-text', id: 'depthSurfacingUnknown', hidden: true, text: `⚠︎ ${D.DiveSurfacing.unknownMessage}` }),
    ],
    onRefresh: () => { renderGaugeOptions(); renderSurfacing(); },
    exportJob: () => exportJob(),
    afterExport: () => renderAll(),
  });

  /* ---------- markup ---------- */
  function panel(title, subtitle, id) {
    const body = el('div', { class: 'panel-body' });
    const node = el('div', { class: 'panel', id }, el('div', { class: 'panel-title-row' }, el('h2', { text: title }), /^0[2-5] \//.test(title) ? studio.floatingButton() : null), subtitle ? el('p', { class: 'sub tight help', text: subtitle }) : null, body);
    return { node, body };
  }
  function build() {
    const left = $('depthLeft');
    studio.buildLeft(left);
    const right = $('depthRight');
    // 01
    const p1 = panel('01 / 匯入素材', '支援 MP4／MOV 影片、ATMOS UDDF 及 Garmin FIT。', 'depthImportPanel');
    p1.body.append(
      el('div', { class: 'import-grid' },
        el('label', { class: 'import-card', for: 'depthLogFile' }, el('span', { class: 'ic', text: '〰' }), el('b', { text: '匯入潛水紀錄' }),
          el('span', { class: 'sub', id: 'depthLogName', text: 'Garmin FIT / ATMOS UDDF' }),
          el('input', { id: 'depthLogFile', type: 'file', accept: '.uddf,.xml,.fit,application/xml,text/xml', onchange: (e) => importLog(e.target.files && e.target.files[0]) })),
        el('label', { class: 'import-card', for: 'depthVideoFile' }, el('span', { class: 'ic', text: '▶' }), el('b', { text: '匯入潛水影片' }),
          el('span', { class: 'sub', id: 'depthVideoName', text: 'MP4 / MOV' }),
          el('input', { id: 'depthVideoFile', type: 'file', accept: 'video/*', onchange: (e) => importVideo(e.target.files && e.target.files[0]) }))),
      el('div', { class: 'actions' }, el('button', { type: 'button', class: 'secondary', id: 'depthLoadDemo', onclick: loadDemo }, '載入示範資料')),
      el('p', { class: 'sub help', text: '支援 ATMOS UDDF，以及 Garmin Dive／Garmin Connect 匯出的潛水 FIT；一個 FIT 含多次下潛時會自動分潛，可在 02 選擇。' }));
    // 02
    const p2 = panel('02 / 潛水紀錄摘要與時間同步', '選擇同步模式，一邊看影片一邊擷取時間點。', 'depthSyncPanel');
    p2.body.append(el('div', { id: 'depthSourcePicker' }), buildManualPanel(),
      el('details', { class: 'summary-details', id: 'depthSummary' }, el('summary', { id: 'depthSummaryLine' }), el('div', { id: 'depthSummaryBody' })),
      buildTurnFields(), el('div', { id: 'depthSyncBody' }));
    // 03–06
    const p3 = panel('03 / HUD 外觀與自由排版', '每個欄位可獨立移動、縮放與旋轉。', 'depthAppearancePanel');
    studio.buildAppearance(p3.body);
    // 1.8 「左右鏡像」 of the depth gauge (shown while it is the selected item).
    const mirror = el('input', { type: 'checkbox', id: 'depthGaugeMirror', onchange: (e) => studio.setSetting('gaugeMirrored', e.target.checked) });
    const options = el('label', { class: 'toggle-row gauge-options', id: 'depthGaugeOptions', hidden: true }, mirror, el('span', { text: '⇋ 左右鏡像（垂直深度指示計）' }));
    const itemField = p3.body.querySelector('#depthItemSelect');
    if (itemField && itemField.closest('.field')) itemField.closest('.field').after(options); else p3.body.prepend(options);
    const p4 = panel('04 / HUD 資訊顯示與隱藏', '單獨隱藏不會影響其他資訊欄位。', 'depthVisibilityPanel');
    studio.buildVisibility(p4.body);
    const p5 = panel('05 / 姓名與國家旗幟', '支援七個國家／地區及六種潛水種類。', 'depthIdentityPanel');
    studio.buildIdentity(p5.body);
    const p6 = panel('06 / 輸出影片', null, 'depthExportPanel');
    studio.buildExport(p6.body, '依來源影片的畫質輸出新的 MP4，依選擇的版型裁切，保留來源影像與音訊。');
    right.append(p1.node, p2.node, p3.node, p4.node, p5.node, p6.node);
  }

  /* ---------- status ---------- */
  function setStatus(text) { statusMessage = text; studio.statusBox.textContent = text; renderStatus(); }
  function renderStatus() {
    studio.errorBox.hidden = !errorMessage;
    studio.errorBox.textContent = errorMessage || '';
    if (!studio.statusBox.textContent) studio.statusBox.textContent = statusMessage;
  }

  /* ---------- summary ---------- */
  function renderSummary() {
    const max = Number.isFinite(record.maximumDepthMeters) ? record.maximumDepthMeters : Math.max(...samples.map((s) => s.d));
    const duration = Number.isFinite(record.durationSeconds) ? record.durationSeconds : samples[samples.length - 1].t;
    $('depthSummaryLine').textContent = `潛水紀錄摘要：最大深度 ${P.formatFixed(max, 1)} m｜潛水時間 ${D.timeLabel(duration)}`;
    const value = (t, v) => el('div', { class: 'stat' }, el('strong', { text: v }), el('span', { text: t }));
    const body = $('depthSummaryBody');
    body.replaceChildren(...window.DSStudio.clean(
      el('div', { class: 'stats' },
        value('最大深度', Number.isFinite(record.maximumDepthMeters) ? `${P.formatFixed(record.maximumDepthMeters, 1)} m` : '—'),
        value('平均深度', Number.isFinite(record.averageDepthMeters) ? `${P.formatFixed(record.averageDepthMeters, 1)} m` : '—'),
        value('紀錄時間', Number.isFinite(record.durationSeconds) ? D.timeLabel(record.durationSeconds) : '—')),
      averagesRow(D.logAverageSpeeds(lm), false),
      record.computerModel ? el('p', { class: 'sub tight', text: `裝置：${record.computerModel}` }) : null,
      record.serialNumber ? el('p', { class: 'sub tight', text: `序號：${record.serialNumber}` }) : null,
      record.dateTime ? el('p', { class: 'sub tight', text: `紀錄時間：${record.dateTime}` }) : null,
      logFileName ? el('p', { class: 'sub tight', text: `來源：${logFileName}` }) : null));
  }

  /* ---------- Smart Sync panel ---------- */
  const NUDGES = [[-1, '−1 秒'], [-0.1, '−0.1 秒'], [0.1, '+0.1 秒'], [1, '+1 秒']];
  function showSync(text, isError = false) { syncMessage = text; syncMessageError = isError; renderSync(); }
  function videoDuration() { return studio.duration > 0 ? studio.duration : null; }

  function anchorRow(anchor, title, required) {
    const time = sync.videoTimeOf(anchor);
    return el('div', { class: 'anchor-row', 'data-anchor': anchor },
      el('div', { class: 'anchor-title' }, el('b', { text: title }), el('span', { class: 'sub', text: required ? '必填' : '選填' })),
      el('div', { class: 'ops' },
        el('button', { type: 'button', class: 'time' + (time === null ? ' unset' : ''), 'aria-label': `跳到${title}`, disabled: time === null || !studio.videoFile,
          onclick: () => { if (time !== null) { studio.pause(); studio.seekTo(time); } } }, time === null ? '未設定' : D.syncClock(time)),
        el('button', { type: 'button', class: 'mark', disabled: !studio.videoFile, onclick: () => { studio.pause(); applyAnchor(studio.preciseTime(), anchor); } },
          time === null ? '擷取時間' : '重新擷取'),
        el('button', { type: 'button', class: 'mini', onclick: () => enterAnchor(anchor) }, '輸入時間…'),
        time !== null ? el('button', { type: 'button', class: 'mini danger', onclick: () => { sync.set(anchor, null, lm); showSync(`已清除「${D.SYNC_POINTS[anchor]}」。`); afterSync(); } }, '清除') : null));
  }
  function applyAnchor(time, anchor) {
    const problem = sync.problem(time, anchor, videoDuration());
    if (problem) { showSync(problem + '未套用。', true); return; }
    sync.set(anchor, time, lm);
    let text = `已將「${D.SYNC_POINTS[anchor]}」設為 ${D.syncClock(time)}。`;
    if (anchor === 'maximum' && sync.mode !== 'manual' && sync.computedDelay(lm) !== null) {
      text += `已套用偏移 ${D.signedSeconds(sync.delay)}（${D.describeDelay(sync.delay)}）。`;
    }
    showSync(text);
    afterSync();
  }
  async function enterAnchor(anchor) {
    const current = sync.videoTimeOf(anchor);
    const format = '格式為 分:秒 或 分:秒.小數（例如 00:42.3），也可以直接輸入秒數。';
    const hint = videoDuration() ? format + `影片長度 ${D.syncClock(videoDuration())}。` : format;
    const text = await window.DSDialog.askTime('輸入影片時間', hint, current === null ? '' : D.syncClock(current), '例如 00:42.3');
    if (text === null) return;
    const seconds = P.PoolFormat.parseTime(text.replace('−', '-'), videoDuration());
    if (seconds === null) { showSync(`無法辨識時間「${text}」，請輸入例如 00:42.3（分:秒.小數）或 42.3（秒）。`, true); return; }
    applyAnchor(seconds, anchor);
  }
  async function enterWatchPoint() {
    const format = '格式為 分:秒 或 分:秒.小數（例如 00:42.3），也可以直接輸入秒數。';
    const hint = lm ? format + `手錶紀錄 ${D.syncClock(lm.firstSampleTime)}–${D.syncClock(lm.lastSampleTime)}。` : format;
    const text = await window.DSDialog.askTime('輸入手錶時間', hint, sync.pointWatchTime === null ? '' : D.syncClock(sync.pointWatchTime), '例如 00:42.3');
    if (text === null) return;
    const seconds = P.PoolFormat.parseTime(text, lm ? lm.lastSampleTime : null);
    if (seconds === null) { showSync(`無法辨識時間「${text}」。`, true); return; }
    if (lm && (seconds < lm.firstSampleTime - 0.05 || seconds > lm.lastSampleTime + 0.05)) {
      showSync(`手錶時間 ${D.syncClock(seconds)} 不在手錶紀錄範圍內（${D.syncClock(lm.firstSampleTime)}–${D.syncClock(lm.lastSampleTime)}），未套用。`, true);
      return;
    }
    sync.setPointWatchTime(seconds);
    showSync(`已設定手錶時間點 ${D.syncClock(seconds)}。`);
    afterSync();
  }
  function watchMaximumInfo() {
    if (!lm) return null;
    const nodes = [el('p', { class: 'info-line', text: `手錶最大深度 ${P.formatFixed(lm.maximumDepth, 1)} m｜手錶時間 ${D.syncClock(lm.maximumTime(sync.maximumEvent))}` })];
    if (lm.holdDuration > 0.05) {
      nodes.push(el('p', { class: 'sub tight help', text: `最大深度停留 ${Math.round(lm.holdDuration)} 秒（${D.syncClock(lm.firstMaximumTime)}–${D.syncClock(lm.lastMaximumTime)}）。影片時間請標記同一個事件：` }));
      const select = el('select', { id: 'depthMaximumEvent', onchange: (e) => { sync.setMaximumEvent(e.target.value, lm); afterSync(); } },
        ...D.MAXIMUM_EVENTS.map((ev) => el('option', { value: ev.id, text: ev.title })));
      select.value = sync.maximumEvent;
      nodes.push(el('div', { class: 'field' }, el('label', { for: 'depthMaximumEvent', text: '手錶基準點' }), select));
    }
    return el('div', { class: 'sync-info' }, ...nodes);
  }
  function pendingNotice() {
    const pending = sync.pendingCalculation(lm);
    if (pending !== null) {
      return el('div', { class: 'warn' },
        el('div', { text: `目前套用的偏移為 ${D.signedSeconds(sync.delay)}（手動調整），依最大深度計算為 ${D.signedSeconds(pending)}。` }),
        el('button', { type: 'button', class: 'mini', id: 'depthApplyCalculation', onclick: () => { sync.applyCalculation(lm); showSync(`已套用最大深度計算的偏移 ${D.signedSeconds(sync.delay)}。`); afterSync(); } }, '套用計算結果'));
    }
    if (sync.videoMaximum === null && Math.abs(sync.delay) > 0.004) {
      return el('p', { class: 'sub', text: `尚未設定影片抵達最大深度時間；目前沿用偏移 ${D.signedSeconds(sync.delay)}。` });
    }
    return null;
  }
  // (1.7: the 同步誤差驗證 table was removed, as in the app; the checks stay in depth-core for tests.)
  function offsetControls() {
    const value = el('b', { class: 'delay-value', id: 'depthDelayValue', text: D.signedSeconds(sync.delay) });
    const slider = el('input', { type: 'range', id: 'depthDelaySlider', min: '-120', max: '120', step: '0.1',
      oninput: (e) => { sync.setDelay(Math.round(Number(e.target.value) * 10) / 10); afterSync(false); value.textContent = D.signedSeconds(sync.delay); } });
    slider.value = String(H.clamp(sync.delay, -120, 120));
    const input = el('input', { type: 'text', id: 'depthDelayInput', class: 'text-input', placeholder: '輸入偏移秒數，例如 +7.3', inputmode: 'decimal',
      onkeydown: (e) => { if (e.key === 'Enter') applyTyped(); } });
    const applyTyped = () => {
      const v = D.parseDelay(input.value);
      if (v === null) { showSync(`無法辨識「${input.value}」，請輸入秒數，例如 +7.3 或 -12（範圍 ±3600 秒）。`, true); return; }
      sync.setDelay(v);
      showSync(`已套用偏移 ${D.signedSeconds(sync.delay)}。`);
      afterSync();
    };
    return el('div', { class: 'offset-box' },
      el('div', { class: 'row' }, el('span', { class: 'label', text: '數據時間偏移' }), value),
      slider,
      el('div', { class: 'actions' }, ...NUDGES.map(([step, label]) => el('button', { type: 'button', class: 'secondary mini', onclick: () => { sync.nudge(step); afterSync(); } }, label))),
      el('div', { class: 'actions', style: 'align-items:center' }, input, el('button', { type: 'button', class: 'mini', id: 'depthDelayApply', onclick: applyTyped }, '套用')),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'secondary mini', id: 'depthAutoAlign', disabled: sync.computedDelay(lm) === null, onclick: () => {
          if (sync.applyCalculation(lm)) { showSync(`已自動對齊：偏移 ${D.signedSeconds(sync.delay)}。`); afterSync(); }
        } }, '自動對齊最大深度點'),
        el('button', { type: 'button', class: 'secondary mini', onclick: () => { sync.setDelay(0); afterSync(); } }, '重設偏移')),
      el('p', { class: 'sub tight help', text: '數據顯示太快：將數據延後（＋）。' }),
      el('p', { class: 'sub tight help', text: '數據顯示太慢：將數據提前（−）。' }),
      el('p', { class: 'sub help', text: '滑桿範圍 −120 至 +120 秒，可直接輸入超出範圍的秒數；精度 0.1 秒。' }));
  }
  function arbitraryPoint() {
    return el('div', { class: 'point-box' },
      el('p', { class: 'sub help', text: '影片沒有拍到最大深度時：選擇影片中的一個時間點，再在手錶深度曲線上選擇代表同一事件的時間點，系統依兩點計算偏移，之後可再微調。請自行確認兩點確實是同一事件，這不代表精確同步。' }),
      anchorRow('point', '影片時間點', false),
      el('div', { class: 'anchor-row' }, el('div', { class: 'anchor-title' }, el('b', { text: '手錶時間點' }), el('span', { class: 'sub', id: 'depthWatchPoint', text: sync.pointWatchTime === null ? '未設定' : D.syncClock(sync.pointWatchTime) })),
        el('div', { class: 'ops' },
          el('button', { type: 'button', class: 'mini' + (pickingWatchPoint ? ' on' : ''), id: 'depthPickWatch', disabled: !lm || !studio.videoFile, onclick: () => { pickingWatchPoint = !pickingWatchPoint; renderSync(); } },
            pickingWatchPoint ? '點選曲線中…' : '在曲線上點選'),
          el('button', { type: 'button', class: 'mini', onclick: enterWatchPoint }, '輸入手錶時間…'),
          sync.pointWatchTime !== null ? el('button', { type: 'button', class: 'mini danger', onclick: () => { sync.setPointWatchTime(null); afterSync(); } }, '清除') : null)),
      el('button', { type: 'button', class: 'secondary', id: 'depthApplyPoint', disabled: sync.pointVideoTime === null || sync.pointWatchTime === null, onclick: () => {
        if (sync.applyPoint()) { showSync(`已依兩個定位點計算偏移 ${D.signedSeconds(sync.delay)}；請確認兩點是同一事件後再微調。`); afterSync(); }
      } }, '以兩點計算偏移'));
  }

  /* 雙時間軸: the video timeline (fixed) above the watch's depth curve, which moves with the offset. */
  const ORANGE = 'rgb(255,148,38)', BLUE = 'rgb(77,158,255)', GREEN = 'rgb(52,199,89)';
  let timelineCanvas = null, timelineDrag = null;
  function timelineView() {
    if (!lm || !studio.videoFile || !videoDuration()) {
      return el('p', { class: 'sub help', text: '匯入影片與潛水紀錄後，這裡會顯示影片時間軸與手錶深度曲線。' });
    }
    timelineCanvas = el('canvas', { class: 'sync-timeline', id: 'depthSyncTimeline', 'aria-label': '影片時間軸與手錶深度曲線' });
    const wrap = el('div', { class: 'timeline-wrap' },
      el('div', { class: 'row tight' }, el('span', { class: 'mini-label', text: '影片時間軸（固定）' }),
        sync.videoMaximum !== null ? el('span', { class: 'mini-label', style: `color:${ORANGE}`, text: `● 影片最大深度 ${D.syncClock(sync.videoMaximum)}` }) : null),
      timelineCanvas,
      el('div', { class: 'row tight' }, el('span', { class: 'mini-label', text: '' }), el('span', { class: 'mini-label', style: `color:${BLUE}`,
        text: `● ${P.formatFixed(lm.maximumDepth, 1)} m @ 手錶 ${D.syncClock(lm.maximumTime(sync.maximumEvent))}` })),
      el('div', { class: 'row tight' }, el('span', { class: 'mini-label', text: '00:00.0' }), el('span', { class: 'mini-label', text: D.syncClock(videoDuration() / 2) }), el('span', { class: 'mini-label', text: D.syncClock(videoDuration()) })),
      timelineStatus(),
      el('p', { class: 'sub tight', text: pickingWatchPoint ? '點選手錶曲線上的時間點。' : '左右拖曳手錶曲線可調整偏移。' }));
    const toLocal = (e) => { const r = timelineCanvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height }; };
    timelineCanvas.addEventListener('pointerdown', (e) => {
      const p = toLocal(e);
      if (p.y < p.h * 0.42) return; // the video track is fixed
      timelineCanvas.setPointerCapture(e.pointerId);
      timelineDrag = { x0: e.clientX, delay0: sync.delay, w: p.w };
    });
    timelineCanvas.addEventListener('pointermove', (e) => {
      if (!timelineDrag || pickingWatchPoint) return;
      const shift = (e.clientX - timelineDrag.x0) / timelineDrag.w * videoDuration();
      sync.setDelay(Math.round((timelineDrag.delay0 + shift) * 10) / 10);
      afterSync(false);
    });
    timelineCanvas.addEventListener('pointerup', (e) => {
      if (!timelineDrag) return;
      const p = toLocal(e);
      if (pickingWatchPoint) {
        const videoT = p.x / p.w * videoDuration();
        const watch = H.clamp(videoT - sync.delay, lm.firstSampleTime, lm.lastSampleTime);
        sync.setPointWatchTime(Math.round(watch * 10) / 10);
        pickingWatchPoint = false;
        showSync(`已選取手錶時間點 ${D.syncClock(sync.pointWatchTime)}。`);
      } else renderSync();
      timelineDrag = null;
      afterSync();
    });
    requestAnimationFrame(drawTimeline);
    return wrap;
  }
  function timelineStatus() {
    const start = lm.firstSampleTime + sync.delay, end = lm.lastSampleTime + sync.delay, dur = videoDuration();
    const lines = [];
    if (sync.videoMaximum !== null) {
      const residual = Math.round((sync.videoMaximum - lm.maximumTime(sync.maximumEvent) - sync.delay) * 100) / 100;
      lines.push(Math.abs(residual) < 0.05 ? el('p', { class: 'ok-line', text: '✓ 已對齊：橘色與藍色最大深度標記一致。' })
        : el('p', { class: 'warn-line', text: `剩餘同步誤差 ${D.signedSeconds(residual)}（橘色與藍色標記相距）。` }));
    } else lines.push(el('p', { class: 'sub tight', text: '未設定影片最大深度時間：可拖曳曲線或使用下方的偏移控制手動對齊。' }));
    if (start < -0.05) lines.push(el('p', { class: 'sub tight', text: `◀ 手錶紀錄前段 ${P.formatFixed(-start, 1)} 秒在影片開始之前（不顯示，原始數據保留）。` }));
    if (end > dur + 0.05) lines.push(el('p', { class: 'sub tight', text: `手錶紀錄後段 ${P.formatFixed(end - dur, 1)} 秒在影片結束之後（不顯示，原始數據保留）▶` }));
    if (end < 0 || start > dur) lines.push(el('p', { class: 'warn-line', text: '手錶紀錄完全不在影片範圍內，請確認偏移。' }));
    return el('div', { id: 'depthTimelineStatus' }, ...lines);
  }
  function drawTimeline() {
    if (!timelineCanvas || !timelineCanvas.isConnected || !lm) return;
    const dur = videoDuration();
    if (!dur) return;
    const r = timelineCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const tw = Math.round(r.width * dpr), th = Math.round(r.height * dpr);
    // Resize only when the size changes (this runs on every video frame in 手動同步).
    if (timelineCanvas.width !== tw || timelineCanvas.height !== th) { timelineCanvas.width = tw; timelineCanvas.height = th; }
    const ctx = timelineCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = r.width, vh = r.height * 0.4, top2 = r.height * 0.46, wh = r.height - top2;
    const xv = (t) => t / Math.max(dur, 0.001) * w;
    ctx.clearRect(0, 0, w, r.height);
    // video track
    ctx.fillStyle = 'rgb(20,51,69)'; ctx.fillRect(0, 0, w, vh);
    if (thumbnails.length) thumbnails.forEach((img, i) => { const tw = w / thumbnails.length; ctx.globalAlpha = 0.75; ctx.drawImage(img, i * tw, 0, tw, vh); ctx.globalAlpha = 1; });
    const marker = (x, y0, y1, color, dash) => { ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke(); ctx.restore(); };
    if (sync.videoMaximum !== null) marker(xv(sync.videoMaximum), 0, vh, ORANGE, [3, 2]);
    if (sync.pointVideoTime !== null) marker(xv(sync.pointVideoTime), 0, vh, GREEN, [3, 2]);
    // watch track
    ctx.fillStyle = 'rgb(10,26,41)'; ctx.fillRect(0, top2, w, wh);
    const maxD = Math.max(lm.maximumDepth, 1);
    const yd = (d) => top2 + 6 + Math.max(0, d) / maxD * (wh - 12);
    ctx.save(); ctx.beginPath(); ctx.rect(0, top2, w, wh); ctx.clip();
    ctx.beginPath();
    samples.forEach((s, i) => { const x = xv(s.t + sync.delay), y = yd(s.d); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.strokeStyle = 'rgb(61,222,247)'; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.stroke();
    const bx = xv(lm.maximumTime(sync.maximumEvent) + sync.delay);
    ctx.setLineDash([3, 3]); ctx.strokeStyle = BLUE; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(bx, top2); ctx.lineTo(bx, top2 + wh); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = BLUE; ctx.beginPath(); ctx.arc(bx, yd(lm.maximumDepth), 4, 0, Math.PI * 2); ctx.fill();
    if (sync.videoMaximum !== null) { ctx.setLineDash([3, 3]); ctx.strokeStyle = ORANGE; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(xv(sync.videoMaximum), top2); ctx.lineTo(xv(sync.videoMaximum), top2 + wh); ctx.stroke(); ctx.setLineDash([]); }
    if (sync.pointWatchTime !== null) { ctx.fillStyle = GREEN; ctx.beginPath(); ctx.arc(xv(sync.pointWatchTime + sync.delay), top2 + wh / 2, 4, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
    // playhead on both tracks
    const px = xv(studio.currentTime);
    ctx.fillStyle = '#fff'; ctx.fillRect(px - 1, 0, 2, vh); ctx.fillRect(px - 1, top2, 2, wh);
  }
  async function loadThumbnails() {
    thumbnails = [];
    if (!studio.videoURL || !videoDuration()) return;
    const url = studio.videoURL;
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.src = url;
    await new Promise((res) => { v.onloadeddata = res; v.onerror = res; });
    const images = [];
    for (let i = 0; i < 8; i++) {
      if (studio.videoURL !== url) return;
      v.currentTime = videoDuration() * (i + 0.5) / 8;
      await new Promise((res) => { const done = () => { v.removeEventListener('seeked', done); res(); }; v.addEventListener('seeked', done); setTimeout(done, 1500); });
      const c = document.createElement('canvas');
      const s = 160 / Math.max(v.videoWidth || 160, v.videoHeight || 160);
      c.width = Math.max(1, Math.round((v.videoWidth || 160) * s)); c.height = Math.max(1, Math.round((v.videoHeight || 90) * s));
      try { c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); images.push(c); } catch (_) { return; }
    }
    if (studio.videoURL === url && images.length === 8) { thumbnails = images; drawTimeline(); }
  }

  function videoPositionControls() {
    if (!studio.videoFile) return null;
    const frame = frameDuration || 1 / 30;
    const btn = (label, icon, id, fn) => el('button', { type: 'button', class: 'secondary vstep', id, 'aria-label': label, onclick: fn }, el('span', { text: icon }), el('small', { text: label }));
    return el('div', { class: 'video-position' },
      el('div', { class: 'row tight' }, el('span', { class: 'label', text: '影片定位' }), el('span', { class: 'cur-time', id: 'depthSyncTime', text: D.syncClock(studio.currentTime) })),
      el('div', { class: 'vsteps' },
        btn('上一影格', '⏮', 'depthPrevFrame', () => studio.step(-frame)),
        btn('後退 0.1 秒', '↶', 'depthBack', () => studio.step(-0.1)),
        btn('前進 0.1 秒', '↷', 'depthForward', () => studio.step(0.1)),
        btn('下一影格', '⏭', 'depthNextFrame', () => studio.step(frame))));
  }

  function renderSync() {
    const host = $('depthSyncBody');
    if (!host) return;
    const modeSelect = el('select', { id: 'depthSyncMode', onchange: (e) => { sync.select(e.target.value); pickingWatchPoint = false; syncMessage = null; renderSync(); if (sync.mode === 'manual') loadThumbnails(); } },
      ...D.SYNC_MODES.map((m) => el('option', { value: m.id, text: `${m.title} ${m.english}` })));
    modeSelect.value = sync.mode;
    const mode = D.SYNC_MODES.find((m) => m.id === sync.mode);
    const content = [];
    if (sync.mode === 'smart') {
      content.push(watchMaximumInfo(), anchorRow('maximum', '影片抵達最大深度時間', true), pendingNotice());
      if (sync.videoMaximum === null && lm) content.push(el('p', { class: 'sub help', text: '播放到抵達最大深度的畫面，按「擷取時間」或輸入時間，即可自動計算偏移。' }));
    } else if (sync.mode === 'advanced') {
      content.push(watchMaximumInfo(), anchorRow('descentStart', '開始下潛時間', false), anchorRow('maximum', '抵達最大深度時間', true),
        anchorRow('surface', '回到水面時間', false), pendingNotice());
    } else {
      content.push(anchorRow('maximum', '影片抵達最大深度時間', false), timelineView(), offsetControls(), arbitraryPoint());
    }
    host.replaceChildren(...window.DSStudio.clean(
      divePicker(),
      el('div', { class: 'row' }, el('b', { text: '同步模式' }), modeSelect),
      el('span', { class: 'sr-only', id: 'depthSyncDelay', 'aria-label': `偏移 ${D.signedSeconds(sync.delay)}`, text: `偏移 ${D.signedSeconds(sync.delay)}｜${D.describeDelay(sync.delay)}` }),
      !lm ? el('p', { class: 'note', text: '⚠ 請先匯入潛水紀錄（FIT／UDDF）：需要手錶的深度數據才能同步。' }) : null,
      ...content,
      videoPositionControls(),
      syncMessage ? el('p', { class: syncMessageError ? 'error' : 'sync-message', id: 'depthSyncMessage', text: syncMessage }) : null,
      el('p', { class: 'audience help', text: `👤 ${mode.audience}` }),
      el('button', { type: 'button', class: 'secondary danger-outline', id: 'depthSyncReset', onclick: () => {
        sync.reset(); pickingWatchPoint = false; showSync('已重設同步：清除所有定位時間，偏移回到 0 秒。'); afterSync();
      } }, '↺ 重設同步')));
  }
  /** 選擇潛水 (1.7): shown when the log holds two or more dives. */
  function divePicker() {
    if (sessionDives.length < 2) return null;
    const select = el('select', { id: 'depthDiveSelect', onchange: (e) => selectDive(Number(e.target.value)) },
      ...sessionDives.map((d) => el('option', { value: String(d.number), text: D.Splitter.title(d) })));
    select.value = String(selectedDive);
    return el('div', { class: 'row' }, el('b', { text: '選擇潛水' }), select);
  }
  function selectDive(number) {
    const dive = sessionDives.find((d) => d.number === number);
    if (!dive || number === selectedDive) return;
    selectedDive = number;
    applyRecord(dive.record, logFileName);
    setStatus(`已切換到第 ${dive.number} 潛（最大 ${P.formatFixed(dive.record.maximumDepthMeters, 1)} m）。請重新設定時間同步。`);
    renderAll();
  }
  function renderTimeReadouts() {
    const t = $('depthSyncTime');
    if (t) t.textContent = D.syncClock(studio.currentTime);
  }
  /** 03: the surfacing the switch uses, or why there is none (the HUD then keeps showing). */
  function renderSurfacing() {
    const toggle = $('depthHideAfterSurfacing');
    if (!toggle) return;
    const on = !!studio.settings.hidesAfterSurfacing, time = on ? surfacingTime() : null;
    toggle.checked = on;
    $('depthSurfacingTime').hidden = time === null;
    $('depthSurfacingTime').textContent = time === null ? '' : `出水時間：影片 ${D.DiveSurfacing.clock(time)}`;
    $('depthSurfacingUnknown').hidden = !on || time !== null;
  }
  function afterSync(full = true) {
    renderSurfacing();
    if (full) renderSync();
    else { drawTimeline(); const v = $('depthDelayValue'); if (v) v.textContent = D.signedSeconds(sync.delay); }
    studio.requestDraw();
  }

  /* ---------- import ---------- */
  function importVideo(file) {
    if (!file) return;
    studio.loadVideo(file);
    sync.reset();
    thumbnails = [];
    frameDuration = null;
    errorMessage = null;
    $('depthVideoName').textContent = file.name;
    setStatus(`影片匯入成功（${file.name}）。請確認與手錶紀錄相同一趟潛水，再到 02 設定時間同步。`);
    renderAll();
    measureFrameDuration();
    if (sync.mode === 'manual') setTimeout(loadThumbnails, 300);
  }
  /** Frame stepping uses the video's frame duration, estimated from presented frames (1/30 s until known). */
  function measureFrameDuration() {
    const v = studio.video;
    if (!('requestVideoFrameCallback' in v)) return;
    let last = null, best = Infinity, count = 0;
    const cb = (now, meta) => {
      if (last !== null) { const d = meta.mediaTime - last; if (d > 0.004 && d < best) best = d; }
      last = meta.mediaTime;
      if (++count < 40) v.requestVideoFrameCallback(cb);
      else if (Number.isFinite(best)) { frameDuration = best; renderSync(); }
    };
    v.requestVideoFrameCallback(cb);
  }
  /** A new log: split a whole session into single dives (the deepest is shown first). Returns the dives. */
  function setRecord(next, fileName) {
    sessionDives = D.Splitter.dives(next);
    if (sessionDives.length) {
      const dive = sessionDives[D.Splitter.defaultIndex(sessionDives)];
      selectedDive = dive.number;
      applyRecord(dive.record, fileName);
    } else {
      selectedDive = 0;
      applyRecord(next, fileName);
    }
    return sessionDives;
  }
  function sessionNote(format) {
    if (sessionDives.length < 2) return `${format} 匯入成功：${samples.length} 筆深度樣本。`;
    const dive = sessionDives.find((d) => d.number === selectedDive);
    return `${format} 匯入成功：這個紀錄含 ${sessionDives.length} 次潛水，已顯示最深的第 ${dive.number} 潛（${P.formatFixed(dive.record.maximumDepthMeters, 1)} m）；可在 02 選擇其他潛水。`;
  }
  function applyRecord(next, fileName) {
    record = next;
    samples = D.prepareSamples(next.samples);
    interpolator = new D.Interpolator(samples);
    lm = D.landmarks(samples);
    samplesKey = `${fileName}|${samples.length}|${Date.now()}`;
    logFileName = fileName;
    sync.reset();
    resetTurn();
    fieldCache.clear();
  }
  async function importLog(file) {
    if (!file) return;
    errorMessage = null;
    $('depthLogName').textContent = '正在解析數據…';
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    try {
      if (ext === 'fit') {
        setStatus(`正在讀取 ${file.name}…（第一次匯入 FIT 需要網路載入 Garmin 官方解碼器）`);
        const { parseGarminFitFile } = await import(new URL('./fit-import.js', document.baseURI).href);
        const r = await parseGarminFitFile(file);
        const meta = r.metadata || {};
        setRecord({ manufacturer: 'Garmin', computerModel: meta.modelName || 'Garmin', serialNumber: meta.serialNumber || null, dateTime: meta.startTime || null,
          durationSeconds: r.duration, maximumDepthMeters: r.maxDepth, averageDepthMeters: r.avgDepth, samples: r.samples }, file.name);
        setStatus(`${sessionNote('FIT')}${meta.temperatureSampleCount ? '' : '檔案未提供溫度資料，HUD 水溫欄將顯示 --。'}`);
      } else if (ext === 'uddf' || ext === 'xml') {
        setStatus(`正在讀取 ${file.name}…`);
        setRecord(parseUDDF(await file.text()), file.name);
        setStatus(sessionNote('UDDF'));
      } else {
        errorMessage = '不支援的潛水紀錄格式。請選擇 FIT、UDDF 或 XML。';
        setStatus('請確認你選取的是單筆潛水紀錄原始檔。');
      }
    } catch (err) {
      errorMessage = `${ext.toUpperCase()} 匯入失敗：${err && err.message ? err.message : String(err)}`;
      setStatus('原有潛水資料保持不變；請確認檔案完整且屬於單筆潛水紀錄。');
    }
    $('depthLogName').textContent = logFileName || 'Garmin FIT / ATMOS UDDF';
    renderAll();
  }
  /** ATMOS UDDF (AtmosUDDFParser.swift): waypoints, device, summary values. */
  function parseUDDF(text) {
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error('UDDF XML 格式無法解析');
    const all = [...xml.getElementsByTagName('*')];
    const byName = (node, name) => [...node.getElementsByTagName('*')].find((n) => n.localName && n.localName.toLowerCase() === name);
    const textOf = (node, name) => { const f = byName(node, name); return f ? f.textContent.trim() : null; };
    if (!all.some((n) => n.localName && n.localName.toLowerCase() === 'dive')) throw new Error('找不到潛水紀錄（dive）。');
    const points = [];
    for (const wp of all.filter((n) => n.localName && n.localName.toLowerCase() === 'waypoint')) {
      const t = Number(textOf(wp, 'divetime')), d = Number(textOf(wp, 'depth'));
      if (!Number.isFinite(t) || !Number.isFinite(d) || d < 0 || textOf(wp, 'divetime') === null || textOf(wp, 'depth') === null) continue;
      const k = Number(textOf(wp, 'temperature'));
      points.push({ t, d, temp: textOf(wp, 'temperature') === null ? null : D.waterCelsius(k, 'K') }); // 1.8: Kelvin, −10…60 °C
    }
    points.sort((a, b) => a.t - b.t);
    const unique = [];
    for (const p of points) { const prev = unique[unique.length - 1]; if (prev && Math.abs(prev.t - p.t) < 1e-4) unique[unique.length - 1] = p; else unique.push(p); }
    if (!unique.length) throw new Error('找不到有效深度 waypoint；請確認匯入的是單次潛水紀錄 UDDF。');
    const computer = all.find((n) => n.localName && n.localName.toLowerCase() === 'divecomputer');
    let model = computer ? textOf(computer, 'model') : null;
    if (!model && computer) {
      const name = [...computer.getElementsByTagName('*')].find((n) => n.localName && n.localName.toLowerCase() === 'name' && /mission/i.test(n.textContent));
      if (name) model = name.textContent.trim();
    }
    const manufacturerNode = computer ? byName(computer, 'manufacturer') : null;
    const num = (name) => { const v = textOf(xml, name); return v === null ? null : Number(v); };
    return {
      manufacturer: manufacturerNode ? textOf(manufacturerNode, 'name') : null,
      computerModel: model, serialNumber: computer ? textOf(computer, 'serialnumber') : null, dateTime: textOf(xml, 'datetime'),
      durationSeconds: num('diveduration'), maximumDepthMeters: num('greatestdepth'), averageDepthMeters: num('averagedepth'), samples: unique,
    };
  }
  function loadDemo() {
    setRecord(D.demoRecord(), 'V8.18 示範資料');
    errorMessage = null;
    $('depthLogName').textContent = 'V8.18 示範資料';
    setStatus('已載入 ATMOS Mission2 示範紀錄：37 個 waypoint，最大深度 11.9 m。');
    renderAll();
  }

  /* ---------- 1.8: data source, manual nodes, 宣告深度／Early Turn, average speeds ---------- */
  function averagesRow(speeds, estimated) {
    const value = (t, v) => el('div', { class: 'stat' }, el('strong', { text: D.averageSpeedText(v) }), el('span', { text: estimated ? `${t}（推算）` : t }));
    return el('div', { class: 'stats averages' }, value('下潛平均速率', speeds.descent), value('上升平均速率', speeds.ascent), value('整體平均速率', speeds.overall));
  }
  function refreshHud() {
    fieldCache.clear();
    renderSurfacing();
    studio.exportBtn.disabled = !studio.videoFile || hudSource().samples.length < 2 || window.DSExport.isBusy();
    studio.requestDraw();
  }
  /** 手錶數據 / 手動節點（無需手錶）: entering the manual nodes always asks first. */
  function renderSource() {
    const host = $('depthSourcePicker');
    if (!host) return;
    host.replaceChildren(el('div', { class: 'seg source-seg', role: 'group', 'aria-label': '資料來源' },
      ...D.DATA_SOURCES.map((src) => el('button', { type: 'button', class: dataSource === src.id ? 'on' : '', id: `depthSource-${src.id}`, onclick: () => setSource(src.id) }, src.title))));
    const manual = dataSource === 'manual';
    $('depthManual').hidden = !manual;
    $('depthSummary').hidden = manual;
    $('depthTurn').hidden = manual;
    $('depthSyncBody').hidden = manual;
    if (manual) renderManualDynamic(); else renderTurnMessages();
  }
  function setSource(id) {
    if (id === dataSource) return;
    if (id === 'manual' && !window.confirm(`手動節點（無需手錶）\n\n${D.MANUAL_REMINDER}`)) return;
    dataSource = id;
    renderSource();
    refreshHud();
  }
  function depthInput(id, placeholder, value, oninput) {
    return el('input', { id, type: 'text', inputmode: 'decimal', class: 'depth-input', placeholder, value, oninput });
  }
  /** Optional depth field with its own error line (iOS OptionalDepthField). */
  function optionalDepthField(id, title, get, set) {
    const error = el('p', { class: 'warn-text', id: `${id}Error`, hidden: true, text: '請輸入大於 0 的數字（公尺，可含小數）；這一欄目前不套用。' });
    const input = depthInput(id, '選填', get(), (e) => { set(e.target.value); error.hidden = D.depthEntry(e.target.value).kind !== 'invalid'; });
    const clear = el('button', { type: 'button', class: 'mini', onclick: () => { input.value = ''; set(''); error.hidden = true; } }, '清除');
    return el('div', { class: 'depth-field' }, el('div', { class: 'row' }, el('b', { text: title }), input, el('span', { class: 'sub', text: 'm' }), clear), error);
  }
  function buildTurnFields() {
    const host = el('div', { class: 'turn-fields', id: 'depthTurn' }, el('h3', { text: '宣告深度與 Early Turn' }),
      optionalDepthField('depthDeclared', '宣告深度', () => watchTurn.declaredText, (v) => { watchTurn.declaredText = v; renderTurnMessages(); refreshHud(); }),
      optionalDepthField('depthEarlyTurn', 'Early Turn 深度', () => watchTurn.earlyTurnText, (v) => { watchTurn.earlyTurnText = v; renderTurnMessages(); refreshHud(); }),
      el('div', { id: 'depthTurnMessages' }),
      el('p', { class: 'sub help', text: '宣告深度是本次目標，會標在垂直深度指示計上；手錶下潛到 Early Turn 深度時出現黃色標記並保留到潛水結束。不會改變實際最大深度、曲線或平均速率。' }));
    return host;
  }
  function renderTurnMessages() {
    const host = $('depthTurnMessages');
    if (!host || dataSource !== 'watch') return;
    host.replaceChildren(...hudSource().plan.messages.map((m) => el('p', { class: 'warn-text', text: m })));
  }
  function resetTurn() {
    watchTurn.declaredText = ''; watchTurn.earlyTurnText = '';
    for (const id of ['depthDeclared', 'depthEarlyTurn']) { const i = $(id); if (i) i.value = ''; const e = $(`${id}Error`); if (e) e.hidden = true; }
  }
  function buildManualPanel() {
    const host = el('div', { class: 'manual-panel', id: 'depthManual', hidden: true },
      el('div', { class: 'row' }, el('h3', { text: '手動節點摘要' }), el('span', { class: 'estimate-badge', text: '推算' })),
      el('p', { class: 'sub help', text: 'HUD 的深度與速率依你輸入的最大深度和三個時間推算，不是手錶實測；水溫沒有來源，不會顯示。' }),
      el('div', { class: 'depth-field' }, el('div', { class: 'row' }, el('b', { text: '實際最大深度' }),
        depthInput('depthManualMax', '例如 30', '', (e) => {
          const t = String(e.target.value).normalize('NFKC').trim().replace(/,/g, '.');
          manualNodes = manualNodes.copy({ maximumDepth: t === '' ? null : (/^\d*\.?\d+$|^\d+\.$/.test(t) ? Number(t) : NaN) });
          renderManualDynamic(); refreshHud();
        }), el('span', { class: 'sub', text: 'm' }))),
      optionalDepthField('depthManualDeclared', '宣告深度', () => manualNodes.declaredText, (v) => { manualNodes = manualNodes.copy({ declaredText: v }); renderManualDynamic(); refreshHud(); }),
      el('div', { id: 'depthManualDynamic' }));
    return host;
  }
  function setManualTime(field, value) {
    manualNodes = manualNodes.copy({ [field]: value === null ? null : Math.round(value * 1000) / 1000 });
    renderManualDynamic(); refreshHud();
  }
  async function enterManualTime(field) {
    const title = D.MANUAL_FIELDS[field];
    const duration = videoDuration();
    const hint = `「${title}」：格式為 分:秒 或 分:秒.小數（例如 00:30.5），也可以直接輸入秒數。` + (duration ? `影片長度 ${P.PoolFormat.preciseClock(duration)}。` : '');
    const current = manualNodes.time(field);
    const text = await window.DSDialog.askTime('輸入影片時間', hint, current === null ? '' : P.PoolFormat.preciseClock(current), '例如 00:30.5');
    if (text === null) return;
    const seconds = P.PoolFormat.parseTime(text, duration);
    if (seconds === null) { manualError = `無法辨識時間「${text}」，請輸入例如 00:30.5（分:秒.小數）或 30.5（秒）。`; renderManualDynamic(); return; }
    manualError = null;
    setManualTime(field, seconds);
  }
  let manualError = null;
  function renderManualDynamic() {
    const host = $('depthManualDynamic');
    if (!host || dataSource !== 'manual') return;
    const duration = videoDuration();
    const problems = manualNodes.problems(duration);
    const profile = manualProfile();
    const plan = hudSource().plan;
    const maxOk = Number.isFinite(manualNodes.maximumDepth) && manualNodes.maximumDepth > 0;
    const rows = ['start', 'bottom', 'surface'].map((field) => {
      const time = manualNodes.time(field), title = D.MANUAL_FIELDS[field];
      const depth = maxOk ? (field === 'bottom' ? `${D.depthString(manualNodes.maximumDepth)} m` : '0 m') : '—';
      const since = time !== null && manualNodes.start !== null && time >= manualNodes.start ? `${D.secondsString(time - manualNodes.start)} 秒` : '—';
      const bad = problems.some((p) => p.field === field);
      const nudge = (delta, label) => el('button', { type: 'button', class: 'mini', disabled: time === null, onclick: () => setManualTime(field, Math.max(0, time + delta)) }, label);
      return el('div', { class: 'anchor-row', 'data-manual': field },
        el('div', { class: 'anchor-title' }, el('b', { text: title }), el('span', { class: 'sub', text: `${depth}・自下潛 ${since}` })),
        el('div', { class: 'ops' },
          el('button', { type: 'button', class: 'time' + (time === null ? ' unset' : '') + (bad ? ' bad' : ''), 'aria-label': `跳到「${title}」的時間`, disabled: time === null || !studio.videoFile,
            onclick: () => { studio.pause(); studio.seekTo(time); } }, time === null ? '未標記' : P.PoolFormat.preciseClock(time)),
          el('button', { type: 'button', class: 'mark', disabled: !studio.videoFile, onclick: () => { studio.pause(); manualError = null; setManualTime(field, studio.preciseTime()); } }, '標記'),
          el('button', { type: 'button', class: 'mini', onclick: () => enterManualTime(field) }, '輸入時間…'),
          nudge(-1, '−1 秒'), nudge(-0.1, '−0.1 秒'), nudge(0.1, '+0.1 秒'), nudge(1, '+1 秒'),
          time !== null ? el('button', { type: 'button', class: 'mini danger', onclick: () => setManualTime(field, null) }, '重設此點') : null));
    });
    host.replaceChildren(...window.DSStudio.clean(
      ...plan.messages.map((m) => el('p', { class: plan.turnDepth !== null ? 'turn-text' : 'sub', text: m })),
      ...rows,
      ...problems.map((p) => el('p', { class: 'warn-text', text: `⚠︎ ${p.message}` })),
      manualError ? el('p', { class: 'warn-text', text: manualError }) : null,
      averagesRow(profile ? profile.averageSpeeds : D.averageSpeeds(null, null, null, null), true)));
  }
  function renderGaugeOptions() {
    const options = $('depthGaugeOptions');
    if (!options) return;
    options.hidden = studio.selected !== 'depthGauge';
    $('depthGaugeMirror').checked = !!studio.settings.gaugeMirrored;
  }

  /* ---------- export ---------- */
  function exportJob() {
    const src = hudSource();
    if (src.samples.length < 2) {
      errorMessage = dataSource === 'manual' ? '手動節點尚未完成或有錯誤，請先在 02 修正。' : '手錶數據不足或時間戳重複，無法建立 HUD。';
      renderStatus(); return null;
    }
    const snapshot = JSON.parse(JSON.stringify(studio.settings));
    const { samples, interpolator, delay, plan, hiddenIds } = src;
    // Export fields are drawn at the output size (up to 4K): keep them within 40 MP and free them after the export.
    const exportCache = new H.FieldCache(200, 40e6);
    const maxD = src.maximumDepth;
    const hideFrom = hudHideTime(); // 1.9: frames at or after the surfacing are the plain video
    const flag = flagImage(snapshot.country);
    errorMessage = null;
    renderStatus();
    return {
      validate: () => null,
      dispose: () => exportCache.clear(),
      buildCache: () => ({}),
      draw: (ctx, W, Hh, time) => {
        if (D.DiveSurfacing.hides(time, hideFrom)) return;
        const duration = studio.duration || Infinity;
        const diveStart = Math.max(0, samples[0].t + delay), diveEnd = Math.min(duration, samples[samples.length - 1].t + delay);
        let reading = null;
        if (time >= diveStart && time <= diveEnd) {
          // Text values change in 0.1 s steps across the dive, like the app's export.
          const times = D.sampleTimes(diveStart, diveEnd, 0.1);
          const q = D.quantize(time, times);
          const textReading = interpolator.reading(q - delay);
          const exact = interpolator.reading(time - delay);
          reading = textReading && exact ? { ...textReading, markerSeconds: exact.elapsedSeconds, markerDepth: exact.depthMeters } : (textReading || exact);
        }
        const render = window.DepthHud.makeRenderer(snapshot, { samples, samplesKey: src.samplesKey, maximumDepth: maxD, deviceName: src.deviceName, reading, cache: exportCache, flag, plan, hiddenIds });
        ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
        window.DSStudio.composeHud(ctx, W, Hh, snapshot, model, render);
        ctx.restore();
      },
    };
  }

  /* ---------- refresh ---------- */
  function renderAll() {
    renderSummary();
    renderSource();
    renderSync();
    studio.refreshControls();
    studio.exportBtn.disabled = !studio.videoFile || hudSource().samples.length < 2 || window.DSExport.isBusy();
    renderStatus();
    studio.requestDraw();
  }

  build();
  renderAll();
  window.DepthStudioDepthUI = {
    setActive(on) { studio.setActive(on); if (on) { renderSync(); } },
    studio, sync, get landmarks() { return lm; }, get samples() { return samples; }, get record() { return record; },
    get surfacingTime() { return surfacingTime(); },
    importVideo, importLog, loadDemo, parseUDDF, exportJob, get sessionDives() { return sessionDives; }, selectDive,
  };
})();
