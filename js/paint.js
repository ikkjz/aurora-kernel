/* Aurora 内核 · 绘制引擎：背景、边框、文字、图片与控件 */
(function (global) {
  'use strict';

  const Style = global.Aurora.Style;
  const Layout = global.Aurora.Layout;
  const CSS = global.Aurora.CSS;

  function fontString(style) { return Layout.fontString(style); }

  let measureCaches = new WeakMap();
  function measureText(ctx, text) {
    let cache = measureCaches.get(ctx);
    if (!cache) { cache = new Map(); measureCaches.set(ctx, cache); }
    const key = ctx.font + '\u0000' + text;
    let value = cache.get(key);
    if (value !== undefined) return value;
    value = ctx.measureText(text).width;
    if (cache.size >= 4096) cache.clear();
    cache.set(key, value);
    return value;
  }
  function clearMeasureCache() { measureCaches = new WeakMap(); }

  const graphemeSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  function graphemes(text) {
    if (!graphemeSegmenter) return Array.from(text);
    return Array.from(graphemeSegmenter.segment(text), function (part) { return part.segment; });
  }

  function radiusPx(value, base, style) {
    if (!value) return 0;
    const v = Style.resolveLength(value, { base: base, fontSize: style.fontSize });
    return v == null ? 0 : Math.max(0, v);
  }

  function boxRadii(box) {
    const s = box.style;
    const base = Math.min(box.w, box.h);
    return {
      tl: radiusPx(s.borderRadius.tl, base, s),
      tr: radiusPx(s.borderRadius.tr, base, s),
      br: radiusPx(s.borderRadius.br, base, s),
      bl: radiusPx(s.borderRadius.bl, base, s)
    };
  }

  function roundedRectPath(ctx, x, y, w, h, r) {
    const max = Math.min(w, h) / 2;
    const tl = Math.min(r.tl, max);
    const tr = Math.min(r.tr, max);
    const br = Math.min(r.br, max);
    const bl = Math.min(r.bl, max);
    ctx.beginPath();
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y);
    ctx.arcTo(x + w, y, x + w, y + tr, tr);
    ctx.lineTo(x + w, y + h - br);
    ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
    ctx.lineTo(x + bl, y + h);
    ctx.arcTo(x, y + h, x, y + h - bl, bl);
    ctx.lineTo(x, y + tl);
    ctx.arcTo(x, y, x + tl, y, tl);
    ctx.closePath();
  }

  /* ---------------- 渐变 ---------------- */

  function parseLinearGradient(value) {
    const m = String(value).match(/^linear-gradient\((.*)\)$/i);
    if (!m) return null;
    const parts = CSS.splitTopLevel(m[1], ',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length) return null;
    let angle = 180;
    let start = 0;
    const head = parts[0].toLowerCase();
    if (/^[+-]?[\d.]+deg$/.test(head)) { angle = parseFloat(head); start = 1; }
    else if (head === 'to top') { angle = 0; start = 1; }
    else if (head === 'to right') { angle = 90; start = 1; }
    else if (head === 'to bottom') { angle = 180; start = 1; }
    else if (head === 'to left') { angle = 270; start = 1; }
    else if (head === 'to top right' || head === 'to right top') { angle = 45; start = 1; }
    else if (head === 'to bottom right' || head === 'to right bottom') { angle = 135; start = 1; }
    else if (head === 'to bottom left' || head === 'to left bottom') { angle = 225; start = 1; }
    else if (head === 'to top left' || head === 'to left top') { angle = 315; start = 1; }

    const stops = [];
    for (let i = start; i < parts.length; i++) {
      const seg = parts[i];
      const pm = seg.match(/^(.*?)(?:\s+([\d.]+)%)?$/);
      const color = Style.normalizeColor((pm[1] || '').trim());
      if (!color) continue;
      stops.push({ color: color, pos: pm[2] != null ? parseFloat(pm[2]) / 100 : null });
    }
    if (stops.length < 2) return null;
    if (stops[0].pos == null) stops[0].pos = 0;
    if (stops[stops.length - 1].pos == null) stops[stops.length - 1].pos = 1;
    for (let i = 0; i < stops.length; i++) {
      if (stops[i].pos == null) stops[i].pos = i / (stops.length - 1);
    }
    return { angle: angle, stops: stops };
  }

  function parseRadialGradient(value) {
    const m = String(value).match(/^radial-gradient\((.*)\)$/i);
    if (!m) return null;
    const parts = CSS.splitTopLevel(m[1], ',').map(function (s) { return s.trim(); }).filter(Boolean);
    const stops = [];
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (/^(circle|ellipse|at\s|closest|farthest)/i.test(seg)) continue;
      const pm = seg.match(/^(.*?)(?:\s+([\d.]+)%)?$/);
      const color = Style.normalizeColor((pm[1] || '').trim());
      if (!color) continue;
      stops.push({ color: color, pos: pm[2] != null ? parseFloat(pm[2]) / 100 : null });
    }
    if (stops.length < 2) return null;
    if (stops[0].pos == null) stops[0].pos = 0;
    if (stops[stops.length - 1].pos == null) stops[stops.length - 1].pos = 1;
    return { stops: stops };
  }

  function paintGradient(ctx, x, y, w, h, value, flatColor) {
    if (flatColor) {
      const gradient = /radial-gradient/i.test(value) ? parseRadialGradient(value) : parseLinearGradient(value);
      ctx.fillStyle = gradient && gradient.stops.length ? gradient.stops[0].color : '#ffffff';
      ctx.fillRect(x, y, w, h);
      return true;
    }
    if (/radial-gradient/i.test(value)) {
      const g = parseRadialGradient(value);
      if (!g) return false;
      const grad = ctx.createRadialGradient(x + w / 2, y + h / 2, 0, x + w / 2, y + h / 2, Math.max(w, h) / 1.4);
      for (let i = 0; i < g.stops.length; i++) {
        grad.addColorStop(Math.max(0, Math.min(1, g.stops[i].pos)), g.stops[i].color);
      }
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);
      return true;
    }
    const g = parseLinearGradient(value);
    if (!g) return false;
    const rad = (g.angle - 90) * Math.PI / 180;
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
    const grad = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
    for (let i = 0; i < g.stops.length; i++) {
      grad.addColorStop(Math.max(0, Math.min(1, g.stops[i].pos)), g.stops[i].color);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    return true;
  }

  /* ---------------- 背景与边框 ---------------- */

  /* ---------------- mask-image（渐变遮罩）---------------- */

  function hasVisibleBorder(style) {
    const b = style && style.border;
    if (!b) return false;
    return (b.top.width > 0 && b.top.style !== 'none') ||
      (b.right.width > 0 && b.right.style !== 'none') ||
      (b.bottom.width > 0 && b.bottom.style !== 'none') ||
      (b.left.width > 0 && b.left.style !== 'none');
  }

  // 解析线性渐变遮罩的 alpha 曲线；只支持垂直方向（站点渐隐/压暗层最常用）。
  // 返回 stops：[{ pos: 0~1（从元素顶部算起）, alpha: 0~1 }]
  function parseMaskLinear(value) {
    const m = String(value).match(/linear-gradient\((.*)\)/i);
    if (!m) return null;
    const parts = CSS.splitTopLevel(m[1], ',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (parts.length < 2) return null;
    let reversed = false;
    let start = 0;
    const head = parts[0].toLowerCase();
    if (/^[+-]?[\d.]+deg$/.test(head)) {
      const deg = ((parseFloat(head) % 360) + 360) % 360;
      // 只接受近似垂直的渐变，斜向遮罩按未支持处理
      if (deg !== 0 && deg !== 180) return null;
      reversed = deg === 0;
      start = 1;
    } else if (head === 'to top') { reversed = true; start = 1; }
    else if (head === 'to bottom') { start = 1; }
    else if (/^(to\s|circle|ellipse|closest|farthest|at\s)/i.test(head)) return null;

    const stops = [];
    for (let i = start; i < parts.length; i++) {
      const seg = parts[i];
      const pm = seg.match(/^(.*?)(?:\s+([\d.]+)%)?$/);
      const color = Style.normalizeColor((pm[1] || '').trim());
      if (!color) continue;
      const am = String(color).match(/rgba?\([^)]*,\s*([\d.]+)\s*\)/i);
      const alpha = am ? Math.max(0, Math.min(1, parseFloat(am[1]))) : 1;
      stops.push({ pos: pm[2] != null ? parseFloat(pm[2]) / 100 : null, alpha: alpha });
    }
    if (stops.length < 2) return null;
    if (stops[0].pos == null) stops[0].pos = 0;
    if (stops[stops.length - 1].pos == null) stops[stops.length - 1].pos = 1;
    for (let i = 0; i < stops.length; i++) {
      if (stops[i].pos == null) stops[i].pos = i / (stops.length - 1);
      if (reversed) stops[i].pos = 1 - stops[i].pos;
    }
    stops.sort(function (a, b) { return a.pos - b.pos; });
    return stops;
  }

  function maskAlphaAt(stops, t) {
    if (t <= stops[0].pos) return stops[0].alpha;
    const last = stops[stops.length - 1];
    if (t >= last.pos) return last.alpha;
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i].pos) {
        const a = stops[i - 1], b = stops[i];
        const span = b.pos - a.pos;
        if (span <= 0) return b.alpha;
        return a.alpha + (b.alpha - a.alpha) * ((t - a.pos) / span);
      }
    }
    return last.alpha;
  }

  // 纯色装饰层 + 渐变遮罩：按横向条带逐段施加 alpha，
  // 近似浏览器「把元素绘制结果当遮罩 alpha」的效果（避免整块不透明图层盖住内容）
  function paintMaskedFlatBackground(ctx, box, x, y, color, stops) {
    const bands = 48;
    const baseAlpha = ctx.globalAlpha;
    ctx.save();
    ctx.fillStyle = color;
    for (let i = 0; i < bands; i++) {
      const a = maskAlphaAt(stops, (i + 0.5) / bands);
      if (a <= 0.004) continue;
      ctx.globalAlpha = baseAlpha * a;
      const y0 = y + box.h * i / bands;
      const y1 = y + box.h * (i + 1) / bands;
      ctx.fillRect(x, y0, box.w, y1 - y0 + 0.5);
    }
    ctx.restore();
  }

  function paintBackgroundAndBorder(ctx, box, x, y, engine) {
    const style = box.style;
    if (box.type === 'inline') return;

    const radii = boxRadii(box);
    const hasRadius = radii.tl || radii.tr || radii.br || radii.bl;
    const bgColor = style.backgroundColor && style.backgroundColor !== 'transparent' ? style.backgroundColor : null;
    const bgImage = style.backgroundImage;

    // 渐变遮罩：仅处理「纯色背景、无子内容、无圆角/边框」的装饰层（如渐隐压暗条），
    // 其余情况仍按普通元素绘制，避免近似绘制造成更明显的偏差
    if (bgColor && !bgImage && style.maskImage && !hasRadius &&
        !(box.children && box.children.length) && !box.lines && !hasVisibleBorder(style)) {
      const stops = parseMaskLinear(style.maskImage);
      if (stops) {
        paintMaskedFlatBackground(ctx, box, x, y, bgColor, stops);
        return;
      }
    }

    // background-clip：padding-box / content-box 时背景不覆盖边框区域，
    // 这样「透明边框 + 背后渐变层」的描边方案才能正确显示
    let bgX = x, bgY = y, bgW = box.w, bgH = box.h, bgRadii = radii;
    if (style.backgroundClip === 'padding-box' || style.backgroundClip === 'content-box') {
      const bb = style.border;
      let insetL = bb.left.width, insetT = bb.top.width;
      let insetR = bb.right.width, insetB = bb.bottom.width;
      if (style.backgroundClip === 'content-box') {
        insetL += box.padding.left; insetR += box.padding.right;
        insetT += box.padding.top; insetB += box.padding.bottom;
      }
      const w2 = box.w - insetL - insetR;
      const h2 = box.h - insetT - insetB;
      if (w2 > 0 && h2 > 0) {
        bgX += insetL; bgY += insetT; bgW = w2; bgH = h2;
        const shrink = Math.max(insetL, insetT, insetR, insetB);
        bgRadii = {
          tl: Math.max(0, radii.tl - shrink),
          tr: Math.max(0, radii.tr - shrink),
          br: Math.max(0, radii.br - shrink),
          bl: Math.max(0, radii.bl - shrink)
        };
      }
    }
    const bgHasRadius = bgRadii.tl || bgRadii.tr || bgRadii.br || bgRadii.bl;

    if (bgColor || bgImage) {
      ctx.save();
      if (bgHasRadius) {
        roundedRectPath(ctx, bgX, bgY, bgW, bgH, bgRadii);
      } else {
        ctx.beginPath();
        ctx.rect(bgX, bgY, bgW, bgH);
      }
      if (box.style.boxShadow && engine.perf.quality.shadows) {
        const sh = box.style.boxShadow[0];
        ctx.shadowColor = sh.color;
        ctx.shadowBlur = sh.blur;
        ctx.shadowOffsetX = sh.x;
        ctx.shadowOffsetY = sh.y;
      }
      ctx.fillStyle = bgColor || 'transparent';
      if (bgColor) ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;

      if (bgImage) {
        ctx.save();
        ctx.clip();
        if (/gradient\(/i.test(bgImage)) {
          paintGradient(ctx, bgX, bgY, bgW, bgH, bgImage, !engine.perf.quality.gradients);
        } else {
          paintBackgroundImage(ctx, box, x, y, engine);
        }
        ctx.restore();
      }
      ctx.restore();
    }

    // 边框
    const b = style.border;
    const borders = [b.top, b.right, b.bottom, b.left];
    let anyBorder = false;
    let allBorders = true;
    for (let i = 0; i < borders.length; i++) {
      if (borders[i].width > 0 && borders[i].style !== 'none') anyBorder = true;
      if (borders[i].width <= 0 || borders[i].style === 'none') allBorders = false;
    }
    if (!anyBorder) return;

    if (hasRadius && allBorders) {
      const top = b.top.width > 0 ? b.top : (b.left.width > 0 ? b.left : b.right);
      ctx.save();
      ctx.strokeStyle = top.color;
      ctx.lineWidth = Math.max(b.top.width, b.left.width, b.right.width, b.bottom.width);
      roundedRectPath(ctx, x + ctx.lineWidth / 2, y + ctx.lineWidth / 2,
        Math.max(0, box.w - ctx.lineWidth), Math.max(0, box.h - ctx.lineWidth), radii);
      ctx.stroke();
      ctx.restore();
      return;
    }

    ctx.save();
    if (b.top.width > 0 && b.top.style !== 'none') {
      ctx.fillStyle = b.top.color;
      ctx.fillRect(x, y, box.w, b.top.width);
    }
    if (b.bottom.width > 0 && b.bottom.style !== 'none') {
      ctx.fillStyle = b.bottom.color;
      ctx.fillRect(x, y + box.h - b.bottom.width, box.w, b.bottom.width);
    }
    if (b.left.width > 0 && b.left.style !== 'none') {
      ctx.fillStyle = b.left.color;
      ctx.fillRect(x, y, b.left.width, box.h);
    }
    if (b.right.width > 0 && b.right.style !== 'none') {
      ctx.fillStyle = b.right.color;
      ctx.fillRect(x + box.w - b.right.width, y, b.right.width, box.h);
    }
    ctx.restore();
  }

  // 媒体元素在页面层只画海报（视频）或占位控制条（音频）；播放画面由原生媒体层叠加
  function paintMediaBox(ctx, box, x, y, engine) {
    const el = box.element;
    const cx = x + box.border.left + box.padding.left;
    const cy = y + box.border.top + box.padding.top;
    if (el.tagName === 'audio') {
      ctx.fillStyle = '#f1f3f4';
      roundedRectPath(ctx, cx, cy, box.contentW, box.contentH, { tl: 16, tr: 16, br: 16, bl: 16 });
      ctx.fill();
      return;
    }
    const poster = el.attributes.poster;
    const img = poster ? engine.getImage(poster) : null;
    if (!img || !img.complete || !img.naturalWidth || box.contentW <= 0 || box.contentH <= 0) return;
    const scale = Math.min(box.contentW / img.naturalWidth, box.contentH / img.naturalHeight);
    const dw = img.naturalWidth * scale, dh = img.naturalHeight * scale;
    ctx.drawImage(img, cx + (box.contentW - dw) / 2, cy + (box.contentH - dh) / 2, dw, dh);
  }

  function paintImageBox(ctx, box, x, y, engine) {
    const el = box.element;
    if (el && (el.tagName === 'video' || el.tagName === 'audio')) { paintMediaBox(ctx, box, x, y, engine); return; }
    const src = engine.imageSourceOf(el);
    if (!src) return;
    const img = engine.getImage(src);
    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return;

    const cw = box.contentW;
    const ch = box.contentH;
    if (cw <= 0 || ch <= 0) return;
    const cx = x + box.border.left + box.padding.left;
    const cy = y + box.border.top + box.padding.top;

    const fit = String(box.style.objectFit || 'fill').toLowerCase();
    if (fit === 'contain' || fit === 'cover' || fit === 'scale-down' || fit === 'none') {
      let dw, dh;
      if (fit === 'none') {
        dw = img.naturalWidth;
        dh = img.naturalHeight;
      } else {
        const cover = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
        const contain = Math.min(cw / img.naturalWidth, ch / img.naturalHeight);
        const scale = fit === 'cover' ? cover
          : fit === 'scale-down' ? Math.min(1, contain) : contain;
        dw = img.naturalWidth * scale;
        dh = img.naturalHeight * scale;
      }
      const dx = cx + (cw - dw) / 2;
      const dy = cy + (ch - dh) / 2;
      if (fit === 'cover') {
        ctx.save();
        ctx.beginPath();
        ctx.rect(cx, cy, cw, ch);
        ctx.clip();
        ctx.drawImage(img, dx, dy, dw, dh);
        ctx.restore();
      } else {
        ctx.drawImage(img, dx, dy, dw, dh);
      }
    } else {
      ctx.drawImage(img, cx, cy, cw, ch);
    }
  }

  /* ---------------- 内联 SVG ---------------- */

  function svgAttr(el, name) {
    return el.attributes ? el.attributes[name] : null;
  }

  function svgNumber(el, name, fallback) {
    const v = svgAttr(el, name);
    if (v == null) return fallback;
    const n = parseFloat(v);
    return isFinite(n) ? n : fallback;
  }

  function applySvgTransform(ctx, value) {
    const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
    let m;
    while ((m = re.exec(value))) {
      const name = m[1].toLowerCase();
      const a = m[2].split(/[\s,]+/).filter(Boolean).map(parseFloat);
      if (a.some(function (n) { return !isFinite(n); })) continue;
      if (name === 'translate') ctx.translate(a[0] || 0, a.length > 1 ? a[1] : 0);
      else if (name === 'scale') ctx.scale(a[0] == null ? 1 : a[0], a.length > 1 ? a[1] : (a[0] == null ? 1 : a[0]));
      else if (name === 'rotate') {
        ctx.translate(a.length > 2 ? a[1] : 0, a.length > 2 ? a[2] : 0);
        ctx.rotate((a[0] || 0) * Math.PI / 180);
        ctx.translate(a.length > 2 ? -a[1] : 0, a.length > 2 ? -a[2] : 0);
      } else if (name === 'matrix' && a.length === 6) {
        ctx.transform(a[0], a[1], a[2], a[3], a[4], a[5]);
      }
    }
  }

  let pathCacheDocGen = -1;
  let pathCache = new WeakMap();
  let activePaintEngine = null;
  function svgShapePath(el, engine) {
    if (engine && pathCacheDocGen !== engine.docGen) {
      pathCacheDocGen = engine.docGen;
      pathCache = new WeakMap();
    }
    if (pathCache.has(el)) return pathCache.get(el);
    const path = buildSvgShapePath(el);
    if (engine && path) pathCache.set(el, path);
    return path;
  }

  function buildSvgShapePath(el) {
    const tag = el.tagName;
    const attrs = el.attributes || {};
    try {
      if (tag === 'path' && attrs.d) return new Path2D(attrs.d);
      const p = new Path2D();
      if (tag === 'rect') {
        const x = svgNumber(el, 'x', 0);
        const y = svgNumber(el, 'y', 0);
        const w = svgNumber(el, 'width', 0);
        const h = svgNumber(el, 'height', 0);
        const rx = svgNumber(el, 'rx', 0);
        if (rx > 0 && typeof p.roundRect === 'function') p.roundRect(x, y, w, h, rx);
        else p.rect(x, y, w, h);
        return p;
      }
      if (tag === 'circle') {
        p.arc(svgNumber(el, 'cx', 0), svgNumber(el, 'cy', 0), Math.max(0, svgNumber(el, 'r', 0)), 0, Math.PI * 2);
        return p;
      }
      if (tag === 'ellipse') {
        p.ellipse(svgNumber(el, 'cx', 0), svgNumber(el, 'cy', 0),
          Math.max(0, svgNumber(el, 'rx', 0)), Math.max(0, svgNumber(el, 'ry', 0)), 0, 0, Math.PI * 2);
        return p;
      }
      if (tag === 'line') {
        p.moveTo(svgNumber(el, 'x1', 0), svgNumber(el, 'y1', 0));
        p.lineTo(svgNumber(el, 'x2', 0), svgNumber(el, 'y2', 0));
        return p;
      }
      if (tag === 'polyline' || tag === 'polygon') {
        const pts = String(attrs.points || '').trim().split(/[\s,]+/).filter(Boolean).map(parseFloat);
        if (pts.length < 4) return null;
        p.moveTo(pts[0], pts[1]);
        for (let i = 2; i + 1 < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
        if (tag === 'polygon') p.closePath();
        return p;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  function paintSvgNode(ctx, el, paint) {
    if (el.nodeType !== 1) return;
    const attrs = el.attributes || {};
    if (attrs.display === 'none' || attrs.visibility === 'hidden') return;

    const fillAttr = attrs.fill;
    const strokeAttr = attrs.stroke;
    const fill = fillAttr == null || fillAttr === 'inherit'
      ? paint.fill : (fillAttr === 'currentColor' ? paint.color : fillAttr);
    const stroke = strokeAttr == null || strokeAttr === 'inherit'
      ? paint.stroke : (strokeAttr === 'currentColor' ? paint.color : strokeAttr);

    const tag = el.tagName;
    ctx.save();
    if (attrs.transform) applySvgTransform(ctx, String(attrs.transform));

    if (tag === 'g' || tag === 'svg' || tag === 'a' || tag === 'defs' || tag === 'symbol') {
      const childPaint = { fill: fill, stroke: stroke, color: paint.color };
      for (let i = 0; i < el.children.length; i++) paintSvgNode(ctx, el.children[i], childPaint);
      ctx.restore();
      return;
    }

    const path = svgShapePath(el, activePaintEngine);
    if (path) {
      if (fill && fill !== 'none') {
        ctx.fillStyle = fill;
        const rule = attrs['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero';
        ctx.fill(path, rule);
      }
      if (stroke && stroke !== 'none') {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = svgNumber(el, 'stroke-width', 1);
        ctx.stroke(path);
      }
    }
    ctx.restore();
  }

  function paintSvgBox(ctx, box, x, y) {
    const el = box.element;
    if (!el) return;
    const cw = box.contentW;
    const ch = box.contentH;
    if (cw <= 0 || ch <= 0) return;
    const cx = x + box.border.left + box.padding.left;
    const cy = y + box.border.top + box.padding.top;

    let vb = { x: 0, y: 0, w: cw, h: ch };
    const raw = svgAttr(el, 'viewBox') || svgAttr(el, 'viewbox');
    if (raw) {
      const p = String(raw).trim().split(/[\s,]+/).map(parseFloat);
      if (p.length === 4 && p.every(function (n) { return isFinite(n); }) && p[2] > 0 && p[3] > 0) {
        vb = { x: p[0], y: p[1], w: p[2], h: p[3] };
      }
    }
    const scale = Math.min(cw / vb.w, ch / vb.h);
    const ox = cx + (cw - vb.w * scale) / 2;
    const oy = cy + (ch - vb.h * scale) / 2;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.translate(-vb.x, -vb.y);
    paintSvgNode(ctx, el, { fill: '#000000', stroke: 'none', color: box.style.color || '#000000' });
    ctx.restore();
  }

  function paintBackgroundImage(ctx, box, x, y, engine) {
    const s = box.style;
    const m = String(s.backgroundImage).match(/^url\((['"]?)(.*?)\1\)$/i);
    if (!m) return;
    const img = engine.getImage(m[2]);
    if (!img || !img.complete || !img.naturalWidth) return;

    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    let dw = iw;
    let dh = ih;
    const size = String(s.backgroundSize || 'auto').toLowerCase();
    if (size === 'cover' || size === 'contain') {
      const scale = size === 'cover'
        ? Math.max(box.w / iw, box.h / ih)
        : Math.min(box.w / iw, box.h / ih);
      dw = iw * scale;
      dh = ih * scale;
    } else {
      const parts = size.split(/\s+/);
      const wpx = Style.resolveLength(parts[0], { base: box.contentW, fontSize: s.fontSize });
      const hpx = parts[1] ? Style.resolveLength(parts[1], { base: box.contentH, fontSize: s.fontSize }) : null;
      if (wpx != null) dw = wpx;
      if (hpx != null) dh = hpx;
      else if (wpx != null) dh = ih * (wpx / iw);
      if (parts.length === 1 && parts[0] !== 'auto' && wpx != null) dh = ih * (wpx / iw);
    }
    const repeat = String(s.backgroundRepeat || 'repeat');
    if (repeat.indexOf('no-repeat') === 0) {
      ctx.drawImage(img, x, y, dw, dh);
    } else if (repeat === 'repeat-x') {
      for (let px = x; px < x + box.w; px += dw) ctx.drawImage(img, px, y, dw, dh);
    } else if (repeat === 'repeat-y') {
      for (let py = y; py < y + box.h; py += dh) ctx.drawImage(img, x, py, dw, dh);
    } else {
      for (let py = y; py < y + box.h; py += dh) {
        for (let px = x; px < x + box.w; px += dw) {
          ctx.drawImage(img, px, py, dw, dh);
          if (dw <= 0) return;
        }
        if (dh <= 0) return;
      }
    }
  }

  /* ---------------- 滚动条 ---------------- */

  function paintScrollbar(ctx, x, y, w, h, contentSize, viewSize, horizontal, scrollOffset) {
    if (contentSize <= viewSize + 1) return;
    const trackAlpha = 0.06;
    const thumbAlpha = 0.24;
    const maxOffset = Math.max(0, contentSize - viewSize);
    const ratio = viewSize / contentSize;
    if (horizontal) {
      ctx.fillStyle = 'rgba(0,0,0,' + trackAlpha + ')';
      ctx.fillRect(x, y + h - 3, w, 3);
      const thumbW = Math.max(24, w * ratio);
      const travel = Math.max(0, w - thumbW);
      const thumbX = x + (maxOffset ? travel * Math.max(0, Math.min(1, (scrollOffset || 0) / maxOffset)) : 0);
      ctx.fillStyle = 'rgba(0,0,0,' + thumbAlpha + ')';
      ctx.fillRect(thumbX, y + h - 3, thumbW, 3);
    } else {
      ctx.fillStyle = 'rgba(0,0,0,' + trackAlpha + ')';
      ctx.fillRect(x + w - 3, y, 3, h);
      const thumbH = Math.max(24, h * ratio);
      const travel = Math.max(0, h - thumbH);
      const thumbY = y + (maxOffset ? travel * Math.max(0, Math.min(1, (scrollOffset || 0) / maxOffset)) : 0);
      ctx.fillStyle = 'rgba(0,0,0,' + thumbAlpha + ')';
      ctx.fillRect(x + w - 3, thumbY, 3, thumbH);
    }
  }

  /* ---------------- 文字 ---------------- */

  function paintTextFragment(ctx, frag, offX, offY, band) {
    if (!frag.text) return;
    const style = frag.style;
    const fontSize = style.fontSize || 16;
    const ty = frag.y + offY;
    // 字形包围盒：基线以上留 ascent、以下留 descent。分带裁剪必须按字形盒判断——
    // 只看基线会把「基线刚落到下一带、字形上半截还在本带」的行整行丢掉，
    // 屏幕上就是一行文字被横着切掉一半。
    const glyphTop = ty - fontSize * 1.35;
    const glyphBottom = ty + fontSize * 0.45;
    if (band && (glyphBottom < band.top || glyphTop > band.bottom)) return;
    // 正好跨在带边界上的行：按溢出量临时放宽裁剪区，让整行完整落进画布；
    // 背景与边框仍严格裁在带内。相邻带各画一遍同一行，接缝处像素一致。
    const bleed = band
      ? Math.max(0, band.top - glyphTop) + Math.max(0, glyphBottom - band.bottom)
      : 0;
    if (bleed > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-1e6, band.top - bleed, 2e6, (band.bottom - band.top) + bleed * 2);
      ctx.clip();
    }
    ctx.font = fontString(style);
    ctx.fillStyle = style.color;
    ctx.textBaseline = 'alphabetic';
    const tx = frag.x + offX;

    if (style.letterSpacing) {
      // 按字素簇逐个绘制，避免把 emoji/组合字符拆成半个代理对
      let cx = tx;
      for (const ch of graphemes(frag.text)) {
        ctx.fillText(ch, cx, ty);
        cx += measureText(ctx, ch) + style.letterSpacing;
      }
    } else {
      ctx.fillText(frag.text, tx, ty);
    }

    const line = style.textDecorationLine || 'none';
    if (line !== 'none') {
      ctx.strokeStyle = style.textDecorationColor || style.color;
      ctx.lineWidth = Math.max(1, Math.round(style.fontSize / 16));
      if (line.indexOf('underline') !== -1) {
        ctx.beginPath();
        ctx.moveTo(tx, ty + style.fontSize * 0.12 + 1);
        ctx.lineTo(tx + frag.w, ty + style.fontSize * 0.12 + 1);
        ctx.stroke();
      }
      if (line.indexOf('line-through') !== -1) {
        ctx.beginPath();
        ctx.moveTo(tx, ty - style.fontSize * 0.3);
        ctx.lineTo(tx + frag.w, ty - style.fontSize * 0.3);
        ctx.stroke();
      }
      if (line.indexOf('overline') !== -1) {
        ctx.beginPath();
        ctx.moveTo(tx, ty - style.fontSize * 0.82);
        ctx.lineTo(tx + frag.w, ty - style.fontSize * 0.82);
        ctx.stroke();
      }
    }
    if (bleed > 0) ctx.restore();
  }

  function paintInlineDecorations(ctx, line, offX, offY, band) {
    for (let i = 0; i < line.ranges.length; i++) {
      const r = line.ranges[i];
      if (band && (r.y + offY + r.h < band.top || r.y + offY > band.bottom)) continue;
      const box = r.box;
      const s = box.style;
      const ib = box.inlineBorder || { left: 0, right: 0, top: 0, bottom: 0 };
      const x = r.x + offX;
      const y = r.y + offY;
      const w = r.w;
      const h = r.h;

      if (s.backgroundColor && s.backgroundColor !== 'transparent') {
        ctx.fillStyle = s.backgroundColor;
        ctx.fillRect(x, y, w, h);
      }
      if (ib.top > 0) { ctx.fillStyle = s.border.top.color; ctx.fillRect(x, y, w, ib.top); }
      if (ib.bottom > 0) { ctx.fillStyle = s.border.bottom.color; ctx.fillRect(x, y + h - ib.bottom, w, ib.bottom); }
      if (ib.left > 0) { ctx.fillStyle = s.border.left.color; ctx.fillRect(x, y, ib.left, h); }
      if (ib.right > 0) { ctx.fillStyle = s.border.right.color; ctx.fillRect(x + w - ib.right, y, ib.right, h); }
    }
  }

  /* ---------------- 列表标记 ---------------- */

  function paintListMarker(ctx, box, offX, offY) {
    const el = box.element;
    if (!el || el.tagName !== 'li') return;
    const type = box.style.listStyleType;
    if (!type || type === 'none') return;
    const parent = el.parent;
    const ordered = parent && parent.tagName === 'ol';
    let text;
    if (ordered) {
      const siblings = parent.children.filter(function (c) { return c.nodeType === 1 && c.tagName === 'li'; });
      const index = siblings.indexOf(el) + 1;
      text = index + '.';
    } else if (type === 'circle') text = '◦';
    else if (type === 'square') text = '▪';
    else text = '•';

    const style = box.style;
    ctx.font = fontString(style);
    ctx.fillStyle = style.color;
    ctx.textBaseline = 'alphabetic';
    const mw = measureText(ctx, text);
    const lineTop = box.lines && box.lines.length ? box.lines[0].top : box.contentY;
    const baseline = box.lines && box.lines.length
      ? box.lines[0].baseline
      : lineTop + style.fontSize * 0.8;
    const x = box.contentX - mw - 6 + offX;
    const y = baseline + offY;
    ctx.fillText(text, Math.max(offX + 2, x), y);
  }

  /* ---------------- 表单控件 ---------------- */

  function getControlInfo(box, engine) {
    if (box.control) return box.control;
    return null;
  }

  function paintControl(ctx, box, x, y, engine) {
    const el = box.element;
    const s = box.style;
    const info = box.control;
    if (!info) return;
    const cx = x + box.border.left + box.padding.left;
    const cy = y + box.border.top + box.padding.top;
    const cw = box.contentW;
    const ch = box.contentH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(cx, cy, cw, ch);
    ctx.clip();
    ctx.font = fontString(s);
    ctx.textBaseline = 'alphabetic';

    const isFocused = engine.focusElement === el;

    if (info.type === 'checkbox' || info.type === 'radio') {
      ctx.strokeStyle = '#6b6b6b';
      ctx.lineWidth = 1;
      if (info.type === 'radio') {
        ctx.beginPath();
        ctx.arc(cx + cw / 2, cy + ch / 2, Math.min(cw, ch) / 2 - 0.5, 0, Math.PI * 2);
        ctx.stroke();
        if (info.checked) {
          ctx.fillStyle = '#1a73e8';
          ctx.beginPath();
          ctx.arc(cx + cw / 2, cy + ch / 2, Math.min(cw, ch) / 2 - 3, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(cx + 0.5, cy + 0.5, cw - 1, ch - 1);
        ctx.strokeRect(cx + 0.5, cy + 0.5, cw - 1, ch - 1);
        if (info.checked) {
          ctx.strokeStyle = '#1a73e8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx + cw * 0.22, cy + ch * 0.52);
          ctx.lineTo(cx + cw * 0.43, cy + ch * 0.72);
          ctx.lineTo(cx + cw * 0.8, cy + ch * 0.28);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    let text = info.label;
    if (box.element.tagName === 'input' && info.type === 'password') {
      text = text.replace(/./g, '•');
    }
    const placeholder = !text && info.placeholder;

    ctx.fillStyle = placeholder ? '#9aa1ad' : s.color;
    const showText = placeholder ? info.placeholder : text;

    if (info.tag === 'button' || info.type === 'submit' || info.type === 'button' || info.type === 'reset') {
      const tw = measureText(ctx, showText);
      const tx = cx + (cw - tw) / 2;
      const ty = cy + ch / 2 + s.fontSize * 0.35;
      ctx.fillText(showText, tx, ty);
      ctx.restore();
      return;
    }

    if (info.tag === 'select') {
      const ty = cy + ch / 2 + s.fontSize * 0.35;
      ctx.fillText(showText, cx + 2, ty);
      // 箭头
      const ax = cx + cw - 12;
      const ay = cy + ch / 2 - 2;
      ctx.fillStyle = '#555';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax + 8, ay);
      ctx.lineTo(ax + 4, ay + 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }

    const rawText = placeholder ? '' : String(text);
    const selStart = Math.max(0, Math.min(rawText.length, el._selectionStart != null ? el._selectionStart : -1));
    const selEnd = Math.max(selStart, Math.min(rawText.length, el._selectionEnd != null ? el._selectionEnd : -1));

    if (info.tag === 'textarea') {
      const lines = String(showText).split('\n');
      const rawLines = rawText.split('\n');
      const lh = s.lineHeight;
      let beforeChars = 0;
      let scrollX = Number(el._scrollX) || 0;
      let scrollY = Number(el._scrollY) || 0;
      let caretLine = 0, caretColumn = 0;
      if (isFocused) {
        const caretIndex = el._caret != null ? Math.max(0, Math.min(rawText.length, el._caret)) : rawText.length;
        const prefix = rawText.slice(0, caretIndex).split('\n');
        caretLine = prefix.length - 1;
        caretColumn = prefix[prefix.length - 1].length;
        const caretWidth = measureText(ctx, prefix[prefix.length - 1]);
        if (caretWidth - scrollX > cw - 4) scrollX = Math.max(0, caretWidth - cw + 4);
        if (caretWidth - scrollX < 0) scrollX = Math.max(0, caretWidth);
        if (caretLine * lh - scrollY > ch - lh) scrollY = Math.max(0, caretLine * lh - ch + lh);
        if (caretLine * lh - scrollY < 0) scrollY = Math.max(0, caretLine * lh);
        el._scrollX = scrollX; el._scrollY = scrollY;
      }
      for (let i = 0; i < lines.length && i * lh - scrollY < ch; i++) {
        const lineY = cy + i * lh - scrollY;
        if (lineY + lh < cy) { beforeChars += rawLines[i].length + 1; continue; }
        if (selEnd > selStart) {
          const lineStart = beforeChars, lineEnd = beforeChars + rawLines[i].length;
          const a = Math.max(selStart, lineStart), b = Math.min(selEnd, lineEnd);
          if (b > a) {
            const left = measureText(ctx, rawText.slice(lineStart, a));
            const width = measureText(ctx, rawText.slice(a, b));
            ctx.fillStyle = 'rgba(26,115,232,0.28)';
            ctx.fillRect(cx + 1 + left - scrollX, lineY, width, lh);
            ctx.fillStyle = placeholder ? '#9aa1ad' : s.color;
          }
        }
        ctx.fillText(lines[i], cx + 1 - scrollX, lineY + s.fontSize * 0.85);
        beforeChars += rawLines[i].length + 1;
      }
      if (isFocused) {
        const caretX = cx + 1 + measureText(ctx, rawLines[caretLine].slice(0, caretColumn)) - scrollX;
        const caretY = cy + caretLine * lh - scrollY;
        drawCaret(ctx, caretX, caretY, s.fontSize, engine.caretVisible);
      }
      ctx.restore();
      return;
    }

    // 单行输入框：保留水平滚动状态，使焦点处 caret 始终可见。
    let scrollX = Number(el._scrollX) || 0;
    const caretIndex = el._caret != null ? Math.max(0, Math.min(rawText.length, el._caret)) : rawText.length;
    const before = rawText.slice(0, caretIndex);
    if (isFocused) {
      const caretWidth = measureText(ctx, before);
      if (caretWidth - scrollX > cw - 4) scrollX = Math.max(0, caretWidth - cw + 4);
      if (caretWidth - scrollX < 0) scrollX = Math.max(0, caretWidth);
      el._scrollX = scrollX;
    }
    if (selEnd > selStart) {
      const left = measureText(ctx, rawText.slice(0, selStart));
      const width = measureText(ctx, rawText.slice(selStart, selEnd));
      ctx.fillStyle = 'rgba(26,115,232,0.28)';
      ctx.fillRect(cx + 2 + left - scrollX, cy + (ch - s.fontSize * 1.2) / 2, width, s.fontSize * 1.2);
      ctx.fillStyle = placeholder ? '#9aa1ad' : s.color;
    }
    const ty = cy + ch / 2 + s.fontSize * 0.35;
    ctx.fillText(showText, cx + 2 - scrollX, ty);
    if (isFocused) {
      const caretX = cx + 2 + measureText(ctx, before) - scrollX;
      drawCaret(ctx, caretX, cy + (ch - s.fontSize * 1.2) / 2, s.fontSize, engine.caretVisible);
    }
    ctx.restore();
  }

  function drawCaret(ctx, x, y, fontSize, visible) {
    if (!visible) return;
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(x, y, 1.2, fontSize * 1.2);
  }

  /* ---------------- 主绘制 ---------------- */

  // op kind（与 aurora_kernel.h AuroraOpKind 一致；kernel.js 解码后传入）
  const OP_FILL_RECT = 1, OP_FILL_TEXT = 2, OP_PUSH_CLIP = 4, OP_POP = 6, OP_CALLBACK = 7;

  // render 与 WASM Display List 共用帧起始/结束，支持整帧与分带绘制
  function beginPaintFrame(ctx, layoutResult, engine, opts) {
    const viewport = engine.viewport;
    const rootBox = layoutResult.rootBox;
    const dpr = engine.dpr || 1;
    const bandTop = opts ? Math.max(0, opts.bandTop) : 0;
    const bandBottom = opts ? Math.min(viewport.height, opts.bandBottom) : viewport.height;
    activePaintEngine = engine;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, bandTop, viewport.width, Math.max(0, bandBottom - bandTop));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, bandTop, viewport.width, Math.max(0, bandBottom - bandTop));
    ctx.clip();

    // 背景传播：html / body 背景绘制到画布
    let backdrop = '#ffffff';
    const htmlStyle = rootBox.style;
    if (htmlStyle.backgroundColor && htmlStyle.backgroundColor !== 'transparent') {
      backdrop = htmlStyle.backgroundColor;
    }
    let bodyBox = null;
    (function findBody(b) {
      if (b.element && b.element.tagName === 'body') { bodyBox = b; return; }
      for (let i = 0; i < b.children.length; i++) findBody(b.children[i]);
    })(rootBox);
    if (bodyBox && bodyBox.style.backgroundColor && bodyBox.style.backgroundColor !== 'transparent') {
      const htmlHasBg = htmlStyle.backgroundColor && htmlStyle.backgroundColor !== 'transparent';
      if (!htmlHasBg) backdrop = bodyBox.style.backgroundColor;
    }
    if (typeof backdrop === 'string' && /gradient\(/.test(htmlStyle.backgroundImage || '') && !(bodyBox && bodyBox.style.backgroundImage)) {
      paintGradient(ctx, 0, 0, viewport.width, viewport.height, htmlStyle.backgroundImage, !engine.perf.quality.gradients);
    } else {
      ctx.fillStyle = backdrop;
      ctx.fillRect(0, bandTop, viewport.width, Math.max(0, bandBottom - bandTop));
    }
  }

  function endPaintFrame(ctx, layoutResult, engine, opts) {
    const viewport = engine.viewport;
    ctx.restore();
    // 文档滚动条只在末带绘制，放在带裁剪之外以覆盖完整视口
    const docH = layoutResult.docHeight;
    if ((!opts || opts.isLast) && docH > viewport.height + 1) {
      paintScrollbar(ctx, viewport.width - 10, 0, 10, viewport.height, docH, viewport.height, false,
        engine.scrollY || 0);
    }
  }

  function render(ctx, layoutResult, engine, opts) {
    beginPaintFrame(ctx, layoutResult, engine, opts);
    engine._paintBand = opts ? { top: opts.bandTop, bottom: opts.bandBottom, isLast: !!opts.isLast } : null;
    paintBox(ctx, layoutResult.rootBox, -(engine.scrollX || 0), -(engine.scrollY || 0), engine, 0);
    engine._paintBand = null;
    endPaintFrame(ctx, layoutResult, engine, opts);
  }

  // 把富盒树按 DFS 前序展平成数组，下标即 CALLBACK.arg0
  // （与 C++ writeBoxes 输出顺序一致，P2 探针已逐盒验证）。
  function flattenBoxes(root) {
    const out = [];
    (function walk(b) {
      out.push(b);
      for (let i = 0; i < b.children.length; i++) walk(b.children[i]);
    })(root);
    return out;
  }

  // P3：执行 C++ 生成的扁平 op 列表到画布。
  // P3-0 阶段所有盒走 CALLBACK，等价于 render 调一次 paintBox(root)，像素零差异。
  // simple 祖先不产生绘制期偏移（position/translate/sticky/overflow 均归 complex），
  // 故所有 CALLBACK 统一使用文档级偏移 (-scrollX, -scrollY)。
  function applyDisplayList(ctx, layoutResult, engine, ops, opts) {
    beginPaintFrame(ctx, layoutResult, engine, opts);
    engine._paintBand = opts ? { top: opts.bandTop, bottom: opts.bandBottom, isLast: !!opts.isLast } : null;
    const offX = -(engine.scrollX || 0);
    const offY = -(engine.scrollY || 0);
    const flat = flattenBoxes(layoutResult.rootBox);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      switch (op.kind) {
        case OP_CALLBACK: {
          const box = flat[op.arg0];
          if (box) paintBox(ctx, box, offX, offY, engine, 0);
          break;
        }
        case OP_FILL_RECT: {
          // 颜色与几何均取自 JS 富盒（与 paintBackgroundAndBorder 同一数据源）→ 逐像素一致。
          // arg1：0=背景，1=top，2=right，3=bottom，4=left。
          const box = flat[op.arg0];
          if (!box) break;
          const s = box.style;
          let color = null;
          let rx = box.x, ry = box.y, rw = box.w, rh = box.h;
          if (op.arg1 === 0) {
            color = s.backgroundColor;
          } else {
            const edge = op.arg1 === 1 ? s.border.top
                     : op.arg1 === 2 ? s.border.right
                     : op.arg1 === 3 ? s.border.bottom
                     : s.border.left;
            color = edge.color;
            const ew = edge.width || 0;
            if (op.arg1 === 1) { ry = box.y; rh = ew; }                  // top
            else if (op.arg1 === 3) { ry = box.y + box.h - ew; rh = ew; } // bottom
            else if (op.arg1 === 4) { rw = ew; }                          // left
            else { rx = box.x + box.w - ew; rw = ew; }                    // right
          }
          if (!color || color === 'transparent') break;
          ctx.fillStyle = color;
          ctx.fillRect(rx + offX, ry + offY, rw, rh);
          break;
        }
        case OP_FILL_TEXT: {
          // 复用 paintTextFragment：遍历该盒 lines 中所有非空文本片段，
          // 与 paintBox 的文字循环（kind==='text' && !isSpace）完全一致 → 像素一致。
          const box = flat[op.arg0];
          if (!box || !box.lines) break;
          for (let li = 0; li < box.lines.length; li++) {
            const ln = box.lines[li];
            if (!ln.fragments) continue;
            for (let fi = 0; fi < ln.fragments.length; fi++) {
              const frag = ln.fragments[fi];
              if (frag.kind === 'text' && !frag.isSpace) paintTextFragment(ctx, frag, offX, offY, engine._paintBand);
            }
          }
          break;
        }
        // P3-1：PUSH_CLIP / POP 在此执行
        default:
          break;
      }
    }
    engine._paintBand = null;
    endPaintFrame(ctx, layoutResult, engine, opts);
  }

  // 仅处理 translate 类变换：作为视觉偏移，不建立新的包含块
  function boxTranslate(box) {
    const visual = global.Aurora.Visual;
    if (visual && visual.boxTranslate) return visual.boxTranslate(box);
    const t = box.style && box.style.translate;
    if (!t) return null;
    return { x: translateValue(t.x, box.w), y: translateValue(t.y, box.h) };
  }

  function translateValue(value, base) {
    if (value == null) return 0;
    const v = String(value).trim();
    if (!v) return 0;
    if (v.charAt(v.length - 1) === '%') {
      const n = parseFloat(v);
      return isNaN(n) ? 0 : n / 100 * base;
    }
    const n = parseFloat(v);
    return isNaN(n) ? 0 : n;
  }

  // 取子树中最大的显式 z-index，近似 CSS 非层叠上下文子树的绘制层级
  function effectiveZ(box) {
    const visual = global.Aurora.Visual;
    if (visual && visual.effectiveZ) return visual.effectiveZ(box);
    if (box._effZ != null) return box._effZ;
    let z = 0;
    const raw = box.style && box.style.zIndex;
    const pos = box.style && box.style.position;
    // z-index 仅对定位元素生效
    if ((pos === 'relative' || pos === 'absolute' || pos === 'fixed' || pos === 'sticky') &&
        raw != null && raw !== 'auto') {
      const n = parseInt(raw, 10);
      if (!isNaN(n)) z = n;
    }
    if (box.children) for (let i = 0; i < box.children.length; i++) z = Math.max(z, effectiveZ(box.children[i]));
    box._effZ = z;
    return z;
  }

  // 传统「视觉隐藏」写法：clip: rect(0 0 0 0) + 1px 尺寸，或 clip-path 全裁
  function isVisuallyHidden(box) {
    const visual = global.Aurora.Visual;
    if (visual && visual.isVisuallyHidden) return visual.isVisuallyHidden(box);
    const s = box.style;
    if (!s || !box.element) return false;
    if (s.clip && /rect/i.test(s.clip)) {
      const nums = String(s.clip).match(/-?[\d.]+/g) || [];
      if (nums.length >= 4 && nums.every(function (n) { return Math.abs(parseFloat(n)) <= 1; })) return true;
    }
    if (s.clipPath && /inset\(\s*(50|100)%|circle\(\s*0|polygon\(\s*0(px|%)?\s+0/i.test(s.clipPath)) return true;
    if ((box.w <= 1 || box.h <= 1) && (s.overflowX === 'hidden' || s.overflowY === 'hidden') &&
        s.position !== 'static' && !box.anonymous) return true;
    return false;
  }

  // 解析 top/right/bottom/left 为像素值，auto/无效返回 null
  function resolveStickyInset(value, base, style, viewport) {
    if (value == null) return null;
    const v = String(value).trim();
    if (!v || v === 'auto') return null;
    if (v.slice(-2) === 'px') { const n = parseFloat(v); return isNaN(n) ? null : n; }
    if (v.slice(-1) === '%') { const n = parseFloat(v); return isNaN(n) ? null : n / 100 * base; }
    if (v.slice(-2) === 'em') { const n = parseFloat(v); return isNaN(n) ? null : n * (style.fontSize || 16); }
    if (v.slice(-3) === 'rem') { const n = parseFloat(v); return isNaN(n) ? null : n * 16; }
    if (v.slice(-2) === 'vh') { const n = parseFloat(v); return isNaN(n) ? null : n / 100 * viewport.height; }
    if (v.slice(-2) === 'vw') { const n = parseFloat(v); return isNaN(n) ? null : n / 100 * viewport.width; }
    const n = parseFloat(v);
    return isNaN(n) ? null : n;
  }

  // 计算 position:sticky 的绘制偏移（纯视觉偏移，不改变布局坐标）
  // 思路：在页面坐标系下，让元素贴住滚动视口的 inset 边，并用包含块钳制，最终差值即为屏幕偏移
  function computeStickyOffset(box, engine) {
    const visual = global.Aurora.Visual;
    if (visual && visual.stickyOffset) {
      const result = visual.stickyOffset(box, engine);
      return { dx: result.x || 0, dy: result.y || 0 };
    }
    const s = box.style;
    if (!s) return { dx: 0, dy: 0 };
    let dx = 0, dy = 0;
    // 包含块：最近的非匿名祖先盒（用于钳制，防止元素滚出其所在块）
    let cb = box.parent;
    while (cb && cb.anonymous) cb = cb.parent;
    if (!cb) return { dx: 0, dy: 0 };
    const vp = engine.viewport || { width: 0, height: 0 };

    // 纵向吸附：找最近的可纵向滚动祖先，否则用文档视口
    let vScroll = null;
    let p = box.parent;
    while (p) {
      if ((p.style && (p.style.overflowY === 'auto' || p.style.overflowY === 'scroll')) &&
          (p.scrollH || 0) > (p.contentH || 0) + 1) { vScroll = p; break; }
      p = p.parent;
    }
    const topVal = resolveStickyInset(s.top, cb.h, s, vp);
    const botVal = resolveStickyInset(s.bottom, cb.h, s, vp);
    if (topVal != null || botVal != null) {
      let visTop, visBot;
      if (vScroll) { visTop = vScroll.contentY + (vScroll.scrollY || 0); visBot = visTop + vScroll.contentH; }
      else { visTop = engine.scrollY || 0; visBot = visTop + vp.height; }
      const natural = box.y;
      const cbTop = cb.y, cbBot = cb.y + cb.h;
      let stuck = natural;
      if (topVal != null) {
        stuck = Math.max(stuck, visTop + topVal);
        stuck = Math.min(stuck, cbBot - box.h);
        stuck = Math.max(stuck, cbTop);
      }
      if (botVal != null) {
        stuck = Math.min(stuck, visBot - botVal - box.h);
        stuck = Math.max(stuck, cbTop);
        stuck = Math.min(stuck, cbBot - box.h);
      }
      dy = stuck - natural;
    }

    // 横向吸附：同理
    let hScroll = null;
    let q = box.parent;
    while (q) {
      if ((q.style && (q.style.overflowX === 'auto' || q.style.overflowX === 'scroll')) &&
          (q.scrollW || 0) > (q.contentW || 0) + 1) { hScroll = q; break; }
      q = q.parent;
    }
    const leftVal = resolveStickyInset(s.left, cb.w, s, vp);
    const rightVal = resolveStickyInset(s.right, cb.w, s, vp);
    if (leftVal != null || rightVal != null) {
      let visL, visR;
      if (hScroll) { visL = hScroll.contentX + (hScroll.scrollX || 0); visR = visL + hScroll.contentW; }
      else { visL = engine.scrollX || 0; visR = visL + vp.width; }
      const natural = box.x;
      const cbL = cb.x, cbR = cb.x + cb.w;
      let stuck = natural;
      if (leftVal != null) {
        stuck = Math.max(stuck, visL + leftVal);
        stuck = Math.min(stuck, cbR - box.w);
        stuck = Math.max(stuck, cbL);
      }
      if (rightVal != null) {
        stuck = Math.min(stuck, visR - rightVal - box.w);
        stuck = Math.max(stuck, cbL);
        stuck = Math.min(stuck, cbR - box.w);
      }
      dx = stuck - natural;
    }
    return { dx: dx, dy: dy };
  }

  function paintBox(ctx, box, offX, offY, engine, depth) {
    if (!box) return;
    if (box.type === 'br') return;
    if (isVisuallyHidden(box)) return;

    const visual = global.Aurora.Visual;
    let tx = 0, ty = 0, x, y;
    if (visual && visual.offset) {
      const displayed = visual.offset(box, engine);
      offX = displayed.x;
      offY = displayed.y;
      x = box.x + offX;
      y = box.y + offY;
    } else {
      if (box.fixed && box.element) {
        // 固定定位：使用视口坐标
        offX = 0;
        offY = 0;
      }
      if (box.style && box.style.position === 'sticky') {
        // 吸附：仅在绘制期施加偏移，子树随之整体移动，布局坐标保持不变
        const so = computeStickyOffset(box, engine);
        offX += so.dx;
        offY += so.dy;
      }
      const tr = boxTranslate(box);
      tx = tr ? tr.x : 0;
      ty = tr ? tr.y : 0;
      x = box.x + offX + tx;
      y = box.y + offY + ty;
    }
    const vw = engine.viewport.width;
    const vh = engine.viewport.height;

    // 视口/绘制带裁剪（叶子节点；fixed 每带重画以保持层叠顺序）
    const band = engine._paintBand;
    const bandTop = band ? band.top : -2;
    const bandBottom = band ? band.bottom : vh + 2;
    if (!box.fixed && depth > 2 && box.children.length === 0 && !box.lines) {
      if (x + box.w < -2 || x > vw + 2 || y + box.h < bandTop || y > bandBottom) return;
    }

    ctx.save();
    if (box.style.opacity !== 1) {
      ctx.globalAlpha = Math.max(0, Math.min(1, ctx.globalAlpha * box.style.opacity));
    }

    if (box.style.visibility !== 'hidden') {
      if (!box.anonymous) paintBackgroundAndBorder(ctx, box, x, y, engine);
      paintListMarker(ctx, box, offX + tx, offY + ty);
      if (box.type === 'image') {
        if (box.element && box.element.tagName === 'svg') paintSvgBox(ctx, box, x, y);
        else paintImageBox(ctx, box, x, y, engine);
      }

      let clip = null;
      if (!box.anonymous && (box.style.overflowX !== 'visible' || box.style.overflowY !== 'visible')) {
        clip = {
          x: x + box.border.left,
          y: y + box.border.top,
          w: Math.max(0, box.w - box.border.left - box.border.right),
          h: Math.max(0, box.h - box.border.top - box.border.bottom)
        };
        ctx.save();
        ctx.beginPath();
        ctx.rect(clip.x, clip.y, clip.w, clip.h);
        ctx.clip();
      }

      const childOffX = offX + tx - (box.scrollX || 0);
      const childOffY = offY + ty - (box.scrollY || 0);
      // 所有定位元素（含 relative）都晚于流内内容绘制，按子树最大 z-index 排序
      const visualOrder = visual && visual.order ? visual.order(box) : null;
      const positioned = visualOrder ? visualOrder.positioned : [];
      const normal = visualOrder ? visualOrder.normal : [];
      if (!visualOrder) {
        for (let i = 0; i < box.children.length; i++) {
          const child = box.children[i];
          const pos = child.style.position;
          if (pos === 'absolute' || pos === 'fixed' || pos === 'relative' || pos === 'sticky') positioned.push(child);
          else normal.push(child);
        }
      }

      // 行内装饰先于文字
      if (box.lines && box.type !== 'inline') {
        for (let i = 0; i < box.lines.length; i++) {
          paintInlineDecorations(ctx, box.lines[i], childOffX, childOffY, band);
        }
      }

      for (let i = 0; i < normal.length; i++) {
        paintBox(ctx, normal[i], childOffX, childOffY, engine, depth + 1);
      }

      // 文字
      if (box.lines && box.type !== 'inline') {
        for (let i = 0; i < box.lines.length; i++) {
          const line = box.lines[i];
          for (let k = 0; k < line.fragments.length; k++) {
            const frag = line.fragments[k];
            if (frag.kind === 'text' && !frag.isSpace) {
              paintTextFragment(ctx, frag, childOffX, childOffY, band);
            }
          }
        }
      }

      // 表单控件
      if (box.type === 'control') {
        paintControl(ctx, box, x, y, engine);
      }

      // 定位元素（按 z-index）
      if (positioned.length) {
        positioned.sort(function (a, b) {
          return effectiveZ(a) - effectiveZ(b);
        });
        for (let i = 0; i < positioned.length; i++) {
          paintBox(ctx, positioned[i], offX + tx, offY + ty, engine, depth + 1);
        }
      }

      if (clip) {
        // 滚动条
        if (box.scrollH > box.contentH + 1 && (box.style.overflowY === 'auto' || box.style.overflowY === 'scroll')) {
          paintScrollbar(ctx, clip.x, clip.y, clip.w, clip.h, box.scrollH, box.contentH, false,
            box.scrollY || 0);
        }
        if (box.scrollW > box.contentW + 1 && (box.style.overflowX === 'auto' || box.style.overflowX === 'scroll')) {
          paintScrollbar(ctx, clip.x, clip.y, clip.w, clip.h, box.scrollW, box.contentW, true,
            box.scrollX || 0);
        }
        ctx.restore();
      }

      // 焦点环
      if (engine.focusElement === box.element && (box.type === 'control' || box.element)) {
        if (box.type === 'control' || (box.style.cursor === 'pointer')) {
          ctx.strokeStyle = 'rgba(26, 115, 232, 0.75)';
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, y + 1, Math.max(0, box.w - 2), Math.max(0, box.h - 2));
        }
      }
    }

    ctx.restore();
  }

  /* ---------------- 高亮选中盒（DevTools） ---------------- */

  function highlightBox(ctx, box, engine) {
    if (!box) return;
    const scrollX = engine.scrollX || 0;
    const scrollY = engine.scrollY || 0;
    const dpr = engine.dpr || 1;
    const canvas = ctx.canvas;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);

    const x = box.x - scrollX;
    const y = box.y - scrollY;

    // margin
    const m = box.margin || { top: 0, right: 0, bottom: 0, left: 0 };
    ctx.fillStyle = 'rgba(246, 178, 107, 0.35)';
    ctx.fillRect(x - m.left, y - m.top, box.w + m.left + m.right, box.h + m.top + m.bottom);

    // border
    const b = box.border || { top: 0, right: 0, bottom: 0, left: 0 };
    ctx.fillStyle = 'rgba(255, 229, 153, 0.6)';
    ctx.fillRect(x, y, box.w, box.h);

    // padding
    const p = box.padding || { top: 0, right: 0, bottom: 0, left: 0 };
    ctx.fillStyle = 'rgba(147, 196, 125, 0.55)';
    ctx.fillRect(x + b.left, y + b.top, box.w - b.left - b.right, box.h - b.top - b.bottom);

    // content
    ctx.fillStyle = 'rgba(111, 168, 220, 0.55)';
    ctx.fillRect(box.contentX - scrollX, box.contentY - scrollY, box.contentW, box.contentH);

    ctx.strokeStyle = 'rgba(47, 111, 237, 0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(box.contentX - scrollX + 0.5, box.contentY - scrollY + 0.5, box.contentW, box.contentH);

    const tag = box.element ? box.element.tagName.toLowerCase() : 'anon';
    ctx.font = '11px -apple-system, sans-serif';
    const label = tag + '  ' + Math.round(box.contentW) + ' × ' + Math.round(box.contentH);
    const tw = measureText(ctx, label);
    ctx.fillStyle = 'rgba(47, 111, 237, 0.92)';
    ctx.fillRect(box.contentX - scrollX, box.contentY - scrollY - 18, tw + 10, 17);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, box.contentX - scrollX + 5, box.contentY - scrollY - 5);
  }

  global.Aurora.Paint = {
    render: render,
    applyDisplayList: applyDisplayList,
    clearMeasureCache: clearMeasureCache,
    highlightBox: highlightBox,
    roundedRectPath: roundedRectPath
  };
})(window);
