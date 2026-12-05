/* Aurora 内核 · M4 原生绘制：把 Canvas2D 调用录制为 aurora.dl.v1 包，交给 macOS CoreGraphics/Metal 渲染器 */
(function (global) {
  'use strict';

  const handler = global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.auroraPaint;
  const enabled = global.__auroraNativePaint === true && !!handler && typeof global.Path2D === 'function';
  const OP = {
    save: 1, restore: 2, setTransform: 3, alpha: 5, fillColor: 6, strokeColor: 7, fillGradient: 8, strokeGradient: 9,
    lineWidth: 10, shadow: 11, font: 12, beginPath: 13, moveTo: 14, lineTo: 15, arcTo: 16, arc: 17, rect: 18,
    closePath: 19, ellipse: 20, bezierCurveTo: 21, quadraticCurveTo: 22, fill: 23, stroke: 24, clip: 25,
    fillPath: 26, strokePath: 27, fillRect: 28, strokeRect: 29, clearRect: 30, fillText: 31, drawImage: 32,
    drawImageSub: 33, textAlign: 34, textBaseline: 35, lineCap: 36, lineJoin: 37, roundRect: 40
  };
  const ALIGN = { start: 0, left: 1, center: 2, right: 3, end: 4 };
  const BASELINE = { alphabetic: 0, top: 1, hanging: 2, middle: 3, ideographic: 4, bottom: 5 };
  const CAP = { butt: 0, round: 1, square: 2 };
  const JOIN = { miter: 0, round: 1, bevel: 2 };
  const LIMIT = 1e7;

  function finite() {
    for (let i = 0; i < arguments.length; i++) if (!Number.isFinite(arguments[i])) return false;
    return true;
  }
  function clampN(v) { return v > LIMIT ? LIMIT : v < -LIMIT ? -LIMIT : v; }

  /* ---------------- 颜色与字体归一化（借助真实 2D 上下文的解析结果） ---------------- */

  let probeCtx = null;
  const colorCache = new Map();
  function parseColor(value) {
    if (typeof value !== 'string') return null;
    if (colorCache.has(value)) return colorCache.get(value);
    if (!probeCtx) probeCtx = document.createElement('canvas').getContext('2d');
    probeCtx.fillStyle = '#000000'; probeCtx.fillStyle = value; const a = probeCtx.fillStyle;
    probeCtx.fillStyle = '#ffffff'; probeCtx.fillStyle = value; const b = probeCtx.fillStyle;
    let rgba = null;
    if (a === b) {
      let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(a);
      if (m) rgba = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16), 1];
      else if ((m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(a))) {
        rgba = [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]];
      }
    }
    if (colorCache.size > 4096) colorCache.clear();
    colorCache.set(value, rgba);
    return rgba;
  }

  const fontCache = new Map();
  function parseFont(value) {
    if (fontCache.has(value)) return fontCache.get(value);
    const m = /^\s*((?:[a-z-]+|\d+)\s+)*?([\d.]+)(px|pt)(?:\s*\/\s*\S+)?\s+(.+)$/i.exec(String(value));
    let spec = null;
    if (m) {
      const prefix = String(value).slice(0, String(value).indexOf(m[2] + m[3])).trim().toLowerCase().split(/\s+/).filter(Boolean);
      let italic = 0, weight = 400;
      prefix.forEach(function (token) {
        if (token === 'italic' || token === 'oblique') italic = 1;
        else if (token === 'bold') weight = 700;
        else if (token === 'bolder') weight = 700;
        else if (token === 'lighter') weight = 300;
        else if (/^\d{1,4}$/.test(token)) weight = Math.max(1, Math.min(1000, +token));
      });
      const size = +m[2] * (m[3].toLowerCase() === 'pt' ? 4 / 3 : 1);
      const families = [];
      let current = '', quote = '';
      for (const ch of m[4]) {
        if (quote) { if (ch === quote) quote = ''; else current += ch; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === ',') { if (current.trim()) families.push(current.trim()); current = ''; }
        else current += ch;
      }
      if (current.trim()) families.push(current.trim());
      if (size > 0 && size <= 2048 && families.length) spec = [italic, weight, Math.round(size * 1000) / 1000].concat(families.slice(0, 20));
    }
    if (fontCache.size > 2048) fontCache.clear();
    fontCache.set(value, spec);
    return spec;
  }

  /* ---------------- Path2D 录制（继承原生 Path2D，Canvas 路径仍然可用） ---------------- */

  const NativePath2D = global.Path2D;
  class RecordingPath2D extends NativePath2D {
    constructor(arg) {
      super(arg);
      const source = arg && arg.__aurora;
      this.__aurora = {
        d: typeof arg === 'string' ? arg : source ? source.d : null,
        ops: source ? source.ops.slice() : [],
        unsupported: !!(source && source.unsupported) || (arg != null && typeof arg !== 'string' && !source)
      };
    }
    __push(code, args) {
      if (!finite.apply(null, args)) return;
      this.__aurora.ops.push(code);
      for (let i = 0; i < args.length; i++) this.__aurora.ops.push(clampN(args[i]));
    }
    moveTo(x, y) { super.moveTo(x, y); this.__push(OP.moveTo, [x, y]); }
    lineTo(x, y) { super.lineTo(x, y); this.__push(OP.lineTo, [x, y]); }
    arcTo(a, b, c, d, r) { super.arcTo(a, b, c, d, r); this.__push(OP.arcTo, [a, b, c, d, r]); }
    arc(x, y, r, s, e, ccw) { super.arc(x, y, r, s, e, ccw); this.__push(OP.arc, [x, y, r, s, e, ccw ? 1 : 0]); }
    rect(x, y, w, h) { super.rect(x, y, w, h); this.__push(OP.rect, [x, y, w, h]); }
    closePath() { super.closePath(); this.__aurora.ops.push(OP.closePath); }
    ellipse(x, y, rx, ry, rot, s, e, ccw) {
      super.ellipse(x, y, rx, ry, rot, s, e, ccw);
      this.__push(OP.ellipse, [x, y, rx, ry, rot, s, e, ccw ? 1 : 0]);
    }
    bezierCurveTo(a, b, c, d, x, y) { super.bezierCurveTo(a, b, c, d, x, y); this.__push(OP.bezierCurveTo, [a, b, c, d, x, y]); }
    quadraticCurveTo(a, b, x, y) { super.quadraticCurveTo(a, b, x, y); this.__push(OP.quadraticCurveTo, [a, b, x, y]); }
    roundRect(x, y, w, h, r) {
      super.roundRect(x, y, w, h, r);
      const radius = Array.isArray(r) ? (typeof r[0] === 'number' ? r[0] : (r[0] && r[0].x) || 0) : (typeof r === 'number' ? r : (r && r.x) || 0);
      this.__push(OP.roundRect, [x, y, w, h, Math.max(0, radius)]);
    }
    addPath(path) { super.addPath(path); this.__aurora.unsupported = true; }
  }

  /* ---------------- 录制上下文 ---------------- */

  class RecGradient {
    constructor(kind, coords) { this.kind = kind; this.coords = coords; this.stops = []; }
    addColorStop(offset, color) {
      const c = parseColor(color);
      if (!Number.isFinite(offset) || offset < 0 || offset > 1 || !c) throw new DOMException('invalid color stop', 'SyntaxError');
      this.stops.push(offset, c[0], c[1], c[2], c[3]);
    }
  }

  function defaultState() {
    return {
      m: [1, 0, 0, 1, 0, 0], fill: '#000000', fillRGBA: [0, 0, 0, 1], stroke: '#000000', strokeRGBA: [0, 0, 0, 1],
      lineWidth: 1, alpha: 1, font: '10px sans-serif', fontSpec: [0, 400, 10, 'sans-serif'],
      shadowColor: 'rgba(0, 0, 0, 0)', shadowRGBA: [0, 0, 0, 0], shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
      textAlign: 'start', textBaseline: 'alphabetic', lineCap: 'butt', lineJoin: 'miter'
    };
  }
  function copyState(s) { const c = Object.assign({}, s); c.m = s.m.slice(); return c; }

  class Recorder {
    constructor(engine) {
      this.engine = engine;
      this.canvas = engine.canvas;
      this.state = defaultState();
      this.stack = [];
      this.seq = 0;
      this.skipped = 0;
      this.unsupported = 0;
      this.textWidths = new Map();
      this.reset();
    }

    reset() {
      this.ops = [];
      this.emitted = {};
      this.emittedStack = [];
      this.fonts = new Map(); this.fontDefs = {};
      this.gradients = new Map(); this.gradientDefs = {};
      this.images = new Map(); this.imageDefs = {};
      this.paths = new Map(); this.pathDefs = {};
    }

    /* ---- 状态属性 ---- */
    get fillStyle() { return this.state.fill; }
    set fillStyle(v) {
      if (v instanceof RecGradient) { this.state.fill = v; return; }
      const c = parseColor(v); if (c) { this.state.fill = String(v); this.state.fillRGBA = c; }
    }
    get strokeStyle() { return this.state.stroke; }
    set strokeStyle(v) {
      if (v instanceof RecGradient) { this.state.stroke = v; return; }
      const c = parseColor(v); if (c) { this.state.stroke = String(v); this.state.strokeRGBA = c; }
    }
    get lineWidth() { return this.state.lineWidth; }
    set lineWidth(v) { if (Number.isFinite(v) && v > 0) this.state.lineWidth = v; }
    get globalAlpha() { return this.state.alpha; }
    set globalAlpha(v) { if (Number.isFinite(v) && v >= 0 && v <= 1) this.state.alpha = v; }
    get font() { return this.state.font; }
    set font(v) { const f = parseFont(v); if (f) { this.state.font = String(v); this.state.fontSpec = f; } }
    get textAlign() { return this.state.textAlign; }
    set textAlign(v) { if (v in ALIGN) this.state.textAlign = v; }
    get textBaseline() { return this.state.textBaseline; }
    set textBaseline(v) { if (v in BASELINE) this.state.textBaseline = v; }
    get lineCap() { return this.state.lineCap; }
    set lineCap(v) { if (v in CAP) this.state.lineCap = v; }
    get lineJoin() { return this.state.lineJoin; }
    set lineJoin(v) { if (v in JOIN) this.state.lineJoin = v; }
    get shadowColor() { return this.state.shadowColor; }
    set shadowColor(v) { const c = parseColor(v); if (c) { this.state.shadowColor = String(v); this.state.shadowRGBA = c; } }
    get shadowBlur() { return this.state.shadowBlur; }
    set shadowBlur(v) { if (Number.isFinite(v) && v >= 0) this.state.shadowBlur = v; }
    get shadowOffsetX() { return this.state.shadowOffsetX; }
    set shadowOffsetX(v) { if (Number.isFinite(v)) this.state.shadowOffsetX = v; }
    get shadowOffsetY() { return this.state.shadowOffsetY; }
    set shadowOffsetY(v) { if (Number.isFinite(v)) this.state.shadowOffsetY = v; }
    get globalCompositeOperation() { return 'source-over'; }
    set globalCompositeOperation(v) { if (v !== 'source-over') this.unsupported++; }
    get imageSmoothingEnabled() { return true; }
    set imageSmoothingEnabled(v) { /* 原生端固定高质量插值 */ }

    /* ---- 状态栈与变换 ---- */
    save() {
      this.stack.push(copyState(this.state));
      this.emittedStack.push(Object.assign({}, this.emitted));
      this.ops.push(OP.save);
    }
    restore() {
      if (!this.stack.length) return;
      this.state = this.stack.pop();
      if (this.emittedStack.length) { this.emitted = this.emittedStack.pop(); this.ops.push(OP.restore); }
      else this.emitted = {};   // 原生侧在包开头已无对应 save：之后全部重新下发
    }
    setTransform(a, b, c, d, e, f) {
      if (typeof a === 'object' && a) { b = a.b; c = a.c; d = a.d; e = a.e; f = a.f; a = a.a; }
      if (finite(a, b, c, d, e, f)) this.state.m = [a, b, c, d, e, f];
    }
    resetTransform() { this.state.m = [1, 0, 0, 1, 0, 0]; }
    transform(a, b, c, d, e, f) {
      if (!finite(a, b, c, d, e, f)) return;
      const m = this.state.m;
      this.state.m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d,
        m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
    }
    translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
    scale(x, y) { this.transform(x, 0, 0, y, 0, 0); }
    rotate(a) { if (Number.isFinite(a)) this.transform(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0); }
    getTransform() { const m = this.state.m; return new DOMMatrix(m); }

    /* ---- 按需下发状态 ---- */
    emit(code, args) {
      this.ops.push(code);
      for (let i = 0; i < args.length; i++) this.ops.push(typeof args[i] === 'number' ? clampN(args[i]) : args[i]);
    }
    syncMatrix() {
      const key = this.state.m.join(',');
      if (this.emitted.m === key) return;
      this.emitted.m = key;
      this.emit(OP.setTransform, this.state.m);
    }
    syncCommon() {
      const s = this.state;
      if (this.emitted.alpha !== s.alpha) { this.emitted.alpha = s.alpha; this.emit(OP.alpha, [s.alpha]); }
      const shadow = s.shadowRGBA.join(',') + '|' + s.shadowBlur + '|' + s.shadowOffsetX + '|' + s.shadowOffsetY;
      if (this.emitted.shadow !== shadow) {
        this.emitted.shadow = shadow;
        this.emit(OP.shadow, s.shadowRGBA.concat([s.shadowBlur, s.shadowOffsetX, s.shadowOffsetY]));
      }
    }
    paintKey(kind, value) {
      if (value instanceof RecGradient) {
        let id = this.gradients.get(value);
        if (id == null) {
          id = this.gradients.size + 1;
          this.gradients.set(value, id);
          const c = value.coords;
          this.gradientDefs[id] = [value.kind === 'radial' ? 1 : 0].concat(c.map(clampN), [value.stops.slice()]);
        }
        return { key: 'g' + id + ':' + value.stops.length, op: kind === 'fill' ? OP.fillGradient : OP.strokeGradient, args: [id] };
      }
      const rgba = kind === 'fill' ? this.state.fillRGBA : this.state.strokeRGBA;
      return { key: rgba.join(','), op: kind === 'fill' ? OP.fillColor : OP.strokeColor, args: rgba };
    }
    syncPaint(kind) {
      const paint = this.paintKey(kind, kind === 'fill' ? this.state.fill : this.state.stroke);
      if (this.emitted[kind] === paint.key) return;
      this.emitted[kind] = paint.key;
      this.emit(paint.op, paint.args);
    }
    syncStroke() {
      const s = this.state;
      this.syncPaint('stroke');
      if (this.emitted.lineWidth !== s.lineWidth) { this.emitted.lineWidth = s.lineWidth; this.emit(OP.lineWidth, [s.lineWidth]); }
      if (this.emitted.cap !== s.lineCap) { this.emitted.cap = s.lineCap; this.emit(OP.lineCap, [CAP[s.lineCap]]); }
      if (this.emitted.join !== s.lineJoin) { this.emitted.join = s.lineJoin; this.emit(OP.lineJoin, [JOIN[s.lineJoin]]); }
    }
    syncText() {
      const s = this.state;
      const key = s.fontSpec.join('|');
      let id = this.fonts.get(key);
      if (id == null) { id = this.fonts.size + 1; this.fonts.set(key, id); this.fontDefs[id] = s.fontSpec; }
      if (this.emitted.font !== id) { this.emitted.font = id; this.emit(OP.font, [id]); }
      if (this.emitted.align !== s.textAlign) { this.emitted.align = s.textAlign; this.emit(OP.textAlign, [ALIGN[s.textAlign]]); }
      if (this.emitted.baseline !== s.textBaseline) { this.emitted.baseline = s.textBaseline; this.emit(OP.textBaseline, [BASELINE[s.textBaseline]]); }
    }

    /* ---- 当前路径（构造时即应用当前矩阵，与 Canvas 一致） ---- */
    pathOp(code, args) {
      if (!finite.apply(null, args)) { this.skipped++; return; }
      this.syncMatrix();
      this.emit(code, args);
    }
    beginPath() { this.ops.push(OP.beginPath); }
    moveTo(x, y) { this.pathOp(OP.moveTo, [x, y]); }
    lineTo(x, y) { this.pathOp(OP.lineTo, [x, y]); }
    arcTo(a, b, c, d, r) { if (r >= 0) this.pathOp(OP.arcTo, [a, b, c, d, r]); }
    arc(x, y, r, s, e, ccw) { if (r >= 0) this.pathOp(OP.arc, [x, y, r, s, e, ccw ? 1 : 0]); }
    rect(x, y, w, h) { this.pathOp(OP.rect, [x, y, w, h]); }
    roundRect(x, y, w, h, r) { this.pathOp(OP.roundRect, [x, y, w, h, Math.max(0, Array.isArray(r) ? +r[0] || 0 : +r || 0)]); }
    closePath() { this.ops.push(OP.closePath); }
    ellipse(x, y, rx, ry, rot, s, e, ccw) { if (rx >= 0 && ry >= 0) this.pathOp(OP.ellipse, [x, y, rx, ry, rot, s, e, ccw ? 1 : 0]); }
    bezierCurveTo(a, b, c, d, x, y) { this.pathOp(OP.bezierCurveTo, [a, b, c, d, x, y]); }
    quadraticCurveTo(a, b, x, y) { this.pathOp(OP.quadraticCurveTo, [a, b, x, y]); }

    pathId(path) {
      const rec = path && path.__aurora;
      if (!rec || rec.unsupported) { this.unsupported++; return null; }
      let id = this.paths.get(path);
      if (id == null) {
        id = this.paths.size + 1;
        this.paths.set(path, id);
        const def = { ops: rec.ops.slice() };
        if (rec.d != null) def.d = String(rec.d);
        this.pathDefs[id] = def;
      }
      return id;
    }
    fill(a, b) {
      const path = a && typeof a === 'object' ? a : null;
      const rule = (path ? b : a) === 'evenodd' ? 1 : 0;
      this.syncCommon(); this.syncPaint('fill');
      if (path) {
        const id = this.pathId(path); if (id == null) return;
        this.syncMatrix(); this.emit(OP.fillPath, [id, rule]);
      } else { this.syncMatrix(); this.emit(OP.fill, [rule]); }
    }
    stroke(path) {
      this.syncCommon(); this.syncStroke(); this.syncMatrix();
      if (path) { const id = this.pathId(path); if (id != null) this.emit(OP.strokePath, [id]); }
      else this.ops.push(OP.stroke);
    }
    clip(a, b) {
      if (a && typeof a === 'object') { this.unsupported++; return; }
      this.emit(OP.clip, [a === 'evenodd' ? 1 : 0]);
    }

    /* ---- 矩形 / 文字 / 图片 ---- */
    rectOp(code, x, y, w, h) {
      if (!finite(x, y, w, h)) { this.skipped++; return; }
      this.syncMatrix();
      this.emit(code, [x, y, w, h]);
    }
    fillRect(x, y, w, h) { this.syncCommon(); this.syncPaint('fill'); this.rectOp(OP.fillRect, x, y, w, h); }
    strokeRect(x, y, w, h) { this.syncCommon(); this.syncStroke(); this.rectOp(OP.strokeRect, x, y, w, h); }
    clearRect(x, y, w, h) { this.rectOp(OP.clearRect, x, y, w, h); }

    measureText(text) {
      const ctx = this.engine.measureCtx;
      ctx.font = this.state.font;
      return ctx.measureText(String(text));
    }
    expectedWidth(text) {
      const key = (this.engine.fontVersion || 0) + '\u0000' + this.state.font + '\u0000' + text;
      let w = this.textWidths.get(key);
      if (w === undefined) {
        w = this.measureText(text).width;
        if (this.textWidths.size > 8192) this.textWidths.clear();
        this.textWidths.set(key, w);
      }
      return w;
    }
    fillText(text, x, y) {
      text = String(text);
      if (!text || !finite(x, y)) { if (text) this.skipped++; return; }
      this.syncCommon(); this.syncPaint('fill'); this.syncText(); this.syncMatrix();
      this.ops.push(OP.fillText, text, clampN(x), clampN(y), this.expectedWidth(text));
    }
    strokeText(text, x, y) { this.unsupported++; }

    imageId(img) {
      const url = img && (img._auroraURL || img.currentSrc || img.src);
      if (!url || !img.naturalWidth || /^blob:/i.test(url)) return null;
      let id = this.images.get(url);
      if (id == null) {
        id = this.images.size + 1;
        this.images.set(url, id);
        this.imageDefs[id] = [url, img.naturalWidth, img.naturalHeight];
      }
      return id;
    }
    drawImage(img) {
      const id = typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement ? this.imageId(img) : null;
      if (id == null) { this.unsupported++; return; }
      const a = Array.prototype.slice.call(arguments, 1);
      if (!finite.apply(null, a)) { this.skipped++; return; }
      this.syncCommon(); this.syncMatrix();
      if (a.length === 2) this.emit(OP.drawImage, [id, a[0], a[1], img.naturalWidth, img.naturalHeight]);
      else if (a.length === 4) this.emit(OP.drawImage, [id, a[0], a[1], a[2], a[3]]);
      else if (a.length === 8) this.emit(OP.drawImageSub, [id].concat(a));
    }

    createLinearGradient(x0, y0, x1, y1) { return new RecGradient('linear', [x0, y0, 0, x1, y1, 0]); }
    createRadialGradient(x0, y0, r0, x1, y1, r1) { return new RecGradient('radial', [x0, y0, r0, x1, y1, r1]); }
    getImageData() { throw new DOMException('原生绘制模式不支持读回像素', 'NotSupportedError'); }

    /* ---- 包 ---- */
    begin() { this.reset(); }
    finish(opts, mediaList) {
      const e = this.engine;
      const rect = e.canvas.getBoundingClientRect();
      const band = opts && opts.bandTop != null ? [opts.bandTop, opts.bandBottom, !!opts.isLast] : null;
      const packet = {
        seq: ++this.seq, frameStart: !band || band[0] === 0, v: 1, doc: e.docGen || 0,
        size: [e.viewport.width, e.viewport.height, e.dpr || 1],
        rect: [rect.left, rect.top, rect.width, rect.height],
        band: band, t: Date.now(),
        input: e._pendingInput != null ? performance.timeOrigin + e._pendingInput : null,
        fonts: this.fontDefs, gradients: this.gradientDefs, images: this.imageDefs, paths: this.pathDefs,
        media: mediaList || undefined, ops: this.ops
      };
      const json = JSON.stringify(packet);
      this.lastBytes = json.length;
      this.reset();
      return json;
    }
  }

  /* ---------------- 媒体元素 ---------------- */

  const mediaListeners = [];
  const mediaById = new Map();

  function collectMedia(engine) {
    if (!engine.doc) return [];
    if (engine._nativeMediaDoc !== engine.docGen) {
      const list = [];
      (function walk(n) {
        for (const c of n.children || []) {
          if (c.nodeType !== 1) continue;
          if (c.tagName === 'video' || c.tagName === 'audio') list.push(c);
          walk(c);
        }
      })(engine.doc);
      engine._nativeMediaDoc = engine.docGen;
      engine._nativeMedia = list;
      list.forEach(function (el, i) {
        el._nativeMediaId = 'd' + engine.docGen + '-m' + i;
        mediaById.set(el._nativeMediaId, { el: el, engine: engine });
      });
    }
    const V = global.Aurora.Visual;
    const out = [];
    for (const el of engine._nativeMedia) {
      const box = el._box;
      const src = mediaSource(el, engine);
      if (!box || !src) continue;
      const o = V && V.offset ? V.offset(box, engine) : { x: -(engine.scrollX || 0), y: -(engine.scrollY || 0) };
      const clip = V && V.clipFor ? V.clipFor(box, engine, false) : null;
      const a = el.attributes;
      out.push({
        id: el._nativeMediaId, kind: el.tagName, src: src,
        poster: a.poster ? engine.resolveURL(a.poster) : null,
        controls: 'controls' in a, autoplay: 'autoplay' in a, muted: 'muted' in a, loop: 'loop' in a,
        visible: !(box.style && box.style.visibility === 'hidden'),
        rect: [box.contentX + o.x, box.contentY + o.y, box.contentW, box.contentH],
        clip: clip ? [clip.x, clip.y, clip.w, clip.h] : null
      });
    }
    return out;
  }

  function mediaSource(el, engine) {
    if (el.attributes.src) return engine.resolveURL(el.attributes.src);
    for (const c of el.children || []) {
      if (c.nodeType === 1 && c.tagName === 'source' && c.attributes.src) return engine.resolveURL(c.attributes.src);
    }
    return '';
  }

  /* ---------------- 接入引擎（只在原生模式下替换绘制目标） ---------------- */

  function fallback(engine, reason) {
    if (engine._nativePaintFailed) return;
    engine._nativePaintFailed = reason || 'native renderer rejected a frame';
    engine.log('warn', '原生绘制已回退到 Canvas：' + engine._nativePaintFailed);
    engine.canvas.style.setProperty('opacity', '1', 'important');
    engine.canvas.style.setProperty('background', '#fff', 'important');
    engine.paint();
  }

  function install() {
    const Engine = global.Aurora.Engine;
    global.Path2D = RecordingPath2D;
    const paintFrame = Engine.prototype.paintFrame;
    Engine.prototype.paintFrame = function (opts) {
      if (this._nativePaintFailed || this._dormant || !this.layoutResult || !this._active || this._destroyed) {
        return paintFrame.call(this, opts);
      }
      const recorder = this._nativeRecorder || (this._nativeRecorder = new Recorder(this));
      const real = this.ctx;
      recorder.begin();
      this.ctx = recorder;
      try { paintFrame.call(this, opts); } finally { this.ctx = real; }
      const media = !opts || opts.isLast || opts.bandTop == null ? collectMedia(this) : null;
      const json = recorder.finish(opts, media);
      const engine = this;
      handler.postMessage({ type: 'frame', json: json }).catch(function (error) {
        fallback(engine, String(error && error.message || error));
      });
    };

    const registerFontFaces = Engine.prototype.registerFontFaces;
    Engine.prototype.registerFontFaces = function (sheet, baseURL) {
      registerFontFaces.call(this, sheet, baseURL);
      const self = this;
      (function collect(rules) {
        for (const rule of rules || []) {
          if (rule && rule.type === 'media' && rule.rules) collect(rule.rules);
          if (!rule || rule.type !== 'font-face') continue;
          const d = {};
          rule.declarations.forEach(function (x) { d[x.property] = x.value; });
          const family = String(d['font-family'] || '').trim().replace(/^["']|["']$/g, '');
          const src = self.pickFontSrc(d.src);
          if (!family || !src) continue;
          handler.postMessage({ type: 'font', family: family, url: self.resolveFontURL(src, baseURL),
            weight: String(d['font-weight'] || '400').trim(), style: String(d['font-style'] || 'normal').trim(),
            doc: self.docGen || 0 }).catch(function () { /* 原生字体失败时仍按族回退 */ });
        }
      })(sheet);
    };
  }

  const NativePaint = {
    enabled: enabled,
    OP: OP,
    Recorder: Recorder,
    parseFont: parseFont,
    parseColor: parseColor,
    query: function (kind) { return enabled ? handler.postMessage({ type: 'query', kind: kind || 'metrics' }) : Promise.resolve(null); },
    saveSnapshot: function (name) { return handler.postMessage({ type: 'saveSnapshot', name: name }); },
    mediaStates: function () { return enabled ? handler.postMessage({ type: 'mediaStates' }) : Promise.resolve([]); },
    /** 引擎内部的媒体控制入口（默认控件/测试用）；不是页面脚本可见的 DOM API */
    media: function (el) {
      const id = el && el._nativeMediaId;
      function send(action, value) {
        if (!enabled || !id) return Promise.reject(new Error('原生媒体不可用'));
        return handler.postMessage({ type: 'media', id: id, action: action, value: value });
      }
      return {
        play: function () { return send('play'); }, pause: function () { return send('pause'); },
        seek: function (t) { return send('seek', t); }, mute: function (on) { return send('mute', on === false ? 0 : 1); },
        volume: function (v) { return send('volume', v); }, state: function () { return send('state'); }
      };
    },
    onMediaEvent: function (fn) { mediaListeners.push(fn); return function () { const i = mediaListeners.indexOf(fn); if (i >= 0) mediaListeners.splice(i, 1); }; },
    _mediaEvent: function (id, type, state) {
      const entry = mediaById.get(id);
      if (!entry) return;
      const el = entry.el, engine = entry.engine;
      const sized = el._media && el._media.videoWidth;
      el._media = state;
      (el._mediaEvents || (el._mediaEvents = [])).push(type);
      if (el._mediaEvents.length > 200) el._mediaEvents.shift();
      if (type === 'loadedmetadata' && !sized && state.videoWidth && engine.scheduleRelayout) engine.scheduleRelayout(el);
      mediaListeners.slice().forEach(function (fn) { try { fn(el, type, state); } catch (e) { /* 监听方异常不影响媒体 */ } });
    }
  };

  global.Aurora = global.Aurora || {};
  global.Aurora.NativePaint = NativePaint;
  if (enabled && global.Aurora.Engine) install();
})(window);
