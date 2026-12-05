/* Aurora 内核 · CSS 解析器 */
(function (global) {
  'use strict';

  function removeComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
  }

  /* 从 from 开始找到顶层终止字符，跳过字符串 / 括号 */
  function findTopLevel(css, from, targets) {
    let quote = null;
    let paren = 0;
    let bracket = 0;
    for (let i = from; i < css.length; i++) {
      const ch = css[i];
      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(') { paren++; continue; }
      if (ch === ')') { if (paren > 0) paren--; continue; }
      if (ch === '[') { bracket++; continue; }
      if (ch === ']') { if (bracket > 0) bracket--; continue; }
      if (paren === 0 && bracket === 0 && targets.indexOf(ch) !== -1) return i;
    }
    return -1;
  }

  function readBlock(css, braceIndex) {
    let depth = 0;
    let quote = null;
    let paren = 0;
    for (let i = braceIndex; i < css.length; i++) {
      const ch = css[i];
      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(') { paren++; continue; }
      if (ch === ')') { if (paren > 0) paren--; continue; }
      if (ch === '{') { depth++; continue; }
      if (ch === '}') {
        depth--;
        if (depth === 0) return { content: css.slice(braceIndex + 1, i), end: i + 1 };
      }
    }
    return { content: css.slice(braceIndex + 1), end: css.length };
  }

  function splitTopLevel(text, sep) {
    const out = [];
    let start = 0;
    let quote = null;
    let paren = 0;
    let bracket = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(') { paren++; continue; }
      if (ch === ')') { if (paren > 0) paren--; continue; }
      if (ch === '[') { bracket++; continue; }
      if (ch === ']') { if (bracket > 0) bracket--; continue; }
      if (paren === 0 && bracket === 0 && ch === sep) {
        out.push(text.slice(start, i));
        start = i + 1;
      }
    }
    out.push(text.slice(start));
    return out;
  }

  function parseDeclarationsJs(text) {
    const decls = [];
    const parts = splitTopLevel(text, ';');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      if (!part) continue;
      const colon = findTopLevel(part, 0, ':');
      if (colon === -1) continue;
      const rawProp = part.slice(0, colon).trim();
      // 自定义属性（-- 开头）按 CSS 规范区分大小写，不能小写化，否则 var(--Wh0_u) 等变量链断裂
      let prop = rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase();
      let value = part.slice(colon + 1).trim();
      if (!prop || !value) continue;
      let important = false;
      if (/!\s*important\s*$/i.test(value)) {
        important = true;
        value = value.replace(/!\s*important\s*$/i, '').trim();
      }
      decls.push({ property: prop, value: value, important: important });
    }
    return decls;
  }

  const LENGTH_RE = /^([+-]?\d*\.?\d+)\s*(px|pt|em|rem|%|vw|vh|vmin|vmax|ch|ex|cm|mm|in|pc|q)?$/i;

  function mediaLength(str, viewport) {
    const m = String(str).trim().match(LENGTH_RE);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const unit = (m[2] || 'px').toLowerCase();
    switch (unit) {
      case 'px': return n;
      case 'pt': return n * 96 / 72;
      case 'pc': return n * 16;
      case 'in': return n * 96;
      case 'cm': return n * 96 / 2.54;
      case 'mm': return n * 96 / 25.4;
      case 'em': case 'rem': return n * 16;
      case 'vw': return n * (viewport ? viewport.width : 1200) / 100;
      case 'vh': return n * (viewport ? viewport.height : 800) / 100;
      default: return null;
    }
  }

  // 桌面 Safari 的常态媒体特性取值；命中则表示条件成立
  const MEDIA_FEATURE_DEFAULTS = {
    'hover': 'hover', 'any-hover': 'hover',
    'pointer': 'fine', 'any-pointer': 'fine',
    'prefers-color-scheme': 'light',
    'prefers-reduced-motion': 'no-preference',
    'prefers-reduced-transparency': 'no-preference',
    'prefers-contrast': 'no-preference',
    'forced-colors': 'none',
    'inverted-colors': 'none',
    'display-mode': 'browser',
    'update': 'fast',
    'scan': 'progressive',
    'scripting': 'enabled',    // 沙箱会先执行站点脚本，再交给内核渲染
    'color-gamut': 'srgb',
    'monochrome': '0',
    'grid': '0'
  };

  const BOOL_FEATURES = { 'color': true, 'hover': true, 'any-hover': true, 'pointer': true,
    'any-pointer': true, 'update': true };

  /** 解析单个媒体特性表达式（已去掉外层括号） */
  function mediaFeature(inner, vw, vh, viewport) {
    const q = String(inner || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!q) return true;
    const dims = { width: vw, height: vh };

    function toPx(token) {
      const t = token.trim();
      let m = t.match(/^(\d+\.?\d*)(px|em|rem|%)?$/);
      if (m) {
        const n = parseFloat(m[1]);
        if (!m[2] || m[2] === 'px') return n;
        if (m[2] === 'em' || m[2] === 'rem') return n * 16;
        return n * vw / 100;
      }
      m = t.match(/^(\d+\.?\d*)(dppx|dpi|dpcm)$/);
      if (m) {
        const n = parseFloat(m[1]);
        const unit = m[2];
        return unit === 'dppx' ? n * 96 : unit === 'dpi' ? n : n * 2.54;
      }
      return null;
    }

    // 范围语法：width >= 600px、600px < width、400px < width <= 1000px
    if (/[<>]/.test(q)) {
      const parts = q.split(/\s*(<=|>=|<|>)\s*/);
      let ok = true;
      let left = null;
      for (let i = 0; i < parts.length; i += 2) {
        const token = parts[i];
        let val;
        if (dims[token] != null) val = dims[token];
        else if (/^resolution$/.test(token)) val = 192; // 2x 屏
        else val = toPx(token);
        if (val == null) return false;
        if (i === 0) { left = val; continue; }
        const op = parts[i - 1];
        const right = val;
        if (op === '<') ok = ok && left < right;
        else if (op === '<=') ok = ok && left <= right;
        else if (op === '>') ok = ok && left > right;
        else if (op === '>=') ok = ok && left >= right;
        left = right;
      }
      return ok;
    }

    const colon = q.match(/^([a-z-]+)\s*:\s*(.+)$/);
    if (colon) {
      let name = colon[1].replace(/^-webkit-/, '');
      const value = colon[2].trim();
      let bound = '';
      if (/^(min|max)-/.test(name)) { bound = name.slice(0, 3); name = name.slice(4); }

      if (name === 'device-pixel-ratio' || name === 'device-aspect-ratio') {
        const target = parseFloat(value);
        if (!isFinite(target)) return false;
        const actual = name === 'device-pixel-ratio' ? 2 : vw / vh;
        if (bound === 'min') return actual >= target;
        if (bound === 'max') return actual <= target;
        return Math.abs(actual - target) < 0.01;
      }

      if (name === 'width' || name === 'height') {
        const target = toPx(value);
        if (target == null) return false;
        const actual = dims[name];
        if (bound === 'min') return actual >= target;
        if (bound === 'max') return actual <= target;
        return Math.abs(actual - target) < 0.5;
      }
      if (name === 'resolution') {
        const target = toPx(value);
        if (target == null) return false;
        if (bound === 'min') return 192 >= target;
        if (bound === 'max') return 192 <= target;
        return Math.abs(192 - target) < 1;
      }
      if (name === 'aspect-ratio') {
        const ratio = (function () { const p = value.split('/'); return parseFloat(p[0]) / (parseFloat(p[1]) || 1); })();
        const actual = vw / vh;
        if (bound === 'min') return actual >= ratio;
        if (bound === 'max') return actual <= ratio;
        return Math.abs(actual - ratio) < 0.01;
      }
      if (name === 'orientation') return value === (vw >= vh ? 'landscape' : 'portrait');
      if (name === 'prefers-reduced-motion') {
        const reduced = viewport && typeof viewport.reducedMotion === 'boolean' ? viewport.reducedMotion :
          !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
        return value === (reduced ? 'reduce' : 'no-preference');
      }
      if (Object.prototype.hasOwnProperty.call(MEDIA_FEATURE_DEFAULTS, name)) {
        return MEDIA_FEATURE_DEFAULTS[name] === value;
      }
      return false;
    }

    // 布尔型特性：单独出现即表示该特性成立
    if (BOOL_FEATURES[q]) return true;
    if (q === 'orientation') return vw >= vh;
    if (q === 'color-index' || q === 'monochrome' || q === 'grid') return false;
    return false;
  }

  /* 媒体查询求值：支持 min/max-width、范围语法与常见桌面特性 */
  function matchesMediaJs(query, viewport) {
    if (!query) return true;
    const viewportW = viewport ? viewport.width : 1200;
    const viewportH = viewport ? viewport.height : 800;
    const orParts = splitTopLevel(query, ',');
    return orParts.some(function (part) {
      let q = part.trim().toLowerCase();
      if (!q) return true;
      let negate = false;
      if (/^not\s+/.test(q)) { negate = true; q = q.replace(/^not\s+/, ''); }
      if (/(^|\s)(print|speech)(\s|$)/.test(q)) return negate;
      // 媒体类型：仅 all / screen 适用于本内核，其余（print/braille/tty…）不匹配
      const typeWord = q.replace(/\([^()]*\)/g, ' ').replace(/\b(only|not|and)\b/g, ' ')
        .trim().split(/\s+/).filter(Boolean)[0];
      if (typeWord && typeWord !== 'all' && typeWord !== 'screen') {
        return negate;
      }
      // 仅保留特性条件
      const conditions = q.match(/\(([^()]+)\)/g) || [];
      let ok = true;
      for (let i = 0; i < conditions.length; i++) {
        const inner = conditions[i].slice(1, -1).trim();
        if (!mediaFeature(inner, viewportW, viewportH, viewport)) { ok = false; break; }
      }
      return negate ? !ok : ok;
    });
  }

  /* 优先走 C++/WASM，不可用或失败时回退纯 JS */
  function matchesMedia(query, viewport) {
    // WASM 的静态桌面默认值无法表达系统/测试注入的减少动态效果偏好。
    if (/prefers-reduced-motion/i.test(query || '')) return matchesMediaJs(query, viewport);
    if (query) {
      const kernel = global.AuroraKernel;
      if (kernel && kernel.mediaMatches) {
        const vw = viewport ? viewport.width : 1200;
        const vh = viewport ? viewport.height : 800;
        const r = kernel.mediaMatches(String(query), vw, vh);
        if (r !== null && r !== undefined) return r;
      }
    }
    return matchesMediaJs(query, viewport);
  }

  // keyframes 保留源顺序；重复偏移的声明在时间线中按属性合并。
  function keyframeOffsets(text) {
    const offsets = [];
    splitTopLevel(text, ',').forEach(function (part) {
      const token = part.trim().toLowerCase();
      const n = token === 'from' ? 0 : token === 'to' ? 1 :
        /^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(token) ? parseFloat(token) / 100 : NaN;
      if (isFinite(n) && n >= 0 && n <= 1 && offsets.indexOf(n) === -1) offsets.push(n);
    });
    return offsets;
  }

  function parseKeyframes(text) {
    const frames = [];
    let i = 0;
    let guard = 0;
    while (i < text.length && guard++ < 20000) {
      const brace = findTopLevel(text, i, '{;');
      if (brace === -1) break;
      if (text[brace] === ';') { i = brace + 1; continue; }
      const offsets = keyframeOffsets(text.slice(i, brace));
      const block = readBlock(text, brace);
      i = block.end;
      const declarations = parseDeclarationsJs(block.content).filter(function (d) { return !d.important; });
      if (offsets.length && declarations.length) frames.push({ offsets: offsets, declarations: declarations });
    }
    return frames;
  }

  function parseJs(css, options) {
    const opts = options || {};
    const text = removeComments(String(css || ''));
    const rules = [];
    let i = 0;
    let order = opts.orderOffset || 0;
    const len = text.length;
    let guard = 0;

    while (i < len && guard++ < 20000) {
      while (i < len && /\s/.test(text[i])) i++;
      if (i >= len) break;

      if (text[i] === '@') {
        const semi = findTopLevel(text, i, ';{');
        if (semi === -1) break;
        const prelude = text.slice(i, semi).trim();
        const atName = ((prelude.match(/^@([\w-]+)/) || [])[1] || '').toLowerCase();
        if (text[semi] === ';') {
          i = semi + 1;
          continue;
        }
        const block = readBlock(text, semi);
        i = block.end;
        if (atName === 'media') {
          rules.push({
            type: 'media',
            query: prelude.replace(/^@media\s*/i, '').trim(),
            rules: parseJs(block.content, { orderOffset: order }),
            order: order++
          });
        } else if (atName === 'supports' || atName === 'layer') {
          // 近似处理：条件 / 图层视为成立，继续解析内部规则
          const inner = parseJs(block.content, { orderOffset: order });
          Array.prototype.push.apply(rules, inner);
          order += inner.length;
        } else if (atName === 'font-face') {
          const declarations = parseDeclarationsJs(block.content);
          if (declarations.length) {
            rules.push({ type: 'font-face', declarations: declarations, order: order++ });
          }
        } else if (atName === 'keyframes' || atName === '-webkit-keyframes') {
          const name = prelude.replace(/^@(?:-webkit-)?keyframes\s*/i, '').trim().replace(/^(['"])(.*)\1$/, '$2');
          if (name) rules.push({ type: 'keyframes', name: name, keyframes: parseKeyframes(block.content), order: order++ });
        }
        // @import 等其他规则继续忽略
        continue;
      }

      const brace = findTopLevel(text, i, '{;');
      if (brace === -1) break;
      if (text[brace] === ';') { i = brace + 1; continue; }

      const selectorText = text.slice(i, brace).trim();
      const block = readBlock(text, brace);
      i = block.end;

      if (!selectorText) continue;
      const selectors = global.Aurora.Selector ? global.Aurora.Selector.parseList(selectorText) : null;
      const declarations = parseDeclarationsJs(block.content);
      if (!selectors || !selectors.length || !declarations.length) {
        order++;
        continue;
      }
      rules.push({
        type: 'style',
        selectorText: selectorText,
        selectors: selectors,
        declarations: declarations,
        order: order++
      });
    }

    return rules;
  }

  /* C++ 只负责规则 / 声明切分，选择器仍由 JS 解析，这里补齐并丢弃空规则 */
  function hydrateRules(rules) {
    const out = [];
    const parseList = global.Aurora.Selector ? global.Aurora.Selector.parseList : null;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (rule.type === 'style') {
        const selectors = parseList ? parseList(rule.selectorText) : null;
        if (!selectors || !selectors.length || !rule.declarations.length) continue;
        rule.selectors = selectors;
        out.push(rule);
      } else if (rule.type === 'media') {
        rule.rules = hydrateRules(rule.rules || []);
        out.push(rule);
      } else {
        out.push(rule);
      }
    }
    return out;
  }

  let parseState = { backend: 'js', fallbackUsed: false, reason: '', keyframes: true, wasmKeyframes: false };

  function parsedWithState(rules) {
    // 保留每张样式表的路径证据，后续解析 UA/内联样式不会擦掉此记录。
    Object.defineProperty(rules, 'parseInfo', { value: Object.assign({}, parseState), configurable: true });
    return rules;
  }

  /* 老 WASM 没有 keyframes 能力时整张表回退，防止丢失媒体规则里的动画。 */
  function parse(css, options) {
    const text = String(css || '');
    const kernel = global.AuroraKernel;
    const caps = kernel && kernel.cssCapabilities ? kernel.cssCapabilities() : {};
    const needsKeyframes = /@(?:-webkit-)?keyframes\b/i.test(removeComments(text));
    let reason = '';
    if (!(options && options.orderOffset) && kernel && kernel.cssParse) {
      if (needsKeyframes && !caps.keyframes) reason = 'wasm-keyframes-unsupported';
      else {
        try {
          const rules = kernel.cssParse(text);
          if (rules) {
            parseState = { backend: 'wasm', fallbackUsed: false, reason: '', keyframes: true, wasmKeyframes: !!caps.keyframes };
            return parsedWithState(hydrateRules(rules));
          }
          reason = 'wasm-css-unavailable';
        } catch (err) { reason = 'wasm-css-decode-failed'; }
      }
    }
    parseState = { backend: 'js', fallbackUsed: !!reason, reason: reason, keyframes: true, wasmKeyframes: !!caps.keyframes };
    return parsedWithState(parseJs(text, options));
  }

  function parseDeclarations(text) {
    const kernel = global.AuroraKernel;
    if (kernel && kernel.cssParseDeclarations) {
      const decls = kernel.cssParseDeclarations(String(text == null ? '' : text));
      if (decls) return decls;
    }
    return parseDeclarationsJs(text);
  }

  global.Aurora.CSS = {
    parse: parse,
    parseJs: parseJs,
    keyframeOffsets: keyframeOffsets,
    getParseState: function () { return Object.assign({}, parseState); },
    parseDeclarations: parseDeclarations,
    splitTopLevel: splitTopLevel,
    matchesMedia: matchesMedia,
    mediaLength: mediaLength
  };
})(window);
