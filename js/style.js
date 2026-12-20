/* Aurora 内核 · 样式计算：层叠、继承、单位与简写解析 */
(function (global) {
  'use strict';

  const CSS = global.Aurora.CSS;

  /* ---------------- 颜色 ---------------- */

  const NAMED_COLORS = {
    transparent: 'rgba(0,0,0,0)', black: '#000000', silver: '#c0c0c0', gray: '#808080',
    grey: '#808080', white: '#ffffff', maroon: '#800000', red: '#ff0000',
    purple: '#800080', fuchsia: '#ff00ff', magenta: '#ff00ff', green: '#008000',
    lime: '#00ff00', olive: '#808000', yellow: '#ffff00', navy: '#000080',
    blue: '#0000ff', teal: '#008080', aqua: '#00ffff', cyan: '#00ffff',
    orange: '#ffa500', gold: '#ffd700', pink: '#ffc0cb', brown: '#a52a2a',
    darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
    dimgray: '#696969', dimgrey: '#696969', whitesmoke: '#f5f5f5', snow: '#fffafa',
    ivory: '#fffff0', beige: '#f5f5dc', lavender: '#e6e6fa', hotpink: '#ff69b4',
    deeppink: '#ff1493', indigo: '#4b0082', violet: '#ee82ee', orchid: '#da70d6',
    plum: '#dda0dd', salmon: '#fa8072', tomato: '#ff6347', coral: '#ff7f50',
    crimson: '#dc143c', khaki: '#f0e68c', wheat: '#f5deb3', tan: '#d2b48c',
    chocolate: '#d2691e', peru: '#cd853f', sienna: '#a0522d', seashell: '#fff5ee',
    mistyrose: '#ffe4e1', honeydew: '#f0fff0', azure: '#f0ffff', skyblue: '#87ceeb',
    lightblue: '#add8e6', steelblue: '#4682b4', royalblue: '#4169e1',
    dodgerblue: '#1e90ff', cornflowerblue: '#6495ed', slateblue: '#6a5acd',
    midnightblue: '#191970', darkblue: '#00008b', lightgreen: '#90ee90',
    forestgreen: '#228b22', seagreen: '#2e8b57', mediumseagreen: '#3cb371',
    limegreen: '#32cd32', darkgreen: '#006400', palegreen: '#98fb98',
    yellowgreen: '#9acd32', darkolivegreen: '#556b2f', goldenrod: '#daa520',
    darkorange: '#ff8c00', orangered: '#ff4500', firebrick: '#b22222',
    darkred: '#8b0000', rosybrown: '#bc8f8f', slategray: '#708090', slategrey: '#708090',
    darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f', lightsteelblue: '#b0c4de',
    powederblue: '#b0e0e6', powderblue: '#b0e0e6', aliceblue: '#f0f8ff',
    ghostwhite: '#f8f8ff', linen: '#faf0e6', oldlace: '#fdf5e6', antiquewhite: '#faebd7',
    burlywood: '#deb887', saddlebrown: '#8b4513', darkkhaki: '#bdb76b',
    mediumpurple: '#9370db', mediumslateblue: '#7b68ee', darkviolet: '#9400d3',
    darkorchid: '#9932cc', mediumorchid: '#ba55d3', palevioletred: '#db7093',
    lightcoral: '#f08080', lightpink: '#ffb6c1', thistle: '#d8bfd8',
    turquoise: '#40e0d0', darkturquoise: '#00ced1', lightseagreen: '#20b2aa',
    cadetblue: '#5f9ea0', darkslategrey2: '#2f4f4f', gainsboro: '#dcdcdc',
    lightcyan: '#e0ffff', paleturquoise: '#afeeee', aquamarine: '#7fffd4',
    mediumaquamarine: '#66cdaa', darkseagreen: '#8fbc8f', darkcyan: '#008b8b',
    deepskyblue: '#00bfff', lightskyblue: '#87cefa', cornflower: '#6495ed',
    royalblu: '#4169e1', mintcream: '#f5fffa', papayawhip: '#ffefd5',
    peachpuff: '#ffdab9', navajowhite: '#ffdead', moccasin: '#ffe4b5',
    bisque: '#ffe4c4', blanchedalmond: '#ffebcd', cornsilk: '#fff8dc',
    lemonchiffon: '#fffacd', lightgoldenrodyellow: '#fafad2', lightyellow: '#ffffe0'
  };

  function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    s = clamp(s, 0, 1);
    l = clamp(l, 0, 1);
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    function hue(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [Math.round(hue(h + 1 / 3) * 255), Math.round(hue(h) * 255), Math.round(hue(h - 1 / 3) * 255)];
  }

  function normalizeColor(value, currentColor) {
    if (value == null) return null;
    let v = String(value).trim().toLowerCase();
    if (!v) return null;
    if (v === 'currentcolor' || v === 'current-color') return currentColor || '#000000';
    if (v === 'inherit' || v === 'initial' || v === 'unset') return null;
    if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, v)) return NAMED_COLORS[v];

    if (v[0] === '#') {
      const hex = v.slice(1);
      if (/^[0-9a-f]{3,4}$/.test(hex)) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
        return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
      }
      if (/^[0-9a-f]{6}$/.test(hex)) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        return 'rgb(' + r + ',' + g + ',' + b + ')';
      }
      if (/^[0-9a-f]{8}$/.test(hex)) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = parseInt(hex.slice(6, 8), 16) / 255;
        return 'rgba(' + r + ',' + g + ',' + b + ',round(' + a + '))'.replace('round(' + a + ')', String(Math.round(a * 1000) / 1000));
      }
      return null;
    }

    let m = v.match(/^rgba?\(\s*([^)]+)\)$/);
    if (m) {
      const parts = m[1].split(/[\s,/]+/).filter(Boolean);
      if (parts.length < 3) return null;
      const toNum = function (x) {
        if (/%$/.test(x)) return Math.round(parseFloat(x) * 2.55);
        return Math.round(parseFloat(x));
      };
      const r = toNum(parts[0]);
      const g = toNum(parts[1]);
      const b = toNum(parts[2]);
      let a = 1;
      if (parts[3] != null) {
        a = /%$/.test(parts[3]) ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
      }
      if ([r, g, b, a].some(function (n) { return isNaN(n); })) return null;
      return 'rgba(' + clamp(r, 0, 255) + ',' + clamp(g, 0, 255) + ',' + clamp(b, 0, 255) + ',' + clamp(a, 0, 1) + ')';
    }

    m = v.match(/^hsla?\(\s*([^)]+)\)$/);
    if (m) {
      const parts = m[1].split(/[\s,/]+/).filter(Boolean);
      if (parts.length < 3) return null;
      const h = parseFloat(parts[0]);
      const s = parseFloat(parts[1]) / 100;
      const l = parseFloat(parts[2]) / 100;
      let a = 1;
      if (parts[3] != null) a = /%$/.test(parts[3]) ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
      const rgb = hslToRgb(h, s, l);
      return 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + clamp(a, 0, 1) + ')';
    }

    return null;
  }

  /* ---------------- 长度 ---------------- */

  const UNIT_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))([a-zA-Z%]*)$/;

  function resolveLength(value, ctx) {
    if (value == null) return null;
    if (typeof value === 'number') return value;
    let v = String(value).trim();
    if (!v) return null;
    if (v === 'auto') return null;
    if (v === '0') return 0;
    if (v === 'fit-content') return null;

    if (/^calc\(/i.test(v)) {
      const inner = v.slice(v.indexOf('(') + 1, v.lastIndexOf(')'));
      return evalCalc(inner, ctx);
    }
    if (/^min\(/i.test(v) || /^max\(/i.test(v) || /^clamp\(/i.test(v)) {
      return resolveMathFunction(v, ctx);
    }

    const m = v.match(UNIT_RE);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const unit = (m[2] || '').toLowerCase();
    const fontSize = ctx && ctx.fontSize != null ? ctx.fontSize : 16;
    const rootFontSize = ctx && ctx.rootFontSize != null ? ctx.rootFontSize : 16;
    const base = ctx && ctx.base != null ? ctx.base : null;
    const viewport = ctx && ctx.viewport ? ctx.viewport : { width: 1200, height: 800 };
    switch (unit) {
      case '': return n === 0 ? 0 : n;
      case 'px': return n;
      case 'pt': return n * 96 / 72;
      case 'pc': return n * 16;
      case 'in': return n * 96;
      case 'cm': return n * 96 / 2.54;
      case 'mm': return n * 96 / 25.4;
      case 'q': return n * 96 / 101.6;
      case 'em': return n * fontSize;
      case 'rem': return n * rootFontSize;
      case '%': return base == null ? null : base * n / 100;
      case 'vw': return viewport.width * n / 100;
      case 'vh': return viewport.height * n / 100;
      case 'vmin': return Math.min(viewport.width, viewport.height) * n / 100;
      case 'vmax': return Math.max(viewport.width, viewport.height) * n / 100;
      case 'ch': return n * fontSize * 0.5;
      case 'ex': return n * fontSize * 0.5;
      case 'lh': return n * fontSize * 1.2;
      default: return null;
    }
  }

  function evalCalc(inner, ctx) {
    // 将长度项替换为像素值，然后做简单四则运算
    const tokens = [];
    let i = 0;
    const src = inner;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) { i++; continue; }
      if ('+-*/()'.indexOf(ch) !== -1) { tokens.push(ch); i++; continue; }
      let j = i;
      let parenDepth = 0;
      while (j < src.length && (parenDepth > 0 || '+-*/()'.indexOf(src[j]) === -1)) {
        if (src[j] === '(') parenDepth++;
        if (src[j] === ')') parenDepth--;
        j++;
      }
      const piece = src.slice(i, j).trim();
      i = j;
      if (!piece) continue;
      if (/^(min|max|clamp)\(/i.test(piece)) {
        const val = resolveMathFunction(piece, ctx);
        if (val == null) return null;
        tokens.push(val);
      } else {
        const val = resolveLength(piece, ctx);
        if (val == null) return null;
        tokens.push(val);
      }
    }
    // 先乘除后加减
    for (let k = 0; k < tokens.length; k++) {
      if (tokens[k] === '*' || tokens[k] === '/') {
        const a = tokens[k - 1];
        const b = tokens[k + 1];
        if (typeof a !== 'number' || typeof b !== 'number') return null;
        const r = tokens[k] === '*' ? a * b : (b === 0 ? 0 : a / b);
        tokens.splice(k - 1, 3, r);
        k -= 2;
      }
    }
    let total = 0;
    let sign = 1;
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k];
      if (t === '+') { sign = 1; continue; }
      if (t === '-') { sign = -1; continue; }
      if (t === '(' || t === ')') continue;
      if (typeof t !== 'number') return null;
      total += sign * t;
      sign = 1;
    }
    return total;
  }

  function resolveMathFunction(value, ctx) {
    const name = value.slice(0, value.indexOf('(')).toLowerCase();
    const inner = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')'));
    const args = CSS.splitTopLevel(inner, ',').map(function (a) {
      return resolveLength(a.trim(), ctx);
    });
    if (args.some(function (a) { return a == null; })) return null;
    if (name === 'min') return Math.min.apply(null, args);
    if (name === 'max') return Math.max.apply(null, args);
    if (name === 'clamp' && args.length === 3) return Math.min(Math.max(args[0], args[1]), args[2]);
    return null;
  }

  function resolveFontSize(value, ctx, parentSize) {
    if (!value) return parentSize;
    const v = String(value).trim().toLowerCase();
    const keywords = {
      'xx-small': 9, 'x-small': 10, 'small': 13, 'medium': 16, 'large': 18,
      'x-large': 24, 'xx-large': 32, 'xxx-large': 48,
      'smaller': parentSize * 0.833, 'larger': parentSize * 1.2
    };
    if (Object.prototype.hasOwnProperty.call(keywords, v)) return keywords[v];
    if (/%$/.test(v)) return parentSize * parseFloat(v) / 100;
    const px = resolveLength(v, { fontSize: parentSize, rootFontSize: ctx.rootFontSize, viewport: ctx.viewport, base: parentSize });
    return px == null ? parentSize : px;
  }

  function resolveLineHeight(value, fontSize) {
    if (!value || value === 'normal') return Math.round(fontSize * 1.35 * 100) / 100;
    const v = String(value).trim();
    if (/^[\d.]+$/.test(v)) return parseFloat(v) * fontSize;
    if (/%$/.test(v)) return fontSize * parseFloat(v) / 100;
    const px = resolveLength(v, { fontSize: fontSize, rootFontSize: fontSize });
    return px == null ? Math.round(fontSize * 1.35) : px;
  }

  /* ---------------- UA 样式表 ---------------- */

  const UA_CSS = [
    'html { display:block; color:#000; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", Arial, sans-serif; font-size:16px; line-height:normal; }',
    'head, script, style, title, meta, link, base, template, col, colgroup, noscript, source, track, area, param, datalist { display:none }',
    'slot { display:contents }',
    'body { display:block; margin:8px }',
    'div, section, article, aside, nav, header, footer, main, figure, figcaption, blockquote, pre, address, form, fieldset, legend, hr, dl, dt, dd, center, details, summary, hgroup, menu, dir, search, optgroup { display:block }',
    'dialog { display:none } dialog[open] { display:block }',
    'p { display:block; margin:1em 0 }',
    'h1 { display:block; font-size:2em; margin:0.67em 0; font-weight:bold }',
    'h2 { display:block; font-size:1.5em; margin:0.83em 0; font-weight:bold }',
    'h3 { display:block; font-size:1.17em; margin:1em 0; font-weight:bold }',
    'h4 { display:block; font-size:1em; margin:1.33em 0; font-weight:bold }',
    'h5 { display:block; font-size:0.83em; margin:1.67em 0; font-weight:bold }',
    'h6 { display:block; font-size:0.67em; margin:2.33em 0; font-weight:bold }',
    'ul, ol { display:block; margin:1em 0; padding-left:40px }',
    'li { display:list-item }',
    'dl { display:block; margin:1em 0 }',
    'dd { margin-left:40px }',
    'blockquote { margin:1em 40px }',
    'pre { margin:1em 0; font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace; white-space:pre }',
    'code, kbd, samp, tt { font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace }',
    'b, strong { font-weight:bold }',
    'i, em, cite, var, address, dfn { font-style:italic }',
    'u, ins { text-decoration:underline }',
    's, strike, del { text-decoration:line-through }',
    'mark { background-color:#ffff00; color:#000000 }',
    'small { font-size:smaller }',
    'big { font-size:larger }',
    'sub, sup { font-size:smaller }',
    'table { display:table; border-collapse:separate; border-spacing:2px }',
    'thead, tbody, tfoot { display:table-row-group }',
    'tr { display:table-row }',
    'td, th { display:table-cell; padding:1px; vertical-align:middle }',
    'th { font-weight:bold; text-align:center }',
    'img { display:inline-block }',
    'video, audio, canvas, svg, embed, object, iframe { display:inline-block }',
    'audio:not([controls]) { display:none }',
    'iframe { border:2px inset #a0a0a0 }',
    'a { color:#0645ad; text-decoration:underline; cursor:pointer }',
    'hr { display:block; height:0; margin:0.5em auto; border:0; border-top:1px solid #b3b3b3 }',
    'fieldset { margin:0 2px; padding:0.35em 0.75em; border:1px solid #c0c0c0 }',
    'legend { padding:0 2px }',
    'input { display:inline-block; font-size:16px }',
    'input[type=text], input[type=search], input[type=email], input[type=password], input[type=url], input[type=tel], input[type=number] { width:170px; padding:1px 4px; border:1px solid #8e8e8e; background-color:#ffffff }',
    'input[type=checkbox], input[type=radio] { width:13px; height:13px; padding:0; border:1px solid #6b6b6b; background-color:#ffffff }',
    'input[type=submit], input[type=button], input[type=reset], button { padding:1px 8px; border:1px solid #8e8e8e; background-color:#efefef; border-radius:2px }',
    'input[type=hidden] { display:none }',
    'textarea { display:inline-block; width:200px; height:60px; padding:2px; border:1px solid #8e8e8e; background-color:#ffffff; font-size:16px }',
    'select { display:inline-block; padding:1px 4px; border:1px solid #8e8e8e; background-color:#ffffff; font-size:16px }',
    'button { display:inline-block }',
    'label, span, a, strong, b, em, i, small, big, u, s, code, kbd, samp, var, cite, q, abbr, time, sub, sup, mark, br, wbr { display:inline }',
    '[hidden] { display:none }'
  ].join('\n');

  let uaRulesCache = null;

  function getUARules() {
    if (!uaRulesCache) uaRulesCache = CSS.parse(UA_CSS);
    return uaRulesCache;
  }

  const DEFAULT_DISPLAY = {
    html: 'block', body: 'block', div: 'block', p: 'block', section: 'block', article: 'block',
    aside: 'block', nav: 'block', header: 'block', footer: 'block', main: 'block',
    figure: 'block', figcaption: 'block', blockquote: 'block', pre: 'block',
    h1: 'block', h2: 'block', h3: 'block', h4: 'block', h5: 'block', h6: 'block',
    ul: 'block', ol: 'block', li: 'list-item', dl: 'block', dt: 'block', dd: 'block',
    form: 'block', fieldset: 'block', legend: 'block', hr: 'block', address: 'block',
    center: 'block', details: 'block', summary: 'block', dialog: 'block',
    table: 'table', thead: 'table-row-group', tbody: 'table-row-group', tfoot: 'table-row-group',
    tr: 'table-row', td: 'table-cell', th: 'table-cell',
    img: 'inline-block', input: 'inline-block', button: 'inline-block', select: 'inline-block',
    textarea: 'inline-block', iframe: 'inline-block', video: 'inline-block', audio: 'inline-block',
    canvas: 'inline-block', svg: 'inline-block', embed: 'inline-block', object: 'inline-block'
  };

  const INHERITED = ['color', 'font-size', 'font-weight', 'font-style', 'font-family',
    'line-height', 'text-align', 'letter-spacing', 'word-spacing', 'text-transform',
    'white-space', 'list-style-type', 'visibility', 'cursor', 'pointer-events'];
  // 继承属性名预先转成驼峰，避免每个元素每轮都跑一遍正则替换
  const INHERITED_CAMEL = INHERITED.map(function (k) { return camel(k); });

  const CURRENT_COLOR_PROPS = ['background-color', 'border-top-color', 'border-right-color',
    'border-bottom-color', 'border-left-color', 'text-decoration-color'];

  const SIDES = ['top', 'right', 'bottom', 'left'];
  const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
  const WIDTH_KEYWORDS = { thin: 1, medium: 3, thick: 5 };

  function splitValues(value) {
    return String(value).trim().split(/\s+/).filter(Boolean);
  }

  function mapSides(values) {
    const list = splitValues(values);
    if (!list.length) return null;
    const out = {
      top: list[0],
      right: list[1] != null ? list[1] : list[0],
      bottom: list[2] != null ? list[2] : list[0],
      left: list[3] != null ? list[3] : (list[1] != null ? list[1] : list[0])
    };
    return out;
  }

  function parseBorder(value) {
    const tokens = CSS.splitTopLevel(value, ' ').filter(Boolean);
    let width = null;
    let style = null;
    let color = null;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i].trim();
      const tl = t.toLowerCase();
      if (!style && BORDER_STYLES.has(tl)) { style = tl; continue; }
      if (width == null && (WIDTH_KEYWORDS[tl] || /^[+-]?[\d.]+([a-z%]+)?$/.test(tl))) { width = t; continue; }
      if (!color && normalizeColor(t)) { color = t; continue; }
    }
    return { width: width || '3px', style: style || 'none', color: color || 'currentcolor' };
  }

  function parseBackground(value) {
    const result = { color: null, image: null, size: null, position: null, repeat: null };
    if (!value) return result;
    const tokens = CSS.splitTopLevel(value, ' ').filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i].trim();
      const tl = t.toLowerCase();
      if (!t) continue;
      if (tl === '/') {
        if (tokens[i + 1]) { result.size = tokens[i + 1]; i++; }
        continue;
      }
      if (/^(url|linear-gradient|radial-gradient|conic-gradient|repeating-linear-gradient|repeating-radial-gradient)\(/i.test(tl) ||
          /gradient\(/i.test(tl)) {
        result.image = t;
        continue;
      }
      if (tl === 'none') continue;
      if (/^(repeat|no-repeat|repeat-x|repeat-y|round|space)$/.test(tl)) {
        result.repeat = result.repeat ? result.repeat + ' ' + tl : tl;
        continue;
      }
      if (/^(cover|contain)$/.test(tl) || /^auto$/.test(tl)) { result.size = t; continue; }
      if (/^(padding-box|content-box|border-box|text)$/.test(tl)) { result.clip = tl; continue; }
      if (/^(left|right|top|bottom|center)$/.test(tl) || /^[+-]?[\d.]+(px|%|em|rem|vw|vh)$/.test(tl) || tl === '0') {
        result.position = result.position ? result.position + ' ' + t : t;
        continue;
      }
      if (normalizeColor(t)) { result.color = t; continue; }
    }
    return result;
  }

  function parseFont(value) {
    // 解析 font 简写
    const out = {};
    let rest = String(value).trim();
    // CSS 范围关键字必须展开到所有字体长属性，不能把 inherit 当成字体名
    if (/^(inherit|initial|unset|revert)$/i.test(rest)) {
      const keyword = rest.toLowerCase();
      out['font-style'] = keyword;
      out['font-weight'] = keyword;
      out['font-size'] = keyword;
      out['line-height'] = keyword;
      out['font-family'] = keyword;
      return out;
    }
    const styleM = rest.match(/^(italic|oblique)\s+/i);
    if (styleM) { out['font-style'] = styleM[1].toLowerCase(); rest = rest.slice(styleM[0].length); }
    const weightM = rest.match(/^(bold|bolder|lighter|[1-9]00)\s+/i);
    if (weightM) { out['font-weight'] = weightM[1].toLowerCase(); rest = rest.slice(weightM[0].length); }
    const sizeM = rest.match(/^([\d.]+)(px|pt|em|rem|%|vw|vh)(?:\s*\/\s*([^\s]+))?\s+([\s\S]+)$/i);
    if (sizeM) {
      out['font-size'] = sizeM[1] + sizeM[2];
      if (sizeM[3]) out['line-height'] = sizeM[3];
      out['font-family'] = sizeM[4].trim();
    } else {
      out['font-family'] = rest;
    }
    return out;
  }

  function parseShadow(value) {
    if (!value || value === 'none') return null;
    const parts = CSS.splitTopLevel(value, ',');
    const list = [];
    for (let i = 0; i < parts.length; i++) {
      const tokens = CSS.splitTopLevel(parts[i].trim(), ' ').filter(Boolean);
      const sh = { x: 0, y: 0, blur: 0, spread: 0, color: 'rgba(0,0,0,0.3)', inset: false, lengths: 0 };
      for (let k = 0; k < tokens.length; k++) {
        const t = tokens[k];
        const tl = t.toLowerCase();
        if (tl === 'inset') { sh.inset = true; continue; }
        if (normalizeColor(t)) { sh.color = t; continue; }
        const len = resolveLength(t, { fontSize: 16 });
        if (len != null) {
          if (sh.lengths === 0) sh.x = len;
          else if (sh.lengths === 1) sh.y = len;
          else if (sh.lengths === 2) sh.blur = len;
          else if (sh.lengths === 3) sh.spread = len;
          sh.lengths++;
        }
      }
      if (sh.lengths >= 2) list.push(sh);
    }
    return list.length ? list : null;
  }

  // 只提取 translate/translateX/translateY/translate3d，其余变换忽略
  function parseTranslate(value) {
    if (!value || value === 'none') return null;
    const m = /translate(3d|x|y)?\s*\(([^)]*)\)/i.exec(value);
    if (!m) return null;
    const args = CSS.splitTopLevel(m[2], ',');
    const parts = (args.length === 1 ? CSS.splitTopLevel(args[0].trim(), ' ') : args).map(function (s) { return s.trim(); }).filter(Boolean);
    const axis = (m[1] || '').toLowerCase();
    if (axis === 'x') return { x: parts[0] || '0px', y: '0px' };
    if (axis === 'y') return { x: '0px', y: parts[0] || '0px' };
    return { x: parts[0] || '0px', y: parts[1] || '0px' };
  }

  /* ---------------- 声明展开 ---------------- */

  function applyDeclaration(raw, prop, value) {
    const p = prop;
    if (p === 'animation' || p === '-webkit-animation') {
      const expanded = expandAnimation(value);
      for (const key in expanded) raw[key] = expanded[key];
      return;
    }
    if (p.indexOf('-webkit-animation-') === 0) { raw[p.slice(8)] = value; return; }
    if (p === 'margin' || p === 'padding') {
      const sides = mapSides(value);
      if (!sides) return;
      for (let i = 0; i < SIDES.length; i++) raw[p + '-' + SIDES[i]] = sides[SIDES[i]];
      return;
    }
    if (p === 'border') {
      const b = parseBorder(value);
      for (let i = 0; i < SIDES.length; i++) {
        raw['border-' + SIDES[i] + '-width'] = b.width;
        raw['border-' + SIDES[i] + '-style'] = b.style;
        raw['border-' + SIDES[i] + '-color'] = b.color;
      }
      return;
    }
    if (p === 'border-top' || p === 'border-right' || p === 'border-bottom' || p === 'border-left') {
      const b = parseBorder(value);
      const side = p.slice(7);
      raw['border-' + side + '-width'] = b.width;
      raw['border-' + side + '-style'] = b.style;
      raw['border-' + side + '-color'] = b.color;
      return;
    }
    if (p === 'border-width' || p === 'border-style' || p === 'border-color') {
      const sides = mapSides(value);
      if (!sides) return;
      const suffix = p.slice(7);
      for (let i = 0; i < SIDES.length; i++) raw['border-' + SIDES[i] + '-' + suffix] = sides[SIDES[i]];
      return;
    }
    if (p === 'border-radius') {
      const parts = CSS.splitTopLevel(value, '/');
      const horizontal = mapSides(parts[0]);
      if (!horizontal) return;
      raw['border-top-left-radius'] = horizontal.top;
      raw['border-top-right-radius'] = horizontal.right;
      raw['border-bottom-right-radius'] = horizontal.bottom;
      raw['border-bottom-left-radius'] = horizontal.left;
      return;
    }
    if (p === 'background') {
      const bg = parseBackground(value);
      // 简写必须同时重置所有长写属性，否则 UA 的 button 背景色等会残留。
      raw['background-color'] = bg.color || 'transparent';
      raw['background-image'] = bg.image || 'none';
      raw['background-size'] = bg.size || 'auto';
      raw['background-position'] = bg.position || '0% 0%';
      raw['background-repeat'] = bg.repeat || 'repeat';
      raw['background-clip'] = bg.clip && bg.clip !== 'text' ? bg.clip : 'border-box';
      return;
    }
    if (p === 'place-items') {
      const parts = splitValues(value);
      raw['align-items'] = parts[0];
      raw['justify-items'] = parts[1] || parts[0];
      return;
    }
    if (p === 'font') {
      const f = parseFont(value);
      for (const k in f) raw[k] = f[k];
      return;
    }
    if (p === 'flex') {
      const tokens = splitValues(value);
      if (tokens.length === 1) {
        if (tokens[0] === 'none') { raw['flex-grow'] = '0'; raw['flex-shrink'] = '0'; raw['flex-basis'] = 'auto'; }
        else if (tokens[0] === 'auto') { raw['flex-grow'] = '1'; raw['flex-shrink'] = '1'; raw['flex-basis'] = 'auto'; }
        else if (/^[\d.]+$/.test(tokens[0])) {
          raw['flex-grow'] = tokens[0];
          raw['flex-shrink'] = '1';
          raw['flex-basis'] = '0%';
        } else {
          raw['flex-basis'] = tokens[0];
        }
      } else {
        raw['flex-grow'] = tokens[0] || '0';
        if (tokens[1] != null) raw['flex-shrink'] = tokens[1];
        if (tokens[2] != null) raw['flex-basis'] = tokens[2];
      }
      return;
    }
    if (p === 'overflow') {
      const tokens = splitValues(value);
      raw['overflow-x'] = tokens[0] || 'visible';
      raw['overflow-y'] = tokens[1] || tokens[0] || 'visible';
      return;
    }
    if (p === 'text-decoration') {
      const tokens = splitValues(value);
      let line = [];
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i].toLowerCase();
        if (/^(underline|overline|line-through|none|blink)$/.test(t)) line.push(t);
        else if (normalizeColor(tokens[i])) raw['text-decoration-color'] = tokens[i];
      }
      if (line.length) raw['text-decoration-line'] = line.join(' ');
      return;
    }
    if (p === 'list-style') {
      const tokens = splitValues(value);
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i].toLowerCase();
        if (t === 'inside' || t === 'outside') raw['list-style-position'] = t;
        else if (/^(none|disc|circle|square|decimal|lower-alpha|upper-alpha|lower-roman|upper-roman)$/.test(t)) raw['list-style-type'] = t;
      }
      return;
    }
    // gap / grid-gap 简写及 legacy 长写（grid-row-gap、grid-column-gap）
    if (p === 'gap' || p === 'grid-gap') {
      const tokens = splitValues(value);
      raw['row-gap'] = tokens[0] || 'normal';
      raw['column-gap'] = tokens[1] || tokens[0] || 'normal';
      return;
    }
    if (p === 'grid-row-gap') { raw['row-gap'] = value; return; }
    if (p === 'grid-column-gap') { raw['column-gap'] = value; return; }
    if (p === 'background-position' || p === 'background-size' || p === 'background-repeat' ||
        p === 'background-color' || p === 'background-image' || p === 'box-shadow' ||
        p === 'text-dec' || p === 'border-radius') {
      // 普通长属性
    }
    raw[p] = value;
  }

  /* ---------------- 自定义属性 ---------------- */

  function substituteVars(value, custom, depth) {
    if (typeof value !== 'string' || value.indexOf('var(') === -1) return value;
    const d = depth || 0;
    if (d > 12) return value;
    let out = '';
    let i = 0;
    while (i < value.length) {
      const idx = value.indexOf('var(', i);
      if (idx === -1) { out += value.slice(i); break; }
      out += value.slice(i, idx);
      let depthParen = 0;
      let j = idx + 4;
      for (; j < value.length; j++) {
        if (value[j] === '(') depthParen++;
        else if (value[j] === ')') {
          if (depthParen === 0) break;
          depthParen--;
        }
      }
      const inner = value.slice(idx + 4, j);
      const comma = inner.indexOf(',');
      const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
      const fallback = comma === -1 ? '' : inner.slice(comma + 1).trim();
      let replacement = custom[name];
      if (replacement == null) {
        // 兼容旧 WASM 解析产物：自定义属性名可能被小写化，按不区分大小写再查一次
        const lower = name.toLowerCase();
        for (const key in custom) {
          if (key.toLowerCase() === lower) { replacement = custom[key]; break; }
        }
      }
      if (replacement == null) replacement = fallback;
      out += substituteVars(replacement, custom, d + 1);
      i = j + 1;
    }
    return out;
  }

  /* ---------------- 主计算 ---------------- */

  function flattenRules(rules, viewport, out) {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (rule.type === 'media') {
        if (CSS.matchesMedia(rule.query, viewport)) flattenRules(rule.rules, viewport, out);
      } else if (rule.type === 'style') {
        out.push(rule);
      }
    }
    return out;
  }

  function defaultStyle() {
    return {
      display: 'inline',
      position: 'static',
      float: 'none',
      boxSizing: 'content-box',
      width: null, height: null,
      minWidth: null, maxWidth: null, minHeight: null, maxHeight: null,
      margin: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
      padding: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
      border: {
        top: { width: 0, style: 'none', color: '#000000' },
        right: { width: 0, style: 'none', color: '#000000' },
        bottom: { width: 0, style: 'none', color: '#000000' },
        left: { width: 0, style: 'none', color: '#000000' }
      },
      borderRadius: { tl: '0px', tr: '0px', br: '0px', bl: '0px' },
      backgroundColor: 'transparent',
      backgroundImage: null,
      maskImage: null,
      backgroundSize: 'auto',
      backgroundPosition: '0% 0%',
      backgroundRepeat: 'repeat',
      backgroundClip: 'border-box',
      color: '#000000',
      fontSize: 16,
      fontWeight: 400,
      fontStyle: 'normal',
      fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", Arial, sans-serif',
      lineHeight: 21.6,
      lineHeightRatio: 1.35,
      textAlign: 'left',
      textDecorationLine: 'none',
      textDecorationColor: null,
      letterSpacing: 0,
      wordSpacing: 0,
      textTransform: 'none',
      whiteSpace: 'normal',
      textOverflow: 'clip',
      overflowX: 'visible',
      overflowY: 'visible',
      top: 'auto', right: 'auto', bottom: 'auto', left: 'auto',
      zIndex: null,
      opacity: 1,
      visibility: 'visible',
      flexDirection: 'row',
      flexWrap: 'nowrap',
      justifyContent: 'flex-start',
      alignItems: 'stretch',
      alignContent: 'stretch',
      alignSelf: 'auto',
      justifyItems: 'stretch',
      justifySelf: 'auto',
      flexGrow: 0,
      flexShrink: 1,
      flexBasis: 'auto',
      order: 0,
      rowGap: 'normal',
      columnGap: 'normal',
      gridTemplateColumns: null,
      gridTemplateRows: null,
      gridTemplateAreas: null,
      gridAutoColumns: null,
      gridAutoRows: null,
      gridColumn: null,
      gridRow: null,
      gridArea: null,
      gridAutoFlow: 'row',
      content: null,
      listStyleType: 'disc',
      listStylePosition: 'outside',
      cursor: 'auto',
      pointerEvents: 'auto',
      boxShadow: null,
      transitions: [],
      animations: [],
      _animationRaw: ANIMATION_DEFAULTS,
      _important: {},
      objectFit: 'fill',
      aspectRatio: null,
      clip: null,
      clipPath: null,
      verticalAlign: 'baseline',
      direction: 'ltr',
      transform: 'none',
      translate: null,
      _custom: {},
      _matched: []
    };
  }

  function normalizeDisplay(value) {
    const v = String(value || '').trim().toLowerCase();
    if (v === 'table-header-group' || v === 'table-footer-group') return 'table-row-group';
    if (v === 'inline-flex') return 'flex';
    if (v === 'inline-grid') return 'grid';
    if (v === 'inline-table') return 'table';
    return v || 'inline';
  }

  function computeStyle(el, parentStyle, ctx, pseudoName, pseudoSink) {
    const state = ctx.state;
    const declared = []; // {prop, value, important, spec, order, inline}

    // P4-1：主样式阶段优先取 C++ 级联结果；不支持/未命中的元素回退完整 JS 级联
    let kernelDecls = null;
    if (ctx.useKernelCascade && !pseudoName && ctx.matchCtx && ctx.kernelDecls) {
      const id = ctx.matchCtx.ids.get(el);
      if (id !== undefined) {
        const arr = ctx.kernelDecls.byNode[id];
        if (arr) kernelDecls = arr;
      }
    }

    if (kernelDecls) {
      for (let i = 0; i < kernelDecls.length; i++) declared.push(kernelDecls[i]);
    } else {
      const rules = ctx.index ? candidatesFor(el, ctx.index) : ctx.rules;
      for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        const sels = rule.selectors;
        for (let k = 0; k < sels.length; k++) {
          const pe = sels[k].pseudoElement || null;
          // 普通规则与伪元素规则分开：主样式只取非伪元素规则
          if (pe !== (pseudoName || null)) {
            // 主样式阶段顺带记录匹配到的伪元素，避免为每个元素都额外做两次级联
            if (!pseudoName && pe && pseudoSink && !pseudoSink[pe] &&
                global.Aurora.Selector.matches(el, sels[k], state)) {
              pseudoSink[pe] = true;
            }
            continue;
          }
          if (global.Aurora.Selector.matches(el, sels[k], state)) {
            for (let d = 0; d < rule.declarations.length; d++) {
              const decl = rule.declarations[d];
              declared.push({
                prop: decl.property,
                value: decl.value,
                important: decl.important,
                spec: sels[k].specificity,
                order: rule._order,
                ua: rule._ua === true,
                inline: false
              });
            }
            break;
          }
        }
      }
    }

    if (!pseudoName && el.attributes.style) {
      const inlineDecls = CSS.parseDeclarations(el.attributes.style);
      for (let i = 0; i < inlineDecls.length; i++) {
        declared.push({
          prop: inlineDecls[i].property,
          value: inlineDecls[i].value,
          important: inlineDecls[i].important,
          spec: [0, 0, 0],
          order: ctx.orderMax + 1,
          inline: true
        });
      }
    }

    if (declared.length > 1) {
      declared.sort(function (a, b) {
        if (a.important !== b.important) return a.important ? 1 : -1;
        // 同一重要级内先按来源排序：普通声明作者样式覆盖 UA；!important 则 UA 优先。
        // 只按 specificity 会让 UA 的 body/h1 标签规则错误压过作者的 * reset。
        if (!!a.ua !== !!b.ua) return a.important ? (a.ua ? 1 : -1) : (a.ua ? -1 : 1);
        if (a.inline !== b.inline) return a.inline ? 1 : -1;
        if (a.spec[0] !== b.spec[0]) return a.spec[0] - b.spec[0];
        if (a.spec[1] !== b.spec[1]) return a.spec[1] - b.spec[1];
        if (a.spec[2] !== b.spec[2]) return a.spec[2] - b.spec[2];
        return a.order - b.order;
      });
    }

    // 自定义属性层叠：本元素没有新声明时直接共享父级映射，
    // 避免每个元素都复制一份并重新解析 var()（变量多的站点开销很大）
    let custom = parentStyle && parentStyle._custom ? parentStyle._custom : null;
    let hasOwnCustom = false;
    for (let i = 0; i < declared.length; i++) {
      if (declared[i].prop.indexOf('--') === 0) { hasOwnCustom = true; break; }
    }
    if (hasOwnCustom) {
      custom = Object.assign({}, custom || {});
      for (let i = 0; i < declared.length; i++) {
        const d = declared[i];
        if (d.prop.indexOf('--') === 0) custom[d.prop] = d.value;
      }
      for (const key in custom) custom[key] = substituteVars(custom[key], custom);
    }
    if (!custom) custom = {};

    const raw = {};
    // HTML 尺寸属性是低优先级的呈现提示，作者 CSS（包括 auto）仍可覆盖。
    if (!pseudoName && el.tagName === 'img') {
      ['width', 'height'].forEach(function (name) {
        const value = String(el.attributes[name] == null ? '' : el.attributes[name]).trim();
        if (/^\d+(?:\.\d+)?%?$/.test(value)) raw[name] = /%$/.test(value) ? value : value + 'px';
      });
    }
    const important = {};
    for (let i = 0; i < declared.length; i++) {
      const d = declared[i];
      if (d.prop.indexOf('--') === 0) continue;
      const value = substituteVars(d.value, custom);
      applyDeclaration(raw, d.prop, value);
      if (d.important) applyDeclaration(important, d.prop, value);
    }

    const viewport = ctx.viewport;
    const parentSize = parentStyle ? parentStyle.fontSize : 16;
    const rootFontSize = ctx.rootFontSize || 16;

    const style = defaultStyle();
    style._custom = custom;
    style._important = important;

    // 继承
    if (parentStyle) {
      for (let i = 0; i < INHERITED_CAMEL.length; i++) {
        const key = INHERITED_CAMEL[i];
        style[key] = parentStyle[key];
      }
      style._inheritedColor = parentStyle.color;
    } else {
      style._inheritedColor = '#000000';
    }

    // 显示类型（伪元素默认 inline，不继承宿主标签的默认 display）
    const rawDisplay = raw['display'];
    let dispValue = rawDisplay || (pseudoName ? 'inline' : (DEFAULT_DISPLAY[el.tagName] || 'inline'));
    if (/^inherit$/i.test(dispValue)) {
      dispValue = pseudoName ? 'inline' : (parentStyle ? parentStyle.display : (DEFAULT_DISPLAY[el.tagName] || 'inline'));
    } else if (/^(initial|unset|revert)$/i.test(dispValue)) {
      dispValue = pseudoName ? 'inline' : (DEFAULT_DISPLAY[el.tagName] || 'inline');
    }
    style.display = normalizeDisplay(dispValue);

    const boxSizing = String(raw['box-sizing'] || 'content-box').trim().toLowerCase();
    style.boxSizing = boxSizing === 'inherit' && parentStyle ? parentStyle.boxSizing
      : (boxSizing === 'border-box' ? 'border-box' : 'content-box');
    style.position = (raw['position'] || 'static').toLowerCase();
    // 绝对/固定定位会把行内级元素块级化
    if (style.position === 'absolute' || style.position === 'fixed') {
      if (style.display === 'inline' || style.display === 'inline-block') style.display = 'block';
    }
    style.float = (raw['float'] || raw['css-float'] || 'none').toLowerCase();
    if (style.float === 'inherit') {
      style.float = parentStyle && parentStyle.float ? parentStyle.float : 'none';
    } else if (/^(initial|unset|revert)$/.test(style.float)) {
      style.float = 'none';
    }
    // float 同样会把行内级元素块级化（CSS 2.1 §9.7）
    if (style.float !== 'none' && (style.display === 'inline' || style.display === 'inline-block')) {
      style.display = 'block';
    }
    style.visibility = raw['visibility'] || (parentStyle ? parentStyle.visibility : 'visible');
    style.direction = raw['direction'] || (parentStyle ? parentStyle.direction : 'ltr');

    // 字体：CSS 范围关键字不能作为字体名/字重写入，否则 ctx.font 会非法并沿用旧状态
    if (raw['font-size']) {
      const fsRaw = String(raw['font-size']).trim().toLowerCase();
      if (/^(inherit|unset)$/i.test(fsRaw)) {
        if (parentStyle) style.fontSize = parentStyle.fontSize;
      } else if (/^(initial|revert)$/i.test(fsRaw)) {
        style.fontSize = 16;
      } else {
        style.fontSize = resolveFontSize(raw['font-size'], { rootFontSize: rootFontSize, viewport: viewport }, parentSize);
      }
    } else if (parentStyle) style.fontSize = parentStyle.fontSize;
    else style.fontSize = 16;

    if (raw['font-family']) {
      const family = String(raw['font-family']).trim();
      if (/^(initial|revert)$/i.test(family)) style.fontFamily = defaultStyle().fontFamily;
      else if (!/^(inherit|unset)$/i.test(family)) style.fontFamily = family;
    }
    if (raw['font-weight']) {
      const weight = String(raw['font-weight']).trim();
      if (/^(initial|revert)$/i.test(weight)) style.fontWeight = 400;
      else if (!/^(inherit|unset)$/i.test(weight)) style.fontWeight = normalizeFontWeight(weight, parentStyle);
    }
    if (raw['font-style']) {
      const fontStyle = String(raw['font-style']).trim();
      if (/^(initial|revert)$/i.test(fontStyle)) style.fontStyle = 'normal';
      else if (!/^(inherit|unset)$/i.test(fontStyle)) style.fontStyle = fontStyle;
    }
    // line-height：无单位数值按“比率”继承，随字号缩放；长度值按计算后的像素继承
    if (raw['line-height']) {
      const lhRaw = String(raw['line-height']).trim();
      if (/^(inherit|unset)$/i.test(lhRaw) && parentStyle) {
        style.lineHeightRatio = parentStyle.lineHeightRatio;
        style.lineHeight = parentStyle.lineHeightRatio != null
          ? Math.round(style.fontSize * parentStyle.lineHeightRatio * 100) / 100
          : parentStyle.lineHeight;
      } else if (/^(initial|revert)$/i.test(lhRaw)) {
        style.lineHeightRatio = 1.35;
        style.lineHeight = Math.round(style.fontSize * 1.35 * 100) / 100;
      } else if (/^[\d.]+$/.test(lhRaw)) {
        style.lineHeightRatio = parseFloat(lhRaw);
        style.lineHeight = Math.round(style.fontSize * style.lineHeightRatio * 100) / 100;
      } else if (/%$/.test(lhRaw)) {
        style.lineHeightRatio = parseFloat(lhRaw) / 100;
        style.lineHeight = Math.round(style.fontSize * style.lineHeightRatio * 100) / 100;
      } else if (/^normal$/i.test(lhRaw)) {
        style.lineHeightRatio = 1.35;
        style.lineHeight = Math.round(style.fontSize * 1.35 * 100) / 100;
      } else {
        style.lineHeightRatio = null;
        style.lineHeight = resolveLineHeight(lhRaw, style.fontSize);
      }
    } else if (parentStyle && parentStyle.lineHeightRatio != null) {
      style.lineHeightRatio = parentStyle.lineHeightRatio;
      style.lineHeight = Math.round(style.fontSize * style.lineHeightRatio * 100) / 100;
    } else if (parentStyle) {
      style.lineHeightRatio = null;
      style.lineHeight = parentStyle.lineHeight;
    } else {
      style.lineHeightRatio = 1.35;
      style.lineHeight = Math.round(style.fontSize * 1.35 * 100) / 100;
    }

    // 颜色
    const inheritedColor = parentStyle ? parentStyle.color : '#000000';
    const color = raw['color'] ? normalizeColor(raw['color'], inheritedColor) : null;
    style.color = color || inheritedColor;

    // 文本
    style.textAlign = (raw['text-align'] || style.textAlign || 'left').toLowerCase();
    style.textTransform = (raw['text-transform'] || style.textTransform || 'none').toLowerCase();
    style.whiteSpace = normalizeWhiteSpace(raw['white-space'] || style.whiteSpace);
    {
      // text-overflow 不继承，仅 clip / ellipsis 两个常用值生效
      const to = String(raw['text-overflow'] || style.textOverflow || 'clip').toLowerCase().trim();
      style.textOverflow = (to === 'ellipsis') ? 'ellipsis' : 'clip';
    }
    if (raw['letter-spacing']) {
      style.letterSpacing = resolveLength(raw['letter-spacing'], { fontSize: style.fontSize, rootFontSize: rootFontSize, viewport: viewport }) || 0;
    }
    if (raw['word-spacing']) {
      style.wordSpacing = resolveLength(raw['word-spacing'], { fontSize: style.fontSize, rootFontSize: rootFontSize, viewport: viewport }) || 0;
    }
    style.textDecorationLine = raw['text-decoration-line'] || 'none';
    if (raw['text-decoration-color']) {
      style.textDecorationColor = normalizeColor(raw['text-decoration-color'], style.color);
    }

    // 尺寸
    style.width = raw['width'] || null;
    style.height = raw['height'] || null;
    style.minWidth = raw['min-width'] || null;
    style.maxWidth = raw['max-width'] || null;
    style.minHeight = raw['min-height'] || null;
    style.maxHeight = raw['max-height'] || null;

    // 盒模型
    for (let i = 0; i < SIDES.length; i++) {
      const side = SIDES[i];
      if (raw['margin-' + side] != null) style.margin[side] = raw['margin-' + side];
      if (raw['padding-' + side] != null) style.padding[side] = raw['padding-' + side];
      const bw = raw['border-' + side + '-width'];
      const bs = raw['border-' + side + '-style'];
      const bc = raw['border-' + side + '-color'];
      if (bw != null) {
        const lower = String(bw).toLowerCase();
        if (WIDTH_KEYWORDS[lower] != null) style.border[side].width = WIDTH_KEYWORDS[lower];
        else {
          const px = resolveLength(lower, { fontSize: style.fontSize, rootFontSize: rootFontSize, viewport: viewport });
          style.border[side].width = px != null ? Math.max(0, px) : 0;
        }
      }
      if (bs != null) style.border[side].style = BORDER_STYLES.has(bs.toLowerCase()) ? bs.toLowerCase() : 'none';
      if (bc != null) style.border[side].color = normalizeColor(bc, style.color) || style.color;
      else if (style.border[side].style !== 'none') style.border[side].color = style.color;
      if (style.border[side].style === 'none' || style.border[side].style === 'hidden') style.border[side].width = 0;
    }

    function resolveRadius(value, key) {
      if (!value) return '0px';
      if (/^(inherit|unset)$/i.test(value)) {
        return parentStyle && parentStyle.borderRadius ? parentStyle.borderRadius[key] : '0px';
      }
      if (/^(initial|revert)$/i.test(value)) return '0px';
      return value;
    }
    style.borderRadius = {
      tl: resolveRadius(raw['border-top-left-radius'], 'tl'),
      tr: resolveRadius(raw['border-top-right-radius'], 'tr'),
      br: resolveRadius(raw['border-bottom-right-radius'], 'br'),
      bl: resolveRadius(raw['border-bottom-left-radius'], 'bl')
    };

    // 背景
    if (raw['background-color']) {
      style.backgroundColor = normalizeColor(raw['background-color'], style.color) || 'transparent';
    }
    if (raw['background-image'] && raw['background-image'] !== 'none') {
      style.backgroundImage = raw['background-image'];
    }
    if (raw['background-size']) style.backgroundSize = raw['background-size'];
    if (raw['background-position']) style.backgroundPosition = raw['background-position'];
    if (raw['background-repeat']) style.backgroundRepeat = raw['background-repeat'];
    // mask-image：只记录渐变类遮罩（站点常用它做渐隐/压暗层），位图遮罩暂不支持
    const maskValue = raw['mask-image'] || raw['-webkit-mask-image'] ||
      (raw['mask'] && /gradient\(/i.test(raw['mask']) ? raw['mask'] : null);
    if (maskValue && maskValue !== 'none') style.maskImage = maskValue;
    const bgClip = raw['background-clip'] || raw['-webkit-background-clip'];
    if (bgClip) {
      const clipValue = String(bgClip).toLowerCase().trim();
      // 只支持几何裁剪；text 等类型保持默认，避免把背景裁没
      if (clipValue === 'padding-box' || clipValue === 'content-box' || clipValue === 'border-box') {
        style.backgroundClip = clipValue;
      }
    }

    // 溢出
    style.overflowX = normalizeOverflow(raw['overflow-x'] || style.overflowX);
    style.overflowY = normalizeOverflow(raw['overflow-y'] || style.overflowY);

    // 逻辑方向属性（LTR）映射到物理方向
    if (raw['inset-inline-start'] != null && raw['left'] == null) raw['left'] = raw['inset-inline-start'];
    if (raw['inset-inline-end'] != null && raw['right'] == null) raw['right'] = raw['inset-inline-end'];
    if (raw['inset-block-start'] != null && raw['top'] == null) raw['top'] = raw['inset-block-start'];
    if (raw['inset-block-end'] != null && raw['bottom'] == null) raw['bottom'] = raw['inset-block-end'];
    if (raw['inset-inline'] != null) {
      const p = String(raw['inset-inline']).trim().split(/\s+/);
      if (raw['left'] == null) raw['left'] = p[0];
      if (raw['right'] == null) raw['right'] = p[1] || p[0];
    }
    if (raw['inset-block'] != null) {
      const p = String(raw['inset-block']).trim().split(/\s+/);
      if (raw['top'] == null) raw['top'] = p[0];
      if (raw['bottom'] == null) raw['bottom'] = p[1] || p[0];
    }

    // 定位偏移（inset 简写按 top/right/bottom/left 展开）
    if (raw['inset'] != null) {
      const it = String(raw['inset']).trim().split(/\s+/);
      if (raw['top'] == null) raw['top'] = it[0];
      if (raw['right'] == null) raw['right'] = it[1] || it[0];
      if (raw['bottom'] == null) raw['bottom'] = it[2] || it[0];
      if (raw['left'] == null) raw['left'] = it[3] || it[1] || it[0];
    }
    style.top = raw['top'] || 'auto';
    style.right = raw['right'] || 'auto';
    style.bottom = raw['bottom'] || 'auto';
    style.left = raw['left'] || 'auto';
    if (raw['z-index'] != null) {
      const z = parseInt(raw['z-index'], 10);
      style.zIndex = isNaN(z) ? null : z;
    }
    if (raw['opacity'] != null) {
      const o = parseFloat(raw['opacity']);
      if (!isNaN(o)) style.opacity = clamp(o, 0, 1);
    }

    // Flex
    if (raw['flex-direction']) style.flexDirection = raw['flex-direction'].toLowerCase();
    if (raw['flex-wrap']) style.flexWrap = raw['flex-wrap'].toLowerCase();
    if (raw['justify-content']) style.justifyContent = raw['justify-content'].toLowerCase();
    if (raw['align-items']) style.alignItems = raw['align-items'].toLowerCase();
    if (raw['align-content']) style.alignContent = raw['align-content'].toLowerCase();
    if (raw['align-self']) style.alignSelf = raw['align-self'].toLowerCase();
    if (raw['order']) {
      const o = parseInt(raw['order'], 10);
      if (!isNaN(o)) style.order = o;
    }
    if (raw['justify-items']) style.justifyItems = raw['justify-items'].toLowerCase();
    if (raw['justify-self']) style.justifySelf = raw['justify-self'].toLowerCase();
    if (raw['flex-grow']) {
      const g = parseFloat(raw['flex-grow']);
      if (!isNaN(g)) style.flexGrow = g;
    }
    if (raw['flex-shrink']) {
      const s = parseFloat(raw['flex-shrink']);
      if (!isNaN(s)) style.flexShrink = s;
    }
    if (raw['flex-basis']) style.flexBasis = raw['flex-basis'];
    style.rowGap = raw['row-gap'] || style.rowGap;
    style.columnGap = raw['column-gap'] || style.columnGap;
    if (raw['grid-template-columns']) style.gridTemplateColumns = raw['grid-template-columns'];
    if (raw['grid-template-rows']) style.gridTemplateRows = raw['grid-template-rows'];
    if (raw['grid-template-areas']) style.gridTemplateAreas = raw['grid-template-areas'];
    if (raw['grid-auto-columns']) style.gridAutoColumns = raw['grid-auto-columns'];
    if (raw['grid-auto-rows']) style.gridAutoRows = raw['grid-auto-rows'];
    if (raw['grid-column']) style.gridColumn = raw['grid-column'];
    if (raw['grid-row']) style.gridRow = raw['grid-row'];
    if (raw['grid-area']) style.gridArea = raw['grid-area'];
    if (raw['grid-auto-flow']) style.gridAutoFlow = raw['grid-auto-flow'].toLowerCase();
    if (raw['content'] != null) style.content = raw['content'];
    if (pseudoName) style._pseudo = pseudoName;

    if (raw['list-style-type']) style.listStyleType = raw['list-style-type'].toLowerCase();
    if (raw['list-style-position']) style.listStylePosition = raw['list-style-position'].toLowerCase();
    if (raw['cursor']) style.cursor = raw['cursor'];
    if (raw['pointer-events']) {
      const pe = raw['pointer-events'].trim().toLowerCase();
      if (pe === 'auto' || pe === 'none') style.pointerEvents = pe;
      else if (/^(initial|revert)$/.test(pe)) style.pointerEvents = 'auto';
      // inherit/unset 保留继承值；SVG 专用取值不在当前支持范围内。
    }

    if (raw['box-shadow']) style.boxShadow = parseShadow(raw['box-shadow']);
    if (raw['object-fit']) style.objectFit = raw['object-fit'].toLowerCase();
    if (raw['aspect-ratio']) style.aspectRatio = raw['aspect-ratio'].trim();
    if (raw['clip']) style.clip = raw['clip'].trim();
    if (raw['clip-path']) style.clipPath = raw['clip-path'].trim();
    if (raw['vertical-align']) style.verticalAlign = raw['vertical-align'].toLowerCase();
    if (raw['transform'] && raw['transform'] !== 'none') {
      style.transform = raw['transform'];
      style.translate = parseTranslate(raw['transform']);
    }
    style.borderCollapse = (raw['border-collapse'] || 'separate').toLowerCase();
    style.borderSpacing = raw['border-spacing'] || '2px';

    // 过渡：只保留时长大于 0 的条目（0s 等于没有过渡）
    const trans = parseTransitions(raw);
    if (trans.length) {
      style.transitions = trans.filter(function (t) { return t.duration > 0; });
    }
    if (ANIMATION_KEYS.some(function (key) { return raw[key] != null; })) {
      style._animationRaw = {};
      for (const key in ANIMATION_DEFAULTS) {
        let value = raw[key];
        if (/^inherit$/i.test(value || '')) value = parentStyle && parentStyle._animationRaw[key];
        if (value == null || /^(initial|unset|revert)$/i.test(value)) value = ANIMATION_DEFAULTS[key];
        style._animationRaw[key] = value;
      }
      style.animations = parseAnimations(style._animationRaw);
    }

    return style;
  }

  function camel(key) {
    return key.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); });
  }

  function normalizeFontWeight(value, parentStyle) {
    const v = String(value).trim().toLowerCase();
    if (v === 'normal') return 400;
    if (v === 'bold') return 700;
    if (v === 'bolder') return Math.min(900, (parentStyle ? parentStyle.fontWeight : 400) + 300);
    if (v === 'lighter') return Math.max(100, (parentStyle ? parentStyle.fontWeight : 400) - 300);
    const n = parseInt(v, 10);
    return isNaN(n) ? 400 : n;
  }

  function normalizeWhiteSpace(value) {
    const v = String(value || '').toLowerCase();
    if (v === 'pre' || v === 'pre-wrap' || v === 'pre-line' || v === 'nowrap') return v;
    return 'normal';
  }

  /* ---------------- 过渡（transition）解析 ---------------- */

  const TRANSITION_TIME_RE = /^-?(?:\d+|\d*\.\d+)(ms|s)?$/i;

  function parseTransitionTime(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!TRANSITION_TIME_RE.test(raw)) return null;
    const n = parseFloat(raw);
    if (!isFinite(n)) return null;
    return /ms$/i.test(raw) ? n : n * 1000;
  }

  function isEasingToken(t) {
    return /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end)$/i.test(t) ||
      /^(cubic-bezier|steps|linear)\s*\(/i.test(t);
  }

  /**
   * 把 transition 简写与长属性归一化成 [{property, duration, delay, easing}]。
   * 简写里的时间按 CSS 规则：第一个是 duration，第二个是 delay；属性缺省为 all。
   * 优先级：长属性覆盖简写（同一索引）。
   */
  function parseTransitions(raw) {
    const hasAny = raw['transition'] != null || raw['transition-property'] != null ||
      raw['transition-duration'] != null || raw['transition-delay'] != null ||
      raw['transition-timing-function'] != null;
    if (!hasAny) return [];
    const sh = raw['transition'] != null ? CSS.splitTopLevel(String(raw['transition']), ',') : null;
    const props = raw['transition-property'] != null ? CSS.splitTopLevel(String(raw['transition-property']), ',') : null;
    const durs = raw['transition-duration'] != null ? CSS.splitTopLevel(String(raw['transition-duration']), ',') : null;
    const delays = raw['transition-delay'] != null ? CSS.splitTopLevel(String(raw['transition-delay']), ',') : null;
    const eases = raw['transition-timing-function'] != null ? CSS.splitTopLevel(String(raw['transition-timing-function']), ',') : null;
    const count = Math.max(
      sh ? sh.length : 0, props ? props.length : 0, durs ? durs.length : 0,
      delays ? delays.length : 0, eases ? eases.length : 0
    );
    const list = [];
    for (let i = 0; i < count; i++) {
      let property = 'all';
      let duration = 0;
      let delay = 0;
      let easing = 'ease';
      if (sh) {
        const parts = CSS.splitTopLevel(String(sh[i % sh.length]).trim(), ' ').filter(Boolean);
        let timeSeen = 0;
        for (let k = 0; k < parts.length; k++) {
          const p = parts[k];
          const t = parseTransitionTime(p);
          if (t != null) {
            if (timeSeen === 0) duration = t;
            else if (timeSeen === 1) delay = t;
            timeSeen++;
          } else if (isEasingToken(p)) {
            easing = p;
          } else {
            property = p.toLowerCase();
          }
        }
      }
      if (props) property = String(props[i % props.length]).trim().toLowerCase();
      if (durs) { const d = parseTransitionTime(durs[i % durs.length]); if (d != null) duration = d; }
      if (delays) { const d = parseTransitionTime(delays[i % delays.length]); if (d != null) delay = d; }
      if (eases) easing = String(eases[i % eases.length]).trim();
      if (property === 'none') continue;
      list.push({ property: property, duration: Math.max(0, duration), delay: delay, easing: easing });
    }
    return list;
  }

  /* ---------------- 动画声明（毫秒；name 列表决定动画数量） ---------------- */

  const ANIMATION_DEFAULTS = Object.freeze({
    'animation-name': 'none', 'animation-duration': '0s', 'animation-delay': '0s',
    'animation-iteration-count': '1', 'animation-direction': 'normal',
    'animation-fill-mode': 'none', 'animation-timing-function': 'ease', 'animation-play-state': 'running'
  });
  const ANIMATION_KEYS = Object.keys(ANIMATION_DEFAULTS);

  function expandAnimation(value) {
    const out = {};
    const text = String(value).trim();
    if (/^(inherit|initial|unset|revert)$/i.test(text)) {
      for (const key in ANIMATION_DEFAULTS) out[key] = text.toLowerCase();
      return out;
    }
    const entries = CSS.splitTopLevel(text, ',').map(function (entry) {
      const item = Object.assign({}, ANIMATION_DEFAULTS);
      let timeSeen = 0;
      CSS.splitTopLevel(entry.replace(/\s+/g, ' ').trim(), ' ').filter(Boolean).forEach(function (token) {
        const t = token.toLowerCase();
        if (/^[+-]?(?:\d+\.?\d*|\.\d+)(ms|s)$/i.test(t)) {
          item[timeSeen++ === 0 ? 'animation-duration' : 'animation-delay'] = t;
        } else if (isEasingToken(t)) item['animation-timing-function'] = token;
        else if (t === 'infinite' || /^(?:\d+\.?\d*|\.\d+)$/.test(t)) item['animation-iteration-count'] = t;
        else if (/^(normal|reverse|alternate|alternate-reverse)$/.test(t)) item['animation-direction'] = t;
        else if (/^(none|forwards|backwards|both)$/.test(t)) item['animation-fill-mode'] = t;
        else if (/^(running|paused)$/.test(t)) item['animation-play-state'] = t;
        else item['animation-name'] = token;
      });
      return item;
    });
    for (const key in ANIMATION_DEFAULTS) out[key] = entries.map(function (e) { return e[key]; }).join(', ');
    return out;
  }

  function parseAnimations(raw) {
    if (raw.animation != null) raw = Object.assign({}, expandAnimation(raw.animation), raw);
    if (String(raw['animation-name'] == null ? 'none' : raw['animation-name']).trim() === 'none') return [];
    const lists = {};
    for (const key in ANIMATION_DEFAULTS) lists[key] = CSS.splitTopLevel(String(raw[key] == null ? ANIMATION_DEFAULTS[key] : raw[key]), ',');
    function at(key, i) { const a = lists[key]; return a[i % a.length].trim(); }
    return lists['animation-name'].map(function (name, i) {
      const count = at('animation-iteration-count', i).toLowerCase();
      const direction = at('animation-direction', i).toLowerCase();
      const fill = at('animation-fill-mode', i).toLowerCase();
      return {
        name: name.trim().replace(/^(['"])(.*)\1$/, '$2'),
        duration: Math.max(0, parseTransitionTime(at('animation-duration', i)) || 0),
        delay: parseTransitionTime(at('animation-delay', i)) || 0,
        iterations: count === 'infinite' ? Infinity : Math.max(0, isFinite(Number(count)) ? Number(count) : 1),
        direction: /^(normal|reverse|alternate|alternate-reverse)$/.test(direction) ? direction : 'normal',
        fillMode: /^(none|forwards|backwards|both)$/.test(fill) ? fill : 'none',
        easing: at('animation-timing-function', i),
        playState: at('animation-play-state', i).toLowerCase() === 'paused' ? 'paused' : 'running'
      };
    }).filter(function (a) { return a.name && a.name !== 'none'; });
  }

  function collectKeyframes(sheets, viewport) {
    const map = new Map();
    function visit(rules) {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (r.type === 'keyframes') map.set(r.name, r);
        else if (r.type === 'media' && CSS.matchesMedia(r.query, viewport)) visit(r.rules || []);
      }
    }
    for (let i = 0; i < sheets.length; i++) visit(sheets[i]);
    return map;
  }

  function normalizeOverflow(value) {
    const v = String(value || '').toLowerCase();
    if (v === 'hidden' || v === 'auto' || v === 'scroll' || v === 'clip') return v === 'clip' ? 'hidden' : v;
    return 'visible';
  }

  /* ---------------- 规则索引：按最右简单选择器分桶，避免逐元素遍历全部规则 ---------------- */

  function buildRuleIndex(rules) {
    const byId = new Map();
    const byClass = new Map();
    const byTag = new Map();
    const universal = [];
    const push = function (map, key, rule) {
      let arr = map.get(key);
      if (!arr) { arr = []; map.set(key, arr); }
      arr.push(rule);
    };
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      const sels = rule.selectors;
      for (let k = 0; k < sels.length; k++) {
        const parts = sels[k].parts;
        if (!parts || !parts.length) { universal.push(rule); continue; }
        const last = parts[parts.length - 1].compound;
        if (last.id) push(byId, '#' + last.id, rule);
        else if (last.classes.length) push(byClass, '.' + last.classes[0], rule);
        else if (last.tag) push(byTag, last.tag, rule);
        else universal.push(rule);
      }
    }
    return { byId: byId, byClass: byClass, byTag: byTag, universal: universal, stamp: 0 };
  }

  // 全局递增的匹配标记：必须跨多轮重绘保持唯一，否则会误跳过规则
  let matchStamp = 0;

  function candidatesFor(el, index) {
    const stamp = ++matchStamp;
    const out = [];
    const add = function (arr) {
      if (!arr) return;
      for (let i = 0; i < arr.length; i++) {
        const rule = arr[i];
        if (rule._stamp === stamp) continue;
        rule._stamp = stamp;
        out.push(rule);
      }
    };
    const id = el.attributes && el.attributes.id;
    if (id) add(index.byId.get('#' + id));
    const classes = el.classes || [];
    for (let i = 0; i < classes.length; i++) add(index.byClass.get('.' + classes[i]));
    add(index.byTag.get(el.tagName));
    add(index.universal);
    return out;
  }

  function computeAll(doc, sheets, viewport, state, options) {
    const opts = options || {};
    const t0 = performance.now();

    const uaRules = flattenRules(getUARules(), viewport, []);
    let order = uaRules.length;
    uaRules.forEach(function (r) { r._ua = true; r._order = order++; });

    const authorRules = [];
    for (let i = 0; i < sheets.length; i++) {
      const flat = flattenRules(sheets[i], viewport, []);
      for (let k = 0; k < flat.length; k++) {
        flat[k]._order = order++;
        authorRules.push(flat[k]);
      }
    }

    const rules = uaRules.concat(authorRules);
    const root = doc.documentElement;
    const ctx = {
      rules: rules,
      index: buildRuleIndex(rules),
      viewport: viewport,
      state: state || {},
      rootFontSize: 16,
      orderMax: order,
      hasPseudo: rules.some(function (r) {
        return r.selectors && r.selectors.some(function (s) { return !!s.pseudoElement; });
      })
    };

    // 把 DOM 与选择器快照进 wasm，让样式匹配优先走 C++（失败自动回退）
    if (global.Aurora.Selector && global.Aurora.Selector.prepare) {
      global.Aurora.Selector.prepare(doc, rules, ctx.state);
    }

    // P4-1：可选的 C++ 级联。默认关（opts.kernelStyle / AURORA_STYLE_BACKEND==='kernel' 开启）。
    // 含伪元素规则的文档整体回退 JS，保证逐属性零差异。
    if ((opts.kernelStyle === true || global.AURORA_STYLE_BACKEND === 'kernel') && !ctx.hasPseudo &&
        global.Aurora.Selector && global.Aurora.Selector.getMatchContext &&
        global.AuroraKernel && global.AuroraKernel.styleCascade &&
        global.AuroraKernel.styleReady && global.AuroraKernel.styleReady()) {
      const mc = global.Aurora.Selector.getMatchContext();
      if (mc) {
        const cascaded = global.AuroraKernel.styleCascade(mc, rules);
        if (cascaded) {
          ctx.kernelDecls = cascaded;
          ctx.matchCtx = mc;
          ctx.useKernelCascade = true;
        }
      }
    }

    let nodeCount = 0;
    let ruleCount = rules.length;
    // 记录带过渡的元素，供引擎在样式重算后做过渡动画（避免动画期全量遍历 DOM）
    const transitionElements = [];
    const animationElements = [];
    let transitionCount = 0;
    let animationCount = 0;

    function pseudoVisible(style) {
      if (!style) return false;
      if (style.display === 'none') return false;
      const content = style.content;
      if (content == null) return false;
      const v = String(content).trim();
      return !!v && !/^(none|normal)$/i.test(v);
    }

    function walk(el, parentStyle) {
      if (el.nodeType !== 1) {
        if (parentStyle && parentStyle._custom) {
          el._style = null;
        }
        return;
      }
      const pseudoSink = ctx.hasPseudo ? {} : null;
      const style = computeStyle(el, parentStyle, ctx, null, pseudoSink);
      // display:contents 不生成盒，块级化依据真正的布局父级，而非 DOM 直接父级。
      let layoutParent = el.parent;
      while (layoutParent && layoutParent._style && layoutParent._style.display === 'contents') {
        layoutParent = layoutParent.parent;
      }
      const parentDisplay = layoutParent && layoutParent._style && layoutParent._style.display;
      if ((parentDisplay === 'flex' || parentDisplay === 'grid') &&
          (style.display === 'inline' || style.display === 'inline-block')) {
        style.display = 'block';
      }
      el._style = style;
      if (style.transitions && style.transitions.length) {
        transitionElements.push(el);
        transitionCount += style.transitions.length;
      }
      if (style.animations.length) {
        animationElements.push(el);
        animationCount += style.animations.length;
      }
      el._before = null;
      el._after = null;
      if (pseudoSink) {
        if (pseudoSink.before) {
          const before = computeStyle(el, style, ctx, 'before');
          if (pseudoVisible(before)) el._before = before;
        }
        if (pseudoSink.after) {
          const after = computeStyle(el, style, ctx, 'after');
          if (pseudoVisible(after)) el._after = after;
        }
      }
      nodeCount++;
      if (el.tagName === 'html' && !ctx.rootFontSizeFixed) {
        ctx.rootFontSize = style.fontSize;
        ctx.rootFontSizeFixed = true;
      }
      for (let i = 0; i < el.children.length; i++) {
        const child = el.children[i];
        if (child.nodeType === 1) walk(child, style);
        else if (child.nodeType === 3) {
          child._style = style;
        }
      }
    }

    walk(root, null);

    const t1 = performance.now();
    return {
      root: root,
      ruleCount: ruleCount,
      nodeCount: nodeCount,
      transitionElements: transitionElements,
      transitionCount: transitionCount,
      animationElements: animationElements,
      animationCount: animationCount,
      keyframes: collectKeyframes(sheets, viewport),
      viewport: viewport,
      kernelStyle: !!ctx.useKernelCascade,
      time: t1 - t0,
      getStyle: function (el) { return el._style; }
    };
  }

  global.Aurora.Style = {
    computeAll: computeAll,
    resolveLength: resolveLength,
    resolveFontSize: resolveFontSize,
    normalizeColor: normalizeColor,
    UA_CSS: UA_CSS,
    NAMED_COLORS: NAMED_COLORS,
    camel: camel,
    defaultStyle: defaultStyle,
    parseAnimations: parseAnimations,
    collectKeyframes: collectKeyframes,
    parseTranslate: parseTranslate,
    substituteVars: substituteVars
  };
})(window);
