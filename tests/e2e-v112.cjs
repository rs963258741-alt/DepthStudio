/*
 * Depth Studio Web V11.2／V11.3 — checks of the three DepthStudio-Claude-V2 items and what they touch:
 * 01 depth chart width / height, 02 出水後隱藏所有數據, 03 Reels 安全區.
 *
 *   python3 -m http.server 8765                         # this version (repository root)
 *   (cd <checkout of V11.1> && python3 -m http.server 8766)   # optional: DS_OLD_URL, pixel comparison and speed
 *   MEDIABUNNY_FILE=… DS_OLD_URL=http://localhost:8766/index.html node tests/e2e-v112.cjs --round 1|2 [--out DIR]
 *
 * --part a,b runs only those parts, so they can run side by side (the speed parts alone, to time them):
 * round 1 compat, desktop, mobile, speed; round 2 k4, wide, tall, pool, speed.
 *
 * Round 1: 1080×1920 30 fps, 電腦版 (mouse) and 手機版 (touch, pinch, floating preview), watch log.
 * Round 2: fresh pages, 4K 9:16, a 16:9 source and 59.94 fps, manual nodes, rotated chart, pool.
 */
const { chromium, devices } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const ROUND = Number(arg('--round', '1'));
const URL_NEW = process.env.DS_URL || 'http://localhost:8765/index.html';
const URL_OLD = process.env.DS_OLD_URL || null;
const PARTS = arg('--part', ''), part = (name) => !PARTS || PARTS.split(',').includes(name);
const OUT = arg('--out', fs.mkdtempSync(path.join(os.tmpdir(), `ds-v112-r${ROUND}-`)));
const MEDIA = process.env.DS_MEDIA || path.join(os.tmpdir(), 'ds-media');
const MB_FILE = process.env.MEDIABUNNY_FILE;
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(MEDIA, { recursive: true });
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20 });
const D = 'window.DepthStudioDepthUI', P = 'window.DepthStudioPoolUI';

const results = [];
function check(item, name, ok, detail = '') {
  results.push({ round: ROUND, item, name, ok: !!ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${item} ${name}${detail ? ' — ' + detail : ''}`);
}
const near = (a, b, eps) => Math.abs(a - b) <= eps;

/* ---------- materials ---------- */
function material(name, size, rate, seconds) {
  const file = path.join(MEDIA, `${name}.mp4`);
  if (!fs.existsSync(file)) sh('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    // Tagged BT.709 like a phone recording, so ffmpeg and the browser read the same colours.
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', file]);
  return file;
}
/** A UDDF log, one sample per second from the depths given. */
function uddf(name, depths) {
  const file = path.join(MEDIA, `${name}.uddf`);
  const wps = depths.map((d, i) => `<waypoint><divetime>${i}</divetime><depth>${d}</depth><temperature>300.15</temperature></waypoint>`).join('');
  fs.writeFileSync(file, `<?xml version="1.0"?><uddf><profiledata><repetitiongroup><dive><informationbeforedive><datetime>2026-12-20T10:00:00</datetime></informationbeforedive><samples>${wps}</samples><informationafterdive><greatestdepth>${Math.max(...depths)}</greatestdepth><diveduration>${depths.length - 1}</diveduration></informationafterdive></dive></repetitiongroup></profiledata></uddf>`);
  return file;
}
const SURFACES = [0, 3, 6, 9, 12, 12, 9, 5, 2, 0.3, 0, 0, 0]; // surfacing at 9 s in the log
const ENDS_DEEP = [0, 3, 6, 9, 12, 12, 9, 5];

/* ---------- page helpers ---------- */
async function open(browser, layout, url = URL_NEW, storage = null, hash = '#depth') {
  const context = await browser.newContext(layout === 'mobile' ? { ...devices['iPhone 13'] } : { viewport: { width: 1920, height: 1080 } });
  if (storage) await context.addInitScript((s) => { if (!localStorage.getItem('seeded')) { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); localStorage.setItem('seeded', '1'); } }, storage);
  const page = await context.newPage();
  page.errors = []; page.layout = layout;
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('dialog', (d) => d.accept());
  if (MB_FILE) await page.route('https://cdn.jsdelivr.net/npm/mediabunny@1.65.2/+esm', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(MB_FILE) }));
  await page.goto(url + hash);
  await page.waitForSelector(hash === '#pool' ? '#poolMode' : '#depthMode', { state: 'visible' });
  return { context, page };
}
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
async function seek(page, prefix, t) {
  await page.evaluate(([p, v]) => { const s = document.getElementById(p + 'Seek'); s.value = String(v); s.dispatchEvent(new Event('input')); }, [prefix, t]);
  await page.waitForFunction(([p, v]) => { const e = document.getElementById(p + 'Video'); return !e.seeking && Math.abs(e.currentTime - v) < 0.002 + 5e-4; }, [prefix, t]);
  await frames(page);
}
async function load(page, video, log, delay = 0) {
  if (log) { await page.setInputFiles('#depthLogFile', log); await page.waitForFunction((n) => document.getElementById('depthLogName').textContent.includes(n), path.basename(log)); }
  await page.setInputFiles('#depthVideoFile', video);
  await page.waitForFunction(() => window.DepthStudioDepthUI.studio.duration > 0);
  if (delay) { await page.selectOption('#depthSyncMode', 'manual'); await page.fill('#depthDelayInput', String(delay)); await page.click('#depthDelayApply'); }
  await frames(page);
}
const setting = (page, expr) => page.evaluate(`(() => { const s = ${D}.studio.settings; return ${expr}; })()`);
/** The chart's box in CSS px on the page. */
const chart = (page) => page.evaluate(() => {
  const st = window.DepthStudioDepthUI.studio, r = st.canvas.getBoundingClientRect(), b = st.boxes.find((x) => x.id === 'profileBlock'), d = st.dpr;
  return b && { x: r.left + b.cx / d, y: r.top + b.cy / d, w: b.halfW * 2 * b.k / d, h: b.halfH * 2 * b.k / d, angle: b.angle, W: r.width, H: r.height };
});
const visibleHandles = (page) => page.$$eval('#depthStage .resize-handle', (n) => n.filter((x) => !x.hidden).length);
/** Drags a handle by (dx, dy) CSS px with the mouse or one finger. */
async function dragHandle(page, id, dx, dy) {
  await page.locator('#depthStage').scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => scrollY);
  const b = await page.locator(`#depthStage .resize-handle[data-handle=${id}]`).boundingBox();
  const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await dragPoints(page, from, { x: from.x + dx, y: from.y + dy });
  return (await page.evaluate(() => scrollY)) === scroll;
}
async function dragPoints(page, from, to) {
  if (page.layout === 'mobile') {
    const cdp = await page.context().newCDPSession(page), pt = (p) => [{ x: p.x, y: p.y, id: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(from) });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt({ x: from.x + (to.x - from.x) * i / 8, y: from.y + (to.y - from.y) * i / 8 }) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up();
  }
  await frames(page);
}
async function pinch(page, c, d0, d1) {
  const cdp = await page.context().newCDPSession(page);
  const pts = (d) => [{ x: c.x - d / 2, y: c.y, id: 1 }, { x: c.x + d / 2, y: c.y, id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pts(d0)[0]] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(d0) });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(d0 + (d1 - d0) * i / 8) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach(); await frames(page);
}
async function runExport(page, prefix, file) {
  const t0 = Date.now();
  await page.locator(`#${prefix}ExportBtn`).scrollIntoViewIfNeeded();
  await page.click(`#${prefix}ExportBtn`);
  await page.waitForFunction(() => !window.DSExport.isBusy(), null, { timeout: 1800000, polling: 250 });
  const seconds = (Date.now() - t0) / 1000;
  const data = await page.evaluate(async (sel) => {
    const a = document.querySelector(sel);
    if (!a.href) return null;
    const buf = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }, `#${prefix}ExportDownload`);
  if (!data) return { ok: false, seconds, status: await page.textContent(`#${prefix}Status`) };
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return { ok: true, seconds };
}
function probe(file) {
  const o = JSON.parse(sh('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', file]));
  const v = o.streams.find((s) => s.codec_type === 'video'), a = o.streams.find((s) => s.codec_type === 'audio');
  const [n, d] = v.avg_frame_rate.split('/').map(Number);
  return { w: v.width, h: v.height, fps: n / d, frames: Number(v.nb_read_frames), seconds: Number(v.duration), audio: a ? Number(a.duration) : null };
}
const frame = (file, n) => { const png = `${file.replace(/\.mp4$/, '')}_f${n}${file.startsWith(MEDIA) ? '_src' : ''}.png`.replace(MEDIA, OUT); sh('ffmpeg', ['-loglevel', 'error', '-y', '-i', file, '-vf', `select=eq(n\\,${n})`, '-vsync', '0', '-frames:v', '1', png]); return png; };
/** Mean absolute difference (0–255) of two images at the first one's size; `box` [x0,y0,x1,y1] fractions; the share of pixels over 40 too. */
function diff(a, b, box = [0, 0, 1, 1]) {
  const r = sh('python3', ['-c', `
import sys
from PIL import Image, ImageChops, ImageStat
a=Image.open(sys.argv[1]).convert('RGB');b=Image.open(sys.argv[2]).convert('RGB')
if b.size!=a.size: b=b.resize(a.size, Image.LANCZOS)
w,h=a.size;x0,y0,x1,y1=map(float,sys.argv[3:7]);c=(int(w*x0),int(h*y0),int(w*x1),int(h*y1))
d=ImageChops.difference(a.crop(c),b.crop(c)).convert('L');hist=d.histogram();n=sum(hist)
print(f"{ImageStat.Stat(d).mean[0]:.3f} {sum(hist[41:])/n*100:.3f}")`, a, b, ...box.map(String)]).trim().split(' ');
  return { mean: Number(r[0]), over: Number(r[1]) };
}
/** The page's own drawing of an export frame at time T over the source frame. */
async function expected(page, ui, srcPng, T, W, Hh, file) {
  const b64 = await page.evaluate(async ({ ui, src, T, W, Hh }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + src; await img.decode();
    const c = document.createElement('canvas'); c.width = W; c.height = Hh; const ctx = c.getContext('2d');
    const fill = Math.max(W / img.width, Hh / img.height);
    ctx.drawImage(img, (W - img.width * fill) / 2, (Hh - img.height * fill) / 2, img.width * fill, img.height * fill);
    const job = window[ui.replace('window.', '')].exportJob(); job.draw(ctx, W, Hh, T, job.buildCache(W, Hh)); job.dispose();
    return c.toDataURL('image/png').split(',')[1];
  }, { ui, src: fs.readFileSync(srcPng).toString('base64'), T, W, Hh });
  fs.writeFileSync(file, Buffer.from(b64, 'base64')); return file;
}
/** What the editing stage shows (video frame + HUD canvas), saved as PNG. */
async function stagePng(page, prefix, file) {
  const b64 = await page.evaluate((p) => {
    const st = window[p === 'pool' ? 'DepthStudioPoolUI' : 'DepthStudioDepthUI'].studio, W = st.canvas.width, Hh = st.canvas.height;
    const c = document.createElement('canvas'); c.width = W; c.height = Hh; const ctx = c.getContext('2d'), v = st.video;
    const fill = Math.max(W / v.videoWidth, Hh / v.videoHeight);
    ctx.drawImage(v, (W - v.videoWidth * fill) / 2, (Hh - v.videoHeight * fill) / 2, v.videoWidth * fill, v.videoHeight * fill);
    ctx.drawImage(st.canvas, 0, 0); return c.toDataURL('image/png').split(',')[1];
  }, prefix);
  fs.writeFileSync(file, Buffer.from(b64, 'base64')); return file;
}

/* ---------- old version: settings and drawing ---------- */
/** Draws the HUD of both versions with the same (old) settings and compares every pixel. */
async function compatibility(browser) {
  const old = { positions: { profileBlock: { x: 44, y: 70 }, depthValue: { x: 30, y: 22 } }, transforms: { profileBlock: { scale: 1.35, rotation: 15 }, tempValue: { scale: 1.2, rotation: 90 } },
    visibility: { speedValue: false }, styles: { profileBlock: { color: null, shadow: 0.5, contrast: 1.2 } }, opacity: 0.85, fontScale: 1.05, verticalOffset: 2, displayName: 'Old project', country: 'japan', divingType: 'CNF', gaugeMirrored: true };
  const oldPreset = { positions: { profileBlock: { x: 50, y: 40 } }, transforms: { profileBlock: { scale: 0.7, rotation: 0 } }, opacity: 0.9, fontScale: 1 };
  const storage = { 'depthstudio.web.hud-settings.v2': JSON.stringify(old), 'depthstudio.web.hud-default-layout.v1': JSON.stringify(oldPreset) };
  const hashes = {};
  for (const [name, url] of [['old', URL_OLD], ['new', URL_NEW]]) {
    if (!url) continue;
    for (const [mode, hash] of [['depth', '#depth'], ['pool', '#pool']]) {
      const { context, page } = await open(browser, 'desktop', url, storage, hash);
      await page.waitForFunction(() => window.DepthStudioDepthUI && window.DepthStudioPoolUI);
      hashes[`${name}-${mode}`] = await page.evaluate(async (mode) => {
        const ui = mode === 'depth' ? window.DepthStudioDepthUI : window.DepthStudioPoolUI, out = {};
        await new Promise((r) => setTimeout(r, 300)); // flags
        const hash = async (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const h = await crypto.subtle.digest('SHA-256', d); return Array.from(new Uint8Array(h)).slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join(''); };
        const draw = async (label) => { for (const [W, Hh] of [[1080, 1920], [2160, 3840], [1920, 1080]]) for (const t of [0.4, 12, 35.9, 60]) {
          const c = document.createElement('canvas'); c.width = W; c.height = Hh; const job = ui.exportJob(); job.draw(c.getContext('2d'), W, Hh, t, {}); out[`${label}${W}x${Hh}@${t}`] = await hash(c); } };
        await draw('settings ');
        if (mode === 'depth') { ui.studio.applyPreset(1); await draw('preset1 '); ui.studio.resetAppearance(); await draw('reset '); }
        return out;
      }, mode);
      await context.close();
    }
  }
  if (!URL_OLD) { console.log('  – 舊版比對略過（沒有 DS_OLD_URL）'); return; }
  for (const mode of ['depth', 'pool']) {
    const a = hashes[`old-${mode}`], b = hashes[`new-${mode}`], keys = Object.keys(a), same = keys.filter((k) => a[k] === b[k]);
    check('相容', `舊設定／預設1／重設後，${mode === 'depth' ? '深度' : '泳池'}輸出 HUD 與 V11.1 逐像素相同`, keys.length > 0 && same.length === keys.length, `${same.length}/${keys.length} 張畫面相同${same.length < keys.length ? '；不同：' + keys.filter((k) => a[k] !== b[k]).slice(0, 3).join('、') : ''}`);
  }
}

/* ---------- 01 ---------- */
async function item01(page, L) {
  await page.evaluate(`${D}.studio.setEditing(true)`);
  await page.selectOption('#depthItemSelect', 'depthValue'); await frames(page);
  const none = await visibleHandles(page);
  await page.selectOption('#depthItemSelect', 'profileBlock'); await frames(page);
  check('01', `[${L}] 只有選取深度曲線時出現 8 個手柄`, none === 0 && (await visibleHandles(page)) === 8);
  // Make room: centre of the stage, half size.
  await page.evaluate(() => { const s = window.DepthStudioDepthUI.studio; s.settings.positions.profileBlock = { x: 50, y: 50 }; s.updateTransform({ scale: 0.6, rotation: 0 }); }); await frames(page);
  const b0 = await chart(page), px = Math.round(b0.W * 0.12);
  let still = await dragHandle(page, 'right', px, 25);
  const b1 = await chart(page);
  check('01', `[${L}] 右邊往右：只加寬，高度不變，左邊固定`, near(b1.w - b0.w, px, 1.5) && near(b1.h, b0.h, 0.01) && near(b1.x - b1.w / 2, b0.x - b0.w / 2, 0.8), `寬 ${b0.w.toFixed(1)}→${b1.w.toFixed(1)}、高 ${b0.h.toFixed(1)}→${b1.h.toFixed(1)}（手勢 ${px} px）`);
  still = (await dragHandle(page, 'bottom', 30, 24)) && still;
  const b2 = await chart(page);
  check('01', `[${L}] 下邊往下：只加高，寬度不變，上邊固定`, near(b2.h - b1.h, 24, 1.5) && near(b2.w, b1.w, 0.01) && near(b2.y - b2.h / 2, b1.y - b1.h / 2, 0.8), `高 ${b1.h.toFixed(1)}→${b2.h.toFixed(1)}`);
  still = (await dragHandle(page, 'topLeft', -30, -30 * b2.h / b2.w)) && still;
  const b3 = await chart(page);
  check('01', `[${L}] 左上角：等比例放大，右下角固定`, b3.w > b2.w + 10 && near(b3.w / b3.h, b2.w / b2.h, 0.02) && near(b3.x + b3.w / 2, b2.x + b2.w / 2, 0.8) && near(b3.y + b3.h / 2, b2.y + b2.h / 2, 0.8), `${b2.w.toFixed(0)}×${b2.h.toFixed(0)}→${b3.w.toFixed(0)}×${b3.h.toFixed(0)}`);
  check('01', `[${L}] 拖曳手柄時頁面不捲動`, still);
  // Rotated 90°: the chart's own axes.
  await page.evaluate(() => window.DepthStudioDepthUI.studio.updateTransform({ rotation: 90 })); await frames(page);
  const r0 = await chart(page);
  await dragHandle(page, 'right', 0, 20); // the chart's right edge points down now
  const r1 = await chart(page);
  check('01', `[${L}] 旋轉 90° 後拖右邊：依曲線自己的軸加寬`, near(r1.w - r0.w, 20, 1.5) && near(r1.h, r0.h, 0.01), `寬 +${(r1.w - r0.w).toFixed(1)}`);
  await dragHandle(page, 'right', 0, -3000);
  const small = await setting(page, 's.transforms.profileBlock.width');
  check('01', `[${L}] 寬度下限（預設的一半），不會翻轉或變 0`, near(small, 0.455, 1e-9), `width ${small}`);
  if (page.layout === 'mobile') {
    await page.evaluate(() => { const s = window.DepthStudioDepthUI.studio; s.settings.positions.profileBlock = { x: 50, y: 50 }; s.settings.transforms.profileBlock = { scale: 0.6, rotation: 0, width: 0.8, height: 0.3 }; s.changed(); }); await frames(page);
    const p0 = await chart(page), before = await setting(page, '({ ...s.transforms.profileBlock, ...s.positions.profileBlock })');
    await pinch(page, { x: p0.x, y: p0.y }, 80, 120);
    const after = await setting(page, '({ ...s.transforms.profileBlock, ...s.positions.profileBlock })');
    check('01', `[${L}] 雙指縮放：等比例、寬高設定與位置不變`, near(after.scale, 0.9, 0.02) && after.width === before.width && after.height === before.height && near(after.x, 50, 0.01) && near(after.y, 50, 0.01), `大小 ${before.scale}→${after.scale.toFixed(3)}`);
  }
  // Dragging the inside still moves it, never resizes it.
  await page.evaluate(() => { const s = window.DepthStudioDepthUI.studio; s.settings.positions.profileBlock = { x: 50, y: 60 }; s.settings.positions.depthGauge = { x: 86, y: 20 }; s.settings.transforms.profileBlock = { scale: 0.6, rotation: 0, width: 0.7, height: 0.3 }; s.changed(); }); await frames(page);
  const m0 = await chart(page), t0 = JSON.stringify(await setting(page, 's.transforms.profileBlock'));
  await dragPoints(page, { x: m0.x, y: m0.y }, { x: m0.x + 20, y: m0.y + 40 });
  const m1 = await chart(page);
  check('01', `[${L}] 拖曳曲線內部只移動、不改大小`, near(m1.y - m0.y, 40, 6.5) && JSON.stringify(await setting(page, 's.transforms.profileBlock')) === t0);
  // Presets and reload.
  await page.click('#depthSavePreset2');
  await page.click('#depthResetItem');
  const cleared = await setting(page, 'JSON.stringify(s.transforms.profileBlock)');
  await page.click('#depthApplyPreset2');
  const back = await setting(page, 'JSON.stringify(s.transforms.profileBlock)');
  check('01', `[${L}] 「重設此項目」回到預設寬高；預設2 記住寬高`, cleared === '{"scale":1,"rotation":0}' && back === t0, back);
  await page.evaluate(`${D}.studio.setEditing(false)`); await frames(page);
  check('01', `[${L}] 關閉排版後手柄消失`, (await visibleHandles(page)) === 0);
}

/* ---------- 02 ---------- */
async function item02(page, L, from, fps) {
  const hidden = () => page.evaluate(`${D}.studio.boxes.length === 0 && ${D}.studio.hudHidden`);
  const visibility = await setting(page, 'JSON.stringify(s.visibility)');
  await seek(page, 'depth', from + 0.5);
  const offShown = !(await hidden());
  await page.locator('#depthHideAfterSurfacing').scrollIntoViewIfNeeded();
  await page.click('#depthHideAfterSurfacing'); await frames(page);
  const text = await page.textContent('#depthSurfacingTime');
  check('02', `[${L}] 預設關閉（出水後仍顯示）；開啟後顯示出水時間`, offShown && text.includes(await page.evaluate((t) => window.DepthCore.DiveSurfacing.clock(t), from)), text);
  const now = await hidden();
  const n = Math.round(from * fps);
  await seek(page, 'depth', (n - 1) / fps + 0.0005); const before = await hidden();
  await seek(page, 'depth', n / fps + 0.0005); const at = await hidden();
  check('02', `[${L}] 出水前一格仍顯示、出水那一格起隱藏`, now && !before && at, `第 ${n - 1} 格 ${before ? '隱藏' : '顯示'}、第 ${n} 格 ${at ? '隱藏' : '顯示'}`);
  const blank = await page.evaluate(() => { const c = window.DepthStudioDepthUI.studio.canvas; return !c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v) => v); });
  check('02', `[${L}] 隱藏時整組 HUD 都沒有（含姓名、曲線、指示計），欄位勾選不變`, blank && (await setting(page, 'JSON.stringify(s.visibility)')) === visibility);
}

/* ---------- 03 ---------- */
async function item03(page, L, prefix = 'depth') {
  const ui = prefix === 'pool' ? P : D;
  const label = () => page.getAttribute(`#${prefix}HudCanvas`, 'aria-label');
  await page.click(`#${prefix}AspectRow .aspect[data-aspect=vertical916]`); await frames(page);
  // The factory layout: every field is on the 9:16 picture.
  await page.evaluate(`(() => { const s = ${ui}.studio; s.keep = JSON.stringify([s.settings.positions, s.settings.transforms]); const f = s.model.builtIn(); s.settings.positions = f.positions; s.settings.transforms = f.transforms; s.changed(); })()`);
  await frames(page);
  const positions = await page.evaluate(`JSON.stringify(${ui}.studio.settings.positions)`);
  const off = await label();
  await page.locator(`#${prefix}ReelsSafeArea`).scrollIntoViewIfNeeded();
  await page.click(`#${prefix}ReelsSafeArea`); await frames(page);
  const on = await label();
  const state = () => page.evaluate((ui) => {
    const st = window[ui.replace('window.', '')].studio, c = st.canvas, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let orange = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 220 && d[i + 1] > 110 && d[i + 1] < 185 && d[i + 2] < 70 && d[i + 3] > 200) orange++;
    return { out: st.reelsOutside.map((b) => b.id), drawn: st.boxes.length, orange };
  }, ui);
  const first = await state();
  check('03', `[${L}] ${prefix === 'pool' ? '泳池' : '深度'}：預設關閉；開啟後預設版面沒有任何欄位被標示超出`, !off.includes('安全區') && on.includes('Reels 安全區') && first.out.length === 0 && first.orange === 0 && first.drawn >= 5, `${first.drawn} 個欄位、超出 ${first.out.join('、') || '0'}`);
  // The guide alone on an empty canvas: a frame at the edge and its title, nothing (no mask) inside.
  const guide = await page.evaluate(() => {
    const a = document.createElement('canvas'); a.width = 1080; a.height = 1920; const q = a.getContext('2d'); window.DSHud.ReelsSafeArea.drawGuide(q, 1080, 1920, 1);
    const m = q.getImageData(0, 0, 1080, 1920).data; let edge = 0, inner = 0;
    for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) if (m[(y * 1080 + x) * 4 + 3]) { if (x < 3 || y < 3 || x > 1076 || y > 1916) edge++; else if (y > 20) inner++; }
    return { edge, inner };
  });
  check('03', `[${L}] 框線在 9:16 畫面邊緣，畫面內沒有遮罩`, guide.edge > 3000 && guide.inner === 0, `邊緣 ${guide.edge} 點、畫面內 ${guide.inner} 點`);
  await page.locator(`#${prefix}Stage`).screenshot({ path: path.join(OUT, `reels_${prefix}_${page.layout}.png`) });
  const id = prefix === 'pool' ? 'distanceValue' : 'depthValue';
  const move = async (x, y) => { await page.evaluate(([ui, id, p]) => { const s = window[ui.replace('window.', '')].studio; s.settings.positions[id] = p; s.changed(); }, [ui, id, { x, y }]); await frames(page); return state(); };
  const edges = [await move(97, 45), await move(45, 1), await move(45, 99), await move(3, 45)];
  await page.locator(`#${prefix}Stage`).screenshot({ path: path.join(OUT, `reels_${prefix}_${page.layout}_outside.png`) });
  check('03', `[${L}] 移到右、上、下、左邊緣外都出現橘色外框（只標示該欄位）`, edges.every((e) => e.out.length === 1 && e.out[0] === id && e.orange > 60), edges.map((e) => `${e.orange} 點`).join('／'));
  const corner = await move(80, 78); // the lower right, where Instagram has its buttons
  check('03', `[${L}] 仍在畫面內（包含右下角按鈕的位置）就不標示`, corner.out.length === 0 && corner.orange === 0);
  await page.evaluate(([ui, id, p]) => { const s = window[ui.replace('window.', '')].studio; s.settings.positions[id] = JSON.parse(p)[id]; s.changed(); }, [ui, id, positions]);
  check('03', `[${L}] 開關不改任何欄位位置`, (await page.evaluate(`JSON.stringify(${ui}.studio.settings.positions)`)) === positions);
  await page.click(`#${prefix}AspectRow .aspect[data-aspect=square]`); await frames(page);
  check('03', `[${L}] 1:1 版型：不畫安全區、顯示提示`, !(await label()).includes('安全區') && await page.isVisible(`#${prefix}ReelsRatioHint`), await page.textContent(`#${prefix}ReelsRatioHint`));
  await page.click(`#${prefix}AspectRow .aspect[data-aspect=vertical916]`); await frames(page);
  await page.evaluate(`(() => { const s = ${ui}.studio, k = JSON.parse(s.keep); s.settings.positions = k[0]; s.settings.transforms = k[1]; s.changed(); })()`); await frames(page);
}

/* ---------- export against the preview ---------- */
async function exported(page, L, prefix, source, name, { hideAt = null, times, reels }) {
  const ui = prefix === 'pool' ? P : D, file = path.join(OUT, `${name}.mp4`), src = probe(source);
  const r = await runExport(page, prefix, file);
  if (!r.ok) { check('輸出', `[${L}] ${name}`, false, r.status); return; }
  const o = probe(file);
  check('輸出', `[${L}] ${name}：影格率、影格數、片長、音訊與來源相同`, near(o.fps, src.fps, 0.02) && Math.abs(o.frames - src.frames) <= 1 && near(o.seconds, src.seconds, 0.05) && o.audio !== null && near(o.audio, src.audio, 0.15), `${o.w}×${o.h}・${o.fps.toFixed(2)} fps・${o.frames} 格・${r.seconds.toFixed(1)} 秒`);
  // Exported frames = source + the page's own drawing; and = what the editing stage shows.
  await page.evaluate(`(() => { const s = ${ui}.studio; s.setEditing(false); s.settings.showsReelsSafeArea = false; s.changed(); })()`);
  const rows = [];
  let ok = true;
  for (const t of times) {
    const n = Math.round(t * src.fps), T = n / src.fps;
    const outPng = frame(file, n), srcPng = frame(source, n);
    const exp = await expected(page, ui, srcPng, T, o.w, o.h, path.join(OUT, `${name}_f${n}_expected.png`));
    await seek(page, prefix, T + 0.0005);
    const stage = await stagePng(page, prefix, path.join(OUT, `${name}_f${n}_stage.png`));
    const a = diff(outPng, exp), b = diff(stage, outPng), plain = diff(outPng, srcPng);
    if (a.mean > 3 || a.over > 0.6 || b.mean > 6 || plain.mean < 1) ok = false;
    rows.push(`${T.toFixed(2)}s 繪製 ${a.mean}／預覽 ${b.mean}（無 HUD 差 ${plain.mean}）`);
  }
  check('輸出', `[${L}] ${name}：成品與預覽一致（曲線寬高、位置、角度）`, ok, rows.join('；'));
  if (hideAt !== null) {
    const n = Math.round(hideAt * src.fps);
    const last = diff(frame(file, n - 1), frame(source, n - 1)), first = diff(frame(file, n), frame(source, n)), end = diff(frame(file, src.frames - 2), frame(source, src.frames - 2));
    check('輸出', `[${L}] ${name}：出水前一格有 HUD，出水那一格起到片尾只有影片`, last.mean > first.mean * 2 && last.over > 1 && first.over < 0.3 && end.over < 0.3, `第 ${n - 1} 格差 ${last.mean}（>40：${last.over}%）；第 ${n} 格 ${first.mean}（${first.over}%）；片尾 ${end.mean}（${end.over}%）`);
  }
  if (reels) {
    const n = Math.round(times[0] * src.fps), strip = diff(frame(file, n), frame(source, n), [0, 0.36, 0.012, 0.55]);
    check('輸出', `[${L}] ${name}：輸出沒有安全區框線或橘色外框`, strip.mean < 3 && strip.over < 0.3, `左側邊緣與原片差 ${strip.mean}`);
  }
}
/** The same export in V11.1 and in this version (V2 switches off), alternating. */
async function speed(browser, video, log, name) {
  if (!URL_OLD) return;
  const seconds = { old: [], new: [] };
  for (let i = 0; i < 3; i++) for (const [v, url] of i % 2 ? [['new', URL_NEW], ['old', URL_OLD]] : [['old', URL_OLD], ['new', URL_NEW]]) {
    const { context, page } = await open(browser, 'desktop', url);
    await load(page, video, log);
    const r = await runExport(page, 'depth', path.join(OUT, `speed_${v}.mp4`));
    if (r.ok) seconds[v].push(r.seconds);
    await context.close();
  }
  const mid = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  check('效能', `${name}：輸出時間與 V11.1 相當（各 3 次，取中位數）`, seconds.old.length === 3 && seconds.new.length === 3 && mid(seconds.new) <= mid(seconds.old) * 1.15, `V11.1 ${seconds.old.map((s) => s.toFixed(1)).join('／')} 秒；V11.2 ${seconds.new.map((s) => s.toFixed(1)).join('／')} 秒`);
}
const stretch = (page, t, pos) => page.evaluate(([t, pos]) => { const s = window.DepthStudioDepthUI.studio; s.settings.transforms.profileBlock = t; s.settings.positions.profileBlock = pos; s.changed(); }, [t, pos]);

(async () => {
  const browser = await chromium.launch();
  console.log(`V11.2 第 ${ROUND} 輪；Chromium ${browser.version()}；輸出 ${OUT}`);
  const surf = uddf('v2_surfaces', SURFACES), deep = uddf('v2_ends_deep', ENDS_DEEP);
  if (ROUND === 1 ? part('compat') : !PARTS) await compatibility(browser);
  if (ROUND === 1) {
    const video = material('v2c_1080x1920_30fps_12s', '1080x1920', 30, 12);
    for (const [layout, L] of [['desktop', '電腦版'], ['mobile', '手機版']].filter(([l]) => part(l))) {
      const { context, page } = await open(browser, layout);
      await load(page, video, surf, 1); // surfacing at 9 s in the log → 10.0 s in the video
      await seek(page, 'depth', 5);
      await item01(page, L);
      await item02(page, L, 10, 30);
      await seek(page, 'depth', 5);
      await item03(page, L);
      if (layout === 'mobile') {
        await page.locator('#depthAppearancePanel .float-btn').scrollIntoViewIfNeeded(); await page.click('#depthAppearancePanel .float-btn'); await frames(page);
        const floating = () => page.evaluate(() => { const st = window.DepthStudioDepthUI.studio, c = document.getElementById('floatingCanvas'); const a = document.createElement('canvas'); a.width = c.width; a.height = c.height; const g = a.getContext('2d'), v = st.video;
          g.fillStyle = '#04131c'; g.fillRect(0, 0, a.width, a.height); const f = Math.max(a.width / v.videoWidth, a.height / v.videoHeight); g.drawImage(v, (a.width - v.videoWidth * f) / 2, (a.height - v.videoHeight * f) / 2, v.videoWidth * f, v.videoHeight * f);
          const x = g.getImageData(0, 0, a.width, a.height).data, y = c.getContext('2d').getImageData(0, 0, a.width, a.height).data; let n = 0, strip = 0; for (let i = 0; i < x.length; i += 4) { const d = Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 60; if (d) { n++; const p = i / 4; if (p % a.width < a.width * 0.04 && p / a.width > a.height * 0.36 && p / a.width < a.height * 0.5) strip++; } } return { n, strip }; });
        const shown = await floating(); await seek(page, 'depth', 10.5); const gone = await floating();
        check('02', `[${L}] 浮動預覽同步隱藏；安全區不出現在浮動預覽`, shown.n > 500 && shown.strip === 0 && gone.n === 0, `出水前 HUD ${shown.n} 點、遮罩區 ${shown.strip} 點；出水後 ${gone.n} 點`);
        await page.click('#floatingClose');
      }
      await page.screenshot({ path: path.join(OUT, `screen_${layout}.png`) });
      await stretch(page, { scale: 0.8, rotation: 0, width: 0.62, height: 0.34 }, { x: 40, y: 60 });
      await exported(page, L, 'depth', video, `r1_${layout}_1080p30`, { hideAt: 10, times: [3, 6.5], reels: true });
      const saved = await setting(page, 'JSON.stringify([s.transforms.profileBlock, s.hidesAfterSurfacing])');
      await page.reload(); await page.waitForSelector('#depthMode', { state: 'visible' });
      check('相容', `[${L}] 重新開啟網頁後寬高與開關保留`, (await setting(page, 'JSON.stringify([s.transforms.profileBlock, s.hidesAfterSurfacing])')) === saved, saved);
      check('回歸', `[${L}] 沒有 JavaScript 錯誤`, page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
      await context.close();
    }
    if (part('speed')) await speed(browser, video, surf, '1080×1920 30 fps 12 秒');
  } else {
    // 4K 9:16, rotated and stretched chart, manual nodes.
    const k4 = material('v2c_2160x3840_30fps_4s', '2160x3840', 30, 4);
    let context, page;
    if (part('k4')) {
    ({ context, page } = await open(browser, 'desktop'));
    await load(page, k4, deep);
    await page.click('#depthHideAfterSurfacing'); await frames(page);
    await seek(page, 'depth', 3.9);
    check('02', '紀錄在水中結束：顯示「尚未確認出水時間」並保留 HUD', (await page.isVisible('#depthSurfacingUnknown')) && (await page.textContent('#depthSurfacingUnknown')).includes('尚未確認出水時間，請檢查同步或出水節點') && !(await page.evaluate(`${D}.studio.hudHidden`)));
    await page.click('#depthSource-manual');
    const missing = await page.isVisible('#depthSurfacingUnknown');
    await page.fill('#depthManualMax', '30');
    for (const [field, t] of [['start', '0.5'], ['bottom', '1.5'], ['surface', '3']]) { await page.click(`#depthManual [data-manual=${field}] button:text-is("輸入時間…")`); await page.fill('#timeDialogInput', t); await page.click('#timeDialogOk'); }
    check('02', '手動節點：未完成時顯示提醒，完成後以「回到水面」為出水時間', missing && (await page.textContent('#depthSurfacingTime')) === '出水時間：影片 00:03.000', await page.textContent('#depthSurfacingTime'));
    await page.click('#depthManual [data-manual=surface] button:text-is("−0.1 秒")');
    const moved = await page.textContent('#depthSurfacingTime');
    await page.click('#depthManual [data-manual=surface] button:text-is("+0.1 秒")');
    check('02', '調整「回到水面」後出水時間立即更新', moved.includes('00:02.900') && (await page.textContent('#depthSurfacingTime')).includes('00:03.000'), moved);
    await stretch(page, { scale: 0.7, rotation: 270, width: 1.4, height: 0.24 }, { x: 45, y: 45 });
    await page.evaluate(`${D}.studio.setSetting('showsReelsSafeArea', true)`);
    await exported(page, '電腦版', 'depth', k4, 'r2_4K30_manual_rotated', { hideAt: 3, times: [1, 2.5], reels: true });
    check('回歸', '沒有 JavaScript 錯誤（4K）', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
    await context.close();
    }
    if (part('wide')) {
    // 16:9 source at 59.94 fps, original shape, negative delay; 智慧同步 changes move the surfacing.
    const wide = material('v2c_1920x1080_5994_8s', '1920x1080', '60000/1001', 8);
    ({ context, page } = await open(browser, 'desktop'));
    await load(page, wide, surf, -3.5); // surfacing at 5.5 s
    await page.click('#depthHideAfterSurfacing');
    const t1 = await page.textContent('#depthSurfacingTime');
    await page.fill('#depthDelayInput', '-3'); await page.click('#depthDelayApply');
    check('02', '改變同步偏移後出水時間跟著移動', t1.includes('00:05.500') && (await page.textContent('#depthSurfacingTime')).includes('00:06.000'), `${t1} → ${await page.textContent('#depthSurfacingTime')}`);
    await page.evaluate(`${D}.studio.setSetting('showsReelsSafeArea', true)`); await frames(page);
    check('03', '16:9 原始版型：不畫安全區、顯示提示', await page.isVisible('#depthReelsRatioHint') && !(await page.getAttribute('#depthHudCanvas', 'aria-label')).includes('安全區'));
    await stretch(page, { scale: 1.1, rotation: 0, width: 0.5, height: 0.5 }, { x: 35, y: 60 });
    // 6.0 s is between two 59.94 fps frames: the first frame at or after it is 360 (6.006 s).
    await exported(page, '電腦版', 'depth', wide, 'r2_16x9_5994', { hideAt: 360 / (60000 / 1001), times: [2, 5] });
    check('回歸', '沒有 JavaScript 錯誤（16:9）', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
    await context.close();
    }
    const tall = material('v2c_1080x1920_30fps_4s', '1080x1920', 30, 4);
    if (part('tall')) {
    // Very large chart (canvas limit) and the pool mode.
    ({ context, page } = await open(browser, 'mobile'));
    await load(page, tall, surf);
    await page.evaluate(`${D}.studio.setSetting('fontScale', 1.4)`);
    await stretch(page, { scale: 3, rotation: 0, width: 2.73, height: 0.54 }, { x: 50, y: 50 });
    await exported(page, '手機版', 'depth', tall, 'r2_largest_chart', { times: [2] });
    await context.close();
    }
    if (part('pool')) {
    ({ context, page } = await open(browser, 'mobile', URL_NEW, null, '#pool'));
    await page.setInputFiles('#poolVideoFile', tall); await page.waitForFunction(() => window.DepthStudioPoolUI.studio.duration > 0);
    for (const [i, t] of [[1, '0.5'], [2, '1.5'], [3, '2.5'], [4, '3.5']]) { await page.click(`#poolNodes .node:nth-child(${i}) button:text-is("輸入時間…")`); await page.fill('#timeDialogInput', t); await page.click('#timeDialogOk'); }
    await seek(page, 'pool', 2);
    check('01', '泳池模式沒有曲線手柄（只有深度曲線可調寬高）', (await page.$$('#poolStage .resize-handle')).length === 0);
    await item03(page, '手機版', 'pool');
    await exported(page, '手機版', 'pool', tall, 'r2_pool', { times: [2], reels: true });
    check('回歸', '沒有 JavaScript 錯誤（泳池）', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
    await context.close();
    }
    if (part('speed')) await speed(browser, k4, surf, '2160×3840 30 fps 4 秒');
  }
  await browser.close();
  const fail = results.filter((r) => !r.ok).length;
  fs.writeFileSync(path.join(OUT, `round${ROUND}${PARTS && '-' + PARTS}.json`), JSON.stringify(results, null, 2));
  console.log(`\n第 ${ROUND} 輪：通過 ${results.length - fail}、失敗 ${fail}；紀錄 ${path.join(OUT, `round${ROUND}${PARTS && '-' + PARTS}.json`)}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
