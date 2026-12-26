/*
 * Depth Studio Web — shared HUD engine (both modes).
 *
 * Web counterpart of the iOS app's StudioShared.swift, HUDStyle.swift and HUDLayerFactory.swift
 * (app 1.5.1). Every HUD size is a fraction of the frame's short side (`unit`) with fixed values
 * in reference points (`point = unit / 360`), so the preview stage and the exported video have
 * the same proportions in every output shape (原始／1:1／4:5／9:16／16:9).
 *
 * Each HUD field is rendered to its own offscreen canvas (unrotated, already scaled), cached by
 * its content, and placed on the frame with its position, size and rotation. The preview and
 * every exported frame use exactly this code.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DSHud = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const unitClamp = (v) => (Number.isFinite(v) ? clamp(v, 0, 1) : 1);

  /* ---------------- Colours (HUDColor) ---------------- */
  const rgb = (red, green, blue, alpha = 1) => ({ red, green, blue, alpha });
  const COLORS = {
    white: rgb(1, 1, 1),
    cyan: rgb(0.38, 0.91, 1.0),
    chartCyan: rgb(0.44, 0.93, 1.0),
    muted: rgb(0.75, 0.92, 0.97),
    yellow: rgb(1.0, 0.80, 0.35),
    gridLine: rgb(0.63, 0.88, 0.94, 0.28),
    black: rgb(0, 0, 0),
  };
  const withAlpha = (c, a) => ({ ...c, alpha: unitClamp(c.alpha * a) });
  const css = (c) => `rgba(${Math.round(c.red * 255)},${Math.round(c.green * 255)},${Math.round(c.blue * 255)},${+unitClamp(c.alpha).toFixed(4)})`;
  const toHex = (c) => '#' + [c.red, c.green, c.blue].map((v) => Math.round(unitClamp(v) * 255).toString(16).padStart(2, '0')).join('');
  const fromHex = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  };
  const CHART = {
    depthLabel: withAlpha(COLORS.white, 0.85),
    timeLabel: withAlpha(COLORS.white, 0.8),
    glow: 0.38,
    glowRadius: 5,
  };

  /* ---------------- Per-field style (字體顏色、陰影、對比) ---------------- */
  const SHADOW_RANGE = [0, 1];
  const CONTRAST_RANGE = [0.5, 1.5];
  function sanitizeStyle(style) {
    const s = style && typeof style === 'object' ? style : {};
    let color = null;
    if (s.color && ['red', 'green', 'blue'].every((k) => Number.isFinite(s.color[k]))) {
      color = rgb(unitClamp(s.color.red), unitClamp(s.color.green), unitClamp(s.color.blue),
        Number.isFinite(s.color.alpha) ? unitClamp(s.color.alpha) : 1);
    }
    return {
      color,
      shadow: Number.isFinite(s.shadow) ? clamp(s.shadow, 0, 1) : 0,
      contrast: Number.isFinite(s.contrast) ? clamp(s.contrast, 0.5, 1.5) : 1,
    };
  }
  const DEFAULT_STYLE = Object.freeze({ color: null, shadow: 0, contrast: 1 });
  const isDefaultStyle = (s) => !s || (!s.color && !(s.shadow > 0) && (s.contrast === undefined || s.contrast === 1));
  function adjusted(style, c) {
    const k = style.contrast;
    if (k === 1) return c;
    const ch = (v) => unitClamp((v - 0.5) * k + 0.5);
    return rgb(ch(c.red), ch(c.green), ch(c.blue), c.alpha);
  }
  /** Text colour: the chosen colour (keeping the field's own transparency) or the original. */
  function styleText(style, base) {
    if (!style.color) return adjusted(style, base);
    return adjusted(style, { ...style.color, alpha: unitClamp(base.alpha * style.color.alpha) });
  }
  const styleGlow = (style, base) => adjusted(style, style.color ? { ...style.color, alpha: 1 } : base);
  const glowOpacity = (style, base) => unitClamp(base * style.contrast);
  const accent = (style, base) => adjusted(style, base);
  /** 陰影 in reference points, or null. */
  function dropShadow(style) {
    if (!(style.shadow > 0.001)) return null;
    return { opacity: 0.85 * style.shadow, radius: 1.5 + 4.5 * style.shadow, offsetY: 1 + 3 * style.shadow };
  }

  /* ---------------- Metrics and text looks ---------------- */
  const unitOf = (w, h) => Math.max(1, Math.min(w, h));
  const pointOf = (unit) => unit / 360;
  const look = (size, minimum, weight, design, extra = {}) => ({
    size, minimum, weight, design, tracking: 0, glow: 0.5, glowRadius: 6, darkShadow: false, color: COLORS.white, ...extra,
  });
  // weight: 600 semibold, 700 bold, 800 heavy, 900 black. design: rounded / monospaced / standard.
  const LOOKS = {
    brand: look(0.027, 8, 700, 'rounded', { tracking: 1.3, color: COLORS.muted, glow: 0.55, glowRadius: 5 }),
    clock: look(0.030, 9, 600, 'monospaced', { glow: 0.55, glowRadius: 6 }),
    depthValue: look(0.14, 30, 900, 'rounded', { tracking: -1.7, glow: 0.95, glowRadius: 13, darkShadow: true }),
    distanceValue: look(0.13, 28, 900, 'rounded', { tracking: -1.5, glow: 0.95, glowRadius: 13, darkShadow: true }),
    unitLetter: look(0.038, 10, 800, 'standard', { color: COLORS.cyan, glow: 0.6, glowRadius: 6 }),
    value: look(0.055, 13, 800, 'rounded', { glow: 0.5, glowRadius: 6 }),
    speed: look(0.050, 12, 800, 'rounded', { glow: 0.5, glowRadius: 6 }),
    label: look(0.023, 7, 700, 'rounded', { tracking: 1.1, color: COLORS.muted, glow: 0.45, glowRadius: 4 }),
    small: look(0.025, 8, 700, 'rounded', { tracking: 1, color: COLORS.muted, glow: 0.45, glowRadius: 4 }),
    title: look(0.025, 8, 700, 'rounded', { tracking: 1, color: COLORS.muted, glow: 0.5, glowRadius: 4 }),
  };
  const fontSize = (lk, unit) => Math.max(lk.minimum * pointOf(unit), unit * lk.size);
  const FAMILIES = {
    rounded: '"SF Pro Rounded",ui-rounded,"Arial Rounded MT Bold",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang TC","Microsoft JhengHei",Arial,sans-serif',
    monospaced: 'ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace',
    standard: '-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI","PingFang TC","Microsoft JhengHei",Arial,sans-serif',
    condensed: '"DIN Condensed","DINCondensed-Bold","Barlow Condensed","Roboto Condensed","Arial Narrow",sans-serif-condensed,Arial,sans-serif',
  };
  const font = (weight, size, design) => `${weight} ${size}px ${FAMILIES[design] || FAMILIES.standard}`;
  const identityMetrics = (unit, scale) => {
    const pt = pointOf(unit);
    return {
      point: pt,
      nameSize: Math.max(11 * pt, unit * 0.036 * scale),
      typeSize: Math.max(10 * pt, unit * 0.034 * scale),
      spacing: Math.max(5 * pt, unit * 0.012),
      flagHeight: Math.max(12 * pt, unit * 0.040 * scale),
      typeTracking: 0.8 * pt,
      typePadding: 5 * pt,
      separatorWidth: Math.max(0.5, pt),
      glow: 0.6,
      glowRadius: 7,
    };
  };

  /* ---------------- Output shape and size ---------------- */
  const ASPECTS = [
    { id: 'original', title: '原始' }, { id: 'square', title: '1:1' }, { id: 'portrait45', title: '4:5' },
    { id: 'vertical916', title: '9:16' }, { id: 'landscape169', title: '16:9' },
  ];
  function aspectRatio(aspect, sourceRatio) {
    let r;
    switch (aspect) {
      case 'square': r = 1; break;
      case 'portrait45': r = 4 / 5; break;
      case 'vertical916': r = 9 / 16; break;
      case 'landscape169': r = 16 / 9; break;
      default: r = Number.isFinite(sourceRatio) && sourceRatio > 0 ? sourceRatio : 9 / 16;
    }
    return clamp(r, 0.4, 2.5);
  }
  const ExportSizing = {
    maximumPixelCount: 3840 * 2160,
    fallbackPixelCount: 1920 * 1080,
    pixelCount(w, h) {
      if (!(Number.isFinite(w) && Number.isFinite(h) && w >= 16 && h >= 16)) return this.fallbackPixelCount;
      return Math.min(this.maximumPixelCount, w * h);
    },
    /** Output frame for the shape at the source's quality (its pixel count, at most 4K UHD's). */
    renderSize(ratio, srcW, srcH) {
      const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 9 / 16;
      const pixels = this.pixelCount(srcW, srcH);
      const m8 = (v) => Math.max(16, Math.round(v / 8) * 8);
      return { width: m8(Math.sqrt(pixels * r)), height: m8(Math.sqrt(pixels / r)) };
    },
    qualityLabel(w, h) {
      const p = w * h;
      if (p >= 3840 * 2160 * 0.97) return '4K';
      if (p >= 2560 * 1440 * 0.97) return '2K';
      if (p >= 1920 * 1080 * 0.97) return '1080P';
      if (p >= 1280 * 720 * 0.97) return '720P';
      return `${Math.floor(Math.min(w, h))}P`;
    },
  };

  /**
   * Output frame rate (app 1.6 ExportFrameRate): the source's rate snapped to a standard rate,
   * at most 120 fps, and at most 60 fps for 4K-class outputs (> 2.5 MP). Above 30 fps, outputs
   * beyond H.264 level 4.2 (1080p60) use HEVC.
   */
  const ExportFrameRate = {
    standard: [24000 / 1001, 24, 25, 30000 / 1001, 30, 48000 / 1001, 48, 50, 60000 / 1001, 60, 100, 120000 / 1001, 120],
    largeOutputPixels: 2500000,
    h264MacroblocksPerSecond: 522240,
    snap(fps) {
      if (!(fps >= 1) || !Number.isFinite(fps)) return 30;
      const nearest = this.standard.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
      return Math.abs(nearest - fps) / fps < 0.004 ? nearest : fps;
    },
    maximum(w, h) { return w * h > this.largeOutputPixels ? 60 : 120; },
    needsHEVC(fps, w, h) { return fps > 30.5 && Math.ceil(w / 16) * Math.ceil(h / 16) * fps > this.h264MacroblocksPerSecond; },
    /** { source, target, reduced, reason, preferHEVC } */
    plan(sourceFps, w, h) {
      const source = this.snap(sourceFps);
      const maximum = this.maximum(w, h);
      const target = source > maximum + 0.5 ? maximum : source;
      return { source, target, reduced: target < source - 0.01, reason: target < source - 0.01 ? `${w}×${h} 的輸出最高 ${maximum} FPS` : null,
        preferHEVC: this.needsHEVC(target, w, h) };
    },
    /** 「59.94 FPS」「60 FPS」 */
    label(fps) {
      const r = Math.round(fps * 100) / 100;
      return r === Math.round(r) ? `${Math.round(r)} FPS` : `${r.toFixed(2)} FPS`;
    },
  };

  /* ---------------- Snapping, rotation ---------------- */
  /** Stage centre first (2 %), then the centres of the other visible fields; 1–99 %. */
  function snap(x, y, verticalOffset, others) {
    let sx = x, sy = y, snappedX = false, snappedY = false;
    if (Math.abs(sx - 50) < 2) { sx = 50; snappedX = true; }
    if (Math.abs(sy + verticalOffset - 50) < 2) { sy = 50 - verticalOffset; snappedY = true; }
    for (const o of others) {
      if (!snappedX && Math.abs(sx - o.x) < 2) { sx = o.x; snappedX = true; }
      if (!snappedY && Math.abs(sy - o.y) < 2) { sy = o.y; snappedY = true; }
    }
    return { x: clamp(sx, 1, 99), y: clamp(sy, 1, 99) };
  }
  const isCentered = (v) => Math.abs(v - 50) < 0.001;
  /** 1.7: the same pull in every output shape — a fixed distance on the screen (6 px). */
  const SNAP_POINTS = 6;
  function snapFixed(x, y, verticalOffset, others, stageW, stageH) {
    const tx = SNAP_POINTS / Math.max(1, stageW) * 100, ty = SNAP_POINTS / Math.max(1, stageH) * 100;
    let sx = x, sy = y, snappedX = false, snappedY = false;
    if (Math.abs(sx - 50) < tx) { sx = 50; snappedX = true; }
    if (Math.abs(sy + verticalOffset - 50) < ty) { sy = 50 - verticalOffset; snappedY = true; }
    for (const o of others) {
      if (!snappedX && Math.abs(sx - o.x) < tx) { sx = o.x; snappedX = true; }
      if (!snappedY && Math.abs(sy - o.y) < ty) { sy = o.y; snappedY = true; }
    }
    return { x: clamp(sx, 1, 99), y: clamp(sy, 1, 99) };
  }
  function normalizeRotation(value, snapToRight = true) {
    let deg = ((Number(value) % 360) + 360) % 360;
    if (!Number.isFinite(deg)) deg = 0;
    if (snapToRight) {
      const nearest = Math.round(deg / 90) * 90;
      const delta = Math.min(Math.abs(deg - nearest), 360 - Math.abs(deg - nearest));
      if (delta <= 7) deg = nearest % 360;
    }
    return deg;
  }

  /* ---------------- Formatting, progress, naming ---------------- */
  const pad2 = (n) => String(n).padStart(2, '0');
  const clock = (s) => { const v = Math.max(0, Math.floor(Number.isFinite(s) ? s : 0)); return pad2(Math.floor(v / 60)) + ':' + pad2(v % 60); };
  function durationText(seconds) {
    const total = Math.max(0, Math.round(seconds));
    if (total < 60) return `${total} 秒`;
    return `${Math.floor(total / 60)} 分 ${pad2(total % 60)} 秒`;
  }
  /** 「輸出進度 42%，預估剩餘 1 分 05 秒」 */
  function progressLabel(progress, startedAt, now = Date.now()) {
    const p = clamp(Number(progress) || 0, 0, 1);
    const percent = Math.floor(p * 100);
    if (p >= 0.995) return `輸出進度 ${percent}%，正在檢查輸出影片…`;
    const elapsed = (now - startedAt) / 1000;
    if (p < 0.02 || elapsed < 2) return `輸出進度 ${percent}%，正在估算剩餘時間…`;
    return `輸出進度 ${percent}%，預估剩餘 ${durationText(elapsed * (1 - p) / p)}`;
  }

  function storage() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (_) { return null; } }
  function readJSON(key) { try { const s = storage(); return s ? JSON.parse(s.getItem(key) || 'null') : null; } catch (_) { return null; } }
  function writeJSON(key, value) { try { const s = storage(); if (s) s.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; } }
  function removeKey(key) { try { const s = storage(); if (s) s.removeItem(key); } catch (_) { /* ignore */ } }

  /** 輸出一律另存新檔: 原始檔名_DepthStudio.mp4, _02, _03… (ExportNaming.swift). */
  const ExportNaming = {
    suffix: '_DepthStudio',
    counterKey: 'depthstudio.web.export-name-counters.v1',
    baseName(original) {
      const raw = String(original || '').replace(/\.[^./\\]*$/, '');
      let base = raw.replace(/[/\\:?%*|"<>\u0000-\u001f\u007f\n\r]/g, '_').trim();
      base = base ? Array.from(base).slice(0, 80).join('') : 'DepthStudio';
      const at = base.lastIndexOf(this.suffix);
      if (at >= 0) {
        const tail = base.slice(at + this.suffix.length);
        if (tail === '' || /^_\d+$/.test(tail)) { const stripped = base.slice(0, at); return stripped || 'DepthStudio'; }
      }
      return base;
    },
    fileName(base, index) { return index <= 1 ? `${base}${this.suffix}.mp4` : `${base}${this.suffix}_${pad2(index)}.mp4`; },
    next(originalName) {
      const base = this.baseName(originalName);
      const counters = readJSON(this.counterKey) || {};
      let index = (Number(counters[base]) || 0) + 1;
      let name = this.fileName(base, index);
      while (name === originalName) { index += 1; name = this.fileName(base, index); }
      return name;
    },
    record(fileName, originalName) {
      const base = this.baseName(originalName);
      const stem = String(fileName).replace(/\.mp4$/i, '');
      const prefix = base + this.suffix;
      if (!stem.startsWith(prefix)) return;
      const tail = stem.slice(prefix.length);
      const index = tail === '' ? 1 : Number(tail.slice(1)) || 0;
      if (index <= 0) return;
      const counters = readJSON(this.counterKey) || {};
      counters[base] = Math.max(Number(counters[base]) || 0, index);
      writeJSON(this.counterKey, counters);
    },
  };

  /* ---------------- Settings, presets (預設1／預設2) ---------------- */
  /**
   * A HUD settings schema: { items:[{id,title}], positions, visibility, originalColor(id),
   * extraDefaults:{...}, sanitizeExtra(result, src), sanitizeTransform(id, result, src) (optional) }.
   */
  function makeSettingsModel(schema) {
    const ids = schema.items.map((i) => i.id);
    function builtIn() {
      const positions = {}, transforms = {};
      for (const id of ids) { positions[id] = { ...schema.positions[id] }; transforms[id] = { scale: 1, rotation: 0 }; }
      return { positions, transforms, visibility: { ...schema.visibility }, opacity: 0.9, fontScale: 0.9, verticalOffset: 0,
        identityScale: 0.8, styles: {}, ...JSON.parse(JSON.stringify(schema.extraDefaults || {})) };
    }
    function merge(input) {
      const d = builtIn();
      const src = input && typeof input === 'object' ? input : {};
      const num = (v, f) => (typeof v === 'number' && Number.isFinite(v) ? v : f);
      const r = { ...d, positions: {}, transforms: {}, visibility: {}, styles: {} };
      for (const id of ids) {
        const p = src.positions && src.positions[id];
        r.positions[id] = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : { ...d.positions[id] };
        const t = src.transforms && src.transforms[id];
        r.transforms[id] = t && Number.isFinite(t.scale) && Number.isFinite(t.rotation)
          ? { scale: clamp(t.scale, 0.3, 3), rotation: ((t.rotation % 360) + 360) % 360 } : { scale: 1, rotation: 0 };
        // 1.9: an item's own width / height (the depth chart only; other items never keep them).
        if (t && schema.sanitizeTransform) schema.sanitizeTransform(id, r.transforms[id], t);
        const v = src.visibility && src.visibility[id];
        r.visibility[id] = typeof v === 'boolean' ? v : (d.visibility[id] ?? true);
        const st = src.styles && src.styles[id];
        if (st) { const s = sanitizeStyle(st); if (!isDefaultStyle(s)) r.styles[id] = s; }
      }
      r.opacity = clamp(num(src.opacity, d.opacity), 0.2, 1);
      r.fontScale = clamp(num(src.fontScale, d.fontScale), 0.7, 1.4);
      r.verticalOffset = clamp(num(src.verticalOffset, d.verticalOffset), -15, 25);
      r.identityScale = clamp(num(src.identityScale, d.identityScale), 0.6, 1.8);
      if (schema.sanitizeExtra) schema.sanitizeExtra(r, src, d);
      return r;
    }
    const presetKeys = schema.presetKeys;
    function preset(slot) { const key = presetKeys[slot]; return key ? readJSON(key) : null; }
    return {
      ids, items: schema.items, builtIn, merge,
      load() { const saved = readJSON(schema.storageKey); return saved ? merge(saved) : null; },
      save(settings) { return writeJSON(schema.storageKey, settings); },
      styleOf(settings, id) { return settings.styles[id] ? sanitizeStyle(settings.styles[id]) : { ...DEFAULT_STYLE }; },
      setStyle(settings, id, style) { const s = sanitizeStyle(style); if (isDefaultStyle(s)) delete settings.styles[id]; else settings.styles[id] = s; },
      originalColor: schema.originalColor,
      savedSlots() { return [1, 2].filter((slot) => !!preset(slot)); },
      /** 將目前排版設為預設1／2: positions, sizes/rotations, shown fields, styles, overall look. */
      savePreset(settings, slot) {
        const key = presetKeys[slot];
        if (!key) return false;
        return writeJSON(key, { positions: settings.positions, transforms: settings.transforms, visibility: settings.visibility,
          styles: settings.styles, opacity: settings.opacity, fontScale: settings.fontScale,
          verticalOffset: settings.verticalOffset, identityScale: settings.identityScale });
      },
      clearPreset(slot) { if (presetKeys[slot]) removeKey(presetKeys[slot]); },
      /** 預設1／預設2: returns the new settings, or null when the slot is empty. */
      applyPreset(settings, slot) {
        const p = preset(slot);
        if (!p) return null;
        const b = builtIn();
        const next = { ...settings };
        next.positions = { ...b.positions, ...(p.positions || {}) };
        next.transforms = { ...b.transforms, ...(p.transforms || {}) };
        if (p.visibility) next.visibility = { ...b.visibility, ...p.visibility };
        if (p.styles) next.styles = p.styles;
        for (const k of ['opacity', 'fontScale', 'verticalOffset', 'identityScale']) if (Number.isFinite(p[k])) next[k] = p[k];
        return merge(next);
      },
      /** 恢復預設位置: positions and per-item size/rotation of preset 1, or the built-in layout. */
      restoreDefaultPositions(settings) {
        const b = builtIn();
        const p = preset(1);
        return merge({ ...settings,
          positions: p ? { ...b.positions, ...(p.positions || {}) } : b.positions,
          transforms: p ? { ...b.transforms, ...(p.transforms || {}) } : b.transforms });
      },
    };
  }

  /* ---------------- Canvas rendering ---------------- */
  function makeCanvas(w, h) {
    const W = Math.max(1, Math.ceil(w)), H = Math.max(1, Math.ceil(h));
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(W, H);
    const c = document.createElement('canvas'); c.width = W; c.height = H; return c;
  }
  /** A 2D context, or null when the browser refuses one (e.g. Safari's canvas memory limit). */
  function contextOf(canvas) {
    let ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (_) { ctx = null; }
    if (!ctx && typeof self !== 'undefined' && typeof self.dispatchEvent === 'function' && typeof Event === 'function') {
      try { self.dispatchEvent(new Event('ds-canvas-pressure')); } catch (_) { /* ignore */ }
    }
    return ctx;
  }
  let measureCtx = null;
  function measurer() { if (!measureCtx) measureCtx = makeCanvas(8, 8).getContext('2d'); return measureCtx; }
  const hasLetterSpacing = () => { const c = measurer(); return 'letterSpacing' in c; };
  function textWidth(text, fnt, tracking) {
    const ctx = measurer();
    ctx.font = fnt;
    if (!tracking) return ctx.measureText(text).width;
    const chars = Array.from(text);
    return chars.reduce((s, ch) => s + ctx.measureText(ch).width, 0) + tracking * chars.length;
  }
  /** Draws text starting at x (left) on baseline y with optional tracking. */
  function fillTracked(ctx, text, x, y, tracking) {
    ctx.textAlign = 'left';
    if (!tracking) { ctx.fillText(text, x, y); return; }
    let cursor = x;
    for (const ch of Array.from(text)) { ctx.fillText(ch, cursor, y); cursor += ctx.measureText(ch).width + tracking; }
  }
  function fontMetrics(fnt) {
    const ctx = measurer();
    ctx.font = fnt;
    const m = ctx.measureText('Hg09');
    const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent ?? 0;
    const descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent ?? 0;
    const cap = ctx.measureText('0').actualBoundingBoxAscent || ascent * 0.7;
    return { ascent, descent, cap };
  }

  /**
   * Renders one HUD field into an offscreen canvas. `paint(ctx)` draws in local coordinates
   * where (0,0) is the field's top-left and (w,h) its size; the canvas is scaled by `k` (the
   * field's size × HUD font size) for sharpness. Shadows (glow, dark shadow, 陰影) are drawn
   * by `paint` itself through `shadowPass`.
   *
   * `maxPixels` (1.9, the depth chart, which can be stretched far beyond the frame): a field over
   * this size is drawn at a lower resolution and placed at its full size, because browsers refuse
   * larger canvases (iPhone Safari: 16.7 MP, 16384 px a side). Smaller fields are not affected.
   */
  const MAX_CANVAS_SIDE = 16384;
  function renderField(w, h, k, margin, paint, maxPixels) {
    const pad = Math.ceil(margin * k) + 2;
    const fw = w * k + pad * 2, fh = h * k + pad * 2;
    const res = maxPixels ? Math.min(1, Math.sqrt(maxPixels / (fw * fh)), MAX_CANVAS_SIDE / Math.max(fw, fh)) : 1;
    const canvas = makeCanvas(res < 1 ? Math.floor(fw * res) : fw, res < 1 ? Math.floor(fh * res) : fh);
    const ctx = contextOf(canvas);
    if (!ctx) return { canvas: makeCanvas(1, 1), w, h, k, pad: 0 }; // skipped this frame, not an error
    ctx.setTransform(k * res, 0, 0, k * res, pad * res, pad * res);
    paint(ctx, k * res);
    return { canvas, w, h, k, pad, res };
  }
  /**
   * Draws `draw(ctx)` once per shadow (shadow only, the shape itself is moved out of view) and
   * then the shape itself with its glow. Shadows: [{color, blur, offsetY}] in local units.
   */
  function shadowed(ctx, k, shadows, glow, draw) {
    const OFF = 4096;
    for (const s of shadows) {
      if (!s) continue;
      ctx.save();
      ctx.translate(-OFF, 0);
      ctx.shadowColor = s.color;
      ctx.shadowBlur = s.blur * 2 * k;
      ctx.shadowOffsetX = OFF * k;
      ctx.shadowOffsetY = (s.offsetY || 0) * k;
      draw(ctx);
      ctx.restore();
    }
    ctx.save();
    if (glow) { ctx.shadowColor = glow.color; ctx.shadowBlur = glow.blur * 2 * k; ctx.shadowOffsetY = 0; }
    draw(ctx);
    ctx.restore();
  }
  /**
   * Shadow-only drawing moves the shape just past the canvas's right edge and casts its shadow
   * back by the same distance. The distance is one canvas width (in local units) instead of a huge
   * constant: Safari sizes its shadow work by that distance.
   */
  function offscreenShift(ctx, k) { return (ctx.canvas.width + 8) / k; }
  function dropShadowSpec(style, pt) {
    const d = dropShadow(style);
    return d ? { color: `rgba(0,0,0,${d.opacity})`, blur: d.radius * pt, offsetY: d.offsetY * pt } : null;
  }

  /** A text field (HUDTextView / HUDLayerFactory.textItem), optionally "value unit" on one baseline. */
  function renderText(text, lk, style, unit, k, unitLabel) {
    const pt = pointOf(unit);
    const vf = font(lk.weight, fontSize(lk, unit), lk.design);
    const vTrack = lk.tracking * pt;
    const valueW = textWidth(text, vf, vTrack);
    let uf = null, uTrack = 0, gapW = 0, unitW = 0;
    const ul = LOOKS.unitLetter;
    if (unitLabel) {
      uf = font(ul.weight, fontSize(ul, unit), ul.design);
      uTrack = ul.tracking * pt;
      gapW = textWidth(' ', uf, 0);
      unitW = textWidth(unitLabel, uf, uTrack);
    }
    const vm = fontMetrics(vf);
    const lineH = (vm.ascent + vm.descent);
    const w = valueW + gapW + unitW;
    const h = lineH * 1.12;
    const baseline = (h - lineH) / 2 + vm.ascent;
    const glowColor = styleGlow(style, COLORS.cyan);
    const margin = (Math.max(lk.glowRadius, 6) * 2 + 8) * pt * 2;
    const field = renderField(w, h, k, margin, (ctx, kk) => {
      ctx.textBaseline = 'alphabetic';
      const drawValue = (c) => { c.font = vf; c.fillStyle = css(styleText(style, lk.color)); fillTracked(c, text, 0, baseline, vTrack); };
      const drawUnit = (c) => { c.font = uf; c.fillStyle = css(styleText(style, ul.color)); fillTracked(c, unitLabel, valueW + gapW, baseline, uTrack); };
      const drawAll = (c) => { drawValue(c); if (unitLabel) drawUnit(c); };
      const shadows = [dropShadowSpec(style, pt)];
      if (lk.darkShadow) shadows.push({ color: 'rgba(0,0,0,0.65)', blur: 3 * pt, offsetY: 2 * pt });
      // Shadow-only passes for the whole line (陰影, then the big numbers' dark shadow).
      for (const s of shadows) {
        if (!s) continue;
        const off = offscreenShift(ctx, kk);
        ctx.save(); ctx.translate(-off, 0); ctx.shadowColor = s.color; ctx.shadowBlur = s.blur * 2 * kk;
        ctx.shadowOffsetX = off * kk; ctx.shadowOffsetY = s.offsetY * kk; drawAll(ctx); ctx.restore();
      }
      ctx.save();
      ctx.shadowColor = css(withAlpha(glowColor, glowOpacity(style, lk.glow)));
      ctx.shadowBlur = lk.glowRadius * pt * 2 * kk;
      drawValue(ctx);
      if (unitLabel) {
        ctx.shadowColor = css(withAlpha(glowColor, glowOpacity(style, ul.glow)));
        ctx.shadowBlur = ul.glowRadius * pt * 2 * kk;
        drawUnit(ctx);
      }
      ctx.restore();
    });
    return field;
  }

  /**
   * A value and its label in one block (1.7, HUDLabeledValueLayout): label above the value
   * (or below with labelFirst false), centred, moving / scaling / rotating together.
   */
  function renderLabeledText(text, lk, labelText, labelFirst, style, unit, k, unitLabel) {
    const value = renderText(text, lk, style, unit, k, unitLabel);
    const label = renderText(labelText, LOOKS.label, style, unit, k);
    const vm = fontMetrics(font(lk.weight, fontSize(lk, unit), lk.design));
    const lm = fontMetrics(font(LOOKS.label.weight, fontSize(LOOKS.label, unit), LOOKS.label.design));
    const valueH = vm.ascent + vm.descent, labelH = lm.ascent + lm.descent, gap = unit * 0.006;
    const w = Math.max(value.w, label.w), h = labelH + gap + valueH;
    const labelCY = labelFirst ? labelH / 2 : valueH + gap + labelH / 2;
    const valueCY = labelFirst ? labelH + gap + valueH / 2 : valueH / 2;
    const pad = Math.max(value.pad, label.pad);
    const canvas = makeCanvas(w * k + pad * 2, h * k + pad * 2);
    const ctx = contextOf(canvas);
    if (!ctx) { releaseCanvas(value.canvas); releaseCanvas(label.canvas); return { canvas: makeCanvas(1, 1), w, h, k, pad: 0 }; }
    const put = (f, cy) => ctx.drawImage(f.canvas, pad + (w / 2) * k - f.w * k / 2 - f.pad, pad + cy * k - f.h * k / 2 - f.pad);
    put(label, labelCY);
    put(value, valueCY);
    releaseCanvas(value.canvas);
    releaseCanvas(label.canvas);
    return { canvas, w, h, k, pad };
  }

  /** Flag + name + type as one group (HUDIdentityView / HUDLayerFactory.identity). */
  function renderIdentity(name, type, flagImage, identityScale, style, unit, k) {
    const m = identityMetrics(unit, identityScale);
    const pt = m.point;
    const display = name && name.trim() ? name : 'name';
    const nf = font(800, m.nameSize, 'rounded');
    const tf = font(900, m.typeSize, 'rounded');
    const nameW = textWidth(display, nf, 0) + 2;
    const typeW = textWidth(type, tf, m.typeTracking) + 2;
    const flagW = flagImage && flagImage.naturalWidth ? m.flagHeight * flagImage.naturalWidth / Math.max(1, flagImage.naturalHeight) : 0;
    const nm = fontMetrics(nf), tm = fontMetrics(tf);
    const h = Math.max(m.flagHeight, (nm.ascent + nm.descent) * 1.12, (tm.ascent + tm.descent) * 1.12);
    let w = nameW + m.spacing + m.typePadding + typeW;
    if (flagW > 0) w += flagW + m.spacing;
    const typeColor = styleText(style, COLORS.cyan);
    const margin = (m.glowRadius * 2 + 8) * pt * 2;
    return renderField(w, h, k, margin, (ctx, kk) => {
      const drawRow = (c) => {
        let x = 0;
        if (flagW > 0) {
          c.save();
          c.beginPath();
          if (c.roundRect) c.roundRect(x, (h - m.flagHeight) / 2, flagW, m.flagHeight, pt); else c.rect(x, (h - m.flagHeight) / 2, flagW, m.flagHeight);
          c.clip();
          try { c.drawImage(flagImage, x, (h - m.flagHeight) / 2, flagW, m.flagHeight); } catch (_) { /* ignore */ }
          c.restore();
          x += flagW + m.spacing;
        }
        c.textBaseline = 'middle';
        c.font = nf; c.fillStyle = css(styleText(style, COLORS.white)); fillTracked(c, display, x, h / 2, 0);
        x += nameW + m.spacing;
        c.strokeStyle = css(withAlpha(typeColor, 0.55)); c.lineWidth = m.separatorWidth;
        c.beginPath(); c.moveTo(x, 2 * pt); c.lineTo(x, h - 2 * pt); c.stroke();
        c.font = tf; c.fillStyle = css(typeColor); fillTracked(c, type, x + m.typePadding, h / 2, m.typeTracking);
      };
      const ds = dropShadowSpec(style, pt);
      if (ds) { const off = offscreenShift(ctx, kk); ctx.save(); ctx.translate(-off, 0); ctx.shadowColor = ds.color; ctx.shadowBlur = ds.blur * 2 * kk; ctx.shadowOffsetX = off * kk; ctx.shadowOffsetY = ds.offsetY * kk; drawRow(ctx); ctx.restore(); }
      ctx.save();
      ctx.shadowColor = css(withAlpha(styleGlow(style, COLORS.cyan), glowOpacity(style, m.glow)));
      ctx.shadowBlur = m.glowRadius * pt * 2 * kk;
      drawRow(ctx);
      ctx.restore();
    });
  }

  /**
   * A drawn field (chart, gauge): static part rendered once with its glow and 陰影, plus a
   * `live(ctx)` layer drawn every frame in field coordinates.
   */
  function renderGraphic(w, h, k, unit, style, glow, paintStatic, maxPixels) {
    const pt = pointOf(unit);
    return renderField(w, h, k, 20 * pt * 2, (ctx, kk) => {
      const ds = dropShadowSpec(style, pt);
      if (ds) { const off = offscreenShift(ctx, kk); ctx.save(); ctx.translate(-off, 0); ctx.shadowColor = ds.color; ctx.shadowBlur = ds.blur * 2 * kk; ctx.shadowOffsetX = off * kk; ctx.shadowOffsetY = ds.offsetY * kk; paintStatic(ctx); ctx.restore(); }
      ctx.save();
      if (glow) { ctx.shadowColor = glow.color; ctx.shadowBlur = glow.blur * 2 * kk; }
      paintStatic(ctx);
      ctx.restore();
    }, maxPixels);
  }

  /** Field cache (each field is redrawn only when its content changes). */
  /** The canvas held by a cache entry (a field, or an object with `.field`). */
  const canvasOf = (v) => (v && (v.canvas || (v.field && v.field.canvas))) || null;
  /** Frees a canvas's pixels now (Safari otherwise keeps them until garbage collection). */
  function releaseCanvas(c) { if (c && c.width > 1) { c.width = 1; c.height = 1; } }
  /**
   * Field cache, least recently used first out. Bounded by entries and by pixels, and evicted
   * canvases are freed at once: iPhone Safari has a hard limit on total canvas memory, and a
   * playing video creates a new field for every changing value (V11.0 fix: the preview stalled
   * and the playback loop stopped when the limit was reached).
   */
  class FieldCache {
    constructor(limit = 400, pixelBudget = 16e6) { this.map = new Map(); this.limit = limit; this.budget = pixelBudget; this.pixels = 0; }
    get(key, make) {
      let v = this.map.get(key);
      if (v) { this.map.delete(key); this.map.set(key, v); return v; }
      v = make();
      const c = canvasOf(v);
      const px = c ? c.width * c.height : 0;
      while (this.map.size && (this.map.size >= this.limit || this.pixels + px > this.budget)) {
        const [oldKey, old] = this.map.entries().next().value;
        this.map.delete(oldKey);
        const oc = canvasOf(old);
        this.pixels -= oc ? (old.__px || 0) : 0;
        releaseCanvas(oc);
      }
      if (v && typeof v === 'object') v.__px = px;
      this.pixels += px;
      this.map.set(key, v);
      return v;
    }
    clear() { for (const v of this.map.values()) releaseCanvas(canvasOf(v)); this.map.clear(); this.pixels = 0; }
  }

  /**
   * Places a rendered field on the frame: centre (cx, cy), rotation (deg). The field canvas is
   * already scaled by k. `live(ctx)` (optional) is drawn in field coordinates on top.
   */
  function placeField(ctx, field, cx, cy, rotationDeg, opacity, live) {
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.translate(cx, cy);
    ctx.rotate(rotationDeg * Math.PI / 180);
    const left = -field.w * field.k / 2 - field.pad, top = -field.h * field.k / 2 - field.pad;
    if (field.res < 1) ctx.drawImage(field.canvas, left, top, field.canvas.width / field.res, field.canvas.height / field.res);
    else ctx.drawImage(field.canvas, left, top);
    if (live) {
      ctx.scale(field.k, field.k);
      ctx.translate(-field.w / 2, -field.h / 2);
      live(ctx);
    }
    ctx.restore();
    return { cx, cy, angle: rotationDeg * Math.PI / 180, k: field.k, halfW: field.w / 2, halfH: field.h / 2 };
  }

  /* Drawing helpers for charts. */
  function line(ctx, pts, color, width, dash, cap = 'round') {
    if (pts.length < 2) return;
    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = cap; ctx.lineJoin = 'round';
    ctx.setLineDash(dash || []);
    ctx.stroke();
    ctx.restore();
  }
  function dot(ctx, x, y, r, fill, stroke, strokeWidth) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill; ctx.fill();
    if (stroke) { ctx.lineWidth = strokeWidth; ctx.strokeStyle = stroke; ctx.stroke(); }
  }
  function label(ctx, text, x, y, fnt, color, align = 'center') {
    ctx.font = fnt; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y);
  }

  /**
   * Editor marks on the preview: the selected field's dashed outline and snap guides. 1.9: the item
   * with resize handles (`exact`) has a solid frame exactly on its box, where the handles sit.
   */
  function drawEditorMarks(ctx, W, H, boxes, settings, selected, exact = false) {
    const sel = boxes.find((b) => b.id === selected);
    if (!sel) return;
    const p = settings.positions[selected];
    ctx.save();
    ctx.strokeStyle = css(withAlpha(COLORS.cyan, 0.2)); ctx.lineWidth = 0.7; ctx.setLineDash([3, 5]);
    ctx.beginPath(); ctx.moveTo(sel.cx, 0); ctx.lineTo(sel.cx, H); ctx.moveTo(0, sel.cy); ctx.lineTo(W, sel.cy); ctx.stroke();
    ctx.setLineDash([]); ctx.strokeStyle = css(withAlpha(COLORS.cyan, 0.85)); ctx.lineWidth = 1;
    if (p && isCentered(p.x)) { ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.stroke(); }
    if (p && isCentered(clamp(p.y + settings.verticalOffset, 0, 100))) { ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke(); }
    ctx.translate(sel.cx, sel.cy); ctx.rotate(sel.angle);
    const margin = exact ? 0 : 5;
    const hw = sel.halfW * sel.k + margin, hh = sel.halfH * sel.k + margin;
    ctx.strokeStyle = css(withAlpha(COLORS.cyan, 0.9)); ctx.lineWidth = 1; ctx.setLineDash(exact ? [] : [4, 3]);
    ctx.strokeRect(-hw, -hh, hw * 2, hh * 2);
    ctx.restore();
  }

  /* ---------------- 1.9 Resize handles (HUDResize.swift) ---------------- */
  /** Edge midpoints change one side, corners keep the ratio. dx, dy: direction in the box's own axes. */
  const RESIZE_HANDLES = [
    { id: 'left', dx: -1, dy: 0, title: '左邊（調整寬度）' }, { id: 'right', dx: 1, dy: 0, title: '右邊（調整寬度）' },
    { id: 'top', dx: 0, dy: -1, title: '上邊（調整高度）' }, { id: 'bottom', dx: 0, dy: 1, title: '下邊（調整高度）' },
    { id: 'topLeft', dx: -1, dy: -1, title: '左上角（等比例）' }, { id: 'topRight', dx: 1, dy: -1, title: '右上角（等比例）' },
    { id: 'bottomLeft', dx: -1, dy: 1, title: '左下角（等比例）' }, { id: 'bottomRight', dx: 1, dy: 1, title: '右下角（等比例）' },
  ];
  const HUDResize = {
    handle(id) { return RESIZE_HANDLES.find((h) => h.id === id) || null; },
    /** A screen translation in the box's own axes (the box is rotated by `degrees`, clockwise). */
    local(t, degrees) {
      const a = degrees * Math.PI / 180;
      return { x: t.x * Math.cos(a) + t.y * Math.sin(a), y: -t.x * Math.sin(a) + t.y * Math.cos(a) };
    },
    /** A vector in the box's own axes on screen. */
    screen(v, degrees) {
      const a = degrees * Math.PI / 180;
      return { x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) };
    },
    /**
     * Dragging `handle` by a screen `translation` from a box of shown `size` {w, h}. Edges: one side
     * follows, the opposite side stays, within `min`…`max`. Corners: the ratio stays; the factor is
     * kept within `factors`. Returns { size, shift (of the centre on screen), factor }.
     */
    resize(handle, size, degrees, translation, min, max, factors = [0, Infinity]) {
      if (!(size.w > 0 && size.h > 0)) return { size, shift: { x: 0, y: 0 }, factor: 1 };
      const move = this.local(translation, degrees);
      const next = { ...size };
      let factor = 1;
      if (handle.dx && handle.dy) {
        const tw = size.w + handle.dx * move.x, th = size.h + handle.dy * move.y;
        factor = Math.max(0.01, clamp((tw * size.w + th * size.h) / (size.w * size.w + size.h * size.h), factors[0], factors[1]));
        next.w = size.w * factor; next.h = size.h * factor;
      } else if (handle.dx) next.w = clamp(size.w + handle.dx * move.x, min.w, max.w);
      else next.h = clamp(size.h + handle.dy * move.y, min.h, max.h);
      return { size: next, factor, shift: this.screen({ x: (next.w - size.w) / 2 * handle.dx, y: (next.h - size.h) / 2 * handle.dy }, degrees) };
    },
    /** A handle's place on screen for a box centred at `center`. */
    point(handle, center, size, degrees) {
      const o = this.screen({ x: size.w / 2 * handle.dx, y: size.h / 2 * handle.dy }, degrees);
      return { x: center.x + o.x, y: center.y + o.y };
    },
    corners(center, size, degrees) {
      return ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].map((id) => this.point(this.handle(id), center, size, degrees));
    },
  };

  /* ---------------- 1.9 Reels safe area (ReelsSafeArea.swift) ---------------- */
  /**
   * What Instagram covers on an ordinary (not ad) 9:16 Reel, in pixels of a 1080×1920 frame. The free
   * area is an L: the like / comment / share buttons only start about halfway down, so the upper part
   * is almost the full width. The strictest of the measured layouts (none is published by Instagram;
   * Meta's 14 % / 35 % / 6 % rectangle is its rule for ads). `left` and `right` also cover the sides a
   * taller phone crops. An editing aid only: never in the export. Same numbers in all three apps.
   */
  const ReelsSafeArea = {
    top: 250 / 1920, bottom: 420 / 1920, left: 70 / 1080, right: 55 / 1080, ratio: 9 / 16,
    rail: 200 / 1080, railTop: 860 / 1920,
    title: '顯示 Reels 安全區', warningColor: 'rgb(255,148,26)',
    otherRatioHint: 'Reels 安全區適用 9:16 直式畫面；請把輸出版型選為 9:16 或使用直式影片。不會自動裁切或改變輸出尺寸。',
    help: '依 Instagram Reels 一般貼文的 9:16 畫面標示不會被介面遮住的範圍：避開頂部標題、底部帳號與說明文字，以及右下方的按讚、留言、分享按鈕（所以是 L 形）。超出的欄位以橘色外框提醒，仍可自由拖曳。只在編輯時顯示，不會輸出到影片。',
    /** True for a 9:16 frame (within 1 %). */
    applies(ratio) { return Number.isFinite(ratio) && Math.abs(ratio - this.ratio) <= this.ratio * 0.01; },
    /** The outer rectangle; the button column (`notch`) is cut out of its lower right corner. */
    rect(w, h) { return { x: w * this.left, y: h * this.top, w: w * (1 - this.left - this.right), h: h * (1 - this.top - this.bottom) }; },
    /** The inner corner of the L: right of `x` and below `y` are Instagram's buttons. */
    notch(w, h) { return { x: w * (1 - this.rail), y: h * this.railTop }; },
    /** The L's six corners, clockwise from the top left. */
    outline(w, h) {
      const r = this.rect(w, h), n = this.notch(w, h), right = r.x + r.w, bottom = r.y + r.h;
      return [[r.x, r.y], [right, r.y], [right, n.y], [n.x, n.y], [n.x, bottom], [r.x, bottom]].map(([x, y]) => ({ x, y }));
    },
    /** True when the whole rotated box is inside the L (half a point of slack; `slack` in pixels). */
    contains(center, size, degrees, w, h, slack = 0.5) {
      const r = this.rect(w, h), n = this.notch(w, h), c = HUDResize.corners(center, size, degrees);
      if (!c.every((p) => p.x >= r.x - slack && p.x <= r.x + r.w + slack && p.y >= r.y - slack && p.y <= r.y + r.h + slack)) return false;
      // The part of the box right of the notch (its corners, and where its edges cross) must be above it.
      const x = n.x + slack, y = n.y + slack;
      return c.every((p, i) => {
        const q = c[(i + 1) % 4];
        if (p.x > x && p.y > y) return false;
        return (p.x > x) === (q.x > x) || p.y + (q.y - p.y) * (x - p.x) / (q.x - p.x) <= y;
      });
    },
    /** Boxes from `placeField` that are not completely inside. */
    outside(boxes, w, h, slack) {
      return boxes.filter((b) => !this.contains({ x: b.cx, y: b.cy }, { w: b.halfW * 2 * b.k, h: b.halfH * 2 * b.k }, b.angle * 180 / Math.PI, w, h, slack));
    },
    /** The thin frame with a translucent mask outside it (`s`: canvas pixels per CSS px). */
    drawGuide(ctx, w, h, s) {
      const r = this.rect(w, h), shape = this.outline(w, h);
      const trace = () => { shape.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); };
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, w, h); trace();
      ctx.fillStyle = 'rgba(0,0,0,0.42)'; ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = s; ctx.setLineDash([5 * s, 3 * s]); ctx.beginPath(); trace(); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = font(600, 9 * s, 'standard'); ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('Reels 安全區', r.x + 6 * s, r.y + 4 * s);
      ctx.restore();
    },
    drawWarnings(ctx, boxes, s) {
      for (const b of boxes) {
        ctx.save();
        ctx.translate(b.cx, b.cy); ctx.rotate(b.angle);
        ctx.strokeStyle = this.warningColor; ctx.lineWidth = 1.5 * s;
        ctx.strokeRect(-b.halfW * b.k, -b.halfH * b.k, b.halfW * 2 * b.k, b.halfH * 2 * b.k);
        ctx.restore();
      }
    },
  };

  /**
   * The field under (px, py): a field whose own frame contains the point wins (topmost first);
   * otherwise the nearest field whose extra touch area (box.hitPad, device px; 18 pt for text
   * fields, none for the chart and the gauge — app 1.7 HUDHitArea) contains it.
   */
  function hitTest(boxes, px, py) {
    let best = null, bestDistance = Infinity;
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      const dx = px - b.cx, dy = py - b.cy;
      const cos = Math.cos(-b.angle), sin = Math.sin(-b.angle);
      const lx = Math.abs(dx * cos - dy * sin), ly = Math.abs(dx * sin + dy * cos);
      const hw = b.halfW * b.k, hh = b.halfH * b.k;
      if (lx <= hw && ly <= hh) return b.id;
      const pad = b.hitPad || 0;
      if (lx <= hw + pad && ly <= hh + pad) {
        const distance = Math.hypot(Math.max(0, lx - hw), Math.max(0, ly - hh));
        if (distance < bestDistance) { bestDistance = distance; best = b.id; }
      }
    }
    return best;
  }


  return {
    clamp, COLORS, CHART, css, withAlpha, toHex, fromHex,
    DEFAULT_STYLE, SHADOW_RANGE, CONTRAST_RANGE, sanitizeStyle, isDefaultStyle, styleText, styleGlow, glowOpacity, accent, adjusted, dropShadow,
    LOOKS, fontSize, font, FAMILIES, unitOf, pointOf, identityMetrics,
    ASPECTS, aspectRatio, ExportSizing, ExportFrameRate, snap, snapFixed, SNAP_POINTS, isCentered, normalizeRotation,
    clock, durationText, progressLabel, ExportNaming, readJSON, writeJSON, removeKey, makeSettingsModel,
    makeCanvas, textWidth, fontMetrics, fillTracked, renderField, renderText, renderLabeledText, renderIdentity, renderGraphic, dropShadowSpec,
    FieldCache, releaseCanvas, placeField, line, dot, label, drawEditorMarks, hitTest, hasLetterSpacing,
    RESIZE_HANDLES, HUDResize, ReelsSafeArea,
  };
});
