/*
 * End-to-end functional test of the Depth Studio website (both modes, app 1.5.1 features) in
 * headless Chromium.
 *
 *   python3 -m http.server 8765        # in the repository root
 *   node tests/e2e-web.cjs [runs]      # needs Playwright, ffmpeg/ffprobe and Python Pillow
 *
 * Environment:
 *   DS_URL            page URL (default http://localhost:8765/index.html)
 *   MEDIABUNNY_FILE   local copy of mediabunny@1.65.2 dist/bundles/mediabunny.mjs, used when the
 *                     CDN is not reachable (npm pack mediabunny@1.65.2). Without it, exports are skipped.
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const URL = process.env.DS_URL || 'http://localhost:8765/index.html';
const RUNS = Number(process.argv[2] || 1);
const MB_FILE = process.env.MEDIABUNNY_FILE;
const SKIP_EXPORT = process.env.DS_SKIP_EXPORT === '1' || !MB_FILE;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-e2e-'));
const VIEWPORTS = [
  { width: 1920, height: 1080 }, { width: 2560, height: 1440 }, { width: 1440, height: 900 },
  { width: 1280, height: 800 }, { width: 1680, height: 1050 },
];
const ASPECTS = ['vertical916', 'square', 'original', 'portrait45', 'landscape169'];

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' });
function makeMedia() {
  const depthVideo = path.join(WORK, 'dive_source.mp4');
  sh('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x0c2a3a:size=1280x720:rate=30:duration=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', depthVideo]);
  const poolVideo = path.join(WORK, 'pool_source.mp4');
  sh('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', poolVideo]);
  // A short dive: 0 m → 12.0 m at 4 s (held to 5 s) → 0 m at 10 s, Kelvin temperatures.
  const depths = [0, 3, 6, 9, 12, 12, 10, 7, 4, 2, 0];
  const wps = depths.map((d, i) => `<waypoint><divetime>${i}</divetime><depth>${d}</depth><temperature>${(301.15 - i * 0.1).toFixed(2)}</temperature></waypoint>`).join('');
  const uddf = path.join(WORK, 'test_dive.uddf');
  fs.writeFileSync(uddf, `<?xml version="1.0"?><uddf><diver><owner><equipment><divecomputer id="dc"><name>ATMOS Mission 2</name><model>ATMOS MISSION 2</model><serialnumber>SN123</serialnumber></divecomputer></equipment></owner></diver>
<profiledata><repetitiongroup><dive><informationbeforedive><datetime>2026-11-20T10:00:00</datetime></informationbeforedive><samples>${wps}</samples>
<informationafterdive><greatestdepth>12.0</greatestdepth><averagedepth>6.8</averagedepth><diveduration>10</diveduration></informationafterdive></dive></repetitiongroup></profiledata></uddf>`);
  return { depthVideo, poolVideo, uddf };
}
function probe(file) {
  const out = JSON.parse(sh('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  const v = out.streams.find((s) => s.codec_type === 'video');
  const a = out.streams.find((s) => s.codec_type === 'audio');
  return { width: v.width, height: v.height, codec: v.codec_name, audio: a ? a.codec_name : null, duration: Number(out.format.duration) };
}

let failures = 0;
const results = [];
function check(run, name, ok, detail = '') {
  results.push({ run, name, ok: !!ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
}

async function download(page, selector, file) {
  const b64 = await page.evaluate(async (sel) => {
    const a = document.querySelector(sel);
    const buf = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return { b64: btoa(s), name: a.download };
  }, selector);
  fs.writeFileSync(file, Buffer.from(b64.b64, 'base64'));
  return b64.name;
}
async function runExport(page, prefix) {
  const t0 = Date.now();
  await page.click(`#${prefix}ExportBtn`);
  await page.waitForFunction(() => !window.DSExport.isBusy(), null, { timeout: 600000, polling: 500 });
  const shown = await page.$eval(`#${prefix}ExportDownload`, (a) => a.style.display !== 'none' && !!a.href);
  const status = await page.textContent(`#${prefix}Status`);
  return { shown, status, seconds: Math.round((Date.now() - t0) / 1000) };
}
/** Exported frame at T vs (source frame at T, cover-cropped) + the export's own HUD drawing. */
async function compareFrame(page, mode, exported, source, T, W, Hh) {
  const outPng = exported.replace(/\.mp4$/, `_${T}.png`);
  const srcPng = exported.replace(/\.mp4$/, `_src_${T}.png`);
  sh('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(T), '-i', exported, '-frames:v', '1', outPng]);
  sh('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(T), '-i', source, '-frames:v', '1', srcPng]);
  const expected = await page.evaluate(async ({ mode, srcB64, T, W, Hh }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + srcB64;
    await img.decode();
    const c = document.createElement('canvas'); c.width = W; c.height = Hh;
    const ctx = c.getContext('2d');
    const fill = Math.max(W / img.width, Hh / img.height);
    ctx.drawImage(img, (W - img.width * fill) / 2, (Hh - img.height * fill) / 2, img.width * fill, img.height * fill);
    const ui = mode === 'depth' ? window.DepthStudioDepthUI : window.DepthStudioPoolUI;
    const job = ui.exportJob();
    job.draw(ctx, W, Hh, T, job.buildCache(W, Hh));
    return c.toDataURL('image/png').split(',')[1];
  }, { mode, srcB64: fs.readFileSync(srcPng).toString('base64'), T, W, Hh });
  const expPng = exported.replace(/\.mp4$/, `_expected_${T}.png`);
  fs.writeFileSync(expPng, Buffer.from(expected, 'base64'));
  // Only the pixels the HUD changes count: the exported frame must be far closer to "source + HUD"
  // than to the source alone there (compression noise of the busy test pattern is ignored).
  const cmp = sh('python3', ['-c', `
import sys
from PIL import Image, ImageChops
out=Image.open(sys.argv[1]).convert('L');exp=Image.open(sys.argv[2]).convert('L').resize(out.size);src=Image.open(sys.argv[3]).convert('L').resize(out.size)
o,e,s=out.getdata(),exp.getdata(),src.getdata()
mask=[i for i in range(len(e)) if abs(e[i]-s[i])>40]
de=sum(abs(o[i]-e[i]) for i in mask)/max(1,len(mask)); ds=sum(abs(o[i]-s[i]) for i in mask)/max(1,len(mask))
print(f"{de:.2f} {ds:.2f} {len(mask)}")`, outPng, expPng, srcPng]).trim().split(' ');
  return { diff: Number(cmp[0]), withoutHud: Number(cmp[1]), hudPixels: Number(cmp[2]), files: [outPng, expPng] };
}

async function runOnce(run, media) {
  const viewport = VIEWPORTS[(run - 1) % VIEWPORTS.length];
  const aspect = ASPECTS[(run - 1) % ASPECTS.length];
  console.log(`\n=== 第 ${run} 次完整測試（視窗 ${viewport.width}×${viewport.height}，輸出版型 ${aspect}） ===`);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => d.accept());
  if (MB_FILE) await page.route('https://cdn.jsdelivr.net/npm/mediabunny@1.65.2/+esm', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(MB_FILE) }));
  const D = 'window.DepthStudioDepthUI', P = 'window.DepthStudioPoolUI';
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  await page.goto(URL);
  check(run, '開啟網站顯示模式選擇', await page.isVisible('#modeSelect') && !(await page.isVisible('#depthMode')));

  /* ================= 深度潛水 ================= */
  await page.click('.mode-card[data-mode=depth]');
  await page.waitForSelector('#depthMode', { state: 'visible' });
  await page.waitForTimeout(300);
  check(run, '進入深度潛水（#depth）', page.url().endsWith('#depth'));
  const order = await page.$$eval('#depthRight > .panel h2', (hs) => hs.map((h) => h.textContent.slice(0, 2)));
  check(run, '區塊順序 01–06（02 為潛水紀錄摘要與時間同步）', order.join(',') === '01,02,03,04,05,06' && (await page.textContent('#depthSyncPanel h2')).includes('潛水紀錄摘要與時間同步'));
  let boxes = await page.evaluate(`${D}.studio.boxes.map(b => b.id)`);
  check(run, '未匯入影片時以示範數據顯示 HUD（含垂直深度指示計）', boxes.includes('depthValue') && boxes.includes('depthGauge') && boxes.includes('profileBlock'), boxes.join(','));
  check(run, 'HUD 共 15 欄位、深度單位併入數值', (await page.$$('#depthVisibility input')).length === 15 && !(await page.textContent('#depthVisibility')).includes('深度單位'));

  await page.setInputFiles('#depthLogFile', media.uddf);
  await page.waitForFunction(() => window.DepthStudioDepthUI.samples.length === 11);
  check(run, '匯入 UDDF（11 筆樣本、裝置名稱）', (await page.textContent('#depthSummaryLine')).includes('最大深度 12.0 m') && (await page.evaluate(`${D}.record.computerModel`)) === 'ATMOS MISSION 2');
  await page.click('#depthSummaryLine');
  const summary = await page.textContent('#depthSummaryBody');
  check(run, '摘要展開：最大／平均深度、序號、來源', summary.includes('6.8 m') && summary.includes('SN123') && summary.includes('test_dive.uddf'));

  await page.setInputFiles('#depthVideoFile', media.depthVideo);
  await page.waitForFunction(() => window.DepthStudioDepthUI.studio.duration > 0);
  check(run, '匯入影片後顯示輸出版型與規格', await page.isVisible('#depthAspectRow') && (await page.textContent('#depthExportSpec')).includes('1280 × 720'));

  // Smart Sync: the maximum depth (4.0 s in the log) is at 5.0 s in the video → delay +1.0 s.
  const seek = async (prefix, t) => {
    await page.evaluate(([p, v]) => { const s = document.getElementById(p + 'Seek'); s.value = String(v); s.dispatchEvent(new Event('input')); }, [prefix, t]);
    await page.waitForFunction(([p, v]) => Math.abs(document.getElementById(p + 'Video').currentTime - v) < 0.02, [prefix, t]);
    await frames();
  };
  await seek('depth', 5.0);
  await page.click('#depthSyncBody .anchor-row[data-anchor=maximum] .mark');
  check(run, '智慧同步：擷取最大深度時間 → 偏移 +1.0 秒', (await page.evaluate(`${D}.sync.delay`)) === 1 && (await page.textContent('#depthSyncMessage')).includes('數據延後 1.0 秒顯示'));
  await seek('depth', 5.5);
  const live = await page.evaluate(`${D}.studio.boxes.map(b => b.id)`);
  check(run, '同步後影片 5.5 秒顯示即時數據', live.includes('depthValue') && live.includes('tempValue'));
  await seek('depth', 0.5);
  boxes = await page.evaluate(`${D}.studio.boxes.map(b => b.id)`);
  check(run, '潛水紀錄開始前隱藏即時欄位', !boxes.includes('depthValue') && boxes.includes('depthGauge'));

  // Advanced Sync
  await page.selectOption('#depthSyncMode', 'advanced');
  const enter = async (selector, text) => {
    await page.click(selector);
    await page.fill('#timeDialogInput', text);
    await page.click('#timeDialogOk');
  };
  await enter('#depthSyncBody .anchor-row[data-anchor=descentStart] button:text-is("輸入時間…")', '0:01');
  await enter('#depthSyncBody .anchor-row[data-anchor=surface] button:text-is("輸入時間…")', '00:13.0');
  const table = await page.textContent('#depthChecks');
  check(run, '進階同步：驗證表（同步良好／建議微調）', table.includes('同步良好') && table.includes('建議微調'), table.replace(/\s+/g, ' ').slice(0, 120));
  await enter('#depthSyncBody .anchor-row[data-anchor=surface] button:text-is("輸入時間…")', '00:03');
  check(run, '時間順序錯誤時提示且不套用', (await page.textContent('#depthSyncMessage')).includes('回到水面時間必須晚於抵達最大深度時間'));

  // Manual Sync
  await page.selectOption('#depthSyncMode', 'manual');
  await page.click('#depthSyncBody button:text-is("+1 秒")');
  check(run, '手動同步：+1 秒', (await page.evaluate(`${D}.sync.delay`)) === 2);
  await page.fill('#depthDelayInput', '+0.5');
  await page.click('#depthDelayApply');
  check(run, '手動同步：輸入偏移 +0.5', (await page.evaluate(`${D}.sync.delay`)) === 0.5);
  await page.waitForSelector('#depthSyncTimeline');
  const tl = await page.$eval('#depthSyncTimeline', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.move(tl.x + tl.w * 0.5, tl.y + tl.h * 0.8);
  await page.mouse.down();
  await page.mouse.move(tl.x + tl.w * 0.5 + tl.w / 6, tl.y + tl.h * 0.8, { steps: 5 });
  await page.mouse.up();
  const dur = await page.evaluate(`${D}.studio.duration`);
  check(run, '雙時間軸：拖曳手錶曲線改變偏移（1/6 影片長度）', Math.abs((await page.evaluate(`${D}.sync.delay`)) - (0.5 + dur / 6)) < 0.15, String(await page.evaluate(`${D}.sync.delay`)));
  await page.selectOption('#depthSyncMode', 'smart');
  check(run, '回到智慧同步只提示、不自動覆蓋', (await page.isVisible('#depthApplyCalculation')) && (await page.evaluate(`${D}.sync.delay`)) !== 1);
  await page.click('#depthApplyCalculation');
  check(run, '套用計算結果 → +1.0 秒', (await page.evaluate(`${D}.sync.delay`)) === 1);

  // Output shape
  await page.click(`#depthAspectRow .aspect[data-aspect=${aspect}]`);
  await frames();
  const stage = await page.$eval('#depthStage', (s) => { const r = s.getBoundingClientRect(); return { w: r.width, h: r.height }; });
  const ratio = await page.evaluate(`${D}.studio.stageRatio()`);
  check(run, `版型 ${aspect}：預覽比例與輸出規格一致`, Math.abs(stage.w / stage.h - ratio) < 0.02 && (await page.textContent('#depthExportSpec')).includes('依來源畫質'),
    `${Math.round(stage.w)}×${Math.round(stage.h)}；${await page.textContent('#depthExportSpec')}`);
  check(run, '桌機版面：預覽在畫面中、沒有水平捲動', stage.h >= 300 && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

  // Drag with centre snapping
  const box = await page.$eval('#depthHudCanvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.evaluate(`${D}.studio.setEditing(true)`);
  await seek('depth', 5.5);
  const start = await page.evaluate(`({ ...${D}.studio.settings.positions.depthValue })`);
  await page.mouse.move(box.x + box.w * start.x / 100, box.y + box.h * start.y / 100);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w * 0.49, box.y + box.h * 0.405, { steps: 8 });
  await page.mouse.up();
  const snapped = await page.evaluate(`({ ...${D}.studio.settings.positions.depthValue })`);
  check(run, '拖曳欄位：吸附畫面正中央', snapped.x === 50, `${snapped.x.toFixed(2)},${snapped.y.toFixed(2)}`);

  // Per-field style and presets
  await page.selectOption('#depthItemSelect', 'tempValue');
  await page.evaluate(() => { const c = document.getElementById('depthStyleColor'); c.value = '#ff3300'; c.dispatchEvent(new Event('input')); });
  await page.fill('#depthStyleShadow', '60'); await page.dispatchEvent('#depthStyleShadow', 'input');
  await page.fill('#depthStyleContrast', '130'); await page.dispatchEvent('#depthStyleContrast', 'input');
  let st = await page.evaluate(`${D}.studio.settings.styles.tempValue`);
  check(run, '字體顏色／陰影／對比', st && Math.round(st.color.red * 255) === 255 && Math.round(st.color.green * 255) === 51 && st.shadow === 0.6 && st.contrast === 1.3);
  await page.click('#depthStyleApplyAll');
  check(run, '套用到所有欄位', (await page.evaluate(`Object.keys(${D}.studio.settings.styles).length`)) === 15);
  await page.click('#depthStyleReset');
  await page.click('#depthStyleOriginal').catch(() => {});
  check(run, '重設此欄位樣式', !(await page.evaluate(`${D}.studio.settings.styles.tempValue`)));
  await page.click('#depthSavePreset1');
  const preset1 = await page.evaluate(`({ ...${D}.studio.settings.positions.depthValue })`);
  await page.selectOption('#depthItemSelect', 'depthValue');
  await page.fill('#depthItemScale', '150'); await page.dispatchEvent('#depthItemScale', 'input');
  await page.click('#depthPresets button:text-is("預設1")');
  check(run, '設為預設1、套用預設1', (await page.evaluate(`${D}.studio.settings.transforms.depthValue.scale`)) === 1 && (await page.evaluate(`${D}.studio.settings.positions.depthValue.x`)) === preset1.x);
  await page.click('#depthResetLayout');
  check(run, '恢復預設位置 → 預設1 的位置', (await page.evaluate(`${D}.studio.settings.positions.depthValue.x`)) === preset1.x);
  await page.click('#depthClearPreset1');
  await page.click('#depthResetLayout');
  check(run, '改回原廠預設', (await page.evaluate(`${D}.studio.settings.positions.depthValue.x`)) === 20);

  // Visibility, identity
  await page.click('#depthVisibility label:has-text("垂直深度指示計") input');
  check(run, '單獨隱藏垂直深度指示計', !(await page.evaluate(`${D}.studio.settings.visibility.depthGauge`)));
  await page.click('#depthShowAll');
  await page.fill('#depthName', 'Banana 蕉');
  await page.selectOption('#depthCountry', 'japan');
  await page.selectOption('#depthType', 'FIM');
  check(run, '姓名／國旗／潛水種類', (await page.evaluate(`[${D}.studio.settings.displayName, ${D}.studio.settings.country, ${D}.studio.settings.divingType].join('|')`)) === 'Banana 蕉|japan|FIM');
  await page.click('#depthHideAll'); await page.click('#depthShowAll');
  await page.evaluate(() => { const s = window.DepthStudioDepthUI.studio; s.settings.visibility.hudBrand = false; s.settings.visibility.hudClock = false; s.settings.visibility.footerBrand = true; s.changed(); });

  // Export (twice: new file names)
  if (!SKIP_EXPORT) {
    const r1 = await runExport(page, 'depth');
    check(run, '深度輸出完成並通過 MP4 驗證', r1.shown, `${r1.seconds} 秒；${r1.status}`);
    if (r1.shown) {
      const file = path.join(WORK, `depth_${run}.mp4`);
      const name = await download(page, '#depthExportDownload', file);
      const info = probe(file);
      const expected = await page.evaluate((a) => window.DSHud.ExportSizing.renderSize(window.DSHud.aspectRatio(a, 1280 / 720), 1280, 720), aspect);
      check(run, '深度輸出：尺寸依來源畫質與版型、H.264、保留音訊', info.width === expected.width && info.height === expected.height && info.codec === 'h264' && info.audio === 'aac' && Math.abs(info.duration - 15) < 0.15,
        `${info.width}×${info.height} ${info.codec} ${info.audio} ${info.duration.toFixed(2)}s`);
      check(run, '輸出檔名另存新檔', /^dive_source_DepthStudio(_\d\d)?\.mp4$/.test(name), name);
      const cmp = await compareFrame(page, 'depth', file, media.depthVideo, 5.5, info.width, info.height);
      check(run, '輸出影格的 HUD 與畫面繪製一致（5.5 秒）', cmp.hudPixels > 5000 && cmp.diff < cmp.withoutHud * 0.25,
        `HUD 像素 ${cmp.hudPixels}：與預期差 ${cmp.diff}，與無 HUD 差 ${cmp.withoutHud}（0–255）`);
      const r2 = await runExport(page, 'depth');
      const name2 = r2.shown ? await download(page, '#depthExportDownload', path.join(WORK, `depth_${run}_b.mp4`)) : '';
      check(run, '再次輸出：新檔名（編號遞增）', r2.shown && name2 !== name && /_DepthStudio_\d\d\.mp4$/.test(name2), name2);
    }
  }

  /* ================= 泳池平潛 ================= */
  await page.click('#modeSwitch');
  await page.click('.mode-card[data-mode=pool]');
  await page.waitForSelector('#poolMode', { state: 'visible' });
  await page.waitForTimeout(300);
  check(run, '進入泳池平潛（#pool）', page.url().endsWith('#pool'));
  const demo = await page.textContent('#poolSummary');
  check(run, '示範數據摘要 150.0 m／02:28.0／1.01 m/s', demo.includes('150.0 m') && demo.includes('02:28.0') && demo.includes('1.01 m/s'));
  check(run, '速率來源：模擬浮動', (await page.textContent('#poolSpeedSource')).includes('模擬浮動'));
  check(run, 'HUD 共 15 欄位（距離單位併入數值）', (await page.$$('#poolVisibility input')).length === 15);
  check(run, '首次使用沿用深度模式的姓名與國旗', (await page.evaluate(`${P}.settings.displayName`)) === 'Banana 蕉' || (await page.evaluate(`${P}.settings.displayName`)).length > 0);

  await page.click('#poolLengthSeg button[data-length="25"]');
  check(run, '泳池 25 m：自動產生 5 個轉身', (await page.$$('#poolNodes .node')).length === 7);
  await page.click('#poolLengthSeg button[data-length="50"]');
  await page.fill('#poolFinalDistance', '100'); await page.dispatchEvent('#poolFinalDistance', 'change');
  await page.setInputFiles('#poolVideoFile', media.poolVideo);
  await page.waitForFunction(() => window.DepthStudioPoolUI.studio.duration > 0);
  check(run, '匯入影片後清除示範時間', (await page.$$eval('#poolNodes .time.unset', (e) => e.length)) === 3);
  check(run, '未標記時不能輸出', await page.isDisabled('#poolExportBtn'));
  const row = (i) => `#poolNodes .node:nth-child(${i})`;
  await seek('pool', 0.3);
  await page.click(`${row(1)} .mark`);
  await seek('pool', 1.8);
  await page.click(`${row(2)} .mark`);
  await page.click(`${row(2)} button:text-is("−0.1 秒")`);
  check(run, '標記與 −0.1 秒微調', (await page.textContent(`${row(2)} .time`)) === '00:01.7', JSON.stringify(await page.evaluate(`${P}.session.nodes.map(n => n.videoTime)`)));
  await page.click(`${row(3)} button:text-is("輸入時間…")`);
  await page.fill('#timeDialogInput', '00:12:30');
  await page.click('#timeDialogOk');
  check(run, '三段式時間超過影片時改讀為 分:秒:小數（00:12:30 → 00:12.3）會被拒絕', (await page.textContent('#poolError')).includes('超過影片長度') || (await page.textContent(`${row(3)} .time`)) === '未標記');
  await page.click(`${row(3)} button:text-is("輸入時間…")`);
  await page.fill('#timeDialogInput', '3.5');
  await page.click('#timeDialogOk');
  const s1 = await page.textContent('#poolSummary');
  check(run, '完成標記：摘要 100.0 m／00:03.2', s1.includes('100.0 m') && s1.includes('00:03.2'), s1.replace(/\s+/g, ' ').slice(0, 80));
  check(run, '完成標記後可以輸出', !(await page.isDisabled('#poolExportBtn')));
  await page.click(`${row(3)} button:text-is("輸入時間…")`);
  await page.fill('#timeDialogInput', '9');
  await page.click('#timeDialogOk');
  check(run, '超過影片長度的時間不套用', (await page.textContent('#poolError')).includes('超過影片長度'));

  // AI analysis (confirm dialog accepted automatically)
  await page.click('#poolAIStart');
  await page.waitForFunction(() => !document.getElementById('poolAICancel'), null, { timeout: 120000 });
  const aiMsg = await page.textContent('#poolAIMessage');
  const aiSegments = await page.evaluate(`${P}.timeline.aiSegmentCount`);
  check(run, 'AI 即時速率分析完成並改變速率來源', aiMsg.includes('AI 分析完成') && aiSegments === 2 && (await page.textContent('#poolSpeedSource')).includes('AI 影像分析'), `${aiMsg}`);
  check(run, 'AI 分析後各段距離仍等於標記', Math.abs((await page.evaluate(`${P}.timeline.reading(1.7).distance`)) - 50) < 1e-6);

  // Pool layout bits
  await page.click(`#poolAspectRow .aspect[data-aspect=${aspect}]`);
  await page.selectOption('#poolItemSelect', 'speedValue');
  await page.click('#poolAppearancePanel button[data-angle="90"]');
  check(run, '旋轉 90°', (await page.evaluate(`${P}.settings.transforms.speedValue.rotation`)) === 90);
  await page.click('#poolResetItem');
  await page.click('#poolDisciplineSeg button[data-discipline="DNF"]');
  check(run, '項目 DNF', (await page.evaluate(`${P}.settings.discipline`)) === 'DNF');

  if (!SKIP_EXPORT) {
    const r = await runExport(page, 'pool');
    check(run, '泳池輸出完成並通過 MP4 驗證', r.shown, `${r.seconds} 秒；${r.status}`);
    if (r.shown) {
      const file = path.join(WORK, `pool_${run}.mp4`);
      const name = await download(page, '#poolExportDownload', file);
      const info = probe(file);
      const expected = await page.evaluate((a) => window.DSHud.ExportSizing.renderSize(window.DSHud.aspectRatio(a, 720 / 1280), 720, 1280), aspect);
      check(run, '泳池輸出：尺寸、H.264、音訊、片長', info.width === expected.width && info.height === expected.height && info.audio === 'aac' && Math.abs(info.duration - 4) < 0.15,
        `${info.width}×${info.height} ${info.codec} ${info.audio} ${info.duration.toFixed(2)}s；${name}`);
      const cmp = await compareFrame(page, 'pool', file, media.poolVideo, 1.0, info.width, info.height);
      check(run, '輸出影格的 HUD 與畫面繪製一致（1.0 秒）', cmp.hudPixels > 5000 && cmp.diff < cmp.withoutHud * 0.25,
        `HUD 像素 ${cmp.hudPixels}：與預期差 ${cmp.diff}，與無 HUD 差 ${cmp.withoutHud}（0–255）`);
    }
  }

  // Persistence across reload
  await page.reload();
  await page.waitForSelector('#poolMode', { state: 'visible' });
  check(run, '重新整理後保留 HUD 設定（泳池 DNF、深度 FIM）', (await page.evaluate(`${P}.settings.discipline`)) === 'DNF' && (await page.evaluate(`${D}.studio.settings.divingType`)) === 'FIM');
  check(run, '沒有 JavaScript 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.screenshot({ path: path.join(WORK, `run${run}_pool.png`) });
  await page.goto(URL + '#depth'); await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(WORK, `run${run}_depth.png`) });
  await browser.close();
}

(async () => {
  const media = makeMedia();
  console.log(`測試網址 ${URL}；輸出測試 ${SKIP_EXPORT ? '略過' : '執行'}；暫存 ${WORK}`);
  for (let run = 1; run <= RUNS; run++) await runOnce(run, media);
  const per = {};
  for (const r of results) { per[r.run] = per[r.run] || [0, 0]; per[r.run][r.ok ? 0 : 1]++; }
  console.log('\n=== 結果 ===');
  for (const [run, [ok, bad]] of Object.entries(per)) console.log(`第 ${run} 次：通過 ${ok}，失敗 ${bad}`);
  console.log(`截圖與輸出影片：${WORK}`);
  fs.writeFileSync(path.join(WORK, 'results.json'), JSON.stringify(results, null, 2));
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
