/*
 * Depth Studio Web — 泳池平潛 screen (app 1.5.1 PoolModeView).
 * 01 匯入平潛影片 → 影像與 HUD 預覽 → 02 泳池設定與時間節點 (AI 即時速率分析) → 03 → 04 → 05 → 06.
 */
(function () {
  'use strict';
  const H = window.DSHud, P = window.DepthStudioPool;
  const { Studio, el, flagImage } = window.DSStudio;
  const $ = (id) => document.getElementById(id);
  const model = H.makeSettingsModel(P.HUD_SCHEMA);
  const AI_REMINDER = '使用此功能容易受到影片中移動的物體干擾，建議畫面都在水中穩定拍攝時再使用。';

  function initialSettings() {
    const saved = model.load();
    if (saved) return saved;
    // First use: the athlete name and flag come from depth mode, so they are not entered twice.
    const s = model.builtIn();
    const depth = H.readJSON(window.DepthCore.HUD_SCHEMA.storageKey);
    if (depth && typeof depth === 'object') {
      if (typeof depth.displayName === 'string') s.displayName = depth.displayName;
      if (P.COUNTRIES.includes(depth.country)) s.country = depth.country;
      if (Number.isFinite(depth.identityScale)) s.identityScale = depth.identityScale;
    }
    return model.merge(s);
  }

  let session = P.PoolSession.demo();
  let motion = null;
  let analysis = null; // { token, progress }
  let analysisMessage = null;
  let errorMessage = null;
  let timelineKey = 1;
  // Preview fields: at most 160 entries / 10 MP (about 40 MB of canvas memory).
  const fieldCache = new H.FieldCache(160, 10e6);
  window.addEventListener('ds-canvas-pressure', () => fieldCache.clear());
  const timelineResult = () => P.PoolTimeline.tryCreate(session, motion);
  let cached = null;
  function timeline() { if (!cached) cached = timelineResult(); return cached; }
  function sessionChanged() { cached = null; timelineKey++; fieldCache.clear(); }

  const studio = new Studio({
    prefix: 'pool', model, settings: initialSettings(), initialSelected: 'distanceValue',
    emptyTitle: '匯入泳池平潛影片以開始預覽',
    typeKey: 'discipline', typeOptions: P.DISCIPLINES, typeInIdentity: false,
    identityScaleTitle: '姓名、國旗與項目共同大小',
    identityNote: '國旗、姓名及項目（DYN／DYNB／DNF）會作為同一組一起移動、縮放與旋轉。',
    keepOnReset: (s) => ({ displayName: s.displayName, country: s.country }),
    onStatus: (t) => setStatus(t),
    onTime: () => { const c = $('poolCurrentTime'); if (c) c.textContent = studio.videoFile ? P.PoolFormat.preciseClock(studio.currentTime) : '尚未匯入影片'; },
    onVideoReady: () => refresh(),
    onVideoError: () => { errorMessage = '此瀏覽器無法播放這個影片檔，請改用 MP4（H.264／HEVC）或 MOV 影片。'; renderError(); },
    onSettings: () => renderSettingsBits(),
    previewRenderer: (st) => {
      const t = timeline().timeline;
      const reading = t ? (st.videoFile ? t.reading(st.currentTime) : t.reading(t.startTime + t.totalTime * 0.5)) : null;
      return window.PoolHud.makeRenderer(st.settings, { timeline: t, timelineKey, reading, cache: fieldCache, flag: flagImage(st.settings.country, () => st.requestDraw()) });
    },
    exportJob: () => exportJob(),
    afterExport: () => refresh(),
  });

  /* ---------- markup ---------- */
  function panel(title, subtitle, id) {
    const body = el('div', { class: 'panel-body' });
    return { node: el('div', { class: 'panel', id }, el('div', { class: 'panel-title-row' }, el('h2', { text: title }), /^0[2-5] \//.test(title) ? studio.floatingButton() : null), subtitle ? el('p', { class: 'sub tight help', text: subtitle }) : null, body), body };
  }
  function build() {
    studio.buildLeft($('poolLeft'));
    const p1 = panel('01 / 匯入平潛影片', '不需要潛水錶數據；距離與速率由影片時間節點計算。', 'poolImportPanel');
    p1.body.append(
      el('label', { class: 'import-card wide', for: 'poolVideoFile' }, el('span', { class: 'ic', text: '▶' }), el('b', { text: '匯入平潛影片' }),
        el('span', { class: 'sub', id: 'poolVideoName', text: 'MP4 / MOV' }),
        el('input', { id: 'poolVideoFile', type: 'file', accept: 'video/*', onchange: (e) => importVideo(e.target.files && e.target.files[0]) })),
      el('div', { class: 'actions' }, el('button', { type: 'button', class: 'secondary', id: 'poolLoadDemo', onclick: loadDemo }, '載入示範數據')));
    const p2 = panel('02 / 泳池設定與時間節點', '播放影片到出發、每次轉身及出水的瞬間，按「標記」記下影片時間。', 'poolTimelinePanel');
    p2.body.append(
      el('div', { class: 'row' }, el('span', { class: 'label', text: '泳池長度' }),
        el('div', { class: 'seg', id: 'poolLengthSeg' }, ...P.POOL_LENGTHS.map((l) => el('button', { type: 'button', 'data-length': String(l), onclick: () => { session.setPoolLength(l); sessionChanged(); refresh(); } }, `${l} m`)))),
      el('div', { class: 'row' }, el('span', { class: 'label', text: '項目' }),
        el('div', { class: 'seg', id: 'poolDisciplineSeg' }, ...P.DISCIPLINES.map((d) => el('button', { type: 'button', 'data-discipline': d, onclick: () => { studio.settings.discipline = d; studio.changed(); refresh(); } }, d)))),
      el('div', { class: 'row' }, el('label', { for: 'poolFinalDistance', text: '最終出水距離' }),
        el('div', { class: 'actions', style: 'align-items:center' },
          el('button', { type: 'button', class: 'secondary mini', id: 'poolFinalMinus', 'aria-label': '減少 0.5 公尺', onclick: () => setFinal(Math.max(1, session.finalDistance - 0.5)) }, '－'),
          el('input', { id: 'poolFinalDistance', class: 'num', type: 'number', min: '1', max: '1000', step: '0.5', onchange: (e) => setFinal(Number(e.target.value)) }),
          el('span', { text: 'm' }),
          el('button', { type: 'button', class: 'secondary mini', id: 'poolFinalPlus', 'aria-label': '增加 0.5 公尺', onclick: () => setFinal(Math.min(1000, session.finalDistance + 0.5)) }, '＋'))),
      el('p', { class: 'sub tight help', text: '最後一趟不一定游完整個泳池（例如 137.5 m），轉身節點會依泳池長度自動產生。' }),
      el('div', { class: 'divider' }),
      el('div', { class: 'row' }, el('span', { class: 'label', text: '▶ 目前影片時間' }), el('span', { class: 'cur-time', id: 'poolCurrentTime', text: '尚未匯入影片' })),
      el('div', { class: 'node-list', id: 'poolNodes' }),
      el('div', { class: 'row' }, el('label', { for: 'poolCheckpointDistance', text: '新增校正點' }),
        el('div', { class: 'actions', style: 'align-items:center' },
          el('input', { id: 'poolCheckpointDistance', class: 'num', type: 'number', min: '0.1', step: '0.5', value: '25' }), el('span', { text: 'm' }),
          el('button', { type: 'button', class: 'secondary mini', id: 'poolAddCheckpoint', onclick: addCheckpoint }, '新增'))),
      el('div', { id: 'poolSummary' }),
      el('div', { id: 'poolAI' }));
    const p3 = panel('03 / HUD 外觀與自由排版', '每個欄位可獨立移動、縮放與旋轉。', 'poolAppearancePanel');
    studio.buildAppearance(p3.body);
    const p4 = panel('04 / HUD 資訊顯示與隱藏', '單獨隱藏不會影響其他資訊欄位。', 'poolVisibilityPanel');
    studio.buildVisibility(p4.body);
    const p5 = panel('05 / 姓名與國家旗幟', '支援七個國家／地區。', 'poolIdentityPanel');
    studio.buildIdentity(p5.body);
    const p6 = panel('06 / 輸出影片', null, 'poolExportPanel');
    studio.buildExport(p6.body, '依來源影片的畫質輸出新的 MP4，依選擇的版型裁切，保留來源影像與音訊。');
    $('poolRight').append(p1.node, p2.node, p3.node, p4.node, p5.node, p6.node);
    setStatus('已載入示範數據（50 m 泳池、150 m）。匯入平潛影片後，依序標記出發、轉身與出水時間。');
  }

  /* ---------- status ---------- */
  function setStatus(text) { studio.statusBox.textContent = text; }
  function renderError() { studio.errorBox.hidden = !errorMessage; studio.errorBox.textContent = errorMessage || ''; }

  /* ---------- timeline editing ---------- */
  function setFinal(v) {
    const before = session.finalDistance;
    session.setFinalDistance(v);
    if (session.finalDistance === before) { $('poolFinalDistance').value = String(before); return; }
    sessionChanged();
    refresh();
  }
  function addCheckpoint() {
    const d = Number($('poolCheckpointDistance').value);
    if (session.addCheckpoint(d)) {
      errorMessage = null;
      setStatus(`已新增 ${P.PoolFormat.distance(d)} m 校正點，請播放到該位置後按「標記」。`);
    } else errorMessage = '校正點必須介於 0 m 與最終距離之間，且不可與其他節點重複。';
    sessionChanged();
    refresh();
  }
  const duration = () => (studio.videoFile && studio.duration > 0 ? studio.duration : null);
  const isPastVideoEnd = (t) => t !== null && duration() !== null && t > duration() + P.PoolFormat.durationTolerance;
  function nudge(node, delta) {
    const base = node.videoTime !== null ? node.videoTime : studio.currentTime;
    let t = Math.max(0, base + delta);
    if (duration() !== null) t = Math.min(t, duration());
    session.setTime(t, node.id);
    sessionChanged();
    refresh();
  }
  async function enterTime(node) {
    const format = '格式為 分:秒 或 分:秒.小數（例如 00:12.5），也可以直接輸入秒數。';
    const hint = duration() !== null ? format + `影片長度 ${P.PoolFormat.preciseClock(duration())}。` : format;
    const text = await window.DSDialog.askTime('輸入影片時間', hint, node.videoTime !== null ? P.PoolFormat.preciseClock(node.videoTime) : '', '例如 01:40.5');
    if (text === null) return;
    const seconds = P.PoolFormat.parseTime(text, duration());
    if (seconds === null) {
      errorMessage = `無法辨識時間「${text}」，請輸入例如 00:12.5（分:秒.小數）或 12.5（秒）。`;
    } else if (duration() !== null && seconds > duration() + P.PoolFormat.durationTolerance) {
      errorMessage = `輸入的時間 ${P.PoolFormat.preciseClock(seconds)} 超過影片長度 ${P.PoolFormat.preciseClock(duration())}，未套用。請輸入影片中的時間，例如 00:12.5（分:秒.小數）。`;
    } else {
      errorMessage = null;
      session.setTime(seconds, node.id);
      sessionChanged();
      setStatus(`已將「${P.PoolFormat.distance(node.distance)} m ${P.nodeTitle(node)}」設為 ${P.PoolFormat.preciseClock(node.videoTime ?? seconds)}。`);
    }
    refresh();
  }
  const ICONS = { start: '⚑', turn: '⇄', checkpoint: '⌖', finish: '◉' };
  function renderNodes() {
    const video = !!studio.videoFile;
    $('poolNodes').replaceChildren(...window.DSStudio.clean(...session.nodes.map((node) => {
      const d = P.PoolFormat.distance(node.distance);
      const timeBtn = el('button', { type: 'button', class: 'time' + (node.videoTime === null ? ' unset' : '') + (isPastVideoEnd(node.videoTime) ? ' past' : ''),
        disabled: node.videoTime === null || !video, 'aria-label': `跳到 ${d} 公尺的時間`, title: '跳到此時間',
        onclick: () => { if (node.videoTime !== null) { studio.pause(); studio.seekTo(node.videoTime); } } }, node.videoTime === null ? '未標記' : P.PoolFormat.preciseClock(node.videoTime));
      return el('div', { class: 'node' + (node.videoTime === null ? ' missing' : '') },
        el('div', { class: 'icon', text: ICONS[node.kind] }),
        el('div', {}, el('div', { class: 'dist', text: `${d} m` }), el('div', { class: 'kind', text: P.nodeTitle(node) })),
        el('div', { class: 'ops' }, timeBtn,
          el('button', { type: 'button', class: 'mark', disabled: !video, 'aria-label': `以目前影片時間標記 ${d} 公尺`,
            onclick: () => { session.setTime(studio.preciseTime(), node.id); sessionChanged(); refresh(); } }, '標記'),
          el('button', { type: 'button', class: 'mini', onclick: () => enterTime(node) }, '輸入時間…'),
          el('button', { type: 'button', class: 'mini', onclick: () => nudge(node, -1) }, '−1 秒'),
          el('button', { type: 'button', class: 'mini', onclick: () => nudge(node, -0.1) }, '−0.1 秒'),
          el('button', { type: 'button', class: 'mini', onclick: () => nudge(node, 0.1) }, '+0.1 秒'),
          el('button', { type: 'button', class: 'mini', onclick: () => nudge(node, 1) }, '+1 秒'),
          node.videoTime !== null ? el('button', { type: 'button', class: 'mini danger', onclick: () => { session.setTime(null, node.id); sessionChanged(); refresh(); } }, '清除時間') : null,
          node.kind === 'checkpoint' ? el('button', { type: 'button', class: 'mini danger', onclick: () => { session.removeNode(node.id); sessionChanged(); refresh(); } }, '刪除校正點') : null));
    })));
  }
  function timelineWarning(t) {
    const dur = duration();
    if (dur === null) return null;
    if (t.startTime >= dur - P.PoolFormat.durationTolerance) {
      return `「0 m 出發」的時間 ${P.PoolFormat.preciseClock(t.startTime)} 在影片結束（${P.PoolFormat.preciseClock(dur)}）之後，影片中的距離與時間會一直停在 0.0 m／00:00。請播放到出發的瞬間按「標記」，或重新輸入時間。`;
    }
    if (t.finishTime > dur + P.PoolFormat.durationTolerance) {
      return `「結束出水」的時間 ${P.PoolFormat.preciseClock(t.finishTime)} 超過影片長度（${P.PoolFormat.preciseClock(dur)}），影片結束前不會到達最終距離。請重新標記或輸入時間。`;
    }
    return null;
  }
  function renderSummary() {
    const r = timeline();
    const host = $('poolSummary');
    if (!r.timeline) { host.replaceChildren(...window.DSStudio.clean(el('div', { class: 'warn', id: 'poolTimelineError', text: r.error.message }))); return; }
    const t = r.timeline;
    const stat = (label, v) => el('div', { class: 'stat' }, el('strong', { text: v }), el('span', { text: label }));
    const warning = timelineWarning(t);
    host.replaceChildren(...window.DSStudio.clean(el('div', { class: 'summary' },
      el('h3', { text: '平潛數據摘要' }),
      el('div', { class: 'stats' }, stat('總距離', `${P.PoolFormat.distance(t.finalDistance)} m`), stat('閉氣時間', P.PoolFormat.preciseClock(t.totalTime)), stat('平均速率', `${P.PoolFormat.speed(t.averageSpeed)} m/s`)),
      el('div', { class: 'segs' }, ...t.segments.map((s) => el('div', {}, el('span', { text: `${P.PoolFormat.distance(s.startDistance)}–${P.PoolFormat.distance(s.endDistance)} m` }),
        el('span', { text: `${P.formatFixed(s.duration, 1)} 秒` }), el('b', { text: `${P.PoolFormat.speed(s.speed)} m/s` })))),
      warning ? el('div', { class: 'warn', id: 'poolTimelineWarning', text: `⚠ ${warning}` }) : null)));
  }

  /* ---------- AI 即時速率分析 ---------- */
  function renderAI() {
    const t = timeline().timeline;
    const busy = !!analysis;
    $('poolAI').replaceChildren(...window.DSStudio.clean(el('div', { class: 'ai-card' },
      el('div', { class: 'row' }, el('b', { text: '✦ AI 即時速率分析' }),
        busy ? el('button', { type: 'button', class: 'secondary mini', id: 'poolAICancel', onclick: () => { analysis.token.cancelled = true; } }, '取消')
          : el('button', { type: 'button', class: 'mini', id: 'poolAIStart', disabled: !studio.videoFile || !t, onclick: confirmAI }, motion ? '重新分析' : '開始分析')),
      busy ? el('progress', { id: 'poolAIProgress', max: '100', value: String(Math.round(analysis.progress * 100)), class: 'export-progress' }) : null,
      el('p', { class: 'sub' + (analysisMessage ? '' : ' help'), id: 'poolAIMessage', text: analysisMessage || `標記出發與出水後，AI 會分析影片中選手與泳池背景的相對移動，估算每一刻的速率變化；各段總距離仍以你標記的節點為準。無法辨識時，速率會在平均值上下約 0.01～0.3 m/s 自然浮動。\n提醒：${AI_REMINDER}` }))));
  }
  function confirmAI() {
    if (!window.confirm(`AI 即時速率提醒\n\n${AI_REMINDER}`)) return;
    runAI();
  }
  async function runAI() {
    const t = timeline().timeline;
    if (!studio.videoFile) { errorMessage = '請先匯入影片。'; renderError(); return; }
    if (!t) { errorMessage = '請先標記出發與結束出水時間，再進行 AI 分析。'; renderError(); return; }
    errorMessage = null; renderError();
    const token = { cancelled: false };
    analysis = { token, progress: 0 };
    analysisMessage = 'AI 正在分析影片中的選手與泳池背景…';
    renderAI();
    try {
      const signal = await window.PoolMotion.analyze(studio.videoURL, t.startTime, t.finishTime, (p) => {
        if (!analysis) return;
        analysis.progress = p;
        const bar = $('poolAIProgress');
        if (bar) bar.value = String(Math.round(p * 100));
      }, token);
      motion = signal;
      const rate = Math.round(signal.detectionRate * 100);
      analysisMessage = signal.detectionRate >= 0.3
        ? `AI 分析完成：${rate}% 的影格辨識到選手，速率已依影像中的加速、滑行與轉身調整。`
        : `AI 分析完成：選手辨識率 ${rate}%，速率改依畫面整體移動估算；如需更準確，可在轉身點之間加上校正點。`;
    } catch (err) {
      if (err && err.cancelled) analysisMessage = 'AI 分析已取消。';
      else { motion = null; analysisMessage = `AI 無法分析這段影片（${err && err.message ? err.message : err}），速率使用模擬浮動。`; }
    }
    analysis = null;
    sessionChanged();
    refresh();
  }

  /* ---------- import ---------- */
  function importVideo(file) {
    if (!file) return;
    if (analysis) analysis.token.cancelled = true;
    analysis = null; motion = null; analysisMessage = null;
    studio.loadVideo(file);
    // Times from the demo or a previous video do not apply to this one.
    session.clearAllTimes();
    sessionChanged();
    errorMessage = null;
    $('poolVideoName').textContent = file.name;
    setStatus(`影片匯入成功（${file.name}）。播放到選手出發的瞬間按「0 m 出發」的標記，再依序標記轉身與出水。`);
    refresh();
  }
  function loadDemo() {
    session = P.PoolSession.demo();
    motion = null; analysisMessage = null;
    sessionChanged();
    errorMessage = null;
    setStatus('已載入示範數據：50 m 泳池，00:02 出發、00:50 與 01:40 轉身、02:30 於 150 m 出水。');
    refresh();
  }

  /* ---------- export ---------- */
  function exportJob() {
    const r = timeline();
    if (!r.timeline) { errorMessage = `無法開始輸出：${r.error.message}`; renderError(); return null; }
    errorMessage = null; renderError();
    const t = r.timeline;
    const snapshot = JSON.parse(JSON.stringify(studio.settings));
    // Export fields are drawn at the output size (up to 4K): keep them within 40 MP and free them after the export.
    const exportCache = new H.FieldCache(200, 40e6);
    const flag = flagImage(snapshot.country);
    const dur = studio.duration || t.finishTime;
    // Text values change at the profile's 0.1 s steps (plus each mark); the clock every 0.5 s.
    const swim = [0, ...window.DepthCore.sampleTimes(Math.max(0, t.startTime), Math.min(dur, t.finishTime), P.STEP_DURATION),
      ...t.points.map((p) => p.time).filter((v) => v >= 0 && v <= dur)].sort((a, b) => a - b);
    const clockTimes = window.DepthCore.sampleTimes(0, Math.max(0.001, dur), 0.5);
    return {
      validate: () => null,
      dispose: () => exportCache.clear(),
      buildCache: () => ({}),
      draw: (ctx, W, Hh, time) => {
        const text = t.reading(window.DepthCore.quantize(time, swim));
        const exact = t.reading(time);
        const clock = t.reading(window.DepthCore.quantize(time, clockTimes));
        const reading = { ...text, markerTime: exact.videoTime, markerDistance: exact.distance, markerSpeed: exact.speed, clockTime: clock.videoTime };
        const render = window.PoolHud.makeRenderer(snapshot, { timeline: t, timelineKey: `export-${timelineKey}`, reading, cache: exportCache, flag });
        const wrapped = (id, ...rest) => {
          if (id === 'hudClock') {
            const spec = window.PoolHud.textSpec('hudClock', t);
            const field = exportCache.get(`clock|${P.PoolFormat.clock(clock.videoTime)}|${rest[0]}|${rest[1]}|${JSON.stringify(rest[2])}`,
              () => H.renderText(P.PoolFormat.clock(clock.videoTime), H.LOOKS[spec.look], rest[2], rest[0], rest[1]));
            return { field };
          }
          return render(id, ...rest);
        };
        ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
        window.DSStudio.composeHud(ctx, W, Hh, snapshot, model, wrapped);
        ctx.restore();
      },
    };
  }

  /* ---------- refresh ---------- */
  function renderSettingsBits() {
    document.querySelectorAll('#poolDisciplineSeg button').forEach((b) => b.classList.toggle('on', b.dataset.discipline === studio.settings.discipline));
  }
  function refresh() {
    document.querySelectorAll('#poolLengthSeg button').forEach((b) => b.classList.toggle('on', Number(b.dataset.length) === session.poolLength));
    renderSettingsBits();
    $('poolFinalDistance').value = String(session.finalDistance);
    renderNodes();
    renderSummary();
    renderAI();
    studio.refreshControls();
    $('poolCurrentTime').textContent = studio.videoFile ? P.PoolFormat.preciseClock(studio.currentTime) : '尚未匯入影片';
    studio.exportBtn.disabled = !studio.videoFile || !timeline().timeline || window.DSExport.isBusy();
    renderError();
    studio.requestDraw();
  }

  build();
  refresh();
  window.DepthStudioPoolUI = {
    setActive(on) { studio.setActive(on); },
    studio, get session() { return session; }, get settings() { return studio.settings; }, get timeline() { return timeline().timeline; },
    get motion() { return motion; }, sessionChanged() { sessionChanged(); refresh(); }, runAI, importVideo, exportJob,
  };
})();
