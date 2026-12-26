/*
 * Depth Studio Web — screen parts shared by 深度潛水 and 泳池平潛 (app 1.5.1 layout):
 * the preview stage (video + HUD canvas, 版型, 排版, drag with centre snapping), playback controls,
 * 預設1／預設2, 03 HUD 外觀與自由排版 (size, rotation, 字體顏色／陰影／對比, opacity, font size,
 * offset), 04 顯示與隱藏, 05 姓名與國旗 and 06 輸出影片.
 *
 * Desktop layout: the stage stays on the left (sticky, sized to the screen height), so it is
 * always in view while adjusting settings — the web counterpart of the app's floating and docked
 * previews.
 */
(function () {
  'use strict';
  const H = window.DSHud;
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c.nodeType ? c : document.createTextNode(String(c)));
    return node;
  };

  /** Large fields: no extra touch area, drawn below the text fields (app HUDDragTuning). */
  const LARGE_IDS = new Set(['profileBlock', 'depthGauge']);
  /** Extra touch area around text fields, in CSS px (app: 18 pt). */
  const HIT_PADDING = 18;

  /** Child list without null / false entries (replaceChildren would print them as text). */
  const clean = (...nodes) => nodes.flat().filter((n) => n !== null && n !== undefined && n !== false);

  const flagCache = {};
  function flagImage(country, onload) {
    const src = (typeof FLAG_IMAGES !== 'undefined') && FLAG_IMAGES[country];
    if (!src) return null;
    if (!flagCache[country]) {
      const img = new Image();
      img.onload = () => onload && onload();
      img.src = src;
      flagCache[country] = img;
    }
    const img = flagCache[country];
    return img.complete && img.naturalWidth ? img : null;
  }

  /**
   * Draws all visible HUD fields. `render(id, unit, k, style, W, H)` returns {field, live?} or null.
   * Returns hit boxes (device pixels) for the layout editor.
   */
  function composeHud(ctx, W, Hh, settings, model, render) {
    const unit = H.unitOf(W, Hh);
    const boxes = [];
    // 1.7 drawOrder: the large graphics first, text fields on top (also for touches).
    const order = model.items.filter((i) => LARGE_IDS.has(i.id)).concat(model.items.filter((i) => !LARGE_IDS.has(i.id)));
    for (const item of order) {
      const id = item.id;
      if (!(settings.visibility[id] ?? true)) continue;
      const t = settings.transforms[id] || { scale: 1, rotation: 0 };
      const k = t.scale * settings.fontScale;
      const out = render(id, unit, k, model.styleOf(settings, id), W, Hh);
      if (!out || !out.field) continue;
      const p = settings.positions[id] || { x: 50, y: 50 };
      const cx = W * p.x / 100;
      const cy = Hh * H.clamp(p.y + settings.verticalOffset, 0, 100) / 100;
      const box = H.placeField(ctx, out.field, cx, cy, t.rotation, settings.opacity, out.live);
      box.id = id;
      boxes.push(box);
    }
    return boxes;
  }

  class Studio {
    /**
     * opts: { prefix, model, settings, typeKey, typeTitle, typeOptions, identityNote, identityTitle,
     *         identitySubtitle, renderField(id, unit, k, style, ctx), previewReady(), exportJob(),
     *         onStatus(text), onSettings(), emptyTitle, extraPreview,
     *         resizer: { id, apply(handle, transform, point, translation, frame, fontScale) } (1.9: the
     *         item with its own width / height), hidesHud(studio) (1.9: this frame has no HUD) }
     */
    constructor(opts) {
      this.o = opts;
      this.model = opts.model;
      this.settings = opts.settings;
      this.selected = opts.initialSelected;
      this.editing = true;
      this.aspect = 'original';
      this.videoFile = null;
      this.videoURL = null;
      this.videoSize = null;
      this.currentTime = 0;
      this.duration = 0;
      this.active = false;
      this.boxes = [];
      this.drag = null;
      this.drawQueued = false;
      this.fieldCache = new H.FieldCache(60, 4e6);
    }

    /* ---------- building ---------- */
    buildLeft(host) {
      const p = this.o.prefix;
      this.editBtn = el('button', { class: 'pill on', type: 'button', id: `${p}EditLayout`, onclick: () => this.setEditing(!this.editing) }, '排版：開');
      this.presetRow = el('div', { class: 'preset-grid', id: `${p}Presets` });
      this.aspectRow = el('div', { class: 'aspect-row', id: `${p}AspectRow`, hidden: true },
        el('span', { class: 'mini-label', text: '輸出版型' }),
        ...H.ASPECTS.map((a) => el('button', { type: 'button', class: 'aspect', 'data-aspect': a.id, 'aria-label': `輸出版型 ${a.title}`, onclick: () => this.setAspect(a.id) }, a.title)));
      this.video = el('video', { id: `${p}Video`, playsinline: true, preload: 'auto', hidden: true });
      this.canvas = el('canvas', { id: `${p}HudCanvas`, class: 'hud-canvas editing', 'aria-label': 'HUD 預覽' });
      this.empty = el('div', { class: 'stage-empty', id: `${p}Empty` },
        el('div', {}, el('div', { class: 'stage-icon', text: '◉' }), el('b', { text: this.o.emptyTitle }), el('p', { class: 'sub help', text: 'HUD 位置可先在畫面上調整' })));
      // 1.9: the eight handles of the depth chart (editing aid only; above the HUD, own touch areas).
      this.handles = this.o.resizer ? H.RESIZE_HANDLES.map((h) => el('div', { class: `resize-handle${h.dx && h.dy ? ' corner' : ''}`, 'data-handle': h.id,
        hidden: true, role: 'button', 'aria-label': `深度曲線 ${h.title}`, title: h.title }, el('i', {}))) : [];
      this.stage = el('div', { class: 'stage', id: `${p}Stage` }, this.empty, this.video, this.canvas, ...this.handles);
      this.playBtn = el('button', { class: 'secondary', type: 'button', id: `${p}Play`, disabled: true, 'aria-label': '播放／暫停', onclick: () => this.togglePlay() }, '▶');
      this.seek = el('input', { type: 'range', id: `${p}Seek`, min: '0', max: '0.1', step: '0.001', value: '0', disabled: true, 'aria-label': '影片時間',
        oninput: (e) => this.seekTo(Number(e.target.value)) });
      this.readout = el('span', { class: 'readout', id: `${p}Readout`, text: '00:00 / 00:00' });
      this.stepBtns = [-0.5, -0.033, 0.033, 0.5].map((s) => el('button', { type: 'button', class: 'secondary', 'data-step': String(s), disabled: true,
        onclick: () => this.step(s) }, (s > 0 ? '+' : '') + s + 's'));
      host.append(
        el('div', { class: 'panel-head' }, el('div', {}, el('h2', { text: '影像與 HUD 預覽' }),
          el('p', { class: 'sub tight help', text: '排版開啟時可直接拖曳任一 HUD 欄位；點選後可在 03 調整大小與旋轉。' })), this.editBtn),
        this.presetRow, this.aspectRow, this.stage,
        el('div', { class: 'transport' }, this.playBtn, this.seek, this.readout),
        el('div', { class: 'actions steps' }, ...this.stepBtns),
        el('p', { class: 'kbd-help help', html: '鍵盤：<kbd>空白鍵</kbd> 播放／暫停　<kbd>←</kbd><kbd>→</kbd> 約一格（0.033 秒）　<kbd>Shift</kbd>＋<kbd>←</kbd><kbd>→</kbd> 0.5 秒' }));
      this.bindStage();
      this.renderPresets();
    }

    buildAppearance(host) {
      const p = this.o.prefix;
      this.itemSelect = el('select', { id: `${p}ItemSelect`, onchange: (e) => this.select(e.target.value) },
        ...this.model.items.map((i) => el('option', { value: i.id, text: i.title })));
      const slider = (id, label, min, max, step, oninput) => {
        const val = el('b', { id: `${id}Val` });
        const input = el('input', { id, type: 'range', min: String(min), max: String(max), step: String(step), oninput });
        return { row: el('div', { class: 'field' }, el('label', { for: id }, label, ' ', val), input), input, val };
      };
      this.editToggle = el('input', { type: 'checkbox', id: `${p}FreeLayout`, checked: true, onchange: (e) => this.setEditing(e.target.checked) });
      this.sScale = slider(`${p}ItemScale`, '項目大小', 30, 300, 1, (e) => { this.updateTransform({ scale: Number(e.target.value) / 100 }); });
      this.sRot = slider(`${p}ItemRotation`, '旋轉角度', 0, 359, 1, (e) => { this.updateTransform({ rotation: H.normalizeRotation(Number(e.target.value), false) }); });
      this.colorInput = el('input', { type: 'color', id: `${p}StyleColor`, oninput: (e) => this.updateStyle({ color: H.fromHex(e.target.value) }) });
      this.originalColorBtn = el('button', { type: 'button', class: 'secondary mini', id: `${p}StyleOriginal`, onclick: () => this.updateStyle({ color: null }) }, '原色');
      this.sShadow = slider(`${p}StyleShadow`, '陰影', 0, 100, 1, (e) => this.updateStyle({ shadow: Number(e.target.value) / 100 }));
      this.sContrast = slider(`${p}StyleContrast`, '對比', 50, 150, 1, (e) => this.updateStyle({ contrast: Number(e.target.value) / 100 }));
      this.styleTitle = el('div', { class: 'mini-label', id: `${p}StyleTitle` });
      this.styleResetBtn = el('button', { type: 'button', class: 'secondary mini', id: `${p}StyleReset`, onclick: () => this.updateStyle(null) }, '重設此欄位樣式');
      this.sOpacity = slider(`${p}Opacity`, 'HUD 透明度', 20, 100, 1, (e) => this.setSetting('opacity', Number(e.target.value) / 100));
      this.sFont = slider(`${p}Font`, 'HUD 字體大小', 70, 140, 1, (e) => this.setSetting('fontScale', Number(e.target.value) / 100));
      this.sOffset = slider(`${p}Offset`, 'HUD 整體垂直偏移', -15, 25, 1, (e) => this.setSetting('verticalOffset', Number(e.target.value)));
      this.presetNote = el('span', { class: 'mini-label', id: `${p}PresetNote` });
      this.clearPresetBtn = el('button', { type: 'button', class: 'secondary mini', id: `${p}ClearPreset1`, onclick: () => {
        this.model.clearPreset(1); this.renderPresets(); this.status('已清除預設1；「恢復預設位置」會回到原廠排版。');
      } }, '改回原廠預設');
      host.append(
        el('label', { class: 'toggle-row' }, this.editToggle, el('span', { text: '開啟任意排版' })),
        el('p', { class: 'sub tight help', text: '與預覽區的「排版」按鈕同步；開啟後所有 HUD 欄位都可以直接拖曳。' }),
        el('div', { class: 'transform-panel' },
          el('div', { class: 'field' }, el('label', { for: `${p}ItemSelect`, text: '目前編輯項目' }), this.itemSelect),
          this.sScale.row, this.sRot.row,
          el('div', { class: 'actions' }, ...[0, 90, 180, 270].map((a) => el('button', { type: 'button', class: 'secondary', 'data-angle': String(a), onclick: () => this.setRotation(a, true) }, `${a}°`))),
          el('div', { class: 'actions', style: 'margin-top:8px' },
            el('button', { type: 'button', class: 'secondary', id: `${p}RotateLeft`, onclick: () => this.setRotation(this.cur().rotation - 90, true) }, '逆時針 90°'),
            el('button', { type: 'button', class: 'secondary', id: `${p}RotateRight`, onclick: () => this.setRotation(this.cur().rotation + 90, true) }, '順時針 90°'),
            el('button', { type: 'button', class: 'secondary', id: `${p}ResetItem`, onclick: () => { this.settings.transforms[this.selected] = { scale: 1, rotation: 0 }; this.changed(); } }, '重設此項目')),
          el('div', { class: 'divider' }),
          this.styleTitle,
          el('div', { class: 'actions', style: 'align-items:center' }, el('label', { class: 'color-label', for: `${p}StyleColor` }, '字體顏色 ', this.colorInput), this.originalColorBtn),
          this.sShadow.row, this.sContrast.row,
          el('div', { class: 'actions' },
            el('button', { type: 'button', class: 'secondary mini', id: `${p}StyleApplyAll`, onclick: () => this.applyStyleToAll() }, '套用到所有欄位'),
            this.styleResetBtn)),
        this.sOpacity.row, this.sFont.row, this.sOffset.row,
        this.buildSwitches(),
        el('div', { class: 'actions' },
          el('button', { type: 'button', id: `${p}ResetLayout`, onclick: () => { this.settings = this.model.restoreDefaultPositions(this.settings); this.changed(); this.status(this.model.savedSlots().includes(1) ? '已恢復預設1 的位置、大小與角度。' : '所有 HUD 項目已恢復原廠位置、大小與角度。'); } }, '恢復預設位置'),
          el('button', { type: 'button', class: 'secondary', id: `${p}ResetAppearance`, onclick: () => this.resetAppearance() }, '重設外觀')),
        el('div', { class: 'actions', style: 'align-items:center' }, this.presetNote, this.clearPresetBtn),
        el('p', { class: 'snap-note help', text: '排版模式開啟時，直接拖曳預覽中的任一 HUD 欄位；位置會依畫面比例儲存，項目中心會吸附到畫面正中央（依目前版型）及其他可見欄位。' }));
    }

    /** 1.9: the global switches of 03 (the mode's own ones first, then the Reels safe area). */
    buildSwitches() {
      const p = this.o.prefix, R = H.ReelsSafeArea;
      this.reelsToggle = el('input', { type: 'checkbox', id: `${p}ReelsSafeArea`, onchange: (e) => this.setSetting('showsReelsSafeArea', e.target.checked) });
      this.reelsHint = el('p', { class: 'warn-text', id: `${p}ReelsRatioHint`, hidden: true, text: R.otherRatioHint });
      return el('div', { class: 'switches', id: `${p}Switches` }, ...clean(this.o.extraSwitches ? this.o.extraSwitches() : null),
        el('label', { class: 'toggle-row' }, this.reelsToggle, el('span', { text: R.title })),
        el('p', { class: 'sub tight help', text: R.help }), this.reelsHint);
    }
    renderReels() {
      if (!this.reelsToggle) return;
      this.reelsToggle.checked = !!this.settings.showsReelsSafeArea;
      this.reelsHint.hidden = !this.settings.showsReelsSafeArea || H.ReelsSafeArea.applies(this.stageRatio());
    }

    buildVisibility(host) {
      const p = this.o.prefix;
      this.visList = el('div', { class: 'visibility-list', id: `${p}Visibility` });
      host.append(el('div', { class: 'visibility-actions' },
        el('button', { type: 'button', class: 'secondary', id: `${p}ShowAll`, onclick: () => this.setAllVisible(true) }, '全部顯示'),
        el('button', { type: 'button', class: 'secondary', id: `${p}HideAll`, onclick: () => this.setAllVisible(false) }, '全部隱藏')), this.visList);
    }

    buildIdentity(host) {
      const p = this.o.prefix;
      this.nameInput = el('input', { id: `${p}Name`, type: 'text', maxlength: '30', autocomplete: 'off', placeholder: 'name', class: 'text-input',
        oninput: (e) => { this.settings.displayName = Array.from(e.target.value).slice(0, 30).join(''); this.changed(false); } });
      this.countrySelect = el('select', { id: `${p}Country`, onchange: (e) => { this.settings.country = e.target.value; this.changed(false); } },
        ...Object.keys(COUNTRY_NAMES).map((id) => el('option', { value: id, text: COUNTRY_NAMES[id] })));
      this.sIdentity = (() => {
        const val = el('b', { id: `${p}IdentityScaleVal` });
        const input = el('input', { id: `${p}IdentityScale`, type: 'range', min: '60', max: '180', step: '1',
          oninput: (e) => { this.settings.identityScale = Number(e.target.value) / 100; this.changed(false); } });
        return { row: el('div', { class: 'field' }, el('label', { for: `${p}IdentityScale` }, this.o.identityScaleTitle, ' ', val), input), input, val };
      })();
      const nodes = [
        el('div', { class: 'field' }, el('label', { for: `${p}Name`, text: '姓名（最多 30 字）' }), this.nameInput),
        el('div', { class: 'field' }, el('label', { for: `${p}Country`, text: '國家／地區' }), this.countrySelect),
      ];
      if (this.o.typeOptions && this.o.typeInIdentity) {
        this.typeSelect = el('select', { id: `${p}Type`, onchange: (e) => { this.settings[this.o.typeKey] = e.target.value; this.changed(false); } },
          ...this.o.typeOptions.map((t) => el('option', { value: t, text: t })));
        nodes.push(el('div', { class: 'field' }, el('label', { for: `${p}Type`, text: this.o.typeTitle }), this.typeSelect));
      }
      nodes.push(this.sIdentity.row, el('p', { class: 'name-field-note help', text: this.o.identityNote }));
      host.append(...nodes);
    }

    buildExport(host, intro) {
      const p = this.o.prefix;
      this.spec = el('div', { class: 'export-spec', id: `${p}ExportSpec` });
      this.exportBtn = el('button', { type: 'button', id: `${p}ExportBtn`, class: 'export-btn', disabled: true, onclick: () => this.startExport() }, '輸出影片（另存新檔）');
      this.exportCancel = el('button', { type: 'button', id: `${p}ExportCancel`, class: 'secondary danger-outline', hidden: true }, '取消輸出');
      this.exportProgress = el('progress', { id: `${p}ExportProgress`, max: '100', value: '0', hidden: true, class: 'export-progress' });
      this.exportElapsed = el('div', { class: 'export-note', id: `${p}ExportElapsed`, 'aria-live': 'polite' });
      this.exportDownload = el('a', { id: `${p}ExportDownload`, role: 'button', class: 'download-link', style: 'display:none' }, '下載輸出影片');
      this.exportInfo = el('div', { class: 'export-note help', id: `${p}ExportInfo`, text: '依來源影片畫質輸出 MP4（4K 來源輸出 4K、1080P 來源輸出 1080P）；完成後下載為新的檔案，原始影片不變。' });
      this.errorBox = el('div', { class: 'error', id: `${p}Error`, hidden: true });
      this.statusBox = el('div', { class: 'status', id: `${p}Status` });
      host.append(el('p', { class: 'sub help', text: intro }), this.spec, el('div', { class: 'actions' }, this.exportBtn, this.exportCancel),
        el('div', { class: 'keeps-original help', text: '✓ 輸出影片不會覆蓋原始影片。' }),
        this.exportProgress, this.exportElapsed, el('div', { class: 'actions', style: 'margin-top:8px' }, this.exportDownload), this.exportInfo,
        this.errorBox, this.statusBox);
    }

    /* ---------- state sync ---------- */
    refreshControls() {
      const s = this.settings;
      this.itemSelect.value = this.selected;
      const t = this.cur();
      this.sScale.input.value = String(Math.round(t.scale * 100)); this.sScale.val.textContent = `${Math.round(t.scale * 100)}%`;
      this.sRot.input.value = String(Math.round(t.rotation)); this.sRot.val.textContent = `${Math.round(t.rotation)}°`;
      const style = this.model.styleOf(s, this.selected);
      const title = this.model.items.find((i) => i.id === this.selected)?.title || '';
      this.styleTitle.textContent = `「${title}」的字體顏色、陰影與對比`;
      const original = H.COLORS[this.model.originalColor(this.selected)] || H.COLORS.white;
      this.colorInput.value = H.toHex(style.color || original);
      this.originalColorBtn.disabled = !style.color;
      this.sShadow.input.value = String(Math.round(style.shadow * 100)); this.sShadow.val.textContent = `${Math.round(style.shadow * 100)}%`;
      this.sContrast.input.value = String(Math.round(style.contrast * 100)); this.sContrast.val.textContent = `${Math.round(style.contrast * 100)}%`;
      this.styleResetBtn.disabled = H.isDefaultStyle(style);
      this.sOpacity.input.value = String(Math.round(s.opacity * 100)); this.sOpacity.val.textContent = `${Math.round(s.opacity * 100)}%`;
      this.sFont.input.value = String(Math.round(s.fontScale * 100)); this.sFont.val.textContent = `${Math.round(s.fontScale * 100)}%`;
      this.sOffset.input.value = String(Math.round(s.verticalOffset)); this.sOffset.val.textContent = `${Math.round(s.verticalOffset)}%`;
      if (document.activeElement !== this.nameInput) this.nameInput.value = s.displayName;
      this.countrySelect.value = s.country;
      if (this.typeSelect) this.typeSelect.value = s[this.o.typeKey];
      this.sIdentity.input.value = String(Math.round(s.identityScale * 100)); this.sIdentity.val.textContent = `${Math.round(s.identityScale * 100)}%`;
      this.renderVisibility();
      this.renderPresets();
      this.renderSpec();
      this.renderReels();
      if (this.o.onRefresh) this.o.onRefresh();
    }
    renderVisibility() {
      this.visList.replaceChildren(...clean(...this.model.items.map((item) => {
        const input = el('input', { type: 'checkbox', onchange: () => {
          this.settings.visibility[item.id] = input.checked;
          this.changed(false);
          this.status(`${item.title}${input.checked ? '：已顯示' : '：已隱藏'}。`);
        } });
        input.checked = this.settings.visibility[item.id] ?? true;
        return el('label', { class: 'visibility-toggle' }, input, el('span', { text: item.title }));
      })));
    }
    renderPresets() {
      const saved = this.model.savedSlots();
      const p = this.o.prefix;
      this.presetRow.replaceChildren(...clean(
        ...[1, 2].map((slot) => el('button', { type: 'button', class: 'preset-save', id: `${p}SavePreset${slot}`, onclick: () => this.confirmSavePreset(slot) }, `📌 將目前排版設為預設${slot}`)),
        ...[1, 2].map((slot) => el('button', { type: 'button', class: 'preset-apply' + (saved.includes(slot) ? ' saved' : ''), id: `${p}ApplyPreset${slot}`,
          disabled: !saved.includes(slot), onclick: () => this.applyPreset(slot) }, saved.includes(slot) ? `預設${slot}` : `預設${slot}（未設定）`))));
      if (this.presetNote) {
        this.presetNote.textContent = saved.includes(1) ? '目前預設：預設1（你設定的排版）' : '目前預設：原廠排版';
        this.clearPresetBtn.hidden = !saved.includes(1);
      }
    }
    renderSpec() {
      if (!this.spec) return;
      if (!this.videoFile) { this.spec.textContent = '輸出規格：匯入影片後依來源畫質決定（最高 4K）'; return; }
      if (!this.videoSize) { this.spec.textContent = `輸出規格：${this.aspectTitle()}・正在讀取來源畫質…`; return; }
      const size = H.ExportSizing.renderSize(this.stageRatio(), this.videoSize.w, this.videoSize.h);
      this.spec.textContent = `輸出規格：${this.aspectTitle()}・${size.width} × ${size.height}（${H.ExportSizing.qualityLabel(size.width, size.height)}，依來源畫質）`;
    }
    aspectTitle() { return H.ASPECTS.find((a) => a.id === this.aspect)?.title || '原始'; }

    /* ---------- settings changes ---------- */
    cur() { return this.settings.transforms[this.selected] || { scale: 1, rotation: 0 }; }
    changed(refresh = true) {
      this.settings = this.model.merge(this.settings);
      if (!this.model.save(this.settings)) this.status('瀏覽器未允許儲存 HUD 設定；本次操作仍可使用。');
      if (refresh) this.refreshControls(); else this.renderSpec();
      if (this.o.onSettings) this.o.onSettings();
      this.requestDraw();
    }
    select(id) {
      if (!this.model.items.some((i) => i.id === id)) return;
      this.selected = id;
      this.refreshControls();
      this.requestDraw();
    }
    updateTransform(patch) { this.settings.transforms[this.selected] = { ...this.cur(), ...patch }; this.changed(); }
    setRotation(value, snapRight) { this.updateTransform({ rotation: H.normalizeRotation(value, snapRight) }); }
    setSetting(key, value) { this.settings[key] = value; this.changed(); }
    updateStyle(patch) {
      const style = patch === null ? { ...H.DEFAULT_STYLE } : { ...this.model.styleOf(this.settings, this.selected), ...patch };
      this.model.setStyle(this.settings, this.selected, style);
      this.changed();
    }
    applyStyleToAll() {
      const style = this.model.styleOf(this.settings, this.selected);
      for (const item of this.model.items) this.model.setStyle(this.settings, item.id, style);
      this.changed();
      this.status(`已將「${this.model.items.find((i) => i.id === this.selected)?.title || ''}」的字體顏色、陰影與對比套用到所有欄位。`);
    }
    setAllVisible(visible) {
      for (const item of this.model.items) this.settings.visibility[item.id] = visible;
      this.changed();
      this.status(visible ? '所有 HUD 資訊已顯示。' : '所有 HUD 資訊已隱藏。');
    }
    resetAppearance() {
      const keep = this.o.keepOnReset ? this.o.keepOnReset(this.settings) : {};
      this.settings = this.model.restoreDefaultPositions({ ...this.model.builtIn(), ...keep });
      this.changed();
    }
    confirmSavePreset(slot) {
      const message = slot === 1
        ? '儲存目前的位置、大小、旋轉、顯示欄位與字體顏色／陰影／對比。之後按「預設1」或「恢復預設位置」就會回到這個排版，重新開啟網頁也一樣。'
        : '儲存目前的位置、大小、旋轉、顯示欄位與字體顏色／陰影／對比。之後按「預設2」就會套用這個排版，重新開啟網頁也一樣。';
      if (!window.confirm(`將目前排版設為預設${slot}？\n\n${message}`)) return;
      if (!this.model.savePreset(this.settings, slot)) { this.status('瀏覽器未允許儲存預設排版。'); return; }
      this.renderPresets();
      this.status(slot === 1
        ? '已將目前排版設為預設1；之後按「預設1」或「恢復預設位置」會回到這個排版，重新開啟網頁也一樣。'
        : '已將目前排版設為預設2；之後按「預設2」會套用這個排版，重新開啟網頁也一樣。');
    }
    applyPreset(slot) {
      const next = this.model.applyPreset(this.settings, slot);
      if (!next) { this.status(`預設${slot} 尚未設定；請先按「將目前排版設為預設${slot}」。`); return; }
      this.settings = next;
      this.changed();
      this.status(`已套用預設${slot}。`);
    }
    setEditing(on) {
      this.editing = on;
      this.editBtn.textContent = on ? '排版：開' : '排版：關';
      this.editBtn.classList.toggle('on', on);
      if (this.editToggle) this.editToggle.checked = on;
      this.canvas.classList.toggle('editing', on);
      this.requestDraw();
    }
    setAspect(id) {
      this.aspect = id;
      this.aspectRow.querySelectorAll('.aspect').forEach((b) => b.classList.toggle('on', b.dataset.aspect === id));
      this.fieldCache.clear();
      this.layoutStage();
      this.renderSpec();
      this.renderReels();
    }
    status(text) { if (this.o.onStatus) this.o.onStatus(text); }

    /* ---------- stage ---------- */
    stageRatio() {
      const src = this.videoSize ? this.videoSize.w / this.videoSize.h : null;
      return this.videoFile ? H.aspectRatio(this.aspect, src) : 9 / 16;
    }
    layoutStage() {
      if (!this.active) return;
      const ratio = this.stageRatio();
      const left = this.stage.parentElement;
      const desktop = document.body.classList.contains('layout-desktop') && window.matchMedia('(min-width: 1100px)').matches;
      let w, h;
      if (desktop) {
        const top = this.stage.getBoundingClientRect().top - left.getBoundingClientRect().top;
        const reserve = 150; // playback controls under the stage
        const availH = Math.max(360, window.innerHeight - 40 - top - reserve);
        const maxW = Math.min(window.innerWidth * 0.5, 980);
        h = Math.min(availH, maxW / ratio);
        w = h * ratio;
      } else {
        w = left.clientWidth - 2;
        h = Math.min(w / ratio, window.innerHeight * 0.75);
        w = h * ratio;
      }
      this.stage.style.width = `${Math.round(w)}px`;
      this.stage.style.height = `${Math.round(h)}px`;
      this.requestDraw();
    }
    requestDraw() {
      if (this.drawQueued) return;
      this.drawQueued = true;
      requestAnimationFrame(() => this.drawPreview());
    }
    drawPreview() {
      this.drawQueued = false;
      if (!this.active) return;
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      // At most 2× pixels: on a 3× iPhone this halves the drawing work with no visible loss.
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const W = Math.round(rect.width * dpr), Hh = Math.round(rect.height * dpr);
      if (this.canvas.width !== W || this.canvas.height !== Hh) { this.canvas.width = W; this.canvas.height = Hh; }
      const ctx = this.canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, Hh);
      const render = this.o.previewRenderer(this);
      // 1.9: the Reels safe area is drawn on this stage only (never in the floating preview or the export).
      const reels = !!this.settings.showsReelsSafeArea && H.ReelsSafeArea.applies(this.stageRatio());
      if (reels) H.ReelsSafeArea.drawGuide(ctx, W, Hh, dpr);
      // 1.9: at or after the surfacing no field is drawn (their switches are kept).
      this.hudHidden = this.hidesHud();
      this.boxes = this.hudHidden ? [] : composeHud(ctx, W, Hh, this.settings, this.model, render);
      for (const b of this.boxes) b.hitPad = LARGE_IDS.has(b.id) ? 0 : HIT_PADDING * dpr;
      this.dpr = dpr;
      this.reelsOutside = reels ? H.ReelsSafeArea.outside(this.boxes, W, Hh, 0.5 * dpr) : [];
      if (this.reelsOutside.length) H.ReelsSafeArea.drawWarnings(ctx, this.reelsOutside, dpr);
      this.describeCanvas(reels);
      if (this.editing) {
        ctx.save(); ctx.scale(1, 1);
        H.drawEditorMarks(ctx, W, Hh, this.boxes, this.settings, this.selected, !!this.o.resizer && this.o.resizer.id === this.selected);
        ctx.restore();
      }
      this.placeHandles(dpr);
    }
    hidesHud() { return !!(this.o.hidesHud && this.o.hidesHud(this)); }
    /** What the canvas shows, for screen readers (1.9). */
    describeCanvas(reels) {
      const title = (id) => this.model.items.find((i) => i.id === id)?.title || id;
      const text = 'HUD 預覽' + (this.hudHidden ? '｜出水後已隱藏所有數據' : '') + (reels ? '｜Reels 安全區' : '')
        + (this.reelsOutside.length ? `｜超出 Reels 安全區：${this.reelsOutside.map((b) => title(b.id)).join('、')}` : '');
      if (this.canvasText !== text) { this.canvasText = text; this.canvas.setAttribute('aria-label', text); }
    }
    /** 1.9: the handles around the selected depth chart while editing, on its (rotated) frame. */
    placeHandles(dpr) {
      if (!this.handles.length) return;
      const id = this.o.resizer.id;
      const box = this.editing && this.selected === id ? this.boxes.find((b) => b.id === id) : null;
      const key = box ? [box.cx, box.cy, box.halfW * box.k, box.halfH * box.k, box.angle, dpr].join('|') : '';
      if (key === this.handleKey) return;
      this.handleKey = key;
      if (!box) { this.handles.forEach((n) => { n.hidden = true; }); return; }
      const degrees = box.angle * 180 / Math.PI;
      const center = { x: box.cx / dpr, y: box.cy / dpr }, size = { w: box.halfW * 2 * box.k / dpr, h: box.halfH * 2 * box.k / dpr };
      H.RESIZE_HANDLES.forEach((h, i) => {
        const p = H.HUDResize.point(h, center, size, degrees), node = this.handles[i];
        node.style.transform = `translate(${p.x - 15}px, ${p.y - 15}px) rotate(${degrees}deg)`;
        // The arrow follows the rotated direction.
        const turn = ((Math.atan2(h.dy, h.dx) * 180 / Math.PI + degrees) % 180 + 180) % 180;
        node.style.cursor = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round(turn / 45) % 4];
        node.hidden = false;
      });
    }
    bindHandles() {
      const resizer = this.o.resizer;
      this.handles.forEach((node, i) => {
        const handle = H.RESIZE_HANDLES[i];
        node.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
        node.addEventListener('pointerdown', (e) => {
          if (!this.editing || this.resizing || this.drag || this.pinch || (e.pointerType === 'mouse' && e.button !== 0)) return;
          e.preventDefault();
          const r = this.canvas.getBoundingClientRect();
          this.resizing = { pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, frame: { w: r.width, h: r.height }, moved: false,
            transform: { ...this.settings.transforms[resizer.id] }, point: { ...this.settings.positions[resizer.id] } };
          node.setPointerCapture(e.pointerId);
        });
        node.addEventListener('pointermove', (e) => {
          const s = this.resizing;
          if (!s || s.pointerId !== e.pointerId) return;
          const t = { x: e.clientX - s.sx, y: e.clientY - s.sy };
          if (!s.moved && Math.abs(t.x) < 0.5 && Math.abs(t.y) < 0.5) return;
          s.moved = true;
          const next = resizer.apply(handle, s.transform, s.point, t, s.frame, this.settings.fontScale);
          this.settings.transforms[resizer.id] = next.transform;
          this.settings.positions[resizer.id] = next.point;
          this.requestDraw();
        });
        const end = (e) => {
          const s = this.resizing;
          if (!s || s.pointerId !== e.pointerId) return;
          this.resizing = null;
          try { node.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
          if (s.moved) this.changed();
        };
        node.addEventListener('pointerup', end);
        node.addEventListener('pointercancel', end);
      });
    }
    /**
     * 1.9: two fingers on the selected depth chart scale it with its ratio (the same 大小 as the
     * slider and the corner handles). The first finger starts on the chart; the drag it began stops.
     */
    startPinch(e) {
      const resizer = this.o.resizer, d = this.drag;
      if (!resizer || !d || d.id !== resizer.id || d.pointerId === e.pointerId || e.pointerType !== 'touch' || this.pinch) return false;
      this.pinch = { a: { id: d.pointerId, x: d.x, y: d.y }, b: { id: e.pointerId, x: e.clientX, y: e.clientY }, scale: this.settings.transforms[resizer.id].scale };
      this.pinch.distance = Math.max(1, Math.hypot(this.pinch.a.x - this.pinch.b.x, this.pinch.a.y - this.pinch.b.y));
      this.drag = null;
      this.canvas.classList.remove('dragging');
      this.canvas.setPointerCapture(e.pointerId);
      return true;
    }
    movePinch(e) {
      const p = this.pinch, f = p.a.id === e.pointerId ? p.a : p.b.id === e.pointerId ? p.b : null;
      if (!f) return;
      f.x = e.clientX; f.y = e.clientY;
      const id = this.o.resizer.id;
      const scale = H.clamp(p.scale * Math.hypot(p.a.x - p.b.x, p.a.y - p.b.y) / p.distance, 0.3, 3);
      this.settings.transforms[id] = { ...this.settings.transforms[id], scale };
      this.requestDraw();
    }
    bindStage() {
      const c = this.canvas;
      const local = (e) => { const r = c.getBoundingClientRect(); const dpr = this.dpr || 1; return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr, r }; };
      // Touch: block page scrolling only when the finger lands on a HUD field while editing,
      // so the page still scrolls over the rest of the stage.
      c.addEventListener('touchstart', (e) => {
        if (this.drag || this.pinch) { e.preventDefault(); return; } // 1.9: a second finger (pinch)
        if (!this.editing || e.touches.length !== 1) return;
        const t = e.touches[0];
        const pt = local(t);
        if (H.hitTest(this.boxes, pt.x, pt.y)) e.preventDefault();
      }, { passive: false });
      c.addEventListener('touchmove', (e) => { if (this.drag || this.pinch) e.preventDefault(); }, { passive: false });
      c.addEventListener('pointerdown', (e) => {
        if (!this.editing) { if (this.videoFile) this.togglePlay(); return; }
        if (this.pinch || this.resizing) return;
        if (this.startPinch(e)) { e.preventDefault(); return; }
        const pt = local(e);
        const id = H.hitTest(this.boxes, pt.x, pt.y);
        if (!id) return;
        e.preventDefault();
        this.select(id);
        this.drag = { id, pointerId: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, origin: { ...this.settings.positions[id] }, moved: false };
        c.setPointerCapture(e.pointerId);
        c.classList.add('dragging');
      });
      c.addEventListener('pointermove', (e) => {
        if (this.pinch) { this.movePinch(e); return; }
        if (!this.drag) {
          if (this.editing) { const pt = local(e); c.style.cursor = H.hitTest(this.boxes, pt.x, pt.y) ? 'grab' : 'default'; }
          return;
        }
        if (e.pointerId === this.drag.pointerId) { this.drag.x = e.clientX; this.drag.y = e.clientY; }
        const r = c.getBoundingClientRect();
        const dx = e.clientX - this.drag.sx, dy = e.clientY - this.drag.sy;
        if (!this.drag.moved && Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        this.drag.moved = true;
        const others = this.model.items.filter((i) => i.id !== this.drag.id && (this.settings.visibility[i.id] ?? true)).map((i) => this.settings.positions[i.id]);
        this.settings.positions[this.drag.id] = H.snapFixed(this.drag.origin.x + dx / r.width * 100, this.drag.origin.y + dy / r.height * 100,
          this.settings.verticalOffset, others, r.width, r.height);
        this.requestDraw();
      });
      const end = (e) => {
        if (this.pinch) {
          if (e.pointerId !== this.pinch.a.id && e.pointerId !== this.pinch.b.id) return;
          this.pinch = null;
          this.changed();
          return;
        }
        if (!this.drag) return;
        const moved = this.drag.moved;
        this.drag = null;
        c.classList.remove('dragging');
        try { c.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        if (moved) this.changed(false);
      };
      c.addEventListener('pointerup', end);
      c.addEventListener('pointercancel', end);
      this.bindHandles();
      const v = this.video;
      // Playback loop (V11.0 fix for iPhone Safari): one HUD redraw per shown video frame
      // (requestVideoFrameCallback, else animation frames). A frame that fails to draw is skipped
      // instead of stopping the loop, and the time bar also follows the video's own timeupdate
      // events, so it keeps moving even when drawing is slow.
      let loopId = 0;
      const frame = (mediaTime) => {
        this.currentTime = Number.isFinite(mediaTime) ? mediaTime : (v.currentTime || 0);
        try { this.updateTime(); } catch (e) { console.warn('Depth Studio: time display skipped', e); }
        try { this.drawPreview(); } catch (e) { console.warn('Depth Studio: HUD preview frame skipped', e); }
      };
      const startLoop = () => {
        const id = ++loopId;
        const running = () => id === loopId && !v.paused && !v.ended;
        if (typeof v.requestVideoFrameCallback === 'function') {
          const onFrame = (_now, meta) => { if (id !== loopId) return; frame(meta && meta.mediaTime); if (running()) v.requestVideoFrameCallback(onFrame); };
          v.requestVideoFrameCallback(onFrame);
        } else {
          const onTick = () => { if (id !== loopId) return; frame(); if (running()) requestAnimationFrame(onTick); };
          requestAnimationFrame(onTick);
        }
      };
      const sync = () => { this.currentTime = v.currentTime || 0; this.updateTime(); this.requestDraw(); };
      v.addEventListener('play', () => { startLoop(); this.updateTime(); });
      v.addEventListener('pause', () => { loopId++; sync(); });
      v.addEventListener('ended', () => { loopId++; sync(); });
      v.addEventListener('seeked', sync);
      v.addEventListener('timeupdate', () => {
        if (v.paused) { sync(); return; }
        // While playing: only the time bar and readout (cheap); the HUD follows the frame loop.
        const t = v.currentTime || 0;
        if (Math.abs(t - this.currentTime) > 0.3) { this.currentTime = t; try { this.updateTime(); } catch (_) { /* ignore */ } }
      });
      v.addEventListener('loadedmetadata', () => {
        this.duration = Number.isFinite(v.duration) ? v.duration : 0;
        this.videoSize = v.videoWidth && v.videoHeight ? { w: v.videoWidth, h: v.videoHeight } : null;
        this.layoutStage();
        this.renderSpec();
        sync();
        if (this.o.onVideoReady) this.o.onVideoReady();
      });
      v.addEventListener('error', () => { if (this.videoFile && this.o.onVideoError) this.o.onVideoError(); });
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.requestDraw()).observe(this.canvas);
      window.addEventListener('resize', () => this.layoutStage());
      document.addEventListener('keydown', (e) => {
        if (!this.active || !this.videoFile || e.defaultPrevented) return;
        const tag = (e.target && e.target.tagName) || '';
        if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(tag) || document.querySelector('dialog[open]')) return;
        if (e.code === 'Space') { e.preventDefault(); this.togglePlay(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); this.step(e.shiftKey ? -0.5 : -0.033); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); this.step(e.shiftKey ? 0.5 : 0.033); }
      });
    }
    loadVideo(file) {
      this.video.pause();
      if (this.videoURL) URL.revokeObjectURL(this.videoURL);
      this.videoFile = file;
      this.videoURL = URL.createObjectURL(file);
      this.videoSize = null;
      this.duration = 0;
      this.currentTime = 0;
      this.video.src = this.videoURL;
      this.video.hidden = false;
      this.empty.hidden = true;
      this.aspectRow.hidden = false;
      this.setAspect(this.aspect);
      [this.playBtn, this.seek, ...this.stepBtns].forEach((b) => { b.disabled = false; });
      this.exportDownload.style.display = 'none';
      this.exportDownload.removeAttribute('href');
      this.updateTime();
    }
    updateTime() {
      this.readout.textContent = `${H.clock(this.currentTime)} / ${H.clock(this.duration)}`;
      this.seek.max = String(Math.max(this.duration, 0.1));
      if (document.activeElement !== this.seek) this.seek.value = String(this.currentTime);
      this.playBtn.textContent = this.video.paused ? '▶' : '❚❚';
      if (this.o.onTime) this.o.onTime(this.currentTime);
    }
    togglePlay() {
      if (!this.videoFile) return;
      if (this.video.paused) {
        if (this.duration > 0 && this.currentTime >= this.duration - 0.05) this.seekTo(0);
        this.video.play().catch(() => {});
      } else this.video.pause();
    }
    pause() { if (!this.video.paused) this.video.pause(); }
    seekTo(t) {
      if (!this.videoFile) return;
      const upper = this.duration > 0 ? this.duration : Math.max(0, t);
      const safe = H.clamp(t, 0, upper);
      this.video.currentTime = safe;
      this.currentTime = safe;
      this.updateTime();
      this.requestDraw();
    }
    step(delta) { if (!this.videoFile) return; this.pause(); this.seekTo(this.currentTime + delta); }
    /** The exact current video time (for 擷取時間 / 標記). */
    preciseTime() { return this.videoFile ? (this.video.currentTime || this.currentTime) : 0; }
    /** Video frame (cover fit, like the export) + HUD at W×H, for the floating preview. */
    paintInto(ctx, W, Hh) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#04131c'; ctx.fillRect(0, 0, W, Hh);
      const v = this.video;
      if (this.videoFile && v.videoWidth) {
        const fill = Math.max(W / v.videoWidth, Hh / v.videoHeight);
        try { ctx.drawImage(v, (W - v.videoWidth * fill) / 2, (Hh - v.videoHeight * fill) / 2, v.videoWidth * fill, v.videoHeight * fill); } catch (_) { /* ignore */ }
      }
      if (this.hidesHud()) return; // 1.9: 出水後隱藏所有數據
      composeHud(ctx, W, Hh, this.settings, this.model, this.o.previewRenderer(this));
    }
    /** 「預覽影像」 button for a section header (shown in the 手機版 layout). */
    floatingButton() {
      const b = el('button', { type: 'button', class: 'float-btn', 'data-float': '1', onclick: () => DSFloating.toggle(this) }, '👁 預覽影像');
      return b;
    }
    setActive(on) {
      if (!on && DSFloating.studio === this) DSFloating.close();
      this.active = on;
      if (!on) this.pause();
      else requestAnimationFrame(() => { this.layoutStage(); this.requestDraw(); });
    }

    /* ---------- export ---------- */
    async startExport() {
      if (!this.videoFile || window.DSExport.isBusy()) return;
      const job = this.o.exportJob();
      if (!job) return;
      this.pause();
      this.exportBtn.textContent = '正在輸出影片…';
      await window.DSExport.exportVideo({
        ...job,
        sourceFile: this.videoFile,
        originalName: this.videoFile.name,
        aspect: this.aspect,
        aspectTitle: this.aspectTitle(),
        ui: { btn: this.exportBtn, cancel: this.exportCancel, progress: this.exportProgress, elapsed: this.exportElapsed, download: this.exportDownload, info: this.exportInfo, status: this.statusBox },
      });
      this.exportBtn.textContent = '輸出影片（另存新檔）';
      if (this.o.afterExport) this.o.afterExport();
    }
  }

  /** 輸入時間 dialog shared by both modes. Resolves with the typed text, or null when cancelled. */
  const DSDialog = {
    askTime(title, hint, initial, placeholder) {
      const dialog = document.getElementById('timeDialog');
      const input = document.getElementById('timeDialogInput');
      document.getElementById('timeDialogTitle').textContent = title;
      document.getElementById('timeDialogHint').textContent = hint;
      input.value = initial || '';
      input.placeholder = placeholder || '例如 00:42.3';
      return new Promise((resolve) => {
        const form = dialog.querySelector('form');
        // 取消 is a plain button, so pressing Enter in the field submits with 確定 (the only submit button).
        const cancelBtn = document.getElementById('timeDialogCancel');
        const finish = (value) => { form.removeEventListener('submit', onSubmit); dialog.removeEventListener('cancel', onCancel); if (cancelBtn) cancelBtn.removeEventListener('click', onCancel); if (dialog.open) dialog.close(); resolve(value); };
        const onSubmit = (e) => { e.preventDefault(); finish(e.submitter && e.submitter.value === 'cancel' ? null : input.value); };
        const onCancel = (e) => { e.preventDefault(); finish(null); };
        form.addEventListener('submit', onSubmit);
        dialog.addEventListener('cancel', onCancel);
        if (cancelBtn) cancelBtn.addEventListener('click', onCancel);
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else { finish(window.prompt(title + '\n' + hint, input.value)); return; }
        setTimeout(() => input.select(), 0);
      });
    },
  };
  window.DSDialog = DSDialog;

  /**
   * 浮動「預覽影像」(app FloatingPreviewPanel, 1.8) for the 手機版 layout: the live video with the HUD
   * at the same proportions as the stage and the export. Three sizes (小／中／大); dragging the video or
   * the top bar moves the window, which stays inside the screen; its own play button and timeline
   * drive the same video as the main preview. The HUD in it is locked.
   */
  const FP_FACTORS = [1, 1.35, 1.70];
  const FP = { margin: 8, bar: 30, controls: 36 };
  /** The video's size for a size index in a screen of cw × ch (iOS videoSize). */
  function floatingVideoSize(ratio, size, cw, ch) {
    const baseW = ratio >= 1 ? 250 : Math.min(170, 300 * ratio), baseH = baseW / ratio;
    const availableW = Math.max(80, cw - 2 * FP.margin), availableH = Math.max(80, ch * 0.75 - FP.bar - FP.controls);
    const room = Math.min(availableW / baseW, availableH / baseH), largest = FP_FACTORS[2];
    let factor;
    if (room >= largest) factor = FP_FACTORS[size];
    else if (room >= 1.2) factor = [1, 1 + (room - 1) / 2, room][size];
    else factor = FP_FACTORS[size] * room / largest;
    return { w: Math.round(baseW * factor), h: Math.round(baseH * factor) };
  }
  const DSFloating = {
    studio: null, raf: null, size: 0, origin: null,
    toggle(studio) { if (this.studio === studio) this.close(); else this.open(studio); },
    open(studio) {
      this.studio = studio;
      document.getElementById('floatingPreview').hidden = false;
      document.querySelectorAll('[data-float]').forEach((b) => { b.classList.add('on'); b.textContent = '👁 關閉預覽'; });
      const loop = () => {
        if (!this.studio) return;
        this.layout();
        const c = document.getElementById('floatingCanvas');
        this.studio.paintInto(c.getContext('2d'), c.width, c.height);
        this.syncControls();
        this.raf = requestAnimationFrame(loop);
      };
      cancelAnimationFrame(this.raf);
      loop();
    },
    /** Size and place (kept inside the screen, also after a size change or a rotation). */
    layout() {
      const panel = document.getElementById('floatingPreview');
      const c = document.getElementById('floatingCanvas');
      const cw = window.innerWidth, ch = window.innerHeight;
      const v = floatingVideoSize(this.studio.stageRatio(), this.size, cw, ch);
      const pw = Math.max(v.w, 176), ph = FP.bar + v.h + FP.controls;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.style.width = `${v.w}px`; c.style.height = `${v.h}px`;
      if (c.width !== Math.round(v.w * dpr) || c.height !== Math.round(v.h * dpr)) { c.width = Math.round(v.w * dpr); c.height = Math.round(v.h * dpr); }
      panel.style.width = `${pw}px`; panel.style.height = `${ph}px`;
      const o = this.clamp(this.origin || { x: cw - pw - 12, y: 72 }, pw, ph);
      panel.style.transform = `translate(${o.x}px, ${o.y}px)`;
      this.panelSize = { pw, ph };
      document.querySelectorAll('#floatingSize button').forEach((b) => b.classList.toggle('on', Number(b.dataset.size) === this.size));
    },
    clamp(p, pw, ph) {
      const m = FP.margin;
      return { x: Math.min(Math.max(m, window.innerWidth - pw - m), Math.max(m, p.x)), y: Math.min(Math.max(m, window.innerHeight - ph - m), Math.max(m, p.y)) };
    },
    syncControls() {
      const st = this.studio;
      const seek = document.getElementById('floatingSeek'), play = document.getElementById('floatingPlay');
      seek.max = String(Math.max(st.duration || 0, 0.1));
      seek.disabled = play.disabled = !st.videoFile;
      if (document.activeElement !== seek) seek.value = String(st.currentTime || 0);
      const playing = st.videoFile && !st.video.paused;
      play.textContent = playing ? '❚❚' : '▶';
      play.setAttribute('aria-label', playing ? '暫停' : '播放');
      document.getElementById('floatingTime').textContent = H.clock ? H.clock(st.currentTime || 0) : String(Math.floor(st.currentTime || 0));
    },
    close() {
      this.studio = null;
      cancelAnimationFrame(this.raf);
      const panel = document.getElementById('floatingPreview');
      if (panel) panel.hidden = true;
      document.querySelectorAll('[data-float]').forEach((b) => { b.classList.remove('on'); b.textContent = '👁 預覽影像'; });
    },
    bind() {
      const close = document.getElementById('floatingClose');
      if (!close) return;
      close.addEventListener('click', () => this.close());
      document.querySelectorAll('#floatingSize button').forEach((b) => b.addEventListener('click', () => { this.size = Number(b.dataset.size); if (this.studio) this.layout(); }));
      document.getElementById('floatingPlay').addEventListener('click', () => { if (this.studio) this.studio.togglePlay(); });
      document.getElementById('floatingSeek').addEventListener('input', (e) => { if (this.studio) { this.studio.pause(); this.studio.seekTo(Number(e.target.value)); } });
      // Dragging the video or the empty part of the bar moves the window; it stays where it is let go.
      for (const handle of [document.getElementById('floatingDrag'), document.getElementById('floatingCanvas')]) {
        handle.addEventListener('pointerdown', (e) => {
          if (!this.studio) return;
          e.preventDefault();
          const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(document.getElementById('floatingPreview').style.transform) || [0, 0, 0];
          const start = { x: Number(m[1]), y: Number(m[2]) }, from = { x: e.clientX, y: e.clientY };
          handle.setPointerCapture(e.pointerId);
          const move = (ev) => {
            const { pw, ph } = this.panelSize || { pw: 176, ph: 200 };
            this.origin = this.clamp({ x: start.x + ev.clientX - from.x, y: start.y + ev.clientY - from.y }, pw, ph);
            if (this.studio) this.layout();
          };
          const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); };
          handle.addEventListener('pointermove', move);
          handle.addEventListener('pointerup', up);
          handle.addEventListener('pointercancel', up);
        });
      }
    },
  };
  window.DSFloating = DSFloating;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => DSFloating.bind());
  else DSFloating.bind();
  window.DSStudio = { Studio, composeHud, flagImage, el, clean };
})();
