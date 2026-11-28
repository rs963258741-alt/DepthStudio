/*
 * Depth Studio Web — AI 即時速率分析 (泳池平潛), the web counterpart of PoolMotionAnalyzer.swift.
 *
 * The app uses Apple Vision optical flow and human detection; browsers have neither, so the
 * web page estimates the same quantity with block-matching optical flow on small grey frames:
 *   - frames are sampled at 5 per second between the start and finish marks;
 *   - the median block motion is the pool background (camera movement);
 *   - blocks moving clearly differently from the background are the swimmer;
 *   - swimmer motion relative to the background (or, if no swimmer is found, the background
 *     motion of a camera following the swimmer) per second is the speed shape.
 * Only the shape is used: PoolTimeline rescales each segment to the marked distances, exactly
 * like the app (5-sample moving average, detection rate reported).
 */
(function () {
  'use strict';
  const SAMPLE_RATE = 5;
  const SIZE = 160;
  const BLOCK = 8;
  const RADIUS = 6;

  function seek(video, time) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; video.removeEventListener('seeked', finish); resolve(); };
      video.addEventListener('seeked', finish);
      setTimeout(finish, 3000);
      video.currentTime = time;
    });
  }

  function grey(ctx, w, h) {
    const data = ctx.getImageData(0, 0, w, h).data;
    const out = new Float32Array(w * h);
    for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    return out;
  }

  /** Block-matching flow between two grey frames: [{dx, dy}] for textured blocks. */
  function blockFlow(a, b, w, h) {
    const flows = [];
    for (let by = RADIUS; by + BLOCK + RADIUS <= h; by += BLOCK) {
      for (let bx = RADIUS; bx + BLOCK + RADIUS <= w; bx += BLOCK) {
        let mean = 0;
        for (let y = 0; y < BLOCK; y++) for (let x = 0; x < BLOCK; x++) mean += a[(by + y) * w + bx + x];
        mean /= BLOCK * BLOCK;
        let variance = 0;
        for (let y = 0; y < BLOCK; y++) for (let x = 0; x < BLOCK; x++) { const d = a[(by + y) * w + bx + x] - mean; variance += d * d; }
        if (variance / (BLOCK * BLOCK) < 12) continue; // flat water: no reliable motion
        let best = Infinity, bdx = 0, bdy = 0;
        for (let dy = -RADIUS; dy <= RADIUS; dy++) {
          for (let dx = -RADIUS; dx <= RADIUS; dx++) {
            let sad = 0;
            for (let y = 0; y < BLOCK && sad < best; y++) {
              const ra = (by + y) * w + bx, rb = (by + y + dy) * w + bx + dx;
              for (let x = 0; x < BLOCK; x++) sad += Math.abs(a[ra + x] - b[rb + x]);
            }
            if (sad < best || (sad === best && dx * dx + dy * dy < bdx * bdx + bdy * bdy)) { best = sad; bdx = dx; bdy = dy; }
          }
        }
        flows.push({ dx: bdx, dy: bdy });
      }
    }
    return flows;
  }
  const median = (values) => { if (!values.length) return 0; const s = values.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

  /** Swimmer motion relative to the background between two frames. */
  function measure(flows) {
    if (flows.length < 20) return null;
    const bx = median(flows.map((f) => f.dx)), by = median(flows.map((f) => f.dy));
    const movers = flows.filter((f) => Math.hypot(f.dx - bx, f.dy - by) >= 1.5);
    if (movers.length >= 3 && movers.length <= flows.length * 0.45) {
      const mx = movers.reduce((s, f) => s + f.dx, 0) / movers.length - bx;
      const my = movers.reduce((s, f) => s + f.dy, 0) / movers.length - by;
      return { relative: Math.hypot(mx, my), foundSwimmer: true };
    }
    return { relative: Math.hypot(bx, by), foundSwimmer: false };
  }

  /**
   * Analyses `url` between start and end. `progress(0…1)`; `signal.cancelled` stops it.
   * Resolves with a PoolMotionSignal; rejects with an Error whose message is shown to the user.
   */
  async function analyze(url, start, end, progress, token) {
    if (!(end > start) || start < 0) throw new Error('請先標記出發與結束出水時間，再進行 AI 分析。');
    const count = Math.max(2, Math.ceil((end - start) * SAMPLE_RATE) + 1);
    const step = (end - start) / (count - 1);
    const video = document.createElement('video');
    video.muted = true; video.preload = 'auto'; video.playsInline = true; video.src = url;
    await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error('無法讀取影片影格')); });
    const scale = SIZE / Math.max(video.videoWidth, video.videoHeight);
    const w = Math.max(32, Math.round(video.videoWidth * scale)), h = Math.max(32, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const times = [], values = [];
    let previous = null, previousTime = 0, pairs = 0, withSwimmer = 0, images = 0;
    for (let i = 0; i < count; i++) {
      if (token && token.cancelled) throw Object.assign(new Error('AI 分析已取消。'), { cancelled: true });
      const t = start + i * step;
      await seek(video, t);
      ctx.drawImage(video, 0, 0, w, h);
      const frame = grey(ctx, w, h);
      images++;
      if (previous) {
        const m = measure(blockFlow(previous, frame, w, h));
        if (m) {
          pairs++;
          if (m.foundSwimmer) withSwimmer++;
          times.push((previousTime + t) / 2);
          values.push(m.relative / (t - previousTime));
        }
      }
      previous = frame; previousTime = t;
      if (progress) progress(Math.min(1, (i + 1) / count));
      if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
    video.removeAttribute('src'); video.load();
    if (times.length < 3) throw new Error(images < 2 ? `無法分析影片影格（只讀到 ${images} 個影格）` : `無法分析影片影格（可分析的影格不足（${times.length} 組））`);
    const smoothed = values.map((_, i) => {
      const lo = Math.max(0, i - 2), hi = Math.min(values.length - 1, i + 2);
      let sum = 0; for (let j = lo; j <= hi; j++) sum += values[j];
      return sum / (hi - lo + 1);
    });
    return new window.DepthStudioPool.PoolMotionSignal(times, smoothed, pairs > 0 ? withSwimmer / pairs : 0);
  }

  window.PoolMotion = { analyze, blockFlow, measure };
})();
