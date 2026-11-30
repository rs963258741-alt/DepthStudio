/*
 * Depth Studio Web — acceptance test (網頁版更新需求與驗收報告書 04–06), headless Chromium.
 *
 *   python3 -m http.server 8765                     # repository root
 *   node tests/e2e-web.cjs --round 1|2 [--out DIR]   # Playwright, ffmpeg/ffprobe, Python Pillow
 *
 * Round 1 (功能對照): 電腦版 and 手機版 with the same 60 fps material: import video + dive log,
 *   preview, sync, HUD editing (mouse / touch), MP4 export, product checks, help text, Garmin
 *   multi-dive FIT, pool mode with AI speed.
 * Round 2 (獨立重跑): fresh pages, both layouts again with other shapes, plus layout switching while
 *   editing, the remembered layout, wrong files, short / long exports and 30/59.94/60/120 fps,
 *   4K60 and 4K120 materials.
 *
 * Environment: DS_URL, MEDIABUNNY_FILE (mediabunny@1.65.2 dist/bundles/mediabunny.mjs),
 * FITSDK_DIR (@garmin/fitsdk@21.222.0 package dir), GARMIN_FIT (multi-dive FIT for the split test),
 * DS_MEDIA (folder for generated materials, reused between rounds).
 */
const { chromium, devices } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const ROUND = Number(arg('--round', '1'));
const PAGE_URL = process.env.DS_URL || 'http://localhost:8765/index.html';
const OUT = arg('--out', fs.mkdtempSync(path.join(os.tmpdir(), `ds-round${ROUND}-`)));
const MEDIA = process.env.DS_MEDIA || path.join(os.tmpdir(), 'ds-media');
const MB_FILE = process.env.MEDIABUNNY_FILE;
const FITSDK = process.env.FITSDK_DIR;
const GARMIN_FIT = process.env.GARMIN_FIT;
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(MEDIA, { recursive: true });
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });

/* ---------------- materials ---------------- */
function material(name, size, rate, seconds, pattern = 'testsrc2') {
  const file = path.join(MEDIA, `${name}.mp4`);
  if (!fs.existsSync(file)) {
    sh('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${pattern}=size=${size}:rate=${rate}:duration=${seconds}`,
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds + 0.12}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', file]);
  }
  return file;
}
function specOf(file) {
  const out = JSON.parse(sh('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  const v = out.streams.find((s) => s.codec_type === 'video');
  const a = out.streams.find((s) => s.codec_type === 'audio');
  const [n, d] = String(v.avg_frame_rate || v.r_frame_rate).split('/').map(Number);
  return { width: v.width, height: v.height, fps: d ? n / d : n, codec: v.codec_name, frames: Number(v.nb_frames) || null,
    duration: Number(out.format.duration), videoDuration: Number(v.duration), audio: a ? a.codec_name : null, audioDuration: a ? Number(a.duration) : null };
}
const specText = (s) => `${s.width}×${s.height}・${s.fps.toFixed(2)} fps・${s.duration.toFixed(2)} s・${s.codec}・${s.audio ? '有音訊' : '無音訊'}`;
function makeUddf() {
  const file = path.join(MEDIA, 'test_dive.uddf');
  const depths = [0, 3, 6, 9, 12, 12, 10, 7, 4, 2, 0];
  const wps = depths.map((d, i) => `<waypoint><divetime>${i}</divetime><depth>${d}</depth><temperature>${(301.15 - i * 0.1).toFixed(2)}</temperature></waypoint>`).join('');
  fs.writeFileSync(file, `<?xml version="1.0"?><uddf><diver><owner><equipment><divecomputer id="dc"><name>ATMOS Mission 2</name><model>ATMOS MISSION 2</model><serialnumber>SN123</serialnumber></divecomputer></equipment></owner></diver>
<profiledata><repetitiongroup><dive><informationbeforedive><datetime>2026-11-20T10:00:00</datetime></informationbeforedive><samples>${wps}</samples>
<informationafterdive><greatestdepth>12.0</greatestdepth><averagedepth>6.8</averagedepth><diveduration>10</diveduration></informationafterdive></dive></repetitiongroup></profiledata></uddf>`);
  return file;
}
function makeBadFiles() {
  const dir = path.join(MEDIA, 'bad');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'not_a_video.mp4'), 'this is not a video file');
  fs.writeFileSync(path.join(dir, 'broken.fit'), Buffer.from([14, 16, 0x6c, 0x08, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54, 0, 0]));
  fs.writeFileSync(path.join(dir, 'not_uddf.xml'), '<?xml version="1.0"?><note><to>x</to></note>');
  fs.writeFileSync(path.join(dir, 'dive.csv'), 'time,depth\n0,0\n1,3\n');
  return dir;
}

/* ---------------- results ---------------- */
const results = [];
const env = { browser: '', round: ROUND };
function record(section, layout, name, status, detail = '', extra = {}) {
  results.push({ round: ROUND, section, layout, name, status, detail, ...extra });
  const mark = status === 'pass' ? '✓' : status === 'fail' ? '✗' : '–';
  console.log(`  ${mark} [${layout}] ${name}${detail ? ' — ' + detail : ''}`);
}
const check = (section, layout, name, ok, detail, extra) => record(section, layout, name, ok ? 'pass' : 'fail', detail, extra);

/* ---------------- page helpers ---------------- */
async function newPage(browser, layout) {
  const opts = layout === 'mobile' ? { ...devices['iPhone 13'] } : { viewport: { width: 1920, height: 1080 } };
  const context = await browser.newContext(opts);
  const page = await context.newPage();
  page.errors = [];
  page.dialogs = [];
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('dialog', (d) => { page.dialogs.push(d.message()); d.accept(); });
  if (MB_FILE) await page.route('https://cdn.jsdelivr.net/npm/mediabunny@1.65.2/+esm', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(MB_FILE) }));
  if (FITSDK) {
    await page.route('https://cdn.jsdelivr.net/npm/@garmin/fitsdk@21.222.0/**', (r) => {
      const rel = new URL(r.request().url()).pathname.split('/fitsdk@21.222.0/')[1];
      r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(path.join(FITSDK, rel)) });
    });
  }
  page.layout = layout;
  return { context, page };
}
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
async function seek(page, prefix, t) {
  await page.evaluate(([p, v]) => { const s = document.getElementById(p + 'Seek'); s.value = String(v); s.dispatchEvent(new Event('input')); }, [prefix, t]);
  await page.waitForFunction(([p, v]) => Math.abs(document.getElementById(p + 'Video').currentTime - v) < 0.02, [prefix, t]);
  await frames(page);
}
async function press(page, selector) {
  await page.locator(selector).first().scrollIntoViewIfNeeded();
  if (page.layout === 'mobile') await page.tap(selector); else await page.click(selector);
}
async function enterTime(page, selector, text) {
  await press(page, selector);
  await page.fill('#timeDialogInput', text);
  await page.click('#timeDialogOk');
}
/** Canvas box (CSS px) of a HUD field: centre and size including scale. */
async function fieldBox(page, ui, id) {
  return page.evaluate(([ui, id]) => {
    const st = window[ui.replace(/^window\./, '')].studio;
    const r = st.canvas.getBoundingClientRect();
    const b = st.boxes.find((x) => x.id === id);
    if (!b) return null;
    const dpr = st.dpr || 1;
    return { x: r.left + b.cx / dpr, y: r.top + b.cy / dpr, hw: b.halfW * b.k / dpr, hh: b.halfH * b.k / dpr, stageW: r.width, stageH: r.height, left: r.left, top: r.top };
  }, [ui, id]);
}
/** A drag with the mouse (電腦版) or one finger through CDP touch events (手機版). */
async function drag(page, from, to, steps = 8, delay = 15) {
  if (page.layout === 'mobile') {
    const cdp = await page.context().newCDPSession(page);
    const point = (p) => [{ x: p.x, y: p.y, id: 1, radiusX: 4, radiusY: 4, force: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from) });
    for (let i = 1; i <= steps; i++) {
      const p = { x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(p) });
      if (delay) await page.waitForTimeout(delay);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps);
      if (delay) await page.waitForTimeout(delay);
    }
    await page.mouse.up();
  }
  await frames(page);
}
/** Where a drag by (dx, dy) CSS px should put the field, with the 6 px snapping to the centre / other fields. */
async function expectedDrop(page, ui, id, from, dx, dy) {
  return page.evaluate(([ui, id, from, dx, dy]) => {
    const st = window[ui.replace(/^window\./, '')].studio;
    const r = st.canvas.getBoundingClientRect();
    const others = st.model.items.filter((i) => i.id !== id && (st.settings.visibility[i.id] ?? true)).map((i) => st.settings.positions[i.id]);
    return window.DSHud.snapFixed(from.x + dx / r.width * 100, from.y + dy / r.height * 100, st.settings.verticalOffset, others, r.width, r.height);
  }, [ui, id, from, dx, dy]);
}
async function tapAt(page, p) {
  if (page.layout === 'mobile') await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
  await frames(page);
}
async function download(page, selector, file) {
  const data = await page.evaluate(async (sel) => {
    const a = document.querySelector(sel);
    const buf = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return { b64: btoa(s), name: a.download };
  }, selector);
  fs.writeFileSync(file, Buffer.from(data.b64, 'base64'));
  return data.name;
}
async function runExport(page, prefix) {
  const t0 = Date.now();
  const dialogsBefore = page.dialogs.length;
  await press(page, `#${prefix}ExportBtn`);
  await page.waitForFunction(() => !window.DSExport.isBusy(), null, { timeout: 1800000, polling: 1000 });
  const shown = await page.$eval(`#${prefix}ExportDownload`, (a) => a.style.display !== 'none' && !!a.href);
  const progressText = await page.textContent(`#${prefix}ExportElapsed`);
  check('04 輸出', page.layout === 'mobile' ? '手機版' : '電腦版', '輸出結束後進度顯示「已完成」（第一輪發現的問題）',
    shown ? progressText.startsWith('輸出進度 100%，已完成') : progressText === '', progressText);
  return { shown, seconds: Math.round((Date.now() - t0) / 1000), status: await page.textContent(`#${prefix}Status`),
    info: await page.textContent(`#${prefix}ExportInfo`), dialogs: page.dialogs.slice(dialogsBefore) };
}

/** Product checks: full decode, no black frames, head / middle / tail HUD against the page's own drawing. */
async function verifyProduct(page, ui, file, source, expect, label) {
  const spec = specOf(file);
  const issues = [];
  if (spec.width !== expect.width || spec.height !== expect.height) issues.push(`解析度 ${spec.width}×${spec.height}，預期 ${expect.width}×${expect.height}`);
  if (Math.abs(spec.fps - expect.fps) / expect.fps > 0.01) issues.push(`影格率 ${spec.fps.toFixed(2)}，預期 ${expect.fps.toFixed(2)}`);
  // Expected length = the source's video length (phone recordings often have slightly longer audio).
  if (Math.abs(spec.videoDuration - expect.duration) > 0.1) issues.push(`影像長度 ${spec.videoDuration.toFixed(2)}，預期 ${expect.duration.toFixed(2)}`);
  if (!spec.audio) issues.push('沒有音訊');
  else if (Math.abs(spec.audioDuration - spec.videoDuration) > 0.25 + 0.12) issues.push(`音訊 ${spec.audioDuration.toFixed(2)} s 與影像 ${spec.videoDuration.toFixed(2)} s 相差過大`);
  let decodeErrors = '';
  try { decodeErrors = sh('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { decodeErrors = String(e.stderr || e); }
  if (decodeErrors.trim()) issues.push('解碼錯誤：' + decodeErrors.trim().slice(0, 120));
  const decodedFrames = Number((sh('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]) || '0').trim());
  const expectedFrames = Math.round(expect.duration * expect.fps);
  if (Math.abs(decodedFrames - expectedFrames) > Math.max(2, expectedFrames * 0.02)) issues.push(`可解碼影格 ${decodedFrames}，預期約 ${expectedFrames}`);
  const hud = [];
  for (const fraction of [0.08, 0.5, 0.92]) {
    const T = Math.round(expect.duration * fraction * expect.fps) / expect.fps;
    const cmp = await compareFrame(page, ui, file, source, T, spec.width, spec.height);
    hud.push(cmp);
    if (cmp.meanLuma < 8) issues.push(`${T.toFixed(2)} 秒影格接近全黑`);
    if (!(cmp.hudPixels > 1000 && cmp.diff < cmp.withoutHud * 0.3)) issues.push(`${T.toFixed(2)} 秒 HUD 與預覽繪製不符（差 ${cmp.diff}／無 HUD ${cmp.withoutHud}）`);
  }
  const detail = `${specText(spec)}；可解碼 ${decodedFrames} 格；HUD 片頭／中段／片尾與預期差 ${hud.map((h) => h.diff).join('／')}（無 HUD ${hud.map((h) => h.withoutHud).join('／')}）`;
  return { ok: issues.length === 0, issues, spec, detail: issues.length ? issues.join('；') + '｜' + detail : detail, label };
}
async function compareFrame(page, ui, exported, source, T, W, Hh) {
  const stem = exported.replace(/\.mp4$/, '');
  const outPng = `${stem}_${T.toFixed(3)}.png`, srcPng = `${stem}_src_${T.toFixed(3)}.png`, expPng = `${stem}_exp_${T.toFixed(3)}.png`;
  sh('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(T), '-i', exported, '-frames:v', '1', outPng]);
  sh('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(T), '-i', source, '-frames:v', '1', srcPng]);
  const expected = await page.evaluate(async ({ ui, srcB64, T, W, Hh }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + srcB64;
    await img.decode();
    const c = document.createElement('canvas'); c.width = W; c.height = Hh;
    const ctx = c.getContext('2d');
    const fill = Math.max(W / img.width, Hh / img.height);
    ctx.drawImage(img, (W - img.width * fill) / 2, (Hh - img.height * fill) / 2, img.width * fill, img.height * fill);
    const job = window[ui.replace(/^window\./, '')].exportJob();
    job.draw(ctx, W, Hh, T, job.buildCache(W, Hh));
    return c.toDataURL('image/png').split(',')[1];
  }, { ui, srcB64: fs.readFileSync(srcPng).toString('base64'), T, W, Hh });
  fs.writeFileSync(expPng, Buffer.from(expected, 'base64'));
  const r = sh('python3', ['-c', `
import sys
from PIL import Image, ImageStat
out=Image.open(sys.argv[1]).convert('L');exp=Image.open(sys.argv[2]).convert('L').resize(out.size);src=Image.open(sys.argv[3]).convert('L').resize(out.size)
o,e,s=list(out.getdata()),list(exp.getdata()),list(src.getdata())
mask=[i for i in range(len(e)) if abs(e[i]-s[i])>40]
de=sum(abs(o[i]-e[i]) for i in mask)/max(1,len(mask)); ds=sum(abs(o[i]-s[i]) for i in mask)/max(1,len(mask))
print(f"{de:.2f} {ds:.2f} {len(mask)} {ImageStat.Stat(out).mean[0]:.1f}")`, outPng, expPng, srcPng]).trim().split(' ');
  return { T, diff: Number(r[0]), withoutHud: Number(r[1]), hudPixels: Number(r[2]), meanLuma: Number(r[3]), files: [outPng, expPng] };
}
async function expectedSize(page, aspect, w, h) {
  return page.evaluate(([a, w, h]) => window.DSHud.ExportSizing.renderSize(window.DSHud.aspectRatio(a, w / h), w, h), [aspect, w, h]);
}

/* ---------------- flows ---------------- */
async function depthFlow(browser, layout, media, aspect) {
  const L = layout === 'mobile' ? '手機版' : '電腦版';
  const { context, page } = await newPage(browser, layout);
  const D = 'window.DepthStudioDepthUI';
  await page.goto(PAGE_URL);
  check('02 版型', L, `首次開啟依視窗寬度選擇${L}`, (await page.textContent('#layoutLabel')) === L);
  await press(page, '.mode-card[data-mode=depth]');
  await page.waitForSelector('#depthMode', { state: 'visible' });
  check('02 版型', L, '頁面沒有橫向捲動', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  // Help texts (1.6)
  const helpHidden = await page.$$eval('.help', (els) => els.every((e) => e.offsetParent === null));
  await press(page, '#helpToggle');
  const helpShown = await page.$$eval('#depthMode .help', (els) => els.filter((e) => e.offsetParent !== null).length);
  await press(page, '#helpToggle');
  check('03 功能', L, '說明文字預設隱藏，「?」可顯示／隱藏', helpHidden && helpShown > 5, `顯示 ${helpShown} 則`);
  // Import
  await page.setInputFiles('#depthLogFile', media.uddf);
  await page.waitForFunction(() => window.DepthStudioDepthUI.samples.length === 11);
  await page.setInputFiles('#depthVideoFile', media.main);
  await page.waitForFunction(() => window.DepthStudioDepthUI.studio.duration > 0);
  const src = specOf(media.main);
  check('03 功能', L, '匯入 60 fps 影片與 UDDF', (await page.textContent('#depthSummaryLine')).includes('12.0 m') && (await page.evaluate(`${D}.studio.duration`)) > 11.9, specText(src), { material: specText(src) });
  // Playback
  await press(page, '#depthPlay');
  await page.waitForFunction(() => window.DepthStudioDepthUI.studio.currentTime > 0.5, null, { timeout: 10000 });
  await press(page, '#depthPlay');
  check('03 功能', L, '播放、暫停', await page.evaluate(() => document.getElementById('depthVideo').paused));
  // Smart sync: maximum 4.0 s in the log at 5.0 s in the video → +1.0 s
  await seek(page, 'depth', 5.0);
  await press(page, '#depthSyncBody .anchor-row[data-anchor=maximum] .mark');
  check('03 功能', L, '智慧同步：擷取最大深度時間 → 偏移 +1.0 秒', (await page.evaluate(`${D}.sync.delay`)) === 1);
  check('03 功能', L, '進階同步不再顯示誤差驗證表（1.7）', (await page.$$('#depthChecks')).length === 0);
  await page.selectOption('#depthSyncMode', 'manual');
  await press(page, '#depthSyncBody button:text-is("+0.1 秒")');
  await page.fill('#depthDelayInput', '+1');
  await press(page, '#depthDelayApply');
  await page.selectOption('#depthSyncMode', 'smart');
  check('03 功能', L, '手動同步微調後回到智慧同步保留偏移', (await page.evaluate(`${D}.sync.delay`)) === 1);
  // Shape
  await press(page, `#depthAspectRow .aspect[data-aspect=${aspect}]`);
  await seek(page, 'depth', 6.0);
  const boxIds = await page.evaluate(`${D}.studio.boxes.map(b => b.id)`);
  check('03 功能', L, '即時數據、深度曲線與指示計顯示', ['depthValue', 'elapsedValue', 'tempValue', 'speedValue', 'profileBlock', 'depthGauge'].every((id) => boxIds.includes(id)), boxIds.join(','));
  const order = boxIds.indexOf('depthGauge') < boxIds.indexOf('depthValue') && boxIds.indexOf('profileBlock') < boxIds.indexOf('depthValue');
  check('05 HUD', L, '曲線與指示計在文字欄位下層（1.7 drawOrder）', order);
  await hudPrecision(page, D, 'depth', L, ['elapsedValue', 'tempValue'], 'depthValue');
  // Style / preset / visibility / identity
  await page.selectOption('#depthItemSelect', 'tempValue');
  await page.evaluate(() => { const c = document.getElementById('depthStyleColor'); c.value = '#ffcc00'; c.dispatchEvent(new Event('input')); });
  await page.fill('#depthStyleShadow', '50'); await page.dispatchEvent('#depthStyleShadow', 'input');
  check('03 功能', L, '字體顏色／陰影', (await page.evaluate(`${D}.studio.settings.styles.tempValue.shadow`)) === 0.5);
  await press(page, '#depthSavePreset1');
  const p1 = await page.evaluate(`JSON.stringify(${D}.studio.settings.positions)`);
  await page.fill('#depthItemScale', '160'); await page.dispatchEvent('#depthItemScale', 'input');
  await press(page, '#depthPresets button:text-is("預設1")');
  check('03 功能', L, '預設1 儲存與套用', (await page.evaluate(`JSON.stringify(${D}.studio.settings.positions)`)) === p1 && (await page.evaluate(`${D}.studio.settings.transforms.tempValue.scale`)) === 1);
  await page.locator('#depthVisibility label:has-text("垂直深度指示計") input').click();
  check('03 功能', L, '單獨隱藏欄位', !(await page.evaluate(`${D}.studio.settings.visibility.depthGauge`)));
  await press(page, '#depthShowAll');
  await page.fill('#depthName', 'Banana');
  await page.selectOption('#depthCountry', 'japan');
  check('03 功能', L, '姓名與國旗', (await page.evaluate(`${D}.studio.settings.displayName`)) === 'Banana');
  // Export
  const r = await runExport(page, 'depth');
  check('04 輸出', L, `深度模式輸出（60 fps，${aspect}）`, r.shown, `${r.seconds} 秒；${r.status}`);
  if (r.shown) {
    const file = path.join(OUT, `depth_${layout}_${aspect}.mp4`);
    const name = await download(page, '#depthExportDownload', file);
    const exp = await expectedSize(page, aspect, src.width, src.height);
    const v = await verifyProduct(page, D, file, media.main, { ...exp, fps: 60, duration: src.videoDuration }, 'depth');
    record('04 輸出', L, '成品驗證：解析度／影格率／片長／音訊／可解碼／無黑屏／HUD 片頭中段片尾', v.ok ? 'pass' : 'fail', `${name}：${v.detail}`, { output: specText(v.spec), material: specText(src) });
  }
  check('06 回歸', L, '沒有 JavaScript 錯誤', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(OUT, `screen_${layout}_depth.png`), fullPage: false });
  return { context, page };
}

/** 05: first tap selects; slow small drags follow; consecutive drags; release is stable; neighbours not mis-selected; no page scroll. */
async function hudPrecision(page, ui, prefix, L, neighbours, target) {
  await page.evaluate(`${ui}.studio.setEditing(true)`);
  await frames(page);
  const b0 = await fieldBox(page, ui, target);
  await page.evaluate((y) => window.scrollTo(0, y), 0);
  await page.locator(`#${prefix}Stage`).scrollIntoViewIfNeeded();
  const b = await fieldBox(page, ui, target);
  const scroll0 = await page.evaluate(() => scrollY);
  await tapAt(page, { x: b.x, y: b.y });
  check('05 HUD', L, `第一次點擊即選中「${target}」`, (await page.inputValue(`#${prefix}ItemSelect`)) === target);
  const start = await page.evaluate(`({ ...${ui}.studio.settings.positions.${target} })`);
  // Slow, small drag: 9 px over 9 steps (the result may snap within 6 px of the centre / another field).
  const want = await expectedDrop(page, ui, target, start, 9, 9);
  await drag(page, { x: b.x, y: b.y }, { x: b.x + 9, y: b.y + 9 }, 9, 40);
  const afterSmall = await page.evaluate(`({ ...${ui}.studio.settings.positions.${target} })`);
  const dxp = (afterSmall.x - start.x) / 100 * b.stageW, dyp = (afterSmall.y - start.y) / 100 * b.stageH;
  const offBy = Math.hypot((afterSmall.x - want.x) / 100 * b.stageW, (afterSmall.y - want.y) / 100 * b.stageH);
  check('05 HUD', L, '小幅慢速拖曳跟手（9 px）', offBy < 1.5, `移動 ${dxp.toFixed(1)}, ${dyp.toFixed(1)} px；與預期（含吸附）差 ${offBy.toFixed(2)} px`);
  // Consecutive drags, then a pause: the position stays where released.
  let worst = 0, last = afterSmall;
  for (const [dx, dy] of [[25, 0], [0, 20], [-15, -10]]) {
    const bb = await fieldBox(page, ui, target);
    const expectPos = await expectedDrop(page, ui, target, last, dx, dy);
    await drag(page, { x: bb.x, y: bb.y }, { x: bb.x + dx, y: bb.y + dy }, 6, 10);
    last = await page.evaluate(`({ ...${ui}.studio.settings.positions.${target} })`);
    worst = Math.max(worst, Math.hypot((last.x - expectPos.x) / 100 * b.stageW, (last.y - expectPos.y) / 100 * b.stageH));
  }
  const released = last;
  await page.waitForTimeout(400);
  const later = await page.evaluate(`({ ...${ui}.studio.settings.positions.${target} })`);
  check('05 HUD', L, '連續拖曳持續回應、放開後位置穩定', worst < 1.5 && released.x === later.x && released.y === later.y,
    `三次拖曳與預期（含吸附）最大差 ${worst.toFixed(2)} px；放開 0.4 秒後位置不變`);
  check('05 HUD', L, '拖曳期間頁面不捲動', (await page.evaluate(() => scrollY)) === scroll0);
  // Neighbours: tapping each one selects it, not the dragged field next to it.
  let neighbourOk = true; const picked = [];
  for (const id of neighbours) {
    const nb = await fieldBox(page, ui, id);
    if (!nb) { neighbourOk = false; picked.push(`${id}:未顯示`); continue; }
    await tapAt(page, { x: nb.x, y: nb.y + nb.hh * 0.6 });
    const sel = await page.inputValue(`#${prefix}ItemSelect`);
    picked.push(`${id}→${sel}`);
    if (sel !== id) neighbourOk = false;
  }
  check('05 HUD', L, '相鄰欄位不誤選', neighbourOk, picked.join('，'));
  // Small text field: the extra touch area (just under the text) still picks it up.
  const nb = await fieldBox(page, ui, neighbours[0]);
  await tapAt(page, { x: nb.x, y: nb.y + nb.hh + 10 });
  check('05 HUD', L, '文字欄位外加的觸控範圍可選取（文字下方 10 px）', (await page.inputValue(`#${prefix}ItemSelect`)) === neighbours[0]);
  // Centre snap with the fixed 6 px pull.
  await page.selectOption(`#${prefix}ItemSelect`, target);
  const t = await fieldBox(page, ui, target);
  await drag(page, { x: t.x, y: t.y }, { x: t.left + t.stageW / 2 + 4, y: t.y + 3 }, 8, 10);
  const snapped = await page.evaluate(`${ui}.studio.settings.positions.${target}.x`);
  check('05 HUD', L, '吸附畫面中央（固定 6 px）', snapped === 50, `x=${snapped}`);
  // Transforms
  await page.fill(`#${prefix}ItemScale`, '140'); await page.dispatchEvent(`#${prefix}ItemScale`, 'input');
  await press(page, `#${prefix}AppearancePanel button[data-angle="90"]`);
  const tr = await page.evaluate(`({ ...${ui}.studio.settings.transforms.${target} })`);
  const rotated = await fieldBox(page, ui, target);
  await tapAt(page, { x: rotated.x, y: rotated.y });
  check('05 HUD', L, '縮放 140%、旋轉 90° 後仍可點選', tr.scale === 1.4 && tr.rotation === 90 && (await page.inputValue(`#${prefix}ItemSelect`)) === target);
  await press(page, `#${prefix}ResetItem`);
}

async function poolFlow(browser, layout, media, aspect) {
  const L = layout === 'mobile' ? '手機版' : '電腦版';
  const { context, page } = await newPage(browser, layout);
  const P = 'window.DepthStudioPoolUI';
  await page.goto(PAGE_URL + '#pool');
  await page.waitForSelector('#poolMode', { state: 'visible' });
  check('03 功能', L, '泳池平潛：HUD 9 個欄位（1.7）', (await page.$$('#poolVisibility input')).length === 9);
  await page.setInputFiles('#poolVideoFile', media.main);
  await page.waitForFunction(() => window.DepthStudioPoolUI.studio.duration > 0);
  await page.fill('#poolFinalDistance', '100'); await page.dispatchEvent('#poolFinalDistance', 'change');
  const row = (i) => `#poolNodes .node:nth-child(${i})`;
  await seek(page, 'pool', 1.0); await press(page, `${row(1)} .mark`);
  await seek(page, 'pool', 5.5); await press(page, `${row(2)} .mark`);
  await enterTime(page, `${row(3)} button:text-is("輸入時間…")`, '00:10.5');
  const s = await page.textContent('#poolSummary');
  check('03 功能', L, '標記出發、轉身、出水 → 摘要', s.includes('100.0 m') && s.includes('00:09.5'), s.replace(/\s+/g, ' ').slice(0, 60));
  await press(page, '#poolAIStart');
  await page.waitForFunction(() => !document.getElementById('poolAICancel'), null, { timeout: 180000 });
  check('03 功能', L, 'AI 即時速率分析', (await page.textContent('#poolAIMessage')).includes('AI 分析完成'), await page.textContent('#poolAIMessage'));
  await press(page, `#poolAspectRow .aspect[data-aspect=${aspect}]`);
  await seek(page, 'pool', 3.0);
  await hudPrecision(page, P, 'pool', L, ['elapsedValue', 'lapValue'], 'distanceValue');
  const r = await runExport(page, 'pool');
  check('04 輸出', L, `泳池模式輸出（60 fps，${aspect}）`, r.shown, `${r.seconds} 秒；${r.status}`);
  if (r.shown) {
    const file = path.join(OUT, `pool_${layout}_${aspect}.mp4`);
    const name = await download(page, '#poolExportDownload', file);
    const src = specOf(media.main);
    const exp = await expectedSize(page, aspect, src.width, src.height);
    const v = await verifyProduct(page, P, file, media.main, { ...exp, fps: 60, duration: src.videoDuration }, 'pool');
    record('04 輸出', L, '泳池成品驗證：解析度／影格率／片長／音訊／可解碼／無黑屏／HUD', v.ok ? 'pass' : 'fail', `${name}：${v.detail}`, { output: specText(v.spec), material: specText(src) });
  }
  check('06 回歸', L, '沒有 JavaScript 錯誤（泳池）', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(OUT, `screen_${layout}_pool.png`) });
  await context.close();
}

async function garminFlow(browser, layout) {
  const L = layout === 'mobile' ? '手機版' : '電腦版';
  if (!GARMIN_FIT || !FITSDK) { record('03 功能', L, 'Garmin 多潛 FIT 分潛', 'unverified', '缺少 FIT 檔或 Garmin SDK'); return; }
  const { context, page } = await newPage(browser, layout);
  await page.goto(PAGE_URL + '#depth');
  await page.setInputFiles('#depthLogFile', GARMIN_FIT);
  await page.waitForFunction(() => window.DepthStudioDepthUI.sessionDives.length > 0 || document.getElementById('depthError').textContent, null, { timeout: 60000 });
  const dives = await page.evaluate(() => window.DepthStudioDepthUI.sessionDives.map((d) => [d.record.maximumDepthMeters, d.record.durationSeconds]));
  const garminMaxima = [11.718, 3.419, 6.521, 23.469, 5.64, 35.814, 8.076, 7.26, 9.186, 35.956];
  const okMax = dives.length === 10 && dives.every((d, i) => Math.abs(d[0] - garminMaxima[i]) <= 0.1);
  check('03 功能', L, 'Garmin 多潛 FIT：分成 10 潛、各潛最大深度與 App 相同（±0.1 m）', okMax, dives.map((d) => d[0].toFixed(2)).join('／'));
  check('03 功能', L, '預設顯示最深的第 10 潛', (await page.inputValue('#depthDiveSelect')) === '10');
  await page.selectOption('#depthDiveSelect', '4');
  check('03 功能', L, '「選擇潛水」切換第 4 潛並重設同步', (await page.textContent('#depthSummaryLine')).includes('23.') && (await page.evaluate('window.DepthStudioDepthUI.sync.delay')) === 0);
  await context.close();
}

/** Round 2: switching 電腦版／手機版 while editing keeps everything; the choice is remembered. */
async function layoutSwitchFlow(browser, media) {
  const { context, page } = await newPage(browser, 'desktop');
  const D = 'window.DepthStudioDepthUI';
  await page.goto(PAGE_URL + '#depth');
  await page.setInputFiles('#depthLogFile', media.uddf);
  await page.setInputFiles('#depthVideoFile', media.main);
  await page.waitForFunction(() => window.DepthStudioDepthUI.studio.duration > 0);
  await seek(page, 'depth', 5.0);
  await page.click('#depthSyncBody .anchor-row[data-anchor=maximum] .mark');
  await page.click('#depthAspectRow .aspect[data-aspect=square]');
  await page.evaluate(() => { const s = window.DepthStudioDepthUI.studio; s.select('tempValue'); s.updateTransform({ scale: 1.3, rotation: 15 }); });
  await seek(page, 'depth', 6.2);
  const before = await page.evaluate(() => {
    const st = window.DepthStudioDepthUI.studio;
    const W = st.canvas.width, Hh = st.canvas.height;
    return { boxes: st.boxes.map((b) => ({ id: b.id, x: b.cx / W, y: b.cy / Hh, s: b.halfW * b.k / W, a: b.angle })), t: st.currentTime, delay: window.DepthStudioDepthUI.sync.delay,
      aspect: st.aspect, ratio: st.stageRatio(), video: st.videoFile && st.videoFile.name, mode: location.hash };
  });
  await page.click('#layoutToggle');
  await frames(page); await page.waitForTimeout(200);
  const after = await page.evaluate(() => {
    const st = window.DepthStudioDepthUI.studio;
    const W = st.canvas.width, Hh = st.canvas.height;
    return { boxes: st.boxes.map((b) => ({ id: b.id, x: b.cx / W, y: b.cy / Hh, s: b.halfW * b.k / W, a: b.angle })), t: st.currentTime, delay: window.DepthStudioDepthUI.sync.delay,
      aspect: st.aspect, ratio: st.stageRatio(), video: st.videoFile && st.videoFile.name, mode: location.hash, label: document.getElementById('layoutLabel').textContent };
  });
  const same = before.boxes.length === after.boxes.length && before.boxes.every((b, i) => {
    const a = after.boxes[i];
    return a.id === b.id && Math.abs(a.x - b.x) < 0.004 && Math.abs(a.y - b.y) < 0.004 && Math.abs(a.s - b.s) / b.s < 0.03 && Math.abs(a.a - b.a) < 1e-9;
  });
  check('02 版型', '切換', '編輯中切換到手機版：模式、素材、播放位置、同步偏移、版型保留', after.label === '手機版' && after.mode === before.mode && after.video === before.video
    && Math.abs(after.t - before.t) < 0.02 && after.delay === before.delay && after.aspect === before.aspect && Math.abs(after.ratio - before.ratio) < 1e-9,
    `${after.label}；${after.video}；${after.t.toFixed(2)} 秒；偏移 ${after.delay}；${after.aspect}`);
  check('05 HUD', '切換', '切換版型後 HUD 相對位置、比例與角度一致', same);
  await page.reload();
  await page.waitForSelector('#depthMode', { state: 'visible' });
  check('02 版型', '切換', '重新開啟頁面沿用手機版偏好（桌面視窗）', (await page.textContent('#layoutLabel')) === '手機版' && await page.evaluate(() => document.body.classList.contains('layout-mobile')));
  await page.click('#layoutToggle');
  await page.reload();
  check('02 版型', '切換', '切回電腦版後重開頁面沿用電腦版', (await page.textContent('#layoutLabel')) === '電腦版');
  await page.screenshot({ path: path.join(OUT, 'screen_switch_desktop.png') });
  await context.close();
}

async function wrongFilesFlow(browser, bad) {
  const { context, page } = await newPage(browser, 'desktop');
  await page.goto(PAGE_URL + '#depth');
  const summary = await page.textContent('#depthSummaryLine');
  await page.setInputFiles('#depthVideoFile', path.join(bad, 'not_a_video.mp4'));
  await page.waitForFunction(() => !document.getElementById('depthError').hidden, null, { timeout: 15000 }).catch(() => {});
  check('03 功能', '電腦版', '錯誤影片檔提示', (await page.textContent('#depthError')).includes('無法播放'), await page.textContent('#depthError'));
  for (const [file, expectText] of [['broken.fit', 'FIT 匯入失敗'], ['not_uddf.xml', 'XML 匯入失敗'], ['dive.csv', '不支援的潛水紀錄格式']]) {
    await page.setInputFiles('#depthLogFile', path.join(bad, file));
    await page.waitForFunction((t) => document.getElementById('depthError').textContent.includes(t), expectText, { timeout: 30000 }).catch(() => {});
    check('03 功能', '電腦版', `錯誤潛水紀錄提示：${file}`, (await page.textContent('#depthError')).includes(expectText) && (await page.textContent('#depthSummaryLine')) === summary,
      (await page.textContent('#depthError')).slice(0, 80));
  }
  const pool = await newPage(browser, 'mobile');
  await pool.page.goto(PAGE_URL + '#pool');
  await pool.page.setInputFiles('#poolVideoFile', path.join(bad, 'not_a_video.mp4'));
  await pool.page.waitForFunction(() => !document.getElementById('poolError').hidden, null, { timeout: 15000 }).catch(() => {});
  check('03 功能', '手機版', '泳池：錯誤影片檔提示', (await pool.page.textContent('#poolError')).includes('無法播放'));
  await pool.context.close();
  await context.close();
}

/** Other materials: import and export at the source frame rate (or a confirmed reduction). */
async function materialFlow(browser, layout, file, expectFps, note) {
  const L = layout === 'mobile' ? '手機版' : '電腦版';
  const { context, page } = await newPage(browser, layout);
  await page.goto(PAGE_URL + '#depth');
  await page.setInputFiles('#depthVideoFile', file);
  await page.waitForFunction(() => window.DepthStudioDepthUI.studio.duration > 0, null, { timeout: 30000 });
  const src = specOf(file);
  check('04 輸出', L, `匯入 ${path.basename(file)}`, true, specText(src), { material: specText(src) });
  const r = await runExport(page, 'depth');
  const confirmed = r.dialogs.some((d) => d.includes('影格率提醒'));
  if (!r.shown) { check('04 輸出', L, `輸出 ${path.basename(file)}`, false, r.status); await context.close(); return; }
  const out = path.join(OUT, `material_${layout}_${path.basename(file)}`);
  await download(page, '#depthExportDownload', out);
  const exp = await expectedSize(page, 'original', src.width, src.height);
  const v = await verifyProduct(page, 'window.DepthStudioDepthUI', out, file, { ...exp, fps: expectFps, duration: src.videoDuration }, 'depth');
  const reductionOk = expectFps < src.fps - 0.5 ? confirmed : !confirmed;
  record('04 輸出', L, `輸出 ${path.basename(file)}${note ? `（${note}）` : ''}`, v.ok && reductionOk ? 'pass' : 'fail',
    `${r.seconds} 秒；${v.detail}${confirmed ? '；輸出前已顯示降幀提醒' : ''}`, { output: specText(v.spec), material: specText(src) });
  await context.close();
}

(async () => {
  const media = {
    main: material('m1_portrait_1080x1920_60fps_12s', '1080x1920', 60, 12),
    uddf: makeUddf(),
  };
  const bad = makeBadFiles();
  const browser = await chromium.launch();
  env.browser = `Chromium ${browser.version()}（headless）`;
  console.log(`第 ${ROUND} 輪；${env.browser}；輸出 ${OUT}`);
  const aspects = ROUND === 1 ? { desktop: 'vertical916', mobile: 'original' } : { desktop: 'landscape169', mobile: 'square' };
  for (const layout of ['desktop', 'mobile']) {
    console.log(`\n--- ${layout === 'mobile' ? '手機版（iPhone 13 模擬，觸控）' : '電腦版（1920×1080，滑鼠）'} ---`);
    const depth = await depthFlow(browser, layout, media, aspects[layout]);
    await depth.context.close();
    await poolFlow(browser, layout, media, aspects[layout]);
    await garminFlow(browser, layout);
  }
  if (ROUND === 2) {
    console.log('\n--- 版型切換、錯誤檔案、其他素材 ---');
    await layoutSwitchFlow(browser, media);
    await wrongFilesFlow(browser, bad);
    const mats = [
      ['desktop', material('m2_short_1280x720_30fps_3s', '1280x720', 30, 3), 30, '短片 30 fps'],
      ['desktop', material('m3_long_1920x1080_30fps_45s', '1920x1080', 30, 45), 30, '長片 45 秒'],
      ['mobile', material('m4_1080x1920_59.94fps_6s', '1080x1920', '60000/1001', 6), 60000 / 1001, '59.94 fps'],
      ['desktop', material('m5_1280x720_120fps_4s', '1280x720', 120, 4), 120, '120 fps'],
      ['mobile', material('m6_1920x1080_120fps_4s', '1920x1080', 120, 4), 120, '1080p 120 fps'],
      ['desktop', material('m7_3840x2160_60fps_3s', '3840x2160', 60, 3), 60, '4K 60 fps'],
      ['desktop', material('m8_3840x2160_120fps_2s', '3840x2160', 120, 2), 60, '4K 120 fps → 60 fps'],
    ];
    for (const [layout, file, fps, note] of mats) await materialFlow(browser, layout, file, fps, note);
  }
  await browser.close();
  const summary = { pass: results.filter((r) => r.status === 'pass').length, fail: results.filter((r) => r.status === 'fail').length,
    unverified: results.filter((r) => r.status === 'unverified').length };
  fs.writeFileSync(path.join(OUT, `round${ROUND}.json`), JSON.stringify({ env, summary, results }, null, 2));
  console.log(`\n第 ${ROUND} 輪：通過 ${summary.pass}、失敗 ${summary.fail}、未驗證 ${summary.unverified}；紀錄 ${path.join(OUT, `round${ROUND}.json`)}`);
  process.exit(summary.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
