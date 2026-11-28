/*
 * Depth Studio Web — 泳池平潛 HUD drawing (preview and export share it).
 * Port of PoolHUDOverlay.swift / PoolVideoHUDLayer.swift (app 1.5.1).
 */
(function () {
  'use strict';
  const H = window.DSHud;
  const P = window.DepthStudioPool;
  const C = H.COLORS;
  const styleKey = (s) => JSON.stringify(s);
  const DISTANCE_LABEL = H.withAlpha(C.chartCyan, 0.9);
  const SPEED_LABEL = H.withAlpha(C.yellow, 0.9);

  /** Text of each field: static text, look, live text from a reading, unit. */
  function textSpec(id, timeline) {
    switch (id) {
      case 'hudBrand': return { text: '● FREEDIVE / POOL DYNAMIC', look: 'brand' };
      case 'hudClock': return timeline ? { text: '00:00', look: 'clock', live: (r) => P.PoolFormat.clock(r.videoTime) } : null;
      case 'distanceValue': return { text: '0.0', look: 'distanceValue', live: (r) => P.PoolFormat.distance(r.distance), unit: 'M', placeholder: '--.-' };
      case 'elapsedValue': return timeline ? { text: '00:00', look: 'value', live: (r) => P.PoolFormat.clock(r.elapsedSeconds), placeholder: '--:--' } : null;
      case 'elapsedLabel': return { text: 'DIVE TIME', look: 'label' };
      case 'lapValue': return timeline ? { text: '01 / 01', look: 'value', live: (r) => P.PoolFormat.lap(r), placeholder: '-- / --' } : null;
      case 'lapLabel': return { text: 'LAP', look: 'label' };
      case 'speedValue': return timeline ? { text: '0.00 m/s', look: 'speed', live: (r) => `${P.PoolFormat.speed(r.speed)} m/s` } : null;
      case 'speedLabel': return { text: 'SPEED', look: 'label' };
      case 'profileTitle': return { text: 'DISTANCE  /  SPEED PROFILE', look: 'title' };
      case 'footerBrand': return { text: P.FOOTER_TEXT, look: 'small' };
      case 'totalDistance': return { text: `TOTAL ${P.PoolFormat.distance(timeline ? timeline.finalDistance : 0)} M`, look: 'small' };
      case 'averageSpeed': return { text: `AVG ${P.PoolFormat.speed(timeline ? timeline.averageSpeed : 0)} M/S`, look: 'small' };
      default: return null;
    }
  }

  /** Static chart (grid, labels, both curves) with the chart glow and 陰影. */
  function chartField(timeline, w, h, unit, k, style) {
    const g = new P.PoolProfileGeometry(timeline, w, h);
    const pt = H.pointOf(unit);
    const labelFont = Math.max(6 * pt, unit * 0.020);
    const cyan = H.css(H.accent(style, C.chartCyan));
    const yellow = H.css(H.accent(style, C.yellow));
    const grid = H.css(H.accent(style, C.gridLine));
    const glow = { color: H.css(H.withAlpha(H.accent(style, C.cyan), H.glowOpacity(style, H.CHART.glow))), blur: H.CHART.glowRadius * pt };
    const field = H.renderGraphic(w, h, k, unit, style, glow, (ctx) => {
      const plot = g.plot;
      const dash = [2 * pt, 3 * pt];
      for (const fraction of P.PoolProfileGeometry.gridFractions) {
        const y = plot.maxY - fraction * plot.height;
        H.line(ctx, [{ x: plot.minX, y }, { x: plot.maxX, y }], grid, 0.7 * pt, dash, 'butt');
        H.label(ctx, `${Math.round(g.distanceLimit * fraction)}m`, plot.minX * 0.5, y, H.font(600, labelFont, 'standard'), H.css(H.styleText(style, DISTANCE_LABEL)));
        H.label(ctx, P.formatFixed(g.speedLimit * fraction, 1), plot.maxX + (w - plot.maxX) * 0.5, y, H.font(600, labelFont, 'standard'), H.css(H.styleText(style, SPEED_LABEL)));
      }
      for (let part = 1; part <= 3; part++) {
        const x = plot.minX + part / 3 * plot.width;
        H.line(ctx, [{ x, y: plot.minY }, { x, y: plot.maxY }], grid, 0.7 * pt, dash, 'butt');
        H.label(ctx, P.PoolFormat.clock(timeline.totalTime * part / 3), x, h * 0.88, H.font(600, labelFont, 'monospaced'), H.css(H.styleText(style, H.CHART.timeLabel)));
      }
      H.line(ctx, g.speedPoints, yellow, 1.6 * pt);
      H.line(ctx, g.distancePoints, cyan, 2 * pt);
    });
    return { field, g, cyan, yellow, glow, pt };
  }

  /** `data`: { timeline (or null), reading (or null), cache, flag }. */
  function makeRenderer(settings, data) {
    const cache = data.cache;
    const timeline = data.timeline;
    return (id, unit, k, style, W, Hh) => {
      const sk = styleKey(style);
      const reading = data.reading;
      if (P.LIVE_IDS.has(id) && !reading) return null;
      if (id === 'identityGroup') {
        const field = cache.get(`id|${settings.displayName}|${settings.discipline}|${settings.country}|${settings.identityScale}|${unit}|${k}|${sk}|${!!data.flag}`,
          () => H.renderIdentity(settings.displayName, settings.discipline, data.flag, settings.identityScale, style, unit, k));
        return { field };
      }
      if (id === 'profileBlock') {
        const w = W * 0.91, h = Hh * 0.18;
        if (!timeline) {
          // No marks yet: an empty chart box keeps the field selectable and movable.
          const field = cache.get(`chart-empty|${w}|${h}|${k}`, () => H.renderField(w, h, k, 0, () => {}));
          return { field };
        }
        const chart = cache.get(`chart|${data.timelineKey}|${w}|${h}|${unit}|${k}|${sk}`, () => chartField(timeline, w, h, unit, k, style));
        const live = reading ? (ctx) => {
          const { g, pt } = chart;
          const t = reading.markerTime ?? reading.videoTime;
          const x = g.xForTime(t);
          ctx.save();
          ctx.shadowColor = chart.glow.color; ctx.shadowBlur = chart.glow.blur * 2 * k;
          H.line(ctx, [{ x, y: g.plot.minY }, { x, y: g.plot.maxY }], H.css(H.withAlpha(H.accent(style, C.white), 0.55)), 1 * pt, [3 * pt, 3 * pt], 'butt');
          H.dot(ctx, x, g.yForDistance(reading.markerDistance ?? reading.distance), 4 * pt, chart.cyan, '#ffffff', 1.2 * pt);
          H.dot(ctx, x, g.yForSpeed(reading.markerSpeed ?? reading.speed), 4 * pt, chart.yellow, '#ffffff', 1.2 * pt);
          ctx.restore();
        } : null;
        return { field: chart.field, live };
      }
      const spec = textSpec(id, timeline);
      if (!spec) return null;
      const text = reading && spec.live ? spec.live(reading) : (spec.placeholder || spec.text);
      const field = cache.get(`t|${id}|${text}|${unit}|${k}|${sk}`, () => H.renderText(text, H.LOOKS[spec.look], style, unit, k, spec.unit));
      return { field };
    };
  }

  window.PoolHud = { makeRenderer, textSpec };
})();
