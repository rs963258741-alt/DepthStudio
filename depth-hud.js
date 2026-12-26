/*
 * Depth Studio Web — 深度潛水 HUD drawing (preview and export share it).
 * Port of DiveHUDOverlay.swift / DiveVideoExporter.makeHUDLayer / DepthGauge.swift (app 1.5.1).
 */
(function () {
  'use strict';
  const H = window.DSHud;
  const D = window.DepthCore;
  const C = H.COLORS;
  const styleKey = (s) => JSON.stringify(s);

  /** Static part of the depth profile chart (grid, labels, curve) with its glow and 陰影. */
  function depthChartField(samples, maximumDepth, w, h, unit, k, style, reference, maxPixels) {
    const g = new D.DepthProfileGeometry(samples, maximumDepth, w, h, unit, reference);
    const pt = g.point;
    const curveColor = H.css(H.accent(style, C.chartCyan));
    const gridColor = H.css(H.accent(style, C.gridLine));
    const glow = { color: H.css(H.withAlpha(H.accent(style, C.cyan), H.glowOpacity(style, H.CHART.glow))), blur: H.CHART.glowRadius * pt };
    const field = H.renderGraphic(w, h, k, unit, style, glow, (ctx) => {
      const plot = g.plot;
      const dash = [2 * pt, 3 * pt];
      for (const depth of g.depthGrid) {
        const y = g.y(depth);
        H.line(ctx, [{ x: plot.minX, y }, { x: plot.maxX, y }], gridColor, 0.7 * pt, dash, 'butt');
        H.label(ctx, `${Math.round(depth)}m`, g.depthLabelX, y, H.font(600, g.depthLabelFont, 'standard'), H.css(H.styleText(style, H.CHART.depthLabel)));
      }
      for (let part = 1; part <= 3; part++) {
        const x = plot.minX + part / 3 * plot.width;
        H.line(ctx, [{ x, y: plot.minY }, { x, y: plot.maxY }], gridColor, 0.7 * pt, dash, 'butt');
        H.label(ctx, g.timeLabel(part), x, g.timeLabelY, H.font(600, g.timeLabelFont, 'monospaced'), H.css(H.styleText(style, H.CHART.timeLabel)));
      }
      H.line(ctx, g.curve, curveColor, 2 * pt);
    }, maxPixels);
    return { field, g, curveColor, glow };
  }

  /**
   * Static part of the 垂直深度指示計 (everything but the moving current-depth badge). 1.8: mirrored;
   * 1.8.1: 「宣告 X m」 and the yellow Early Turn mark (passed only while it shows).
   */
  function gaugeField(maximumDepth, unit, k, style, options) {
    const g = new D.DepthGaugeGeometry(unit, maximumDepth, options);
    const GC = D.GAUGE_COLORS;
    const acc = (c) => H.css(H.accent(style, c));
    const align = g.mirrored ? 'right' : 'left';
    const field = H.renderGraphic(g.size.width, g.size.height, k, unit, style, null, (ctx) => {
      roundRect(ctx, g.panel.x, g.panel.y, g.panel.w, g.panel.h, g.panelCorner);
      ctx.fillStyle = acc(GC.panelFill); ctx.fill();
      ctx.lineWidth = g.panelBorderWidth; ctx.strokeStyle = acc(GC.panelBorder); ctx.stroke();
      ctx.font = H.font(800, g.titleFontSize, 'standard'); ctx.fillStyle = H.css(H.styleText(style, GC.title));
      ctx.textBaseline = 'middle';
      if (g.mirrored) {
        // Right-aligned: start where the tracked text ends at titleX.
        const width = H.textWidth('METERS', ctx.font, g.titleTracking) - g.titleTracking;
        H.fillTracked(ctx, 'METERS', g.titleX - width, g.titleCenterY, g.titleTracking);
      } else {
        H.fillTracked(ctx, 'METERS', g.titleX, g.titleCenterY, g.titleTracking);
      }
      const grad = ctx.createLinearGradient(0, g.bar.y, 0, g.bar.y + g.bar.h);
      for (const [at, c] of GC.barStops) grad.addColorStop(at, acc(c));
      roundRect(ctx, g.bar.x, g.bar.y, g.bar.w, g.bar.h, g.barCorner);
      ctx.fillStyle = grad; ctx.fill();
      ctx.lineWidth = g.barBorderWidth; ctx.strokeStyle = acc(GC.barBorder); ctx.stroke();
      ctx.strokeStyle = acc(GC.tick); ctx.lineCap = 'butt';
      ctx.lineWidth = g.majorTickWidth; ctx.beginPath();
      for (const d of g.majorDepths) { const y = g.y(d); ctx.moveTo(g.tickStart, y); ctx.lineTo(g.majorTickEnd, y); }
      ctx.stroke();
      ctx.lineWidth = g.minorTickWidth; ctx.beginPath();
      for (const d of g.minorDepths) { const y = g.y(d); ctx.moveTo(g.tickStart, y); ctx.lineTo(g.minorTickEnd, y); }
      ctx.stroke();
      const lf = H.font(700, g.labelFontSize, 'condensed');
      const shift = capShift(lf);
      ctx.font = lf; ctx.fillStyle = H.css(H.styleText(style, GC.label)); ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
      const hidden = g.hiddenLabelDepth;
      for (const d of g.majorDepths) {
        if (hidden !== null && Math.abs(d - hidden) < 1e-9) continue;
        ctx.fillText(String(Math.round(d)), g.labelX, g.y(d) + shift);
      }
      const segment = (pts, color, width) => {
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'butt';
        ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.stroke();
      };
      // 「宣告 X m」 (1.8.1): a teal line across the bar and the text in the label column.
      if (g.declared !== null) {
        const teal = acc(GC.declared);
        segment(g.declaredLine(g.declared), teal, g.d(2.4));
        const leader = g.declaredLeader(g.declared);
        if (leader) segment(leader, teal, g.d(2.4));
        const box = g.declaredTextBox(g.declaredTextCenterY(g.declared));
        const text = '宣告 ' + D.depthText(g.declared);
        let size = g.d(13);
        ctx.font = H.font(800, size, 'standard');
        const room = box.right - box.left - g.d(1), measured = ctx.measureText(text).width;
        if (measured > room && measured > 0) { size = Math.max(g.d(8), size * room / measured); ctx.font = H.font(800, size, 'standard'); }
        ctx.fillStyle = teal; ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
        ctx.fillText(text, g.mirrored ? box.right : box.left, (box.top + box.bottom) / 2 + capShift(ctx.font));
      }
      // Early Turn (under the badges): a yellow line and a tag pointing at it.
      if (g.earlyTurn !== null) {
        const yellow = acc(GC.earlyTurnFill);
        segment(g.earlyTurnLine(g.earlyTurn), yellow, g.d(2));
        const leader = g.earlyTurnLeader(g.earlyTurn);
        if (leader) segment(leader, yellow, g.d(2));
        const tagY = g.earlyTurnTagCenterY(g.earlyTurn);
        badgePath(ctx, g, tagY);
        ctx.fillStyle = yellow; ctx.fill();
        ctx.lineWidth = g.badgeStrokeWidth; ctx.strokeStyle = acc(GC.earlyTurnStroke); ctx.stroke();
        ctx.fillStyle = acc(GC.earlyTurnText); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
        ctx.font = H.font(700, g.d(11), 'condensed');
        ctx.fillText('Early Turn', g.badgeTextX, tagY - g.d(6.5) + capShift(ctx.font));
        ctx.font = H.font(700, g.d(16), 'condensed');
        ctx.fillText(D.depthText(g.earlyTurn), g.badgeTextX, tagY + g.d(6.5) + capShift(ctx.font));
      }
      badge(ctx, g, g.maximumText, g.y(g.maximumDepth), GC.maximumFill, GC.maximumStroke, style);
    });
    return { field, g };
  }
  function capShift(fnt) { const m = H.fontMetrics(fnt); return m.cap / 2; }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else { ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  }
  /** The badge outline, its point towards the bar (right; mirrored, left), centred on `centerY`. */
  function badgePath(ctx, g, centerY) {
    const h = g.badgeHeight, body = g.badgeBodyWidth, r = Math.min(g.badgeCorner, h / 2), top = centerY - h / 2;
    const x = (v) => g.badgeX(v);
    ctx.beginPath();
    ctx.moveTo(x(r), top); ctx.lineTo(x(body), top); ctx.lineTo(x(body + g.badgeTipLength), top + h / 2); ctx.lineTo(x(body), top + h); ctx.lineTo(x(r), top + h);
    ctx.quadraticCurveTo(x(0), top + h, x(0), top + h - r); ctx.lineTo(x(0), top + r); ctx.quadraticCurveTo(x(0), top, x(r), top); ctx.closePath();
  }
  function badge(ctx, g, text, centerY, fill, stroke, style) {
    ctx.save();
    badgePath(ctx, g, centerY);
    ctx.fillStyle = H.css(H.accent(style, fill)); ctx.fill();
    ctx.lineWidth = g.badgeStrokeWidth; ctx.strokeStyle = H.css(H.accent(style, stroke)); ctx.stroke();
    const f = H.font(700, g.badgeFontSize, 'condensed');
    ctx.font = f; ctx.fillStyle = H.css(H.accent(style, D.GAUGE_COLORS.badgeText)); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, g.badgeTextX, centerY + capShift(f));
    ctx.restore();
  }

  /**
   * Field renderer for one frame. `data`: { samples (sorted), maximumDepth, deviceName,
   * reading (or null), cache, flag, plan (1.8.1 宣告深度／Early Turn), hiddenIds (1.8: fields
   * without a source, e.g. water temperature of the manual nodes), maxChartPixels (1.9: the
   * largest chart canvas) }.
   */
  function makeRenderer(settings, data) {
    const cache = data.cache;
    const gaugeMax = Math.max(data.maximumDepth, ...data.samples.map((s) => s.d), 0);
    return (id, unit, k, style, W, Hh) => {
      const sk = styleKey(style);
      const reading = data.reading;
      if (data.hiddenIds && data.hiddenIds.has(id)) return null;
      if (D.LIVE_IDS.has(id) && !reading) return null;
      if (id === 'identityGroup') {
        const field = cache.get(`id|${settings.displayName}|${settings.divingType}|${settings.country}|${settings.identityScale}|${unit}|${k}|${sk}|${!!data.flag}`,
          () => H.renderIdentity(settings.displayName, settings.divingType, data.flag, settings.identityScale, style, unit, k));
        return { field };
      }
      if (id === 'profileBlock') {
        if (data.samples.length < 2) return null;
        // 1.9: the chart's own width and height (default 0.91 × 0.18 of the frame).
        const { w, h } = D.DepthProfileBox.size(settings.transforms.profileBlock, W, Hh);
        const chart = cache.get(`chart|${data.samplesKey}|${data.maximumDepth}|${W}|${Hh}|${w}|${h}|${unit}|${k}|${sk}`,
          () => depthChartField(data.samples, data.maximumDepth, w, h, unit, k, style, D.DepthProfileBox.reference(W, Hh), data.maxChartPixels || 16e6));
        const g = chart.g;
        const at = reading ? (reading.markerSeconds ?? reading.elapsedSeconds) : null;
        const live = reading && at >= g.first && at <= g.last ? (ctx) => {
          const pt = g.point;
          const x = g.x(at), y = g.y(reading.markerDepth ?? reading.depthMeters);
          ctx.save();
          ctx.shadowColor = chart.glow.color; ctx.shadowBlur = chart.glow.blur * 2 * k;
          const curve = H.accent(style, C.chartCyan);
          H.line(ctx, [{ x, y: g.plot.minY }, { x, y: g.plot.maxY }], H.css(H.withAlpha(curve, 0.75)), 1 * pt, [3 * pt, 3 * pt], 'butt');
          H.dot(ctx, x, y, 4 * pt, '#ffffff', chart.curveColor, 1.5 * pt);
          ctx.restore();
        } : null;
        return { field: chart.field, live };
      }
      if (id === 'depthGauge') {
        const plan = data.plan || D.NO_PLAN;
        const options = {
          mirrored: !!settings.gaugeMirrored, declaredDepth: plan.declaredDepth,
          earlyTurnDepth: D.showsTurn(plan, reading) ? plan.turnDepth : null,
        };
        const gauge = cache.get(`gauge|${gaugeMax}|${unit}|${k}|${sk}|${options.mirrored}|${options.declaredDepth}|${options.earlyTurnDepth}`,
          () => gaugeField(gaugeMax, unit, k, style, options));
        const live = reading ? (ctx) => {
          const ds = H.dropShadowSpec(style, H.pointOf(unit));
          ctx.save();
          if (ds) { ctx.shadowColor = ds.color; ctx.shadowBlur = ds.blur * 2 * k; ctx.shadowOffsetY = ds.offsetY * k; }
          badge(ctx, gauge.g, gauge.g.badgeText(reading.depthMeters), gauge.g.y(reading.markerDepth ?? reading.depthMeters), D.GAUGE_COLORS.currentFill, D.GAUGE_COLORS.currentStroke, style);
          ctx.restore();
        } : null;
        return { field: gauge.field, live };
      }
      const spec = D.textSpec(id);
      if (!spec) return null;
      const text = spec.live && reading ? spec.live(reading) : spec.text;
      const field = cache.get(`t|${id}|${text}|${unit}|${k}|${sk}`, () => (spec.label
        ? H.renderLabeledText(text, H.LOOKS[spec.look], spec.label, spec.labelFirst !== false, style, unit, k, spec.unit)
        : H.renderText(text, H.LOOKS[spec.look], style, unit, k, spec.unit)));
      return { field };
    };
  }

  window.DepthHud = { makeRenderer };
})();
