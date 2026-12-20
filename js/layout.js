/* Aurora 内核 · 布局引擎：盒生成、块/行内/flex/表格/定位/滚动 */
(function (global) {
  'use strict';

  const Style = global.Aurora.Style;
  const Forms = global.Aurora.Forms || null;

  const INLINE_TYPES = { text: 1, inline: 1, 'inline-block': 1, image: 1, control: 1, br: 1 };
  const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3040-\u30ff\uac00-\ud7af]/;

  function isInlineLevel(box) {
    // 文本节点盒与匿名盒没有独立的 display（文本盒继承了父级的 display），
    // 这类盒子一律按 type 判定，否则会把文本误判为块级，导致行内排版崩塌。
    if (!box.element || box.anonymous) return !!INLINE_TYPES[box.type];
    // 元素盒以 computed display 为准：display:block / list-item / flex 等的
    // img / input 等替换元素应参与块级布局，这样其百分比高度才能拿到包含块的
    // 确定高度（修复 display:block 图片 height:100% 被解析成 0、object-fit 无盒可填）。
    const d = box.style && box.style.display;
    if (d === 'inline' || d === 'inline-block' || d === 'inline-flex' ||
        d === 'inline-grid' || d === 'inline-table') return true;
    if (d === 'block' || d === 'list-item' || d === 'flex' || d === 'grid' ||
        d === 'table' || d === 'table-row' || d === 'table-cell' ||
        d === 'table-row-group') return false;
    // 未识别的 display 回退到 type 判定，保持既有行为，降低回归风险
    return !!INLINE_TYPES[box.type];
  }

  function fontString(style) {
    return (style.fontStyle || 'normal') + ' ' + (style.fontWeight || 400) + ' ' +
      style.fontSize + 'px ' + (style.fontFamily || 'sans-serif');
  }

  function measureText(text, style, mctx) {
    if (!text) return 0;
    mctx.font = fontString(style);
    let w = mctx.measureText(text).width;
    if (style.letterSpacing) w += style.letterSpacing * text.length;
    if (style.wordSpacing) {
      let spaces = 0;
      for (let i = 0; i < text.length; i++) if (text[i] === ' ') spaces++;
      w += style.wordSpacing * spaces;
    }
    return w;
  }

  function transformText(text, style) {
    const t = style.textTransform;
    if (t === 'uppercase') return text.toUpperCase();
    if (t === 'lowercase') return text.toLowerCase();
    if (t === 'capitalize') return text.replace(/(^|\s)(\S)/g, function (m, a, b) { return a + b.toUpperCase(); });
    return text;
  }

  /* ---------------- 盒树构建 ---------------- */

  function newBox(type, element, style, parent) {
    const initialScrollX = element && isFinite(element._scrollX) ? Math.max(0, element._scrollX) : 0;
    const initialScrollY = element && isFinite(element._scrollY) ? Math.max(0, element._scrollY) : 0;
    const box = {
      type: type,
      element: element || null,
      style: style,
      parent: parent || null,
      children: [],
      anonymous: false,
      x: 0, y: 0, w: 0, h: 0,
      contentX: 0, contentY: 0, contentW: 0, contentH: 0,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      border: { top: 0, right: 0, bottom: 0, left: 0 },
      scrollW: 0, scrollH: 0,
      fixed: false,
      lines: null,
      marker: null,
      control: null,
      _maxW: null,
      _scrollX: initialScrollX,
      _scrollY: initialScrollY
    };
    // Engine wheel handling mutates box.scrollX/scrollY directly. Accessors make
    // those writes durable on the DOM element before the next full layout.
    Object.defineProperties(box, {
      scrollX: {
        enumerable: true,
        configurable: true,
        get: function () { return this._scrollX; },
        set: function (value) {
          const n = Number(value);
          this._scrollX = isFinite(n) ? Math.max(0, n) : 0;
          if (this.element) this.element._scrollX = this._scrollX;
        }
      },
      scrollY: {
        enumerable: true,
        configurable: true,
        get: function () { return this._scrollY; },
        set: function (value) {
          const n = Number(value);
          this._scrollY = isFinite(n) ? Math.max(0, n) : 0;
          if (this.element) this.element._scrollY = this._scrollY;
        }
      }
    });
    return box;
  }

  function createBoxForElement(el, parent, engine) {
    const style = el._style;
    if (!style || style.display === 'none' || style.display === 'contents') return null;

    let type = 'block';
    const tag = el.tagName;
    if (tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'audio') type = 'image';
    else if (tag === 'br') type = 'br';
    else if (tag === 'input' || tag === 'textarea' || tag === 'select') type = 'control';
    // 含元素子节点的 <button> 按普通容器布局，否则内部的 svg/img 图标会被丢弃；
    // 纯文本按钮仍走控件路径，保持既有外观。
    else if (tag === 'button' && !(el.children && el.children.some(function (c) { return c.nodeType === 1; }))) type = 'control';
    else {
      const d = style.display;
      if (d === 'inline') type = 'inline';
      else if (d === 'inline-block') type = 'inline-block';
      else if (d === 'flex') type = 'flex';
      else if (d === 'grid') type = 'grid';
      else if (d === 'table') type = 'table';
      else if (d === 'table-row') type = 'row';
      else if (d === 'table-cell') type = 'cell';
      else if (d === 'table-row-group') type = 'group';
      else type = 'block';
    }

    const box = newBox(type, el, style, parent);
    el._box = box;
    return box;
  }

  function createAnon(parent) {
    const box = newBox('block', null, parent.style, parent);
    box.anonymous = true;
    // 匿名盒只继承文字样式，不继承父级的盒模型与定位，
    // 否则父级的 margin / absolute 会让行内内容被错误压缩或跳过
    const clone = Object.create(parent.style);
    clone.display = 'block';
    clone.position = 'static';
    clone.float = 'none';
    clone.margin = { top: 0, right: 0, bottom: 0, left: 0 };
    clone.padding = { top: 0, right: 0, bottom: 0, left: 0 };
    clone.border = {
      top: { width: 0, style: 'none', color: 'transparent' },
      right: { width: 0, style: 'none', color: 'transparent' },
      bottom: { width: 0, style: 'none', color: 'transparent' },
      left: { width: 0, style: 'none', color: 'transparent' }
    };
    box.style = clone;
    return box;
  }

  // 文本盒只承载文字，不参与盒模型：若沿用父级 style，父级的 margin/padding 会被
  // marginX() 当成文本的固有宽度再计一次（典型如 .mnav 的 margin-right），
  // 造成 flex 项恒宽、容器被撑宽、最后一项换行。
  function textOnlyStyle(base) {
    if (!base) return base;
    const clone = Object.create(base);
    clone.margin = { top: 0, right: 0, bottom: 0, left: 0 };
    clone.padding = { top: 0, right: 0, bottom: 0, left: 0 };
    clone.border = {
      top: { width: 0, style: 'none', color: 'transparent' },
      right: { width: 0, style: 'none', color: 'transparent' },
      bottom: { width: 0, style: 'none', color: 'transparent' },
      left: { width: 0, style: 'none', color: 'transparent' }
    };
    return clone;
  }

  /* ---------------- 伪元素内容 ---------------- */

  function unescapeCssString(s) {
    return String(s).replace(/\\([0-9a-fA-F]{1,6}\s?|[\s\S])/g, function (m, g) {
      if (/^[0-9a-fA-F]/.test(g)) {
        const code = parseInt(g.trim(), 16);
        try { return String.fromCodePoint(code); } catch (e) { return ''; }
      }
      return g === '\n' ? '' : g;
    });
  }

  /** 解析 content：字符串、attr()、url()、counter() 的组合 */
  function parsePseudoContent(raw, el) {
    if (raw == null) return null;
    const s = String(raw).trim();
    if (!s || /^(none|normal)$/i.test(s)) return null;
    let text = '';
    let image = '';
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        i++;
        let buf = '';
        while (i < s.length && s[i] !== quote) {
          if (s[i] === '\\') { buf += s[i] + (s[i + 1] || ''); i += 2; continue; }
          buf += s[i++];
        }
        if (s[i] === quote) i++;
        text += unescapeCssString(buf);
        continue;
      }
      const rest = s.slice(i);
      let m = rest.match(/^url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/i);
      if (m) { image = (m[1] || m[2] || m[3] || '').trim(); i += m[0].length; continue; }
      m = rest.match(/^attr\(\s*([\w-]+)\s*(?:,\s*([^)]*))?\)/i);
      if (m) {
        const v = el && el.attributes ? el.attributes[m[1].toLowerCase()] : null;
        text += v != null ? v : (m[2] || '').trim();
        i += m[0].length;
        continue;
      }
      m = rest.match(/^(?:counter|counters)\([^)]*\)/i);
      if (m) { i += m[0].length; continue; }
      m = rest.match(/^[a-zA-Z_-][\w-]*/);
      if (m) { i += m[0].length; continue; }
      i++;
    }
    return { text: text, image: image };
  }

  function pseudoBoxType(display) {
    if (display === 'block') return 'block';
    if (display === 'flex') return 'flex';
    if (display === 'grid') return 'grid';
    if (display === 'table') return 'table';
    return 'inline-block';
  }

  function syntheticImage(src) {
    return { nodeType: 1, nodeName: 'IMG', tagName: 'img', attributes: { src: src }, children: [], classes: [], parent: null };
  }

  function buildChildren(box, engine) {
    if (!box.element) return;
    if (box.type === 'image' || box.type === 'control' || box.type === 'br') return;

    const wrap = box.type === 'block' || box.type === 'flex' || box.type === 'grid' || box.type === 'cell' ||
      box.type === 'inline-block' || box.type === 'group';
    const skipText = box.type === 'table' || box.type === 'row' || box.type === 'group';

    let run = null;
    const children = box.element.children;

    // display:contents 的元素不生成盒子，其子节点直接参与父级布局
    function addNode(node) {
      if (node.nodeType === 8) return;

      if (node.nodeType === 3) {
        if (skipText) return;
        if (!node.data) return;
        // flex 容器中纯空白文本不生成 flex 项
        if (box.type === 'flex' && !/\S/.test(node.data)) return;
        const textBox = newBox('text', null, textOnlyStyle(node._style || box.style), box);
        textBox.text = node.data;
        textBox.node = node;
        if (wrap) {
          if (!run) run = createAnon(box);
          run.children.push(textBox);
          textBox.parent = run;
        } else {
          box.children.push(textBox);
        }
        return;
      }

      if (node.nodeType !== 1) return;
      if (node._style && node._style.display === 'contents') {
        if (node._before) addPseudo(node._before);
        for (let k = 0; k < node.children.length; k++) addNode(node.children[k]);
        if (node._after) addPseudo(node._after);
        return;
      }
      const child = createBoxForElement(node, box, engine);
      if (!child) return;
      // CSS 规范：flex/grid 容器的在流子项一律 blockify（inline/inline-block → block）。
      // 否则行内级 flex 项虽经 layoutBlockLike 生成了文本行盒，但 paint 阶段按 type==='inline'
      // 跳过行盒绘制，且 flex 祖先不会像块级容器那样回收行内片段，导致文字静默丢失。
      if ((box.type === 'flex' || box.type === 'grid') &&
          (child.type === 'inline' || child.type === 'inline-block')) {
        child.type = 'block';
      }
      buildChildren(child, engine);

      // Flex/Grid 的元素子节点直接成为布局项，不能包进匿名行内盒。
      if (wrap && box.type !== 'flex' && box.type !== 'grid' && isInlineLevel(child)) {
        if (!run) run = createAnon(box);
        child.parent = run;
        run.children.push(child);
      } else {
        if (run) {
          box.children.push(run);
          run = null;
        }
        child.parent = box;
        box.children.push(child);
      }
    }

    // 伪元素 ::before / ::after 合成盒，作为元素的第一个 / 最后一个子盒参与布局
    function addPseudo(pseudoStyle) {
      if (!pseudoStyle || pseudoStyle.display === 'none') return;
      const content = parsePseudoContent(pseudoStyle.content, box.element);
      if (!content) return;
      let child;
      if (content.image && !content.text) {
        child = newBox('image', syntheticImage(content.image), pseudoStyle, box);
      } else {
        child = newBox(pseudoBoxType(pseudoStyle.display), null, pseudoStyle, box);
        const textBox = newBox('text', null, textOnlyStyle(pseudoStyle), child);
        textBox.text = content.text;
        child.children.push(textBox);
      }
      child.pseudoOf = box.element;
      // Flex/Grid 的元素子节点直接成为布局项，不能包进匿名行内盒。
      if (wrap && box.type !== 'flex' && box.type !== 'grid' && isInlineLevel(child)) {
        if (!run) run = createAnon(box);
        child.parent = run;
        run.children.push(child);
      } else {
        if (run) {
          box.children.push(run);
          run = null;
        }
        child.parent = box;
        box.children.push(child);
      }
    }

    if (box.element._before) addPseudo(box.element._before);
    for (let i = 0; i < children.length; i++) addNode(children[i]);
    if (box.element._after) addPseudo(box.element._after);

    if (run) box.children.push(run);

    // 移除只包含空白的匿名块（块之间的换行等）
    if (wrap) {
      box.children = box.children.filter(function (c) {
        if (!c.anonymous) return true;
        let hasContent = false;
        for (let k = 0; k < c.children.length; k++) {
          const ch = c.children[k];
          if (ch.type !== 'text') { hasContent = true; break; }
          if (ch.text && ch.text.trim() !== '') { hasContent = true; break; }
        }
        return hasContent;
      });
    }
  }

  /* ---------------- 长度与边距 ---------------- */

  function len(value, base, style, ctx) {
    if (value == null) return null;
    return Style.resolveLength(value, {
      base: base,
      fontSize: style.fontSize,
      rootFontSize: ctx.rootFontSize,
      viewport: ctx.viewport
    });
  }

  function edgeValue(value, base, style, ctx) {
    if (value == null) return { auto: false, px: 0 };
    const v = String(value).trim();
    if (!v) return { auto: false, px: 0 };
    if (v === 'auto') return { auto: true, px: 0 };
    const px = len(v, base, style, ctx);
    return { auto: false, px: px == null ? 0 : px };
  }

  function resolveEdges(style, base, ctx) {
    const m = {}, p = {}, b = {};
    const sides = ['top', 'right', 'bottom', 'left'];
    for (let i = 0; i < sides.length; i++) {
      const side = sides[i];
      m[side] = edgeValue(style.margin[side], base, style, ctx);
      const pad = len(style.padding[side], base, style, ctx);
      p[side] = Math.max(0, pad == null ? 0 : pad);
      b[side] = style.border[side].width || 0;
    }
    return { m: m, p: p, b: b };
  }

  /* ---------------- 文本宽度 ---------------- */

  function maxLineWidth(text, style, mctx, whiteSpace) {
    const ws = whiteSpace || style.whiteSpace;
    const t = transformText(text, style);
    if (ws === 'pre' || ws === 'pre-wrap') {
      let max = 0;
      const lines = t.split('\n');
      for (let i = 0; i < lines.length; i++) max = Math.max(max, measureText(lines[i], style, mctx));
      return max;
    }
    const collapsed = t.replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '');
    return measureText(collapsed, style, mctx);
  }

  /* ---------------- 固有宽度 ---------------- */

  function paddingHorizontal(style, ctx, base) {
    const pads = resolveEdges(style, base == null ? ctx.viewport.width : base, ctx);
    return pads.p.left + pads.p.right + pads.b.left + pads.b.right;
  }

  function controlInfo(box, ctx) {
    const Forms = global.Aurora.Forms;
    const el = box.element;
    const tag = el.tagName;
    const attrs = el.attributes || {};
    const type = tag === 'input' ? (attrs.type || 'text').toLowerCase() : tag;
    let label = '';
    const formText = Forms && typeof Forms.textValue === 'function' ? Forms.textValue(el) : null;
    if (tag === 'input') {
      if (type === 'checkbox' || type === 'radio') label = '';
      else if (type === 'submit') label = attrs.value || 'Submit';
      else if (type === 'reset') label = attrs.value || 'Reset';
      else if (type === 'button') label = attrs.value || '';
      else label = formText != null ? String(formText) : (el._value != null ? el._value : (attrs.value || ''));
    } else if (tag === 'button') {
      label = formText != null ? String(formText) : (el._value != null ? el._value : textOf(el));
    } else if (tag === 'textarea') {
      label = formText != null ? String(formText) : (el._value != null ? el._value : textOf(el));
    } else if (tag === 'select') {
      label = selectedOptionText(el);
    }
    return {
      tag: tag,
      type: type,
      label: label,
      placeholder: attrs.placeholder || '',
      checked: el._checked != null ? el._checked : (type === 'checkbox' || type === 'radio' ? 'checked' in attrs : false),
      labelWidth: measureText(label, box.style, ctx.mctx)
    };
  }

  function textOf(el) {
    let s = '';
    for (let i = 0; i < el.children.length; i++) {
      const c = el.children[i];
      if (c.nodeType === 3) s += c.data;
      else if (c.nodeType === 1) s += textOf(c);
    }
    return s;
  }

  function selectedOptionText(el) {
    const Forms = global.Aurora.Forms;
    if (Forms && typeof Forms.selectedOption === 'function') {
      const selected = Forms.selectedOption(el);
      if (selected != null) {
        if (typeof selected === 'string') return selected;
        if (selected.text != null) return String(selected.text);
        if (selected.label != null) return String(selected.label);
        if (selected.element) return textOf(selected.element);
      }
    }
    const options = [];
    function walk(node) {
      for (let i = 0; i < node.children.length; i++) {
        const c = node.children[i];
        if (c.nodeType !== 1) continue;
        if (c.tagName === 'option') options.push(c);
        else walk(c);
      }
    }
    walk(el);
    if (!options.length) return '';
    let index = Number.isInteger(el._selectedIndex) ? el._selectedIndex : -1;
    if (index < 0) {
      index = options.findIndex(function (option) {
        return option._selected === true || ('selected' in (option.attributes || {}));
      });
    }
    if (index < 0) index = 0;
    return textOf(options[Math.max(0, Math.min(options.length - 1, index))]);
  }

  function intrinsicControlWidth(box, ctx) {
    const info = controlInfo(box, ctx);
    const s = box.style;
    const pads = resolveEdges(s, ctx.viewport.width, ctx);
    const padH = pads.p.left + pads.p.right + pads.b.left + pads.b.right;
    let w;
    if (info.type === 'hidden') return 0;
    if (info.type === 'checkbox' || info.type === 'radio') w = 13;
    else if (info.tag === 'button' || info.type === 'submit' || info.type === 'button' || info.type === 'reset') {
      w = info.labelWidth + 18;
    } else if (info.tag === 'select') w = info.labelWidth + 28;
    else if (info.tag === 'textarea') w = 200;
    else w = 170;
    return w + padH;
  }

  // 内联 SVG 的固有尺寸：属性提供尺寸，viewBox 提供比例；无尺寸时使用默认尺寸约束。
  // cbW/cbH 为包含块尺寸；未知时百分比属性按 auto 处理。
  function svgSize(el, cbW, cbH, ctx) {
    const a = (el && el.attributes) || {};
    const num = function (v, base) {
      if (v == null) return null;
      const s = String(v).trim();
      const pm = /^(-?(?:\d+\.?\d*|\.\d+))%$/.exec(s);
      if (pm) {
        // 百分比宽度属性按包含块解析；包含块不定（固有尺寸场景）时视为 auto
        if (base == null || !isFinite(base) || base <= 0) return null;
        return parseFloat(pm[1]) / 100 * base;
      }
      if (/%$/.test(s)) return null;
      const n = Style.resolveLength(s, {
        base: base, fontSize: el._style ? el._style.fontSize : 16,
        rootFontSize: ctx.rootFontSize, viewport: ctx.viewport
      });
      return n != null && isFinite(n) && n >= 0 ? n : null;
    };
    let vb = null;
    const raw = a.viewBox || a.viewbox;
    if (raw) {
      const p = String(raw).trim().split(/[\s,]+/).map(parseFloat);
      if (p.length === 4 && p.every(function (n) { return isFinite(n); }) && p[2] > 0 && p[3] > 0) {
        vb = { x: p[0], y: p[1], w: p[2], h: p[3] };
      }
    }
    let w = num(a.width, cbW);
    let h = num(a.height, cbH);
    const ratio = vb ? vb.w / vb.h : 0;
    if (w == null && h == null) {
      // viewBox 只提供比例；无固有尺寸时在默认 300×150 矩形中等比容纳。
      w = ratio ? Math.min(300, 150 * ratio) : 300;
      h = ratio ? w / ratio : 150;
    } else {
      if (w == null) w = ratio ? h * ratio : 300;
      if (h == null) h = ratio ? w / ratio : 150;
    }
    return { w: w, h: h, vb: vb };
  }

  // 媒体替换元素：宽高属性优先，其次原生播放器回报的视频尺寸，最后是 HTML 默认 300×150（音频控件 300×32）
  function mediaSize(el) {
    const a = el.attributes || {};
    const media = el._media || {};
    const audio = el.tagName === 'audio';
    const nw = !audio && media.videoWidth > 0 ? media.videoWidth : 300;
    const nh = !audio && media.videoHeight > 0 ? media.videoHeight : (audio ? 32 : 150);
    const aw = parseFloat(a.width), ah = parseFloat(a.height);
    if (aw > 0 && ah > 0) return { w: aw, h: ah };
    if (aw > 0) return { w: aw, h: aw * nh / nw };
    if (ah > 0) return { w: ah * nw / nh, h: ah };
    return { w: nw, h: nh };
  }

  function imageDimensions(box, cb, ctx, opts) {
    const s = box.style;
    const el = box.element;
    const nat = el && el.tagName === 'svg' ? svgSize(el, cb.w, cb.h, ctx) :
      el && (el.tagName === 'video' || el.tagName === 'audio') ? mediaSize(el) :
      ctx.engine.getImageSize(ctx.engine.imageSourceOf(el), el);
    const edges = resolveEdges(s, cb.w, ctx);
    const extraW = edges.p.left + edges.p.right + edges.b.left + edges.b.right;
    const extraH = edges.p.top + edges.p.bottom + edges.b.top + edges.b.bottom;
    const bs = s.boxSizing === 'border-box';
    function dimension(value, base, extra) {
      if (!value || value === 'auto' || value === 'none') return null;
      const n = len(value, base, s, ctx);
      return n == null ? null : Math.max(0, n - (bs ? extra : 0));
    }
    let w = opts.forcedContentWidth != null ? Math.max(0, opts.forcedContentWidth) : dimension(s.width, cb.w, extraW);
    let h = opts.forcedContentHeight != null ? Math.max(0, opts.forcedContentHeight) : dimension(s.height, cb.h, extraH);
    const autoW = w == null, autoH = h == null;
    const naturalRatio = nat && nat.w > 0 && nat.h > 0 ? nat.w / nat.h : 0;
    const ratio = /\bauto\b/.test(s.aspectRatio || '') ?
      (naturalRatio || aspectRatioValue(s.aspectRatio)) : (aspectRatioValue(s.aspectRatio) || naturalRatio);
    if (autoW && autoH) {
      w = nat ? nat.w : 0;
      h = ratio && w ? w / ratio : (nat ? nat.h : 0);
    } else if (autoH) h = ratio ? w / ratio : (nat ? nat.h : 0);
    else if (autoW) w = ratio ? h * ratio : (nat ? nat.w : 0);

    const minW = dimension(s.minWidth, cb.w, extraW) || 0;
    const minH = dimension(s.minHeight, cb.h, extraH) || 0;
    const rawMaxW = dimension(s.maxWidth, cb.w, extraW);
    const rawMaxH = dimension(s.maxHeight, cb.h, extraH);
    const maxW = Math.max(minW, rawMaxW == null ? Infinity : rawMaxW);
    const maxH = Math.max(minH, rawMaxH == null ? Infinity : rawMaxH);
    const boundW = function (n) { return Math.max(minW, Math.min(maxW, n)); };
    const boundH = function (n) { return Math.max(minH, Math.min(maxH, n)); };
    if (ratio && autoW && autoH && w > 0 && h > 0) {
      const low = Math.max(minW / w, minH / h);
      const high = Math.min(maxW / w, maxH / h);
      if (low <= high) {
        const scale = Math.max(low, Math.min(high, 1));
        w *= scale; h *= scale;
      } else { w = boundW(w); h = boundH(h); }
    } else if (ratio && autoH && !autoW) {
      w = boundW(w); h = boundH(w / ratio);
    } else if (ratio && autoW && !autoH) {
      h = boundH(h); w = boundW(h * ratio);
    } else { w = boundW(w); h = boundH(h); }
    return { w: w, h: h };
  }

  function isOutOfFlowChild(child) {
    // 匿名盒继承父级 style，不能因父级是绝对定位就被当作脱离文档流跳过
    return !child.anonymous &&
      (child.style.position === 'absolute' || child.style.position === 'fixed');
  }

  // cbW 为包含块宽度；固有尺寸计算中未知的百分比保持未确定，不借用视口宽度。
  // forceAuto：按「宽度为 auto」求内容尺寸（flex 自动最小尺寸需要忽略该项自身的定宽指定），且不写缓存
  function maxContentWidth(box, ctx, cbW, forceAuto) {
    const pctBase = cbW != null ? cbW : null;
    const s = box.style;
    if (!forceAuto && box._maxW != null && box._maxWBase === pctBase) return box._maxW;
    // 百分比内边距/外边距同样只允许相对包含块；包含块不定宽时按 0 处理，绝不借用视口
    const padPct = pctBase == null ? 0 : pctBase;
    const pads = resolveEdges(s, padPct, ctx);
    const padH = pads.p.left + pads.p.right + pads.b.left + pads.b.right;
    // 子元素的包含块是本盒的内容宽：本盒有定宽指定时可解析，否则求固有尺寸时视为未确定
    let childBase = null;
    if (!forceAuto && s.width && s.width !== 'auto') {
      const wp0 = len(s.width, pctBase, s, ctx);
      if (wp0 != null) childBase = Math.max(0, s.boxSizing === 'border-box' ? wp0 - padH : wp0);
    }
    const childPadPct = childBase == null ? 0 : childBase;
    // 子盒的外边距会计入父级固有宽度（shrink-to-fit 时必须有足够空间容纳 margin）
    function marginX(child) {
      const e = resolveEdges(child.style, childPadPct, ctx);
      return (e.m.left.auto ? 0 : e.m.left.px) + (e.m.right.auto ? 0 : e.m.right.px);
    }
    let width;
    // 定宽 grid（如 .icon-btn）的最大内容宽度应取自身宽度，而不是内部图标的固有宽。
    if (box.type === 'grid' && !forceAuto && s.width && s.width !== 'auto') {
      const gw = len(s.width, pctBase, s, ctx);
      if (gw != null) {
        width = s.boxSizing === 'border-box' ? gw : gw + padH;
        box._maxWBase = pctBase;
        box._maxW = Math.max(0, width);
        return Math.max(0, width);
      }
    }

    if (box.type === 'text') {
      width = maxLineWidth(box.text, box.style, ctx.mctx);
    } else if (box.type === 'image') {
      let size;
      if (forceAuto) {
        // 内容尺寸忽略自身定宽：直接取图片/SVG/媒体的自然宽
        const el = box.element;
        const nat = el && el.tagName === 'svg' ? svgSize(el, null, null, ctx) :
          el && (el.tagName === 'video' || el.tagName === 'audio') ? mediaSize(el) :
          ctx.engine.getImageSize(ctx.engine.imageSourceOf(el), el);
        size = { w: nat ? nat.w : 0 };
      } else {
        size = imageDimensions(box, { w: pctBase, h: null }, ctx, {});
      }
      width = size.w + padH;
    } else if (box.type === 'control') {
      const wp = !forceAuto && s.width && s.width !== 'auto' ? len(s.width, pctBase, s, ctx) : null;
      if (wp != null) width = (s.boxSizing === 'border-box' ? wp : wp + padH);
      else width = intrinsicControlWidth(box, ctx);
    } else if (box.type === 'table') {
      const cols = tableColumns(box, ctx);
      const spacing = tableSpacing(s);
      width = cols.widths.reduce(function (a, b) { return a + b; }, 0) +
        spacing * (cols.widths.length + 1) + padH;
    } else if (box.type === 'grid') {
      const gap = gapValue(s, true, ctx);
      const tracks = gridTrackList(s.gridTemplateColumns);
      const n = Math.max(1, tracks.length);
      // 逐列取最大内容宽
      const perCol = [];
      let idx = 0;
      for (let i = 0; i < box.children.length; i++) {
        const child = box.children[i];
        if (isOutOfFlowChild(child)) continue;
        const c = idx % n;
        perCol[c] = Math.max(perCol[c] || 0, maxContentWidth(child, ctx, childBase) + marginX(child));
        idx++;
      }
      let total = 0;
      for (let i = 0; i < n; i++) total += perCol[i] || 0;
      total += gap * (n - 1);
      width = total + padH;
    } else if (!forceAuto && s.width && s.width !== 'auto' && len(s.width, pctBase, s, ctx) != null) {
      const wp = len(s.width, pctBase, s, ctx);
      width = s.boxSizing === 'border-box' ? wp : wp + padH;
    } else {
      let inlineSum = 0;
      let blockMax = 0;
      for (let i = 0; i < box.children.length; i++) {
        const child = box.children[i];
        if (isOutOfFlowChild(child)) continue;
        const cw = maxContentWidth(child, ctx, childBase) + marginX(child);
        if (isInlineLevel(child)) inlineSum += cw;
        else blockMax = Math.max(blockMax, cw);
      }
      let content = Math.max(inlineSum, blockMax);
      if (box.type === 'flex') {
        const dir = s.flexDirection || 'row';
        if (dir.indexOf('row') === 0) {
          content = 0;
          let count = 0;
          for (let i = 0; i < box.children.length; i++) {
            const child = box.children[i];
            if (isOutOfFlowChild(child)) continue;
            content += maxContentWidth(child, ctx, childBase) + marginX(child);
            count++;
          }
          // 行方向 flex 的固有宽度必须包含列间距，否则定宽图标按钮会被压缩。
          if (count > 1) content += gapValue(s, true, ctx) * (count - 1);
        }
      }
      width = content + padH;
    }

    if (!forceAuto) {
      box._maxWBase = pctBase;
      box._maxW = Math.max(0, width);
    }
    return Math.max(0, width);
  }

  function tableSpacing(style) {
    if (style.borderCollapse === 'collapse') return 0;
    const raw = String(style.borderSpacing || '2px').trim().split(/\s+/);
    return parseFloat(raw[0]) || 0;
  }

  /* ---------------- 布局入口 ---------------- */

  const BLOCKISH_DISPLAY = {
    block: true, flex: true, grid: true, table: true, 'list-item': true,
    'table-row': true, 'table-cell': true, 'table-row-group': true
  };

  function blockifyInlineWrappers(rootEl) {
    (function walk(el) {
      for (let i = 0; i < el.children.length; i++) {
        const child = el.children[i];
        if (child.nodeType !== 1) continue;
        const st = child._style;
        if (st && st.display === 'inline') {
          for (let k = 0; k < child.children.length; k++) {
            const g = child.children[k];
            if (g.nodeType === 1 && g._style && BLOCKISH_DISPLAY[g._style.display]) {
              st.display = 'block';
              break;
            }
          }
        }
        walk(child);
      }
    })(rootEl);
  }

  function layout(doc, engine) {
    const t0 = performance.now();
    const viewport = engine.viewport;
    const rootEl = doc.documentElement;
    if (!rootEl || !rootEl._style) return null;
    const formAPI = global.Aurora.Forms;
    if (formAPI && typeof formAPI.initialize === 'function') formAPI.initialize(doc);

    const ctx = {
      engine: engine,
      viewport: viewport,
      mctx: engine.measureCtx,
      rootFontSize: rootEl._style.fontSize || 16
    };

    // 行内元素包裹块级子元素时（CSS 的 block-in-inline），按块级处理，避免内容被压成 0 宽
    blockifyInlineWrappers(rootEl);

    const rootBox = createBoxForElement(rootEl, null, engine);
    if (!rootBox) return null;
    buildChildren(rootBox, engine);

    layoutBox(rootBox, { x: 0, y: 0, w: viewport.width, h: viewport.height }, ctx, {});
    processAbsolutes(rootBox, ctx);

    finalizeScroll(rootBox);
    const result = makeResult(rootBox, doc, engine, ctx, t0);
    result.mode = 'full';
    result.incremental = { used: false, reason: null, visited: result.boxCount, reused: 0, scanned: 0, shifted: 0 };
    return result;
  }

  function countBoxes(box) {
    let n = 1;
    for (let i = 0; i < box.children.length; i++) n += countBoxes(box.children[i]);
    return n;
  }

  // 初始增量子集：独立块流 + 纯文本/inline 叶子格式化上下文。
  // 不支持 Flex/Grid/table、替换/固有尺寸、float、定位、相对长度/百分比高度。
  function incrementalEligibility(box) {
    const s = box.style || {};
    if (!box.anonymous && s.position && s.position !== 'static') return 'positioned-flow';
    if (!box.anonymous && s.float && s.float !== 'none') return 'float-flow';
    if (!/^(block|text|inline|br)$/.test(box.type)) return 'unsupported-box:' + box.type;
    if (box.element && (box.element._before || box.element._after)) return 'generated-content';
    const lengths = ['width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight'];
    for (let i = 0; i < lengths.length; i++) {
      const value = s[lengths[i]];
      if (value != null && value !== '' && !/^(auto|none|normal)$/.test(value) &&
          !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/.test(String(value))) return 'relative-or-intrinsic-size';
    }
    for (let i = 0; i < box.children.length; i++) {
      const reason = incrementalEligibility(box.children[i]);
      if (reason) return reason;
    }
    return null;
  }

  function metricStamp(engine) {
    // 宿主必须在字体测量发生变化时递增 fontVersion（或 metricVersion）。
    return [engine.viewport.width, engine.viewport.height, engine.fontVersion || 0,
      engine.metricVersion || 0, engine.docGen || 0].join('|');
  }

  function layoutMetadata(result, doc, engine) {
    const nodes = new Map(), elements = new Map();
    function remember(node) {
      nodes.set(node, {
        parent: node.parent,
        children: (node.children || []).slice(),
        data: node.nodeType === 3 ? node.data : null,
        attributes: node.nodeType === 1 ? JSON.stringify(node.attributes || {}) : null,
        style: node._style ? JSON.stringify(node._style) : null,
        before: node._before ? JSON.stringify(node._before) : null,
        after: node._after ? JSON.stringify(node._after) : null
      });
      for (let i = 0; node.children && i < node.children.length; i++) remember(node.children[i]);
    }
    remember(doc.documentElement);
    (function boxes(box) {
      if (box.element) elements.set(box.element, box);
      for (let i = 0; i < box.children.length; i++) boxes(box.children[i]);
    })(result.rootBox);
    result._incrementalState = {
      doc: doc, stamp: metricStamp(engine), measureCtx: engine.measureCtx,
      nodes: nodes, elements: elements, reason: incrementalEligibility(result.rootBox)
    };
    return result;
  }

  function incrementalFallback(doc, engine, reason, scanned) {
    const result = layout(doc, engine);
    if (result) {
      result.incremental = { used: false, reason: reason, visited: result.boxCount, reused: 0, scanned: scanned || 0, shifted: 0 };
      result.mode = 'full';
      result.fallback = { reason: reason };
    }
    return result;
  }

  /*
   * 真正的有界布局复用：检查依赖后，只重建 dirty 子树；沿祖先路径重算块流，
   * 干净兄弟直接复用原盒（高度变化只平移）。返回新 result，原盒按约定原地更新。
   * 宿主在调用前取消渐进绘制，并在最终帧完成前禁止命中旧帧；invalidate WASM/DL。
   * scanned 单独记录依赖验证开销；visited 是实际重排的唯一盒数，shifted 是平移盒数。
   */
  function incremental(previous, doc, engine, dirtyElements) {
    const started = performance.now();
    const state = previous && previous._incrementalState;
    if (!state || state.doc !== doc || previous.rootBox.element !== doc.documentElement) return incrementalFallback(doc, engine, 'document-mismatch');
    if (state.stamp !== metricStamp(engine) || state.measureCtx !== engine.measureCtx) return incrementalFallback(doc, engine, 'viewport-font-or-document-version');
    if (state.reason) return incrementalFallback(doc, engine, state.reason);
    const input = dirtyElements ? Array.from(dirtyElements) : [];
    if (!input.length) return incrementalFallback(doc, engine, 'missing-dirty-elements');
    const dirty = new Set();
    for (let i = 0; i < input.length; i++) {
      let el = input[i];
      if (el && el.element) el = el.element;
      if (el && el.nodeType === 3) el = el.parent;
      let box = state.elements.get(el);
      while (box && box.type !== 'block') box = box.parent;
      while (box && box.anonymous) box = box.parent;
      if (!box || !box.element) return incrementalFallback(doc, engine, 'dirty-element-missing');
      dirty.add(box.element);
    }
    const roots = Array.from(dirty).filter(function (el) {
      for (let p = el.parent; p; p = p.parent) if (dirty.has(p)) return false;
      return true;
    });
    const rootSet = new Set(roots);
    let scanned = 0, reason = null;
    const seen = new Set();
    function validate(node, insideDirty) {
      if (reason) return;
      scanned++; seen.add(node);
      const prior = state.nodes.get(node);
      const inside = insideDirty || rootSet.has(node);
      if (!inside) {
        if (!prior || prior.parent !== node.parent) { reason = 'untracked-structure-change'; return; }
        const children = node.children || [];
        if (children.length !== prior.children.length || children.some(function (child, i) { return child !== prior.children[i]; })) { reason = 'untracked-structure-change'; return; }
        if ((node.nodeType === 3 ? node.data : null) !== prior.data ||
            (node.nodeType === 1 ? JSON.stringify(node.attributes || {}) : null) !== prior.attributes ||
            (node._style ? JSON.stringify(node._style) : null) !== prior.style ||
            (node._before ? JSON.stringify(node._before) : null) !== prior.before ||
            (node._after ? JSON.stringify(node._after) : null) !== prior.after) { reason = 'untracked-style-or-content-change'; return; }
      }
      for (let i = 0; node.children && i < node.children.length; i++) validate(node.children[i], inside);
    }
    validate(doc.documentElement, false);
    for (let i = 0; i < roots.length; i++) if (!seen.has(roots[i])) reason = 'dirty-element-detached';
    if (reason) return incrementalFallback(doc, engine, reason, scanned);

    // 所有候选先验证，不能在发现复杂依赖前修改上一帧的几何。
    const replacements = [];
    for (let i = 0; i < roots.length; i++) {
      const oldBox = state.elements.get(roots[i]);
      const fresh = createBoxForElement(roots[i], oldBox.parent, engine);
      if (!fresh || fresh.type !== 'block') { reason = 'dirty-formatting-root-changed'; break; }
      buildChildren(fresh, engine);
      reason = incrementalEligibility(fresh);
      if (reason) break;
      replacements.push({ oldBox: oldBox, box: fresh });
    }
    if (reason) return incrementalFallback(doc, engine, reason, scanned);

    const active = new Set();
    let rootBox = previous.rootBox;
    const damage = [];
    for (let i = 0; i < replacements.length; i++) {
      const replacement = replacements[i], oldBox = replacement.oldBox;
      damage.push({ x: oldBox.x, y: oldBox.y, w: oldBox.w, h: oldBox.h });
      if (!oldBox.parent) rootBox = replacement.box;
      else oldBox.parent.children[oldBox.parent.children.indexOf(oldBox)] = replacement.box;
      (function mark(box) {
        active.add(box);
        for (let k = 0; k < box.children.length; k++) mark(box.children[k]);
      })(replacement.box);
      for (let p = replacement.box.parent; p; p = p.parent) active.add(p);
    }
    const ctx = {
      engine: engine, viewport: engine.viewport, mctx: engine.measureCtx,
      rootFontSize: doc.documentElement._style.fontSize || 16,
      incrementalActive: active, visitedBoxes: new Set(), shiftedBoxes: new Set()
    };
    layoutBox(rootBox, { x: 0, y: 0, w: engine.viewport.width, h: engine.viewport.height }, ctx, {});
    finalizeScroll(rootBox);
    const result = makeResult(rootBox, doc, engine, ctx, started);
    result.mode = 'incremental';
    result.incremental = {
      used: true, reason: null, visited: ctx.visitedBoxes.size,
      reused: Math.max(0, result.boxCount - ctx.visitedBoxes.size),
      scanned: scanned, shifted: ctx.shiftedBoxes.size
    };
    result.fallback = null;
    // 当前宿主整帧重绘；damage 包含整个旧/新文档，避免旧兄弟位置残像。
    result.damage = [{ x: 0, y: 0, w: previous.docWidth, h: previous.docHeight },
      { x: 0, y: 0, w: result.docWidth, h: result.docHeight }];
    return result;
  }

  function finalizeScroll(box) {
    const s = box.style || {};
    box.scrollX = /^(auto|scroll|hidden)$/.test(s.overflowX) ? Math.min(box.scrollX || 0, Math.max(0, (box.scrollW || box.contentW) - box.contentW)) : 0;
    box.scrollY = /^(auto|scroll|hidden)$/.test(s.overflowY) ? Math.min(box.scrollY || 0, Math.max(0, (box.scrollH || box.contentH) - box.contentH)) : 0;
    for (let i = 0; i < box.children.length; i++) finalizeScroll(box.children[i]);
  }

  function makeResult(rootBox, doc, engine, ctx, started) {
    const result = {
      rootBox: rootBox,
      docWidth: Math.max(engine.viewport.width, rootBox.x + rootBox.w),
      docHeight: Math.max(engine.viewport.height, rootBox.y + rootBox.h),
      boxCount: countBoxes(rootBox), time: performance.now() - started, ctx: ctx
    };
    return layoutMetadata(result, doc, engine);
  }

  function layoutBox(box, cb, ctx, opts) {
    opts = opts || {};
    if (ctx.incrementalActive && !ctx.incrementalActive.has(box)) {
      const dx = cb.x + box.margin.left - box.x;
      const dy = cb.y + box.margin.top - box.y;
      if (dx || dy) {
        (function shifted(b) {
          ctx.shiftedBoxes.add(b);
          for (let i = 0; i < b.children.length; i++) shifted(b.children[i]);
        })(box);
        shiftBox(box, dx, dy);
      }
      return box;
    }
    if (ctx.visitedBoxes) ctx.visitedBoxes.add(box);
    box._baselineFromTop = null;
    box._contentBottom = null;
    box._maxW = null;
    if (box.type === 'image') return layoutImage(box, cb, ctx, opts);
    if (box.type === 'control') return layoutControl(box, cb, ctx, opts);
    if (box.type === 'br') {
      box.w = 0; box.h = 0;
      box.margin = { top: 0, right: 0, bottom: 0, left: 0 };
      return box;
    }
    return layoutBlockLike(box, cb, ctx, opts);
  }

  function layoutBlockLike(box, cb, ctx, opts) {
    const style = box.style;
    const cbW = cb.w;
    const cbH = cb.h;
    const edges = resolveEdges(style, cbW, ctx);
    const m = edges.m;
    const p = edges.p;
    const b = edges.b;
    const padH = p.left + p.right;
    const padV = p.top + p.bottom;
    const borH = b.left + b.right;
    const borV = b.top + b.bottom;
    const bs = style.boxSizing === 'border-box';

    // 父子外边距合并：父级无上边框/内边距且不建立 BFC 时，
    // 父级上外边距取自身与首个流内块级子项上外边距的较大值（Blink BFC offset 语义）。
    let marginTopPx = m.top.px;
    if (box.type === 'block' && !opts.flexItem &&
        !establishesNewFormattingContext(style) && p.top === 0 && b.top === 0) {
      const childMT = firstChildMarginTop(box, ctx, cbW);
      if (childMT > marginTopPx) {
        marginTopPx = childMT;
        box._collapsedFirstChildTop = true;
      }
    }

    let contentW = null;
    if (opts.forcedContentWidth != null) {
      contentW = opts.forcedContentWidth;
    } else if (style.width && style.width !== 'auto') {
      const wp = len(style.width, cbW, style, ctx);
      if (wp != null) contentW = bs ? wp - padH - borH : wp;
    }

    const shrink = !!opts.shrinkToFit || box.type === 'table' || box.type === 'inline-block' ||
      (style.float === 'left' || style.float === 'right');

    if (contentW == null) {
      const ml0 = m.left.auto ? 0 : m.left.px;
      const mr0 = m.right.auto ? 0 : m.right.px;
      if (shrink) {
        const avail = Math.max(0, cbW - ml0 - mr0 - padH - borH);
        const mc = maxContentWidth(box, ctx, cbW) - padH - borH;
        contentW = Math.max(0, Math.min(mc, avail));
      } else {
        contentW = cbW - ml0 - mr0 - padH - borH;
      }
    }
    contentW = Math.max(0, contentW);

    if (style.minWidth) {
      const v = len(style.minWidth, cbW, style, ctx);
      if (v != null) contentW = Math.max(contentW, bs ? v - padH - borH : v);
    }
    if (style.maxWidth && style.maxWidth !== 'none') {
      const v = len(style.maxWidth, cbW, style, ctx);
      if (v != null) contentW = Math.min(contentW, bs ? v - padH - borH : v);
    }
    contentW = Math.max(0, contentW);

    const outerW = contentW + padH + borH;
    let ml = m.left.px;
    let mr = m.right.px;
    const explicitWidth = opts.forcedContentWidth != null || (style.width && style.width !== 'auto');

    if (opts.flexItem) {
      if (m.left.auto) ml = 0;
      if (m.right.auto) mr = 0;
    } else if (m.left.auto && m.right.auto) {
      if (explicitWidth) {
        const free = cbW - outerW;
        ml = mr = free > 0 ? free / 2 : 0;
      } else {
        ml = 0; mr = 0;
      }
    } else if (m.left.auto) {
      ml = Math.max(0, cbW - outerW - mr);
    } else if (m.right.auto) {
      mr = Math.max(0, cbW - outerW - ml);
    }

    box.margin = { top: marginTopPx, right: mr, bottom: m.bottom.px, left: ml };
    box.padding = { top: p.top, right: p.right, bottom: p.bottom, left: p.left };
    box.border = { top: b.top, right: b.right, bottom: b.bottom, left: b.left };
    box.x = opts.originX != null ? opts.originX : cb.x + ml;
    box.y = opts.originY != null ? opts.originY : cb.y + marginTopPx;
    box.w = outerW;
    box.contentX = box.x + b.left + p.left;
    box.contentY = box.y + b.top + p.top;
    box.contentW = contentW;

    // aspect-ratio：宽度已定、高度为 auto 时按比例推算高度
    const ratio = aspectRatioValue(style.aspectRatio);
    let contentH = null;
    if (opts.forcedContentHeight != null) {
      contentH = Math.max(0, opts.forcedContentHeight);
    } else if (style.height && style.height !== 'auto') {
      const hp = len(style.height, cbH, style, ctx);
      if (hp != null) contentH = Math.max(0, bs ? hp - padV - borV : hp);
    } else if (ratio) {
      contentH = Math.max(0, contentW / ratio);
    }
    const definiteH = contentH != null;
    // 确定高度先应用 min/max，再作为后代百分比高度的基准；min 优先于 max。
    function constrainHeight(value) {
      if (style.maxHeight && style.maxHeight !== 'none') {
        const v = len(style.maxHeight, cbH, style, ctx);
        if (v != null) value = Math.min(value, bs ? v - padV - borV : v);
      }
      if (style.minHeight) {
        const v = len(style.minHeight, cbH, style, ctx);
        if (v != null) value = Math.max(value, bs ? v - padV - borV : v);
      }
      return Math.max(0, value);
    }
    if (definiteH) contentH = constrainHeight(contentH);
    box._definiteH = definiteH;
    // row flex 在 height:auto 但有确定 min-height 时，仍需用该最小高度做交叉轴对齐；
    // 这里只记录内容区下限，最终高度仍由布局后的内容与 min/max 共同决定。
    box._minContentH = null;
    if (!definiteH && box.type === 'flex' && style.minHeight) {
      const v = len(style.minHeight, cbH, style, ctx);
      if (v != null) box._minContentH = Math.max(0, bs ? v - padV - borV : v);
    }
    box.contentH = definiteH ? contentH : 0;
    box.h = (definiteH ? contentH : 0) + padV + borV;

    const childCb = {
      x: box.contentX,
      y: box.contentY,
      w: contentW,
      h: definiteH ? contentH : undefined
    };

    if (box.type === 'table') {
      layoutTable(box, ctx);
    } else if (box.type === 'flex') {
      layoutFlex(box, ctx);
    } else if (box.type === 'grid') {
      layoutGrid(box, ctx);
    } else if (hasInlineChildren(box)) {
      layoutInline(box, ctx);
    } else {
      layoutBlockChildren(box, ctx);
    }

    // 行内块基线：自身没有行盒时，取最后一个流内子盒的基线（CSS 一致行为），
    // 否则行内块会退化成底边对齐，导致内容跑到相邻文字上方
    if (box._baselineFromTop == null) {
      for (let i = box.children.length - 1; i >= 0; i--) {
        const c = box.children[i];
        const cp = c.style.position;
        if (cp === 'absolute' || cp === 'fixed') continue;
        if (c._baselineFromTop == null) continue;
        const cMarginTop = c.margin ? c.margin.top : 0;
        const boxMarginTop = box.margin ? box.margin.top : 0;
        box._baselineFromTop = (c.y - cMarginTop + c._baselineFromTop) - (box.y - boxMarginTop);
        break;
      }
    }

    if (!definiteH) {
      const bottom = box._contentBottom != null ? box._contentBottom : box.contentY;
      contentH = constrainHeight(Math.max(0, bottom - box.contentY));
    }
    contentH = Math.max(0, contentH);
    box.contentH = contentH;
    box.h = contentH + padV + borV;

    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
      let maxRight = box.contentX + contentW;
      let maxBottom = box.contentY + contentH;
      for (let i = 0; i < box.children.length; i++) {
        const child = box.children[i];
        maxRight = Math.max(maxRight, child.x + child.w + child.margin.right);
        maxBottom = Math.max(maxBottom, child.y + child.h + child.margin.bottom);
      }
      box.scrollW = Math.max(contentW, maxRight - box.contentX);
      box.scrollH = Math.max(contentH, maxBottom - box.contentY);
    }

    if (style.position === 'relative') {
      let dx = 0;
      let dy = 0;
      if (style.left !== 'auto') { const v = len(style.left, cbW, style, ctx); if (v != null) dx = v; }
      else if (style.right !== 'auto') { const v = len(style.right, cbW, style, ctx); if (v != null) dx = -v; }
      if (style.top !== 'auto') { const v = len(style.top, cbH, style, ctx); if (v != null) dy = v; }
      else if (style.bottom !== 'auto') { const v = len(style.bottom, cbH, style, ctx); if (v != null) dy = -v; }
      if (dx || dy) {
        box.relX = dx;
        box.relY = dy;
        shiftBox(box, dx, dy);
      }
    }

    return box;
  }

  function hasInlineChildren(box) {
    for (let i = 0; i < box.children.length; i++) {
      if (isInlineLevel(box.children[i])) return true;
    }
    return false;
  }

  function establishesNewFormattingContext(style) {
    if (!style) return false;
    if ((style.overflowX && style.overflowX !== 'visible') ||
        (style.overflowY && style.overflowY !== 'visible')) return true;
    if (style.float && style.float !== 'none') return true;
    if (style.position === 'absolute' || style.position === 'fixed') return true;
    const d = style.display;
    return d === 'flow-root' || d === 'inline-block' || d === 'table-cell';
  }

  // 父级上外边距与第一个流内块级子项的上外边距合并（Blink 的 margin strut 语义）：
  // 只有父级没有上边框/内边距且不建立 BFC 时才合并，取两者较大值。
  function firstChildMarginTop(box, ctx, base) {
    if (establishesNewFormattingContext(box.style)) return 0;
    const edges = resolveEdges(box.style, base, ctx);
    if (edges.p.top > 0 || edges.b.top > 0) return 0;
    for (let i = 0; i < box.children.length; i++) {
      const c = box.children[i];
      const cs = c.style;
      if (!cs || cs.position === 'absolute' || cs.position === 'fixed') continue;
      if (cs.float && cs.float !== 'none') continue;
      if (c.type !== 'block' && c.type !== 'flex' && c.type !== 'grid' && c.type !== 'table') continue;
      const ce = resolveEdges(cs, base, ctx);
      const mt = ce.m.top.auto ? 0 : ce.m.top.px;
      return Math.max(mt, firstChildMarginTop(c, ctx, base));
    }
    return 0;
  }

  function layoutBlockChildren(box, ctx) {
    const definiteH = box._definiteH ? box.contentH : undefined;
    let y = box.contentY;
    let bottom = y;
    // 相邻块级兄弟的外边距合并（对照 WeasyPrint block.py / litehtml render_block）
    let prevBlock = null;

    // 浮动游标：同一浮动行内依次排布，放不下就换行
    let floatRowTop = null;
    let floatRowBottom = y;
    let floatLeft = box.contentX;
    let floatRight = box.contentX + box.contentW;

    function startFloatRow(top) {
      floatRowTop = top;
      floatRowBottom = top;
      floatLeft = box.contentX;
      floatRight = box.contentX + box.contentW;
    }

    for (let i = 0; i < box.children.length; i++) {
      const child = box.children[i];
      if (child.type === 'row' || child.type === 'group' || child.type === 'cell') continue;

      const pos = child.style.position;
      if (pos === 'absolute' || pos === 'fixed') {
        child.staticX = box.contentX;
        child.staticY = y;
        continue;
      }

      if (child.style.float === 'left' || child.style.float === 'right') {
        layoutFloat(child, box, ctx, y);
        if (floatRowTop == null) startFloatRow(y);
        const mt = child.margin.top || 0;
        const mb = child.margin.bottom || 0;
        const ml = child.margin.left || 0;
        const mr = child.margin.right || 0;
        let targetX;
        if (child.style.float === 'left') {
          if (floatLeft > box.contentX && floatLeft + ml + child.w + mr > box.contentX + box.contentW + 0.5) {
            startFloatRow(floatRowBottom);
          }
          targetX = floatLeft + ml;
          floatLeft = targetX + child.w + mr;
        } else {
          if (floatRight < box.contentX + box.contentW && floatRight - mr - child.w - ml < box.contentX - 0.5) {
            startFloatRow(floatRowBottom);
          }
          targetX = floatRight - mr - child.w;
          floatRight = targetX - ml;
        }
        shiftBox(child, targetX - child.x, floatRowTop + mt - child.y);
        floatRowBottom = Math.max(floatRowBottom, floatRowTop + mt + child.h + mb);
        bottom = Math.max(bottom, floatRowBottom);
        continue;
      }

      // 浮动之后的普通块从当前浮动行底部继续
      if (floatRowTop != null) {
        y = Math.max(y, floatRowBottom);
        floatRowTop = null;
      }

      // 相邻兄弟：取两者外边距的较大值，而不是相加
      const childEdges = resolveEdges(child.style, box.contentW, ctx);
      const childMT = childEdges.m.top.auto ? 0 : childEdges.m.top.px;
      let originY = null;
      if (prevBlock) originY = prevBlock.bottomEdge + Math.max(prevBlock.marginBottom, childMT);
      else if (box._collapsedFirstChildTop) originY = box.contentY; // 已与父级上外边距合并

      layoutBox(child, { x: box.contentX, y: y, w: box.contentW, h: definiteH }, ctx,
        originY != null ? { originY: originY } : {});

      const childBottomEdge = child.y + child.h;
      const effMB = Math.max(child.margin.bottom, child._childBottomMargin || 0);
      prevBlock = { bottomEdge: childBottomEdge, marginBottom: effMB };
      bottom = Math.max(bottom, childBottomEdge + child.margin.bottom);
      y = childBottomEdge + child.margin.bottom;
    }

    // 高度 auto 且无下内边距/边框时，最后一个块级子项的外边距与父级合并，不计入父级高度
    if (!box._definiteH && prevBlock && box.padding.bottom === 0 && box.border.bottom === 0) {
      box._childBottomMargin = prevBlock.marginBottom;
      box.margin.bottom = Math.max(box.margin.bottom, prevBlock.marginBottom);
      box._contentBottom = Math.max(prevBlock.bottomEdge, bottom - prevBlock.marginBottom, box.contentY);
    } else {
      box._contentBottom = Math.max(bottom, box.contentY);
    }
  }

  function layoutFloat(box, parent, ctx, y) {
    layoutBox(box, { x: parent.contentX, y: y, w: parent.contentW, h: parent._definiteH ? parent.contentH : undefined },
      ctx, { shrinkToFit: true });
  }

  /* ---------------- 行内布局 ---------------- */

  function prepareInlineBox(box, ctx) {
    if (box.inlinePadding) return;
    const style = box.style;
    const edges = resolveEdges(style, ctx.viewport.width, ctx);
    box.inlinePadding = edges.p;
    box.inlineBorder = {
      left: edges.b.left, right: edges.b.right, top: edges.b.top, bottom: edges.b.bottom
    };
    box.inlineMargin = {
      left: edges.m.left.auto ? 0 : edges.m.left.px,
      right: edges.m.right.auto ? 0 : edges.m.right.px
    };
  }

  function tokenize(text, style) {
    const out = [];
    const ws = style.whiteSpace;
    const pre = ws === 'pre' || ws === 'pre-wrap';
    const preLine = ws === 'pre-line';
    const t = transformText(text, style);
    let buf = '';

    function flush() {
      if (buf) { out.push({ type: 'word', text: buf }); buf = ''; }
    }

    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (ch === '\n') {
        flush();
        if (pre || preLine) out.push({ type: 'br' });
        else out.push({ type: 'space' });
        continue;
      }
      if (ch === ' ' || ch === '\t' || (ch === '\r' && !pre)) {
        flush();
        out.push({ type: 'space' });
        continue;
      }
      if (CJK_RE.test(ch) || ch === '\u00a0') {
        flush();
        out.push({ type: 'word', text: ch });
        continue;
      }
      buf += ch;
    }
    flush();

    // 合并连续空格
    const merged = [];
    for (let i = 0; i < out.length; i++) {
      if (out[i].type === 'space' && merged.length && merged[merged.length - 1].type === 'space') continue;
      merged.push(out[i]);
    }
    return merged;
  }

  function collectInlineItems(box, chain, items, ctx, containerW) {
    if (ctx.visitedBoxes) ctx.visitedBoxes.add(box);
    for (let i = 0; i < box.children.length; i++) {
      const child = box.children[i];
      if (ctx.visitedBoxes) ctx.visitedBoxes.add(child);
      if (child.type === 'text') {
        const tokens = tokenize(child.text, child.style);
        for (let k = 0; k < tokens.length; k++) {
          const tk = tokens[k];
          if (tk.type === 'br') {
            items.push({ type: 'br', style: child.style, chain: chain });
          } else if (tk.type === 'space') {
            items.push({ type: 'space', style: child.style, chain: chain, node: child.node });
          } else {
            items.push({ type: 'word', text: tk.text, style: child.style, chain: chain, node: child.node });
          }
        }
      } else if (child.type === 'br') {
        items.push({ type: 'br', style: child.style, chain: chain });
      } else if (child.type === 'inline') {
        prepareInlineBox(child, ctx);
        const inlineChain = chain.concat(child);
        const leftGap = child.inlineMargin.left + child.inlinePadding.left + child.inlineBorder.left;
        const rightGap = child.inlineMargin.right + child.inlinePadding.right + child.inlineBorder.right;
        if (leftGap > 0) {
          items.push({ type: 'inline-gap', width: leftGap, style: child.style, chain: inlineChain, node: null });
        }
        collectInlineItems(child, inlineChain, items, ctx, containerW);
        if (rightGap > 0) {
          items.push({ type: 'inline-gap', width: rightGap, style: child.style, chain: inlineChain, node: null });
        }
      } else if (child.type === 'inline-block' || child.type === 'image' ||
                 child.type === 'control' || child.type === 'block' || child.type === 'flex' ||
                 child.type === 'table' || child.type === 'grid') {
        layoutBox(child, { x: 0, y: 0, w: containerW, h: undefined }, ctx,
          child.type === 'block' ? { shrinkToFit: true } : {});
        // 行内块被压成 0 宽时按固有宽度重新布局（常见于外层宽度未定的行内容器）
        if (child.w === 0) {
          const mw = maxContentWidth(child, ctx, containerW);
          if (mw > 1) {
            const padH = child.padding.left + child.padding.right;
            const borH = child.border.left + child.border.right;
            layoutBox(child, { x: 0, y: 0, w: containerW, h: undefined }, ctx,
              { forcedContentWidth: Math.max(0, Math.ceil(mw) - padH - borH) });
          }
        }
        items.push({ type: 'atomic', box: child, chain: chain });
      }
    }
  }

  // 单行省略号：white-space:nowrap 且 overflow-x 非 visible 时，把溢出的行截断并追加「…」
  function truncateLineWithEllipsis(line, contentX, contentW, boxStyle, ctx) {
    // 省略号字体取行内最后一个文本片段的样式，找不到则回退到容器样式
    let eStyle = boxStyle;
    for (let i = line.fragments.length - 1; i >= 0; i--) {
      const f = line.fragments[i];
      if ((f.kind === 'text' || f.kind === 'inline-space') && f.style) { eStyle = f.style; break; }
    }
    const ELL = '\u2026';
    const ellipsisW = measureText(ELL, eStyle, ctx.mctx);
    const avail = contentW - ellipsisW;

    const kept = [];
    let used = 0; // 已占用宽度（相对 contentX）
    let ascent = 0, height = 0;

    function keep(frag, overrideText, overrideW) {
      const w = overrideW != null ? overrideW : frag.w;
      const nf = {
        kind: frag.kind,
        text: overrideText != null ? overrideText : frag.text,
        style: frag.style, chain: frag.chain, node: frag.node,
        x: contentX + used, w: w,
        ascent: frag.ascent, descent: frag.descent, y: 0
      };
      if (frag.kind === 'atomic') { nf.box = frag.box; nf.h = frag.h; }
      kept.push(nf);
      used += w;
      ascent = Math.max(ascent, frag.ascent || 0);
      const fh = frag.kind === 'atomic' ? (frag.h || 0) : ((frag.ascent || 0) + (frag.descent || 0));
      height = Math.max(height, fh);
    }

    if (avail >= 0) {
      for (let i = 0; i < line.fragments.length; i++) {
        const f = line.fragments[i];
        const fw = f.w || 0;
        if (used + fw <= avail + 0.5) {
          keep(f);
        } else {
          // 仅文本片段可被截断以填充剩余空间
          if (f.kind === 'text' && f.text && used < avail - 0.5) {
            let t = '', w = 0;
            for (let k = 0; k < f.text.length; k++) {
              const ch = f.text[k];
              const cw = measureText(ch, f.style, ctx.mctx);
              if (used + w + cw > avail + 0.5) break;
              t += ch; w += cw;
            }
            if (t) keep(f, t, w);
          }
          break;
        }
      }
      // 去掉省略号前的尾随空白，与浏览器表现一致
      while (kept.length) {
        const last = kept[kept.length - 1];
        if (last.kind === 'inline-space' ||
            (last.kind === 'text' && (last.isSpace || /^\s+$/.test(last.text || '')))) {
          const rm = kept.pop();
          used -= rm.w;
        } else break;
      }
    }

    // 追加省略号片段
    const lh = eStyle.lineHeight;
    const eAscent = (lh - eStyle.fontSize) / 2 + eStyle.fontSize * 0.8;
    kept.push({
      kind: 'text', text: ELL, style: eStyle, chain: [], node: null,
      x: contentX + used, w: ellipsisW, ascent: eAscent, descent: lh - eAscent, y: 0
    });
    used += ellipsisW;
    ascent = Math.max(ascent, eAscent);
    height = Math.max(height, lh);

    line.fragments = kept;
    line.width = used;
    line.ascent = Math.max(line.ascent, ascent);
    line.height = Math.max(line.height, height, 1);
  }

  function layoutInline(box, ctx) {
    const contentX = box.contentX;
    const contentY = box.contentY;
    const contentW = box.contentW;
    const style = box.style;
    // 行内容器：text-overflow 与 overflow 由实际裁剪的块容器决定。文本常被包进匿名盒，
    // 而这两个属性不继承，匿名盒自身是 clip/visible，直接用会让省略判定失效，故向上找块容器
    let clipBox = box;
    while (clipBox && clipBox.anonymous) clipBox = clipBox.parent;
    const clipStyle = clipBox ? clipBox.style : style;

    const items = [];
    collectInlineItems(box, [], items, ctx, contentW);
    const noWrap = style.whiteSpace === 'nowrap';

    let line = { fragments: [], top: contentY, height: 0, ascent: 0, width: 0, ranges: [] };
    let lineX = contentX;
    let pendingSpace = null;
    const lines = [];

    function newLine(top) {
      return { fragments: [], top: top, height: 0, ascent: 0, width: 0, ranges: [] };
    }

    function addSpaceFragment(item) {
      const w = measureText(' ', item.style, ctx.mctx);
      const lh = item.style.lineHeight;
      const ascent = (lh - item.style.fontSize) / 2 + item.style.fontSize * 0.8;
      line.fragments.push({
        kind: 'text', text: ' ', style: item.style, chain: item.chain, node: item.node,
        x: lineX, w: w, ascent: ascent, descent: lh - ascent, y: 0, isSpace: true
      });
      line.ascent = Math.max(line.ascent, ascent);
      line.height = Math.max(line.height, lh);
      lineX += w;
    }

    function finishLine() {
      if (!line.fragments.length) {
        line = null;
        return;
      }
      line.width = lineX - contentX;
      line.height = Math.max(line.height, 1);
      line.baseline = line.top + line.ascent;

      for (let i = 0; i < line.fragments.length; i++) {
        const frag = line.fragments[i];
        if (frag.kind === 'text' || frag.kind === 'inline-space') {
          let dy = 0;
          const va = frag.style.verticalAlign;
          if (va === 'sub') dy = frag.style.fontSize * 0.28;
          else if (va === 'super') dy = -frag.style.fontSize * 0.35;
          frag.y = line.baseline + dy;
        } else if (frag.kind === 'break') {
          frag.y = line.baseline;
        } else {
          const va = frag.box.style.verticalAlign;
          if (va === 'middle') frag.y = line.top + (line.height - frag.h) / 2;
          else if (va === 'top' || va === 'text-top') frag.y = line.top;
          else if (va === 'bottom' || va === 'text-bottom') frag.y = line.top + line.height - frag.h;
          else if (frag.box._baselineFromTop != null) {
            // 行内块按自身最后一行基线对齐，而不是简单底边对齐
            frag.y = line.baseline - frag.box._baselineFromTop;
          } else frag.y = line.baseline - frag.h;
          line.height = Math.max(line.height, frag.h + (frag.box.margin ? frag.box.margin.top + frag.box.margin.bottom : 0));
        }
      }

      let dx = 0;
      const extra = contentW - line.width;
      if (style.textAlign === 'center') dx = extra / 2;
      else if (style.textAlign === 'right' || style.textAlign === 'end') dx = extra;
      if (dx) {
        for (let i = 0; i < line.fragments.length; i++) {
          line.fragments[i].x += dx;
        }
      }

      for (let i = 0; i < line.fragments.length; i++) {
        const frag = line.fragments[i];
        if (frag.kind === 'atomic') {
          const b = frag.box;
          shiftBox(b, frag.x - b.x, frag.y - b.y);
        }
      }

      // 行内元素背景 / 边框范围
      const rangeMap = new Map();
      for (let i = 0; i < line.fragments.length; i++) {
        const frag = line.fragments[i];
        for (let k = 0; k < frag.chain.length; k++) {
          const ib = frag.chain[k];
          let r = rangeMap.get(ib);
          if (!r) { r = { x1: Infinity, x2: -Infinity }; rangeMap.set(ib, r); }
          r.x1 = Math.min(r.x1, frag.x);
          r.x2 = Math.max(r.x2, frag.x + frag.w);
        }
      }
      const decos = [];
      rangeMap.forEach(function (r, ib) {
        const ip = ib.inlinePadding || { left: 0, right: 0, top: 0, bottom: 0 };
        const ibd = ib.inlineBorder || { left: 0, right: 0, top: 0, bottom: 0 };
        decos.push({
          box: ib,
          x: r.x1,
          y: line.top - ip.top - ibd.top,
          w: Math.max(0, r.x2 - r.x1),
          h: line.height + ip.top + ip.bottom + ibd.top + ibd.bottom
        });
      });
      line.ranges = decos;
      lines.push(line);
    }

    function wrapLine() {
      const prev = line;
      finishLine();
      const top = prev.top + prev.height;
      line = newLine(top);
      lineX = contentX;
      pendingSpace = null;
    }

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];

      if (item.type === 'br') {
        const lh = item.style.lineHeight || 16;
        line.fragments.push({
          kind: 'break', chain: [], x: lineX, w: 0,
          ascent: lh * 0.8, descent: lh * 0.2, y: 0
        });
        line.ascent = Math.max(line.ascent, lh * 0.8);
        line.height = Math.max(line.height, lh);
        const prev = line;
        finishLine();
        line = newLine(prev.top + prev.height);
        lineX = contentX;
        pendingSpace = null;
        continue;
      }

      if (item.type === 'inline-gap') {
        line.fragments.push({
          kind: 'inline-space', x: lineX, w: item.width, style: item.style,
          chain: item.chain, ascent: 0, descent: 0, y: 0
        });
        lineX += item.width;
        continue;
      }

      if (item.type === 'space') {
        if (!line || !line.fragments.length) continue;
        pendingSpace = item;
        continue;
      }

      if (item.type === 'atomic') {
        const b = item.box;
        const spaceW = pendingSpace ? measureText(' ', pendingSpace.style, ctx.mctx) : 0;
        if (!noWrap && item.box.style.whiteSpace !== 'nowrap' &&
            line.fragments.length && contentW > 0 && lineX + spaceW + b.w > contentX + contentW + 0.5) {
          wrapLine();
        }
        if (pendingSpace && line.fragments.length) addSpaceFragment(pendingSpace);
        pendingSpace = null;
        line.fragments.push({
          kind: 'atomic', box: b, chain: item.chain, x: lineX, w: b.w, h: b.h,
          ascent: b.h, descent: 0, y: 0
        });
        line.ascent = Math.max(line.ascent, b.h);
        line.height = Math.max(line.height, b.h);
        lineX += b.w;
        continue;
      }

      // word
      const w = measureText(item.text, item.style, ctx.mctx);
      const spaceW = pendingSpace ? measureText(' ', pendingSpace.style, ctx.mctx) : 0;
      if (!noWrap && item.style.whiteSpace !== 'nowrap' &&
          line.fragments.length && contentW > 0 && lineX + spaceW + w > contentX + contentW + 0.5) {
        wrapLine();
      }
      if (pendingSpace && line.fragments.length) addSpaceFragment(pendingSpace);
      pendingSpace = null;

      const lh = item.style.lineHeight;
      const ascent = (lh - item.style.fontSize) / 2 + item.style.fontSize * 0.8;
      const descent = lh - ascent;
      line.fragments.push({
        kind: 'text', text: item.text, style: item.style, chain: item.chain, node: item.node,
        x: lineX, w: w, ascent: ascent, descent: descent, y: 0
      });
      line.ascent = Math.max(line.ascent, ascent);
      line.height = Math.max(line.height, ascent + descent);
      lineX += w;
    }

    // text-overflow: ellipsis：仅单行（white-space:nowrap）且横向溢出被裁剪时生效
    if (noWrap && clipStyle.textOverflow === 'ellipsis' && clipStyle.overflowX !== 'visible' &&
        line && line.fragments.length && (lineX - contentX) > contentW + 0.5) {
      truncateLineWithEllipsis(line, contentX, contentW, clipStyle, ctx);
      lineX = contentX + line.width;
      pendingSpace = null;
    }

    if (line && line.fragments.length) finishLine();

    box.lines = lines;
    if (lines.length) {
      const lastLine = lines[lines.length - 1];
      if (lastLine) {
        // 行内块基线按内容区计算，外外边距不参与基线对齐（与浏览器一致）
        box._baselineFromTop = lastLine.baseline - box.y - (box.margin.top || 0);
      }
    }
    let bottom = contentY;
    for (let i = 0; i < lines.length; i++) {
      bottom = lines[i].top + lines[i].height;
    }
    box._contentBottom = bottom;
  }

  /* ---------------- P2b：行内布局快照（供 C++ 对照验证） ---------------- */

  // 把行内容器序列化为纯数据，交给 C++ 行内布局做对照。
  // 支持纯文本、<br>、行内元素链（含左右间隙与 ranges）与原子盒；
  // 省略号依赖逐字测量，遇到时返回 null 由调用方回退。
  function inlineSnapshot(box, ctx) {
    if (!box || !box.children || !box.lines) return null;
    const style = box.style;
    const noWrap = style.whiteSpace === 'nowrap';
    const ta = style.textAlign;
    const textAlign = ta === 'center' ? 1 : (ta === 'right' || ta === 'end') ? 2 : 0;

    // text-overflow: ellipsis：单行溢出时截断，逐字宽度随快照一并传入 C++
    let clipBox = box;
    while (clipBox && clipBox.anonymous) clipBox = clipBox.parent;
    const clipStyle = clipBox ? clipBox.style : style;
    const ellipsisOn = noWrap && clipStyle.textOverflow === 'ellipsis' && clipStyle.overflowX !== 'visible';

    const items = [];
    const nodes = [];
    const nodeIds = new Map();
    const inlineIds = new Map();
    const inlineBoxes = [];
    const chainFlat = [];
    const itemStyles = [];
    let pool = '';

    function nodeId(node) {
      if (!node) return -1;
      let id = nodeIds.get(node);
      if (id === undefined) { id = nodes.length; nodes.push(node); nodeIds.set(node, id); }
      return id;
    }

    // 行内盒登记：记录 ranges 需要的上下内边距 / 边框
    function inlineId(ib) {
      let id = inlineIds.get(ib);
      if (id === undefined) {
        id = inlineBoxes.length;
        inlineIds.set(ib, id);
        inlineBoxes.push({
          box: ib,
          paddingTop: ib.inlinePadding ? ib.inlinePadding.top : 0,
          paddingBottom: ib.inlinePadding ? ib.inlinePadding.bottom : 0,
          borderTop: ib.inlineBorder ? ib.inlineBorder.top : 0,
          borderBottom: ib.inlineBorder ? ib.inlineBorder.bottom : 0
        });
      }
      return id;
    }

    function pushChain(chainBoxes) {
      const off = chainFlat.length;
      for (let i = 0; i < chainBoxes.length; i++) chainFlat.push(inlineId(chainBoxes[i]));
      return { off: off, count: chainBoxes.length };
    }

    function vaOf(st) {
      if (st.verticalAlign === 'sub') return 1;
      if (st.verticalAlign === 'super') return 2;
      return 0;
    }

    function pushText(kind, st, text, node, chainBoxes) {
      const off = pool.length;
      pool += text;
      const ch = pushChain(chainBoxes);
      itemStyles.push(st);
      items.push({
        kind: kind,
        nodeId: nodeId(node),
        textOffset: off,
        textLength: text.length,
        width: kind === 1 ? measureText(' ', st, ctx.mctx)
          : (kind === 0 ? measureText(text, st, ctx.mctx) : 0),
        lineHeight: st.lineHeight,
        fontSize: st.fontSize,
        height: 0,
        marginTop: 0,
        marginBottom: 0,
        baselineFromTop: 0,
        baselineValid: false,
        verticalAlign: vaOf(st),
        flags: st.whiteSpace === 'nowrap' ? 1 : 0,
        chainOff: ch.off,
        chainCount: ch.count
      });
    }

    function pushGap(st, width, chainBoxes) {
      const ch = pushChain(chainBoxes);
      itemStyles.push(null);
      items.push({
        kind: 3,
        nodeId: -1,
        textOffset: pool.length,
        textLength: 0,
        width: width,
        lineHeight: st.lineHeight,
        fontSize: st.fontSize,
        height: 0,
        marginTop: 0,
        marginBottom: 0,
        baselineFromTop: 0,
        baselineValid: false,
        verticalAlign: vaOf(st),
        flags: 0,
        chainOff: ch.off,
        chainCount: ch.count
      });
    }

    function pushAtomic(child, chainBoxes) {
      const cst = child.style;
      const va = cst.verticalAlign;
      const vcode = va === 'middle' ? 3
        : (va === 'top' || va === 'text-top') ? 4
          : (va === 'bottom' || va === 'text-bottom') ? 5 : 0;
      const ch = pushChain(chainBoxes);
      const baseValid = child._baselineFromTop != null;
      itemStyles.push(null);
      items.push({
        kind: 4,
        nodeId: -1,
        textOffset: pool.length,
        textLength: 0,
        width: child.w,
        lineHeight: 0,
        fontSize: 0,
        height: child.h,
        marginTop: child.margin ? child.margin.top : 0,
        marginBottom: child.margin ? child.margin.bottom : 0,
        baselineFromTop: baseValid ? child._baselineFromTop : 0,
        baselineValid: baseValid,
        verticalAlign: vcode,
        flags: (cst.whiteSpace === 'nowrap' ? 1 : 0) | (baseValid ? 2 : 0),
        chainOff: ch.off,
        chainCount: ch.count
      });
    }

    // 递归收集：行内链记录到每个 item 上，用于 ranges；原子盒读取已完成的盒几何
    function walk(container, chainBoxes) {
      for (let i = 0; i < container.children.length; i++) {
        const child = container.children[i];
        if (child.type === 'text') {
          const tokens = tokenize(child.text, child.style);
          for (let k = 0; k < tokens.length; k++) {
            const tk = tokens[k];
            if (tk.type === 'br') pushText(2, child.style, '', null, chainBoxes);
            else if (tk.type === 'space') pushText(1, child.style, ' ', child.node, chainBoxes);
            else pushText(0, child.style, tk.text, child.node, chainBoxes);
          }
        } else if (child.type === 'br') {
          pushText(2, child.style, '', null, chainBoxes);
        } else if (child.type === 'inline') {
          prepareInlineBox(child, ctx);
          const inlineChain = chainBoxes.concat(child);
          const leftGap = child.inlineMargin.left + child.inlinePadding.left + child.inlineBorder.left;
          const rightGap = child.inlineMargin.right + child.inlinePadding.right + child.inlineBorder.right;
          if (leftGap > 0) pushGap(child.style, leftGap, inlineChain);
          if (!walk(child, inlineChain)) return false;
          if (rightGap > 0) pushGap(child.style, rightGap, inlineChain);
        } else if (child.type === 'inline-block' || child.type === 'image' ||
                   child.type === 'control' || child.type === 'block' || child.type === 'flex' ||
                   child.type === 'table' || child.type === 'grid') {
          pushAtomic(child, chainBoxes);
        } else {
          return false;
        }
      }
      return true;
    }

    if (!walk(box, [])) return null;

    // 省略号样式：优先取最后一行最后一个文本/间隙片段的样式（与 layoutInline 一致），
    // 找不到则回退到剪辑盒样式
    let ellipsis = null;
    if (ellipsisOn) {
      let eStyle = clipStyle;
      if (box.lines && box.lines.length) {
        const lf = box.lines[box.lines.length - 1].fragments;
        for (let i = lf.length - 1; i >= 0; i--) {
          const f = lf[i];
          if ((f.kind === 'text' || f.kind === 'inline-space') && f.style) {
            eStyle = f.style;
            break;
          }
        }
      }
      const ellipsisWidth = measureText('\u2026', eStyle, ctx.mctx);
      const ellipsisTextOff = pool.length;
      pool += '\u2026';
      const charWidths = new Float32Array(pool.length);
      for (let i = 0; i < items.length; i++) {
        const st = itemStyles[i];
        if (!st) continue;
        const it = items[i];
        for (let k = 0; k < it.textLength; k++) {
          charWidths[it.textOffset + k] = measureText(pool[it.textOffset + k], st, ctx.mctx);
        }
      }
      charWidths[ellipsisTextOff] = ellipsisWidth;
      ellipsis = {
        enabled: true,
        ellipsisWidth: ellipsisWidth,
        ellipsisTextOff: ellipsisTextOff,
        boxFontSize: clipStyle.fontSize,
        boxLineHeight: clipStyle.lineHeight,
        boxVerticalAlign: clipStyle.verticalAlign === 'sub' ? 1 : clipStyle.verticalAlign === 'super' ? 2 : 0,
        charWidths: charWidths
      };
    }

    return {
      contentX: box.contentX,
      contentY: box.contentY,
      contentW: box.contentW,
      noWrap: noWrap,
      textAlign: textAlign,
      items: items,
      nodes: nodes,
      pool: pool,
      inlineBoxes: inlineBoxes,
      chain: chainFlat,
      ellipsis: ellipsis
    };
  }

  /* ---------------- Grid 布局（基础版：按行填充，支持 repeat/fr/auto/内容宽） ---------------- */

  /** 解析轨道模板，同时记录命名网格线位置：lines[k] 是第 k 条边界上的线名 */
  function parseGridTracks(template) {
    if (!template) return { tracks: [], lines: [[]] };
    const str = String(template).trim();
    if (!str || str === 'none') return { tracks: [], lines: [[]] };
    const tracks = [];
    const lines = [[]];
    let i = 0;
    while (i < str.length) {
      const ch = str[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '[') {
        const end = str.indexOf(']', i);
        if (end === -1) break;
        const names = str.slice(i + 1, end).trim().split(/\s+/).filter(Boolean);
        lines[lines.length - 1] = lines[lines.length - 1].concat(names);
        i = end + 1;
        continue;
      }
      const rep = /^repeat\(\s*(\d+)\s*,/i.exec(str.slice(i));
      if (rep) {
        let depth = 0;
        let k = i + rep[0].length - 1;
        for (; k < str.length; k++) {
          if (str[k] === '(') depth++;
          else if (str[k] === ')') { depth--; if (depth === 0) break; }
        }
        const inner = str.slice(i + rep[0].length, k);
        const times = Math.min(24, parseInt(rep[1], 10) || 1);
        const sub = parseGridTracks(inner);
        for (let r = 0; r < times; r++) {
          for (let s = 0; s < sub.tracks.length; s++) {
            if (s > 0) lines.push((sub.lines[s] || []).slice());
            tracks.push(sub.tracks[s]);
          }
          if (r < times - 1) lines.push((sub.lines[sub.tracks.length] || []).slice());
        }
        lines.push((sub.lines[sub.tracks.length] || []).slice());
        i = k + 1;
        continue;
      }
      let start = i;
      let depth = 0;
      while (i < str.length) {
        if (str[i] === '(') depth++;
        else if (str[i] === ')') depth--;
        else if (/\s/.test(str[i]) && depth === 0) break;
        i++;
      }
      tracks.push(str.slice(start, i));
      lines.push([]);
    }
    return { tracks: tracks, lines: lines };
  }

  function gridTrackList(template) {
    return parseGridTracks(template).tracks;
  }

  // 隐式轨道按 grid-auto-rows / grid-auto-columns 的列表循环取值。
  function autoGridTrack(tracks, index) {
    return tracks.length ? tracks[index % tracks.length] : 'auto';
  }

  /** 解析 grid-template-areas 的引号矩阵，得到区域名 → 行列区间 */
  function parseGridAreas(template) {
    if (!template) return null;
    const rows = [];
    const re = /"([^"]*)"|'([^']*)'/g;
    let m;
    while ((m = re.exec(String(template)))) {
      const line = (m[1] != null ? m[1] : m[2]).trim();
      rows.push(line ? line.split(/\s+/) : []);
    }
    if (!rows.length) return null;
    const areas = {};
    let colCount = 0;
    for (let r = 0; r < rows.length; r++) {
      colCount = Math.max(colCount, rows[r].length);
      for (let c = 0; c < rows[r].length; c++) {
        const name = rows[r][c];
        if (!name || name === '.') continue;
        const a = areas[name];
        if (!a) {
          areas[name] = { rowStart: r, rowEnd: r + 1, colStart: c, colEnd: c + 1 };
        } else {
          a.rowStart = Math.min(a.rowStart, r);
          a.rowEnd = Math.max(a.rowEnd, r + 1);
          a.colStart = Math.min(a.colStart, c);
          a.colEnd = Math.max(a.colEnd, c + 1);
        }
      }
    }
    return { areas: areas, rowCount: rows.length, colCount: colCount };
  }

  function layoutGrid(box, ctx) {
    const style = box.style;
    const contentX = box.contentX;
    const contentY = box.contentY;
    const contentW = box.contentW;
    const colGap = gapValue(style, true, ctx);
    const rowGap = gapValue(style, false, ctx);

    const areaInfo = parseGridAreas(style.gridTemplateAreas);
    const parsedTracks = parseGridTracks(style.gridTemplateColumns);
    let tracks = parsedTracks.tracks;
    const lineNames = parsedTracks.lines;
    const rowParsed = parseGridTracks(style.gridTemplateRows);
    const rowLineNames = rowParsed.lines;
    const rowTracks = rowParsed.tracks;
    const autoColTracks = parseGridTracks(style.gridAutoColumns).tracks;
    const autoRowTracks = parseGridTracks(style.gridAutoRows).tracks;
    const items = box.children.filter(function (c) {
      return c.style.position !== 'absolute' && c.style.position !== 'fixed';
    });
    // grid order：自动放置按 order-modified document order（对照 Taffy）
    items.sort(function (a, b) { return (a.style.order || 0) - (b.style.order || 0); });

    // repeat(auto-fill / auto-fit, minmax(X, 1fr)) 按容器宽度推导列数
    const autoRepeat = String(style.gridTemplateColumns || '')
      .match(/repeat\(\s*auto-(?:fill|fit)\s*,\s*minmax\(\s*([^,]+),/i);
    if (autoRepeat) {
      const minRaw = autoRepeat[1].trim();
      let minW = len(minRaw, contentW, style, ctx);
      if (minW == null || !(minW > 0)) minW = 200;
      const gapMin = colGap;
      const fitCount = Math.max(1, Math.floor((contentW + gapMin) / (minW + gapMin)));
      const fill = [];
      for (let i = 0; i < fitCount; i++) fill.push('1fr');
      tracks = fill;
    }

    const explicitColCount = tracks.length;
    let n = Math.max(1, tracks.length, areaInfo ? areaInfo.colCount : 0);
    // 显式 grid-column 可以超出模板列数，此时这些列也是隐式轨道。
    for (let i = 0; i < items.length; i++) {
      const rawColumn = String(items[i].style.gridColumn || '').trim();
      if (!rawColumn) continue;
      let m = rawColumn.match(/^(\d+)\s*\/\s*span\s+(\d+)/i);
      if (m) {
        n = Math.max(n, parseInt(m[1], 10) - 1 + parseInt(m[2], 10));
        continue;
      }
      m = rawColumn.match(/^(\d+)\s*\/\s*(\d+)$/);
      if (m) {
        n = Math.max(n, parseInt(m[2], 10) - 1);
        continue;
      }
      m = rawColumn.match(/^span\s+(\d+)/i);
      if (m) {
        n = Math.max(n, parseInt(m[1], 10));
        continue;
      }
      m = rawColumn.match(/^(\d+)$/);
      if (m) n = Math.max(n, parseInt(m[1], 10));
    }
    // 命名区域、显式定位或 span 产生的列没有模板时，用 grid-auto-columns 补齐。
    while (tracks.length < n) {
      tracks.push(autoGridTrack(autoColTracks, tracks.length - explicitColCount));
    }
    if (!items.length) {
      box._contentBottom = contentY;
      return;
    }

    // 解析 grid-area 的区域名
    function areaOf(item) {
      if (!areaInfo) return null;
      const raw = String(item.style.gridArea || '').trim();
      if (!raw) return null;
      const parts = raw.split('/').map(function (x) { return x.trim(); });
      const first = parts[0];
      const a = areaInfo.areas[first];
      if (a) {
        return {
          row: a.rowStart,
          rowSpan: a.rowEnd - a.rowStart,
          col: a.colStart,
          colSpan: a.colEnd - a.colStart
        };
      }
      // grid-area: 1 / 2 / 3 / 4
      if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
        const r0 = parseInt(parts[0], 10) - 1;
        const r1 = parseInt(parts[1], 10) - 1;
        if (r1 > r0) return { row: r0, rowSpan: r1 - r0, col: null, colSpan: 1 };
      }
      return null;
    }

    // 列宽在自动放置完成后计算：min-content 必须读取项的真实列，而不是元素序号取模

    // 解析 grid-column 的放置：命名线（content / content-start …）、数字线、span
    function lineIndexOf(name) {
      for (let i = 0; i < lineNames.length; i++) {
        if ((lineNames[i] || []).indexOf(name) !== -1) return i;
      }
      return -1;
    }
    function parseLineToken(token) {
      const t = token.trim();
      if (/^\d+$/.test(t)) return parseInt(t, 10) - 1; // 1 基 → 0 基
      const idx = lineIndexOf(t);
      return idx === -1 ? null : idx;
    }
    function columnPlacementOf(item) {
      const raw = String(item.style.gridColumn || '').trim();
      if (!raw) return null;
      // 单个自定义标识符：视为命名的起止线（content → content-start / content-end）
      if (/^[a-zA-Z_-][\w-]*$/.test(raw)) {
        let s = lineIndexOf(raw + '-start');
        let e = lineIndexOf(raw + '-end');
        if (s === -1 && e === -1) { s = lineIndexOf(raw); e = s === -1 ? -1 : s + 1; }
        if (s === -1 && e !== -1) s = e - 1;
        if (s < 0 || e <= s) return null;
        return { col: s, span: Math.min(n - s, e - s) };
      }
      const parts = raw.split('/').map(function (x) { return x.trim(); });
      if (parts.length === 1 && /^\d+$/.test(parts[0])) {
        const s = parseInt(parts[0], 10) - 1;
        return s >= 0 ? { col: s, span: 1 } : null;
      }
      if (parts.length === 2 && /^span\s+\d+$/i.test(parts[1])) {
        const s = parseLineToken(parts[0]);
        const sp = parseInt(parts[1].replace(/span\s+/i, ''), 10);
        if (s != null && s >= 0 && sp > 0) return { col: s, span: Math.min(n - s, sp) };
        return null;
      }
      if (parts.length === 2) {
        const s = parseLineToken(parts[0]);
        const e = parseLineToken(parts[1]);
        if (s != null && e != null && s >= 0 && e > s) return { col: s, span: Math.min(n - s, e - s) };
        return null;
      }
      return null;
    }

    function rowLineIndexOf(name) {
      for (let i = 0; i < rowLineNames.length; i++) {
        if ((rowLineNames[i] || []).indexOf(name) !== -1) return i;
      }
      return -1;
    }
    function parseRowToken(token) {
      const t = token.trim();
      if (/^\d+$/.test(t)) return parseInt(t, 10) - 1;
      const idx = rowLineIndexOf(t);
      return idx === -1 ? null : idx;
    }
    function rowPlacementOf(item) {
      const raw = String(item.style.gridRow || '').trim();
      if (!raw) return null;
      if (/^[a-zA-Z_-][\w-]*$/.test(raw)) {
        let s = rowLineIndexOf(raw + '-start');
        let e = rowLineIndexOf(raw + '-end');
        if (s === -1 && e === -1) { s = rowLineIndexOf(raw); e = s === -1 ? -1 : s + 1; }
        if (s === -1 && e !== -1) s = e - 1;
        if (s < 0 || e <= s) return null;
        return { row: s, rowSpan: e - s };
      }
      const parts = raw.split('/').map(function (x) { return x.trim(); });
      if (parts.length === 2 && /^span\s+\d+$/i.test(parts[1])) {
        const s = parseRowToken(parts[0]);
        const sp = parseInt(parts[1].replace(/span\s+/i, ''), 10);
        if (s != null && s >= 0 && sp > 0) return { row: s, rowSpan: sp };
        return null;
      }
      if (parts.length === 2) {
        const s = parseRowToken(parts[0]);
        const e = parseRowToken(parts[1]);
        if (s != null && e != null && s >= 0 && e > s) return { row: s, rowSpan: e - s };
        return null;
      }
      if (/^\d+$/.test(raw)) return { row: parseInt(raw, 10) - 1, rowSpan: 1 };
      return null;
    }

    // 支持 grid-column: span N / 起止线，按行扫描空位放置
    function spanOf(raw) {
      const s = String(raw || '').trim();
      let m = s.match(/span\s+(\d+)/i);
      if (m) return Math.max(1, Math.min(n, parseInt(m[1], 10)));
      m = s.match(/^(\d+)\s*\/\s*(\d+)$/);
      if (m) return Math.max(1, Math.min(n, parseInt(m[2], 10) - parseInt(m[1], 10)));
      m = s.match(/^(\d+)\s*\/\s*span\s+(\d+)$/i);
      if (m) return Math.max(1, Math.min(n, parseInt(m[2], 10)));
      return 1;
    }
    function colX(col) {
      let x = baseX;
      for (let k = 0; k < col; k++) x += widths[k] + colGap;
      return x;
    }
    function colSpanWidth(col, span) {
      let w = 0;
      for (let k = 0; k < span; k++) w += widths[col + k] || 0;
      return w + colGap * (span - 1);
    }

    // 1) 计算显式位置（grid-area / grid-row / grid-column）
    const placements = items.map(function (item) {
      const area = areaOf(item);
      const colExplicit = columnPlacementOf(item);
      let col = area && area.col != null ? area.col : null;
      let colSpan = area ? area.colSpan : 1;
      if (colExplicit) { col = colExplicit.col; colSpan = colExplicit.span; }
      else if (!area) colSpan = spanOf(item.style.gridColumn);
      let row = area ? area.row : null;
      let rowSpan = area ? area.rowSpan : 1;
      const rowExplicit = rowPlacementOf(item);
      if (rowExplicit) { row = rowExplicit.row; rowSpan = rowExplicit.rowSpan; }
      return {
        item: item,
        col: col,
        colSpan: Math.max(1, Math.min(n, colSpan || 1)),
        row: row,
        rowSpan: Math.max(1, rowSpan || 1)
      };
    });

    const occupied = [];
    function mark(row, col, rowSpan, colSpan) {
      for (let r = row; r < row + rowSpan; r++) {
        if (!occupied[r]) occupied[r] = [];
        for (let c = col; c < col + colSpan; c++) occupied[r][c] = true;
      }
    }
    function isFree(row, col, rowSpan, colSpan) {
      if (col < 0 || col + colSpan > n) return false;
      for (let r = row; r < row + rowSpan; r++) {
        if (!occupied[r]) continue;
        for (let c = col; c < col + colSpan; c++) {
          if (occupied[r][c]) return false;
        }
      }
      return true;
    }

    // 先登记两个方向都显式的项
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      if (p.row != null && p.col != null) mark(p.row, p.col, p.rowSpan, p.colSpan);
    }

    let cursorRow = 0;
    let cursorCol = 0;
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      if (p.row != null && p.col != null) continue;
      if (p.col != null && p.row == null) {
        let r = 0;
        while (r < 400 && !isFree(r, p.col, p.rowSpan, p.colSpan)) r++;
        p.row = r;
      } else if (p.row != null && p.col == null) {
        let c = 0;
        while (c + p.colSpan <= n && !isFree(p.row, c, p.rowSpan, p.colSpan)) c++;
        if (c + p.colSpan > n) c = Math.max(0, n - p.colSpan);
        p.col = c;
      } else {
        let guard = 0;
        while (guard++ < 10000) {
          if (cursorCol + p.colSpan > n) { cursorRow++; cursorCol = 0; continue; }
          if (isFree(cursorRow, cursorCol, 1, p.colSpan)) { p.row = cursorRow; p.col = cursorCol; break; }
          cursorCol++;
        }
        if (p.row == null) { p.row = 0; p.col = 0; }
      }
      mark(p.row, p.col, p.rowSpan, p.colSpan);
      if (p.row === cursorRow && p.col === cursorCol) cursorCol += p.colSpan;
    }

    // 每个轨道的内容宽度：使用完成自动放置后的真实列位置
    const perCol = [];
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      const contentWidth = maxContentWidth(p.item, ctx);
      if (p.colSpan === 1) {
        perCol[p.col] = Math.max(perCol[p.col] || 0, contentWidth);
      } else {
        const share = contentWidth / p.colSpan;
        for (let c = p.col; c < p.col + p.colSpan; c++) {
          perCol[c] = Math.max(perCol[c] || 0, share);
        }
      }
    }

    const cols = [];
    let fixedSum = 0;
    let flexSum = 0;
    for (let i = 0; i < n; i++) {
      let t = String(tracks[i] || 'auto').trim().toLowerCase();
      if (/^minmax\(/.test(t)) {
        const inner = t.slice(t.indexOf('(') + 1, t.lastIndexOf(')')).split(',');
        t = (inner[1] || '1fr').trim();
      }
      const fs = parseFloat(t);
      if (/fr$/.test(t) && isFinite(fs)) { cols.push({ fr: fs }); flexSum += fs; continue; }
      if (t === 'auto') { cols.push({ auto: true }); flexSum += 1; continue; }
      if (/^(min-content|max-content)$/.test(t)) {
        const w = perCol[i] || 0;
        cols.push({ px: w }); fixedSum += w; continue;
      }
      const px = len(t, contentW, style, ctx);
      if (px != null) { cols.push({ px: px }); fixedSum += px; }
      else { cols.push({ auto: true }); flexSum += 1; }
    }

    const gaps = colGap * (n - 1);
    const free = Math.max(0, contentW - fixedSum - gaps);
    const perFr = flexSum > 0 ? free / flexSum : 0;
    const widths = cols.map(function (col) {
      if (col.px != null) return col.px;
      if (col.fr != null) return perFr * col.fr;
      return perFr;
    });

    // 全部为内容宽列时按内容收缩并居中
    const trackTotal = widths.reduce(function (a, b) { return a + b; }, 0) + gaps;
    let baseX = contentX;
    if (flexSum === 0 && trackTotal < contentW) {
      const padH = box.padding.left + box.padding.right + box.border.left + box.border.right;
      const offset = (contentW - trackTotal) / 2;
      baseX = contentX + offset;
      box.contentX = baseX;
      box.contentW = trackTotal;
      box.w = trackTotal + padH;
      box.x = baseX - box.border.left - box.padding.left;
    }

    const justifyItems = style.justifyItems || 'stretch';
    function justifyOf(item) {
      const self = item.style.justifySelf;
      return self && self !== 'auto' ? self : justifyItems;
    }
    function horizontalBox(p) {
      const trackX = colX(p.col);
      const trackW = colSpanWidth(p.col, p.colSpan);
      const mode = justifyOf(p.item);
      if (mode === 'stretch' || mode === 'normal' || mode === 'auto') {
        return { x: trackX, w: trackW };
      }
      // start / center / end 按内容收缩，不强行拉伸到整个轨道
      const itemW = Math.max(0, Math.min(trackW, maxContentWidth(p.item, ctx, trackW)));
      let x = trackX;
      if (mode === 'center' || mode === 'safe center' || mode === 'unsafe center') x += (trackW - itemW) / 2;
      else if (mode === 'end' || mode === 'right' || mode === 'flex-end') x += trackW - itemW;
      return { x: x, w: itemW };
    }
    function alignOf(item) {
      const self = item.style.alignSelf;
      return self && self !== 'auto' ? self : (style.alignItems || 'stretch');
    }
    function spanHeight(p) {
      let h = rowGap * (p.rowSpan - 1);
      for (let r = p.row; r < p.row + p.rowSpan; r++) h += rowHeights[r] || 0;
      return h;
    }
    function rowTrackAt(r) {
      if (r < rowTracks.length) return rowTracks[r];
      return autoGridTrack(autoRowTracks, r - rowTracks.length);
    }

    // 2) 行高：显式行读 grid-template-rows，隐式行读 grid-auto-rows，再按内容撑开
    let rowCount = Math.max(1, rowTracks.length, areaInfo ? areaInfo.rowCount : 1);
    for (let i = 0; i < placements.length; i++) {
      rowCount = Math.max(rowCount, placements[i].row + placements[i].rowSpan);
    }
    const rowHeights = new Array(rowCount).fill(0);
    for (let r = 0; r < rowCount; r++) {
      const t = String(rowTrackAt(r) || '').trim().toLowerCase();
      if (!t || t === 'auto' || /fr$/.test(t) || /^(min-content|max-content)$/.test(t)) continue;
      let token = t;
      if (/^minmax\(/.test(t)) token = t.slice(t.indexOf('(') + 1, t.lastIndexOf(')')).split(',')[0].trim();
      const px = len(token, box.contentH || ctx.viewport.height, style, ctx);
      if (px != null && px > 0) rowHeights[r] = px;
    }

    // 第一次布局：测量每项高度，同时应用 justify-items / justify-self 的水平对齐
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      const hb = horizontalBox(p);
      layoutBox(p.item, { x: hb.x, y: contentY, w: hb.w, h: undefined }, ctx, {});
      const outerH = p.item.h + p.item.margin.top + p.item.margin.bottom;
      if (p.rowSpan === 1) {
        rowHeights[p.row] = Math.max(rowHeights[p.row] || 0, outerH);
      } else {
        p._measure = outerH;
      }
    }
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      if (p.rowSpan <= 1 || p._measure == null) continue;
      let sum = rowGap * (p.rowSpan - 1);
      for (let r = p.row; r < p.row + p.rowSpan; r++) sum += rowHeights[r] || 0;
      if (p._measure > sum) rowHeights[p.row + p.rowSpan - 1] += p._measure - sum;
    }

    // 容器有确定高度时，自动行按 align-content:stretch 吸收剩余空间；
    // 否则单行图标（如 .icon-btn 内的 svg）会贴在容器顶部而不是居中。
    const totalRows = rowHeights.reduce(function (a, b) { return a + b; }, 0) + rowGap * Math.max(0, rowCount - 1);
    const alignContent = style.alignContent || 'normal';
    if ((alignContent === 'normal' || alignContent === 'stretch') && box.contentH > totalRows + 0.5) {
      const autoRows = [];
      for (let r = 0; r < rowCount; r++) {
        const t = String(rowTrackAt(r) || '').trim().toLowerCase();
        if (!t || t === 'auto' || /^(min-content|max-content)$/.test(t)) autoRows.push(r);
      }
      if (autoRows.length) {
        const add = (box.contentH - totalRows) / autoRows.length;
        for (const r of autoRows) rowHeights[r] += add;
      }
    }

    const rowY = [];
    let cursorY = contentY;
    for (let r = 0; r < rowCount; r++) {
      rowY[r] = cursorY;
      cursorY += (rowHeights[r] || 0) + rowGap;
    }

    // 3) 写入最终纵向位置；align-items:stretch 的 auto 高项目需按最终行高重排一次
    let bottom = contentY;
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      const mode = alignOf(p.item);
      const autoHeight = !(p.item.style.height && p.item.style.height !== 'auto');
      if (autoHeight && (mode === 'stretch' || mode === 'normal' || mode === 'auto')) {
        const hb = horizontalBox(p);
        const padV = p.item.padding.top + p.item.padding.bottom + p.item.border.top + p.item.border.bottom;
        const target = spanHeight(p) - p.item.margin.top - p.item.margin.bottom;
        layoutBox(p.item, { x: hb.x, y: contentY, w: hb.w, h: undefined }, ctx, {
          forcedContentHeight: Math.max(0, target - padV)
        });
      }
      const outerH = p.item.h + p.item.margin.top + p.item.margin.bottom;
      const extra = Math.max(0, spanHeight(p) - outerH);
      let alignDy = 0;
      if (mode === 'center' || mode === 'safe center' || mode === 'unsafe center') alignDy = extra / 2;
      else if (mode === 'end' || mode === 'flex-end') alignDy = extra;
      const dy = (rowY[p.row] != null ? rowY[p.row] : contentY) - contentY + alignDy;
      if (dy) shiftBox(p.item, 0, dy);
      bottom = Math.max(bottom, p.item.y + p.item.h + p.item.margin.bottom);
    }
    box._contentBottom = bottom;
  }

  /* ---------------- Flex 布局 ---------------- */

  /** 解析 aspect-ratio：支持 "16 / 9"、"1.777"、"auto 4 / 3" */
  function aspectRatioValue(raw) {
    if (!raw) return 0;
    const m = String(raw).trim().match(/([\d.]+)\s*(?:\/\s*([\d.]+))?/);
    if (!m) return 0;
    const a = parseFloat(m[1]);
    const b = m[2] != null ? parseFloat(m[2]) : 1;
    if (!isFinite(a) || !isFinite(b) || a <= 0 || b <= 0) return 0;
    return a / b;
  }

  function gapValue(style, isRow, ctx) {
    const raw = isRow ? style.columnGap : style.rowGap;
    if (!raw || raw === 'normal') return 0;
    const v = len(raw, ctx.viewport.width, style, ctx);
    return v == null ? 0 : v;
  }

  function flexBaseWidth(item, cbW, ctx) {
    const s = item.style;
    const edges = resolveEdges(s, cbW, ctx);
    const padH = edges.p.left + edges.p.right + edges.b.left + edges.b.right;
    const ml = edges.m.left.auto ? 0 : edges.m.left.px;
    const mr = edges.m.right.auto ? 0 : edges.m.right.px;

    let content = null;
    // 指定尺寸建议：flex-basis 优先，其次 width；无显式尺寸时按内容宽度。
    const basis = s.flexBasis && s.flexBasis !== 'auto' && s.flexBasis !== 'content';
    if (basis) {
      const bp = len(s.flexBasis, cbW, s, ctx);
      if (bp != null) content = s.boxSizing === 'border-box' ? bp - padH : bp;
    } else if (s.width && s.width !== 'auto') {
      const wp = len(s.width, cbW, s, ctx);
      if (wp != null) content = s.boxSizing === 'border-box' ? wp - padH : wp;
    }
    if (content == null) {
      const mc = Math.max(0, Math.ceil(maxContentWidth(item, ctx, cbW) - padH));
      content = Math.max(0, Math.min(mc, cbW - padH - ml - mr));
    }
    content = Math.max(0, content);
    return {
      content: content,
      padH: padH,
      ml: ml,
      mr: mr,
      outer: content + padH + ml + mr
    };
  }

  // min-content 文本宽：空白与 CJK/假名/谚文逐字都是断点，取最宽的不可断单元
  function minLineWidth(text, style, mctx) {
    const ws = style.whiteSpace;
    const t = transformText(text, style);
    // nowrap 不允许任何断行，min-content 即整行宽度；否则会被按字符拆开算得过小。
    if (ws === 'pre' || ws === 'pre-wrap' || ws === 'nowrap') {
      let max = 0;
      for (const line of (ws === 'nowrap' ? [t.replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '')] : t.split('\n'))) {
        max = Math.max(max, measureText(line, style, mctx));
      }
      return max;
    }
    const collapsed = t.replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '');
    if (!collapsed) return 0;
    const units = [];
    let run = '';
    for (const ch of collapsed) {
      if (/[⺀-鿿豈-﫿＀-￯぀-ヿ가-힯]/.test(ch)) {
        if (run) { units.push(run); run = ''; }
        units.push(ch);
      } else if (ch === ' ') {
        if (run) { units.push(run); run = ''; }
      } else run += ch;
    }
    if (run) units.push(run);
    let max = 0;
    for (const u of units) max = Math.max(max, measureText(u, style, mctx));
    return max;
  }

  // 内容最小尺寸（min-content）近似：忽略本盒自身定宽指定；块容器取子项最大，flex 行取子项之和
  function contentMinWidth(box, ctx, cbW) {
    if (!box || box.hidden) return 0;
    const s = box.style;
    const pads = resolveEdges(s, cbW == null ? 0 : cbW, ctx);
    const padH = pads.p.left + pads.p.right + pads.b.left + pads.b.right;
    if (box.type === 'text') return minLineWidth(box.text, s, ctx.mctx) + padH;
    if (box.type === 'image') {
      const el = box.element;
      const nat = el && el.tagName === 'svg' ? svgSize(el, null, null, ctx) :
        el && (el.tagName === 'video' || el.tagName === 'audio') ? mediaSize(el) :
        ctx.engine.getImageSize(ctx.engine.imageSourceOf(el), el);
      // 定高 + width:auto 的图片，min-content 宽度由高度与固有比例决定；
      // 直接取自然宽会让 flex 自动最小尺寸把 Logo 撑成原始像素宽。
      const natRatio = nat && nat.w > 0 && nat.h > 0 ? nat.w / nat.h : 0;
      const fixedH = s.height && s.height !== 'auto' && s.height !== 'none' ?
        len(s.height, null, s, ctx) : null;
      return (fixedH != null && natRatio ? fixedH * natRatio : (nat ? nat.w : 0)) + padH;
    }
    if (box.type === 'control') return intrinsicControlWidth(box, ctx) + padH;
    let max = 0, sum = 0;
    for (const child of box.children || []) {
      if (child.hidden || child.type === 'float') continue;
      const cs = child.style;
      if (cs.position === 'absolute' || cs.position === 'fixed') continue;
      const w = contentMinWidth(child, ctx, null);
      if (w > max) max = w;
      sum += w;
    }
    if (s.display === 'flex' && s.flexDirection !== 'column' && s.flexDirection !== 'column-reverse') return sum + padH;
    return max + padH;
  }

  // CSS Flexbox §4.5：min-width:auto 时，定宽项的自动最小尺寸 = min(内容尺寸, 指定尺寸)。
  // 没有定宽指定的项不在此收口（否则长文本会被 max-content 下限撑破而无法换行）。
  function flexAutoMinWidth(item, cbW, ctx) {
    const s = item.style;
    const e = resolveEdges(s, cbW, ctx);
    const padH = e.p.left + e.p.right + e.b.left + e.b.right;
    let specified = null;
    if (s.width && s.width !== 'auto') {
      const wp = len(s.width, cbW, s, ctx);
      if (wp != null) specified = Math.max(0, s.boxSizing === 'border-box' ? wp - padH : wp);
    }
    // 规范 §4.5：自动最小尺寸只受"尺寸建议"= width（或 aspect-ratio 换算尺寸）约束，
    // flex-basis 不参与。此前把 flex-basis:0%（flex:1 之类的常见写法）当作尺寸建议，
    // 会把内容最小宽直接夹成 0，使 min-width:auto 的项塌缩（如百度提示胶囊宽度为 0）。
    // 显式 min-width 优先于自动最小尺寸
    if (s.minWidth && s.minWidth !== 'auto') return null;
    // 滚动容器不参与 content-based 最小尺寸
    if (s.overflowX !== 'visible' || s.overflowY !== 'visible') return null;
    let result = Math.max(0, contentMinWidth(item, ctx, cbW) - padH);
    // 自动最小尺寸还要与指定尺寸建议取较小者，否则 width:100% 的项会被自身撑宽。
    if (specified != null) result = Math.min(result, specified);
    if (s.maxWidth && s.maxWidth !== 'none') {
      const mv = len(s.maxWidth, cbW, s, ctx);
      if (mv != null) result = Math.min(result, s.boxSizing === 'border-box' ? mv - padH : mv);
    }
    return Math.max(0, result);
  }

  function layoutFlex(box, ctx) {
    const style = box.style;
    const direction = style.flexDirection || 'row';
    const isRow = direction === 'row' || direction === 'row-reverse';
    const isReverse = direction === 'row-reverse' || direction === 'column-reverse';
    const wrap = style.flexWrap === 'wrap' || style.flexWrap === 'wrap-reverse';
    const gap = gapValue(style, isRow, ctx);
    const justify = style.justifyContent || 'flex-start';
    const alignItems = style.alignItems || 'stretch';
    const contentX = box.contentX;
    const contentY = box.contentY;
    const contentW = box.contentW;
    const minCrossH = isRow && !box._definiteH && box._minContentH != null ? box._minContentH : 0;
    const definiteH = box._definiteH || minCrossH > 0;
    const definiteContentH = box._definiteH ? box.contentH : minCrossH;
    const items = box.children.filter(function (c) {
      return c.style.position !== 'absolute' && c.style.position !== 'fixed';
    });
    // flex order：按 order-modified document order 排列（稳定排序）
    items.sort(function (a, b) { return (a.style.order || 0) - (b.style.order || 0); });

    if (isRow) {
      const bases = items.map(function (item) { return flexBaseWidth(item, contentW, ctx); });

      let groups = [];
      if (wrap) {
        let current = [];
        let sum = 0;
        for (let i = 0; i < items.length; i++) {
          const outer = bases[i].outer;
          if (current.length && sum + gap + outer > contentW + 0.5) {
            groups.push(current);
            current = [];
            sum = 0;
          }
          if (current.length) sum += gap;
          current.push(i);
          sum += outer;
        }
        if (current.length) groups.push(current);
      } else {
        groups = [items.map(function (_, i) { return i; })];
      }

      let y = contentY;
      const lines = [];
      for (let g = 0; g < groups.length; g++) {
        const group = groups[g];
        let baseTotal = 0;
        let growSum = 0;
        let shrinkSum = 0;
        for (let k = 0; k < group.length; k++) {
          const i = group[k];
          baseTotal += bases[i].outer;
          growSum += items[i].style.flexGrow || 0;
          shrinkSum += (items[i].style.flexShrink != null ? items[i].style.flexShrink : 1) * bases[i].content;
        }
        if (group.length > 1) baseTotal += gap * (group.length - 1);

        const free = contentW - baseTotal;
        let widths = group.map(function (i) {
          let c = bases[i].content;
          if (free > 0 && growSum > 0) {
            c += free * ((items[i].style.flexGrow || 0) / growSum);
          } else if (free < 0 && shrinkSum > 0) {
            const factor = (items[i].style.flexShrink != null ? items[i].style.flexShrink : 1) * bases[i].content;
            c += free * (factor / shrinkSum);
          }
          const autoMin = flexAutoMinWidth(items[i], contentW, ctx);
          if (autoMin != null) c = Math.max(c, autoMin);
          return Math.max(0, c);
        });
        // §9.9 简化收敛：触及自动最小尺寸的项视为冻结，把超额占用继续分给仍可收缩的项
        for (let pass = 0; pass < 4; pass++) {
          let total = gap * Math.max(0, group.length - 1);
          group.forEach(function (i, k) { total += widths[k] + bases[i].padH + bases[i].ml + bases[i].mr; });
          const excess = total - contentW;
          if (excess <= 0.01) break;
          const movable = [];
          let movableShrink = 0;
          group.forEach(function (i, k) {
            const autoMin = flexAutoMinWidth(items[i], contentW, ctx);
            const floor = autoMin == null ? 0 : autoMin;
            if (widths[k] > floor + 0.01) {
              movable.push(k);
              movableShrink += (items[i].style.flexShrink != null ? items[i].style.flexShrink : 1) * Math.max(1, bases[i].content);
            }
          });
          if (!movable.length || movableShrink <= 0) break;
          let changed = false;
          for (const k of movable) {
            const i = group[k];
            const autoMin = flexAutoMinWidth(items[i], contentW, ctx);
            const floor = autoMin == null ? 0 : autoMin;
            const share = ((items[i].style.flexShrink != null ? items[i].style.flexShrink : 1) * Math.max(1, bases[i].content)) / movableShrink;
            const next = Math.max(floor, widths[k] - excess * share);
            if (Math.abs(next - widths[k]) > 0.01) { widths[k] = next; changed = true; }
          }
          if (!changed) break;
        }

        // 主轴 auto 外边距：按规范吸收单行剩余空间；两端 auto 时即居中。
        // 旧实现只在布局后把项推到最右，会把后续项挤出容器。
        let autoCount = 0;
        for (let k = 0; k < group.length; k++) {
          const ms = items[group[k]].style.margin || {};
          if (ms.left === 'auto') autoCount++;
          if (ms.right === 'auto') autoCount++;
        }
        let autoExtra = 0;
        if (autoCount > 0) {
          let outer = gap * Math.max(0, group.length - 1);
          for (let k = 0; k < group.length; k++) {
            outer += widths[k] + bases[group[k]].padH + bases[group[k]].ml + bases[group[k]].mr;
          }
          autoExtra = Math.max(0, contentW - outer) / autoCount;
        }

        // 先按宽度布局
        let cursor = contentX;
        const laid = [];
        for (let k = 0; k < group.length; k++) {
          const i = group[k];
          const item = items[i];
          const ms = item.style.margin || {};
          if (ms.left === 'auto') cursor += autoExtra;
          layoutBox(item, { x: cursor, y: y, w: contentW, h: definiteH ? definiteContentH : undefined }, ctx,
            { forcedContentWidth: widths[k], flexItem: true });
          laid.push(item);
          cursor = item.x + item.w + (ms.right === 'auto' ? autoExtra : item.margin.right) + gap;
        }

        let crossH = 0;
        for (let k = 0; k < laid.length; k++) {
          const item = laid[k];
          crossH = Math.max(crossH, item.h + item.margin.top + item.margin.bottom);
        }
        // 单行时交叉轴尺寸取容器尺寸；多行时每行保持自身高度，由 align-content 分配剩余空间。
        if (definiteH && groups.length === 1) crossH = Math.max(crossH, definiteContentH);

        // 拉伸
        for (let k = 0; k < laid.length; k++) {
          const item = laid[k];
          const align = item.style.alignSelf && item.style.alignSelf !== 'auto' ? item.style.alignSelf : alignItems;
          const autoHeight = !(item.style.height && item.style.height !== 'auto');
          if (align === 'stretch' && autoHeight) {
            const targetH = Math.max(0, crossH - item.margin.top - item.margin.bottom);
            const padV = item.padding.top + item.padding.bottom + item.border.top + item.border.bottom;
            const bsItem = item.style.boxSizing === 'border-box';
            let targetCH = Math.max(0, targetH - padV);
            // stretch 同样受 min/max-height 约束
            if (item.style.maxHeight && item.style.maxHeight !== 'none') {
              const v = len(item.style.maxHeight, definiteContentH, item.style, ctx);
              if (v != null) targetCH = Math.min(targetCH, bsItem ? v - padV : v);
            }
            if (item.style.minHeight) {
              const v = len(item.style.minHeight, definiteContentH, item.style, ctx);
              if (v != null) targetCH = Math.max(targetCH, bsItem ? v - padV : v);
            }
            // stretch 后的高度是后代百分比高度的基准，需要重新布局子树。
            layoutBox(item, { x: item.x, y: item.y, w: contentW, h: definiteH ? definiteContentH : undefined }, ctx, {
              originX: item.x, originY: item.y, forcedContentWidth: item.contentW,
              forcedContentHeight: Math.max(0, targetCH), flexItem: true
            });
          }
        }

        // 交叉轴对齐
        for (let k = 0; k < laid.length; k++) {
          const item = laid[k];
          const align = item.style.alignSelf && item.style.alignSelf !== 'auto' ? item.style.alignSelf : alignItems;
          let targetY = y + item.margin.top;
          if (align === 'center') {
            targetY = y + (crossH - (item.h + item.margin.top + item.margin.bottom)) / 2 + item.margin.top;
          } else if (align === 'flex-end' || align === 'end') {
            targetY = y + crossH - item.h - item.margin.bottom;
          }
          if (targetY !== item.y) shiftBox(item, 0, targetY - item.y);
        }

        // 主轴对齐
        let totalWidth = 0;
        for (let k = 0; k < laid.length; k++) {
          totalWidth += laid[k].w + laid[k].margin.left + laid[k].margin.right;
        }
        if (laid.length > 1) totalWidth += gap * (laid.length - 1);
        const freeMain = contentW - totalWidth;
        let offset = 0;
        let between = gap;
        if (freeMain > 0 && autoCount === 0) {
          if (justify === 'center') offset = freeMain / 2;
          else if (justify === 'flex-end' || justify === 'end') offset = freeMain;
          else if (justify === 'space-between' && laid.length > 1) between = gap + freeMain / (laid.length - 1);
          else if (justify === 'space-around' && laid.length) {
            const unit = freeMain / laid.length;
            offset = unit / 2;
            between = gap + unit;
          } else if (justify === 'space-evenly' && laid.length) {
            const unit = freeMain / (laid.length + 1);
            offset = unit;
            between = gap + unit;
          }
        }
        if (offset || between !== gap) {
          let x = contentX + offset;
          for (let k = 0; k < laid.length; k++) {
            const item = laid[k];
            const targetX = x + item.margin.left;
            if (targetX !== item.x) shiftBox(item, targetX - item.x, 0);
            x += item.w + item.margin.left + item.margin.right + between;
          }
        }

        if (isReverse) {
          let maxRight = contentX;
          for (let k = 0; k < laid.length; k++) maxRight = Math.max(maxRight, laid[k].x + laid[k].w + laid[k].margin.right);
          for (let k = 0; k < laid.length; k++) {
            const item = laid[k];
            const targetX = contentX + (maxRight - contentX) - (item.x + item.w - contentX) - item.margin.right;
            shiftBox(item, targetX - item.x, 0);
          }
        }

        lines.push({ y: y, crossH: crossH, items: laid });
        y += crossH + gap;
      }
      box._contentBottom = Math.max(contentY, y - (groups.length ? gap : 0));

      // align-content + wrap-reverse：多行时在交叉轴分配剩余空间
      if (lines.length) {
        const n = lines.length;
        const total = lines.reduce(function (s, l) { return s + l.crossH; }, 0) + gap * (n - 1);
        const free = definiteH ? Math.max(0, definiteContentH - total) : 0;
        let offset = 0;
        let between = gap;
        const ac = style.alignContent || 'stretch';
        if (free > 0) {
          if (ac === 'center') offset = free / 2;
          else if (ac === 'flex-end' || ac === 'end') offset = free;
          else if (ac === 'space-between' && n > 1) between = gap + free / (n - 1);
          else if (ac === 'space-around') {
            const u = free / n;
            offset = u / 2;
            between = gap + u;
          } else if (ac === 'space-evenly') {
            const u = free / (n + 1);
            offset = u;
            between = gap + u;
          }
        }
        const containerCross = definiteH ? definiteContentH : total;
        const reverseWrap = wrap && style.flexWrap === 'wrap-reverse';
        let cursor = offset;
        for (let li = 0; li < n; li++) {
          const line = lines[li];
          const top = reverseWrap ?
            contentY + containerCross - cursor - line.crossH :
            contentY + cursor;
          const delta = top - line.y;
          if (delta) {
            for (let k = 0; k < line.items.length; k++) shiftBox(line.items[k], 0, delta);
          }
          cursor += line.crossH + between;
        }
        let lineBottom = contentY;
        for (let li = 0; li < n; li++) {
          const its = lines[li].items;
          for (let k = 0; k < its.length; k++) {
            lineBottom = Math.max(lineBottom, its[k].y + its[k].h + its[k].margin.bottom);
          }
        }
        box._contentBottom = Math.max(box.contentY, lineBottom);
      }
    } else {
      // column
      let y = contentY;
      const laid = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        layoutBox(item, { x: contentX, y: y, w: contentW, h: definiteH ? definiteContentH : undefined }, ctx, { flexItem: true });
        laid.push(item);
        y = item.y + item.h + item.margin.bottom + gap;
      }
      let total = y - contentY;
      if (laid.length) total -= gap;
      if (definiteH && justify !== 'flex-start') {
        const free = Math.max(0, box.contentH - total);
        let offset = 0;
        let between = gap;
        if (justify === 'center') offset = free / 2;
        else if (justify === 'flex-end' || justify === 'end') offset = free;
        else if (justify === 'space-between' && laid.length > 1) between = gap + free / (laid.length - 1);
        else if (justify === 'space-around' && laid.length) {
          const unit = free / laid.length;
          offset = unit / 2;
          between = gap + unit;
        } else if (justify === 'space-evenly' && laid.length) {
          const unit = free / (laid.length + 1);
          offset = unit;
          between = gap + unit;
        }
        if (offset || between !== gap) {
          let cursorY = contentY + offset;
          for (let i = 0; i < laid.length; i++) {
            const item = laid[i];
            const targetY = cursorY + item.margin.top;
            shiftBox(item, 0, targetY - item.y);
            cursorY += item.h + item.margin.top + item.margin.bottom + between;
          }
        }
      }
      if (isReverse) {
        let maxBottom = contentY;
        for (let i = 0; i < laid.length; i++) maxBottom = Math.max(maxBottom, laid[i].y + laid[i].h + laid[i].margin.bottom);
        for (let i = 0; i < laid.length; i++) {
          const item = laid[i];
          const targetY = contentY + (maxBottom - contentY) - (item.y + item.h - contentY) - item.margin.bottom;
          shiftBox(item, 0, targetY - item.y);
        }
      }
      box._contentBottom = Math.max(contentY, y - (laid.length ? gap : 0));
    }
  }

  /* ---------------- 表格布局 ---------------- */

  function collectRows(box, out) {
    for (let i = 0; i < box.children.length; i++) {
      const child = box.children[i];
      if (child.type === 'row') out.push(child);
      else if (child.type === 'group') collectRows(child, out);
    }
  }

  function tableColumns(box, ctx) {
    const rows = [];
    collectRows(box, rows);
    let colCount = 0;
    for (let i = 0; i < rows.length; i++) {
      let cells = 0;
      for (let k = 0; k < rows[i].children.length; k++) {
        if (rows[i].children[k].type === 'cell') cells++;
      }
      colCount = Math.max(colCount, cells);
    }
    const widths = new Array(colCount).fill(0);
    for (let i = 0; i < rows.length; i++) {
      let col = 0;
      for (let k = 0; k < rows[i].children.length; k++) {
        const cell = rows[i].children[k];
        if (cell.type !== 'cell') continue;
        widths[col] = Math.max(widths[col], maxContentWidth(cell, ctx));
        col++;
      }
    }
    return { rows: rows, widths: widths };
  }

  function layoutTable(box, ctx) {
    const info = tableColumns(box, ctx);
    const rows = info.rows;
    const widths = info.widths;
    const spacing = tableSpacing(box.style);
    const cols = widths.length;
    let intrinsic = 0;
    for (let i = 0; i < cols; i++) intrinsic += widths[i];
    intrinsic += spacing * (cols + 1);

    if (box.contentW > intrinsic && cols > 0) {
      const extra = box.contentW - intrinsic;
      for (let i = 0; i < cols; i++) widths[i] += extra / cols;
    }

    let y = box.contentY + spacing;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const cells = [];
      for (let k = 0; k < row.children.length; k++) {
        if (row.children[k].type === 'cell') cells.push(row.children[k]);
      }
      let x = box.contentX + spacing;
      let rowH = 0;

      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        const colW = widths[c] != null ? widths[c] : (box.contentW - spacing * (cells.length + 1)) / Math.max(1, cells.length);
        const edges = resolveEdges(cell.style, colW, ctx);
        const padH = edges.p.left + edges.p.right + edges.b.left + edges.b.right;
        const forcedW = Math.max(0, colW - padH);
        layoutBox(cell, { x: 0, y: 0, w: colW, h: undefined }, ctx,
          { forcedContentWidth: forcedW, originX: x, originY: y });
        cell.w = colW;
        rowH = Math.max(rowH, cell.h);
        x += colW + spacing;
      }

      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        const extra = rowH - cell.h;
        if (extra > 0) {
          const padVB = cell.padding.top + cell.padding.bottom + cell.border.top + cell.border.bottom;
          cell.h = rowH;
          cell.contentH = Math.max(0, rowH - padVB);
          const va = cell.style.verticalAlign;
          if (va === 'middle') shiftChildren(cell, extra / 2);
          else if (va === 'bottom') shiftChildren(cell, extra);
        }
      }

      row.x = box.contentX;
      row.y = y;
      row.w = box.contentW;
      row.h = rowH;
      y += rowH + spacing;
    }

    // 分组盒（thead/tbody/tfoot）范围
    for (let i = 0; i < box.children.length; i++) {
      const group = box.children[i];
      if (group.type !== 'group') continue;
      const groupRows = [];
      collectRows(group, groupRows);
      if (groupRows.length) {
        const top = groupRows[0].y;
        const last = groupRows[groupRows.length - 1];
        group.x = box.contentX;
        group.y = top;
        group.w = box.contentW;
        group.h = last.y + last.h - top;
      }
    }

    box._contentBottom = y;
  }

  function shiftChildren(box, dy) {
    if (!dy) return;
    for (let i = 0; i < box.children.length; i++) shiftBox(box.children[i], 0, dy);
  }

  /* ---------------- 图片 / 表单控件 ---------------- */

  function layoutImage(box, cb, ctx, opts) {
    const s = box.style;
    const edges = resolveEdges(s, cb.w, ctx);
    const m = edges.m;
    const p = edges.p;
    const b = edges.b;
    const padH = p.left + p.right;
    const padV = p.top + p.bottom;
    const borH = b.left + b.right;
    const borV = b.top + b.bottom;
    const size = imageDimensions(box, cb, ctx, opts);
    const wpx = size.w, hpx = size.h;

    const ml = m.left.auto ? 0 : m.left.px;
    box.margin = { top: m.top.px, right: m.right.auto ? 0 : m.right.px, bottom: m.bottom.px, left: ml };
    box.padding = { top: p.top, right: p.right, bottom: p.bottom, left: p.left };
    box.border = { top: b.top, right: b.right, bottom: b.bottom, left: b.left };
    box.x = opts.originX != null ? opts.originX : cb.x + ml;
    box.y = opts.originY != null ? opts.originY : cb.y + m.top.px;
    box.contentW = wpx;
    box.contentH = hpx;
    box.w = wpx + padH + borH;
    box.h = hpx + padV + borV;
    box.contentX = box.x + b.left + p.left;
    box.contentY = box.y + b.top + p.top;
    box._contentBottom = box.contentY + hpx;
    return box;
  }

  function layoutControl(box, cb, ctx, opts) {
    const s = box.style;
    const edges = resolveEdges(s, cb.w, ctx);
    const m = edges.m;
    const p = edges.p;
    const b = edges.b;
    const padH = p.left + p.right;
    const padV = p.top + p.bottom;
    const borH = b.left + b.right;
    const borV = b.top + b.bottom;
    const bs = s.boxSizing === 'border-box';

    const info = controlInfo(box, ctx);
    const tag = info.tag;
    let defW;
    let defH;

    if (info.type === 'hidden') {
      defW = 0; defH = 0;
    } else if (tag === 'input' && (info.type === 'checkbox' || info.type === 'radio')) {
      defW = 13; defH = 13;
    } else if (tag === 'button' || (tag === 'input' && (info.type === 'submit' || info.type === 'button' || info.type === 'reset'))) {
      defW = info.labelWidth + 18;
      defH = Math.max(18, s.lineHeight + 2);
    } else if (tag === 'select') {
      defW = info.labelWidth + 28;
      defH = Math.max(20, s.lineHeight + 6);
    } else if (tag === 'textarea') {
      defW = 200; defH = 60;
    } else {
      defW = 170; defH = 20;
    }

    let cw = s.width && s.width !== 'auto' ? len(s.width, cb.w, s, ctx) : null;
    let ch = s.height && s.height !== 'auto' ? len(s.height, cb.h, s, ctx) : null;
    if (cw == null) cw = defW;
    if (ch == null) ch = defH;
    if (bs) {
      cw -= padH + borH;
      ch -= padV + borV;
    }
    // flex 分配的主轴/交叉轴尺寸必须覆盖控件固有尺寸
    if (opts.forcedContentWidth != null) cw = opts.forcedContentWidth;
    if (opts.forcedContentHeight != null) ch = opts.forcedContentHeight;
    cw = Math.max(0, cw);
    ch = Math.max(0, ch);

    const ml = m.left.auto ? 0 : m.left.px;
    box.margin = { top: m.top.px, right: m.right.auto ? 0 : m.right.px, bottom: m.bottom.px, left: ml };
    box.padding = { top: p.top, right: p.right, bottom: p.bottom, left: p.left };
    box.border = { top: b.top, right: b.right, bottom: b.bottom, left: b.left };
    box.x = opts.originX != null ? opts.originX : cb.x + ml;
    box.y = opts.originY != null ? opts.originY : cb.y + m.top.px;
    box.contentW = cw;
    box.contentH = ch;
    box.w = cw + padH + borH;
    box.h = ch + padV + borV;
    box.contentX = box.x + b.left + p.left;
    box.contentY = box.y + b.top + p.top;
    box._contentBottom = box.contentY + ch;
    box.control = info;
    return box;
  }

  /* ---------------- 绝对定位 ---------------- */

  function containingBlockFor(box, ctx) {
    if (box.style.position === 'fixed') {
      return { x: 0, y: 0, w: ctx.viewport.width, h: ctx.viewport.height };
    }
    let p = box.parent;
    while (p) {
      if (p.element && p.style.position !== 'static') {
        return {
          x: p.x + p.border.left,
          y: p.y + p.border.top,
          w: Math.max(0, p.w - p.border.left - p.border.right),
          h: Math.max(0, p.h - p.border.top - p.border.bottom)
        };
      }
      p = p.parent;
    }
    return { x: 0, y: 0, w: ctx.viewport.width, h: ctx.viewport.height };
  }

  function layoutAbsolute(box, ctx) {
    const s = box.style;
    const cb = containingBlockFor(box, ctx);
    const edges = resolveEdges(s, cb.w, ctx);
    const m = edges.m;
    const p = edges.p;
    const b = edges.b;
    const padH = p.left + p.right;
    const padV = p.top + p.bottom;
    const borH = b.left + b.right;
    const borV = b.top + b.bottom;
    const bs = s.boxSizing === 'border-box';

    const left = s.left !== 'auto' ? len(s.left, cb.w, s, ctx) : null;
    const right = s.right !== 'auto' ? len(s.right, cb.w, s, ctx) : null;
    const top = s.top !== 'auto' ? len(s.top, cb.h, s, ctx) : null;
    const bottom = s.bottom !== 'auto' ? len(s.bottom, cb.h, s, ctx) : null;
    const ml = m.left.auto ? 0 : m.left.px;
    const mr = m.right.auto ? 0 : m.right.px;
    const mt = m.top.auto ? 0 : m.top.px;
    const mb = m.bottom.auto ? 0 : m.bottom.px;
    const outerPad = padH + borH;

    let contentW = null;
    if (s.width && s.width !== 'auto') {
      const wp = len(s.width, cb.w, s, ctx);
      if (wp != null) contentW = bs ? wp - padH - borH : wp;
    }
    if (contentW == null) {
      if (left != null && right != null) {
        contentW = Math.max(0, cb.w - left - right - ml - mr - outerPad);
      } else {
        const mc = maxContentWidth(box, ctx, cb.w) - outerPad;
        contentW = Math.max(0, Math.min(mc, cb.w - outerPad));
      }
    }
    contentW = Math.max(0, contentW);

    // 高度未指定且上下边同时定位时，按可用高度撑满
    let forcedH = null;
    if (!(s.height && s.height !== 'auto') && top != null && bottom != null) {
      forcedH = Math.max(0, cb.h - top - bottom - mt - mb - padV - borV);
    }

    const outerW = contentW + outerPad;
    let x;
    if (left != null) x = cb.x + left + ml;
    else if (right != null) x = cb.x + cb.w - right - outerW - mr;
    else x = (box.staticX != null ? box.staticX : cb.x) + ml;

    layoutBox(box, { x: 0, y: 0, w: cb.w, h: cb.h }, ctx,
      { forcedContentWidth: contentW, forcedContentHeight: forcedH, originX: x, originY: 0 });

    let targetY;
    if (top != null) targetY = cb.y + top + mt;
    else if (bottom != null) targetY = cb.y + cb.h - bottom - mb - box.h;
    else targetY = (box.staticY != null ? box.staticY : cb.y) + mt;

    if (targetY !== box.y) shiftBox(box, 0, targetY - box.y);
    box.fixed = s.position === 'fixed';
    if (s.position === 'fixed') {
      // 固定定位元素以视口为坐标系
      box.fixedScroll = true;
    }
    return box;
  }

  function processAbsolutes(box, ctx) {
    for (let i = 0; i < box.children.length; i++) {
      const child = box.children[i];
      const pos = child.style.position;
      if (pos === 'absolute' || pos === 'fixed') {
        layoutAbsolute(child, ctx);
        processAbsolutes(child, ctx);
      } else {
        processAbsolutes(child, ctx);
      }
    }
  }

  /* ---------------- 位移 ---------------- */

  function shiftBox(box, dx, dy) {
    if (!dx && !dy) return;
    box.x += dx; box.y += dy;
    box.contentX += dx; box.contentY += dy;
    if (box._contentBottom != null) box._contentBottom += dy;
    if (box.staticX != null) box.staticX += dx;
    if (box.staticY != null) box.staticY += dy;
    if (box.lines) {
      for (let i = 0; i < box.lines.length; i++) {
        const line = box.lines[i];
        line.top += dy;
        // baseline 是绝对坐标，随行盒一起平移；否则行内块被移动后基线会残留在原处
        if (line.baseline != null) line.baseline += dy;
        for (let k = 0; k < line.fragments.length; k++) {
          const frag = line.fragments[k];
          frag.x += dx;
          if (frag.y != null) frag.y += dy;
        }
        for (let k = 0; k < line.ranges.length; k++) {
          line.ranges[k].x += dx;
          line.ranges[k].y += dy;
        }
      }
    }
    for (let i = 0; i < box.children.length; i++) shiftBox(box.children[i], dx, dy);
  }

  /* ---------------- 点击命中（与绘制共用视觉树） ---------------- */

  function translateValue(value, base) {
    const raw = String(value == null ? '' : value).trim();
    const n = parseFloat(raw);
    return isFinite(n) ? (/%$/.test(raw) ? n * base / 100 : n) : 0;
  }

  function hitTest(rootBox, clientX, clientY, opts) {
    const visual = global.Aurora.Visual;
    if (visual && typeof visual.hitTest === 'function') return visual.hitTest(rootBox, clientX, clientY, opts || {});
    // Compatibility path for hosts that have not yet loaded visual-tree.js.
    const scrollX = opts && opts.scrollX || 0, scrollY = opts && opts.scrollY || 0;
    const viewport = opts && opts.viewport || { width: 1200, height: 800 };
    let best = null;
    function visit(box, sx, sy) {
      if (!box || box.style && box.style.visibility === 'hidden') return;
      const tr = box.style && box.style.translate;
      const tx = tr ? translateValue(tr.x, box.w) : 0, ty = tr ? translateValue(tr.y, box.h) : 0;
      const bx = (box.fixed ? box.x : box.x - sx) + tx, by = (box.fixed ? box.y : box.y - sy) + ty;
      const inside = clientX >= bx && clientX <= bx + box.w && clientY >= by && clientY <= by + box.h;
      if (inside && box.element && (!box.style || box.style.pointerEvents !== 'none')) best = { element: box.element, box: box, frag: null };
      let clipped = false;
      if (box.style && (box.style.overflowX !== 'visible' || box.style.overflowY !== 'visible')) {
        const cx = bx + box.border.left, cy = by + box.border.top;
        if (box.style.overflowX !== 'visible' && (clientX < cx || clientX > cx + box.w - box.border.left - box.border.right)) clipped = true;
        if (box.style.overflowY !== 'visible' && (clientY < cy || clientY > cy + box.h - box.border.top - box.border.bottom)) clipped = true;
      }
      if (clipped) return;
      const childSX = (box.fixed ? 0 : sx) + (box.scrollX || 0) - tx;
      const childSY = (box.fixed ? 0 : sy) + (box.scrollY || 0) - ty;
      for (let i = 0; i < box.children.length; i++) visit(box.children[i], childSX, childSY);
      if (box.lines) for (let li = 0; li < box.lines.length; li++) {
        const line = box.lines[li];
        for (let fi = 0; fi < line.fragments.length; fi++) {
          const frag = line.fragments[fi];
          if (frag.kind === 'break') continue;
          const fx = frag.x - childSX, fy = (frag.kind === 'text' ? line.top : frag.y) - childSY;
          const fh = frag.kind === 'text' ? line.height : frag.h || 0;
          if (clientX >= fx && clientX <= fx + frag.w && clientY >= fy && clientY <= fy + fh) {
            let element = box.element;
            if (frag.chain && frag.chain.length) element = frag.chain[frag.chain.length - 1].element;
            else if (frag.node && frag.node.parent) element = frag.node.parent;
            if (element && (!element._style || element._style.pointerEvents !== 'none')) best = { element: element, box: box, frag: frag };
          }
        }
      }
    }
    visit(rootBox, scrollX, scrollY);
    return best;
  }

  global.Aurora.Layout = {
    layout: layout,
    incremental: incremental,
    hitTest: hitTest,
    fontString: fontString,
    measureText: measureText,
    maxContentWidth: maxContentWidth,
    isInlineLevel: isInlineLevel,
    shiftBox: shiftBox,
    inlineSnapshot: inlineSnapshot
  };
})(window);
