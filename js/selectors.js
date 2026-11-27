/* Aurora 内核 · CSS 选择器解析与匹配 */
(function (global) {
  'use strict';

  const SUPPORTED_PSEUDOS = new Set([
    'hover', 'focus', 'active', 'link', 'visited', 'first-child', 'last-child',
    'only-child', 'first-of-type', 'last-of-type', 'nth-child', 'nth-of-type',
    'not', 'is', 'where', 'root', 'empty', 'checked', 'disabled', 'enabled',
    'required', 'optional', 'any-link', 'focus-visible', 'focus-within'
  ]);

  const PSEUDO_ELEMENTS = new Set([
    'before', 'after', 'first-line', 'first-letter', 'marker', 'placeholder',
    'selection', 'backdrop', 'file-selector-button', 'part', 'slotted'
  ]);

  const IDENT_RE = /[a-zA-Z0-9_\-\u00a0-\uffff]/;

  function splitList(text) {
    // 顶层逗号切分（选择器字符串内不含字符串）
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        out.push(text.slice(start, i));
        start = i + 1;
      }
    }
    out.push(text.slice(start));
    return out;
  }

  function parseNth(arg) {
    const s = arg.trim().toLowerCase().replace(/\s+/g, '');
    if (s === 'odd') return { a: 2, b: 1 };
    if (s === 'even') return { a: 2, b: 0 };
    let m = s.match(/^([+-]?\d+)$/);
    if (m) return { a: 0, b: parseInt(m[1], 10) };
    m = s.match(/^([+-]?\d*)n([+-]\d+)?$/);
    if (m) {
      let a = 1;
      if (m[1] === '-') a = -1;
      else if (m[1] && m[1] !== '+') a = parseInt(m[1], 10);
      const b = m[2] ? parseInt(m[2], 10) : 0;
      return { a: a, b: b };
    }
    return null;
  }

  function readIdentifier(text, i) {
    let value = '';
    while (i < text.length && IDENT_RE.test(text[i])) {
      value += text[i++];
    }
    return { value: value, end: i };
  }

  function findMatching(text, i, open, close) {
    let depth = 0;
    let quote = null;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function parseCompound(text) {
    const compound = { tag: null, id: null, classes: [], attrs: [], pseudos: [], pseudoElement: null };
    let i = 0;

    if (text[i] === '*') {
      i++;
    } else if (/[a-zA-Z]/.test(text[i] || '')) {
      const id = readIdentifier(text, i);
      compound.tag = id.value.toLowerCase();
      i = id.end;
    }

    while (i < text.length) {
      const ch = text[i];
      if (ch === '#') {
        const id = readIdentifier(text, i + 1);
        if (!id.value) return null;
        compound.id = id.value;
        i = id.end;
        continue;
      }
      if (ch === '.') {
        const id = readIdentifier(text, i + 1);
        if (!id.value) return null;
        compound.classes.push(id.value);
        i = id.end;
        continue;
      }
      if (ch === '[') {
        const end = findMatching(text, i, '[', ']');
        if (end === -1) return null;
        const inner = text.slice(i + 1, end).trim();
        const attr = parseAttr(inner);
        if (!attr) return null;
        compound.attrs.push(attr);
        i = end + 1;
        continue;
      }
      if (ch === ':') {
        let j = i + 1;
        let doubleColon = false;
        if (text[j] === ':') { doubleColon = true; j++; }
        const id = readIdentifier(text, j);
        const name = id.value.toLowerCase();
        if (!name) return null;
        // 伪元素：支持 ::before / ::after（同时兼容单冒号旧写法），其余伪元素规则丢弃
        if (doubleColon || PSEUDO_ELEMENTS.has(name)) {
          if (name !== 'before' && name !== 'after') return null;
          if (compound.pseudoElement) return null;
          compound.pseudoElement = name;
          if (id.end < text.length) return null; // 伪元素之后不允许再接简单选择器
          i = id.end;
          continue;
        }
        if (!SUPPORTED_PSEUDOS.has(name)) return null;
        let arg = null;
        j = id.end;
        if (text[j] === '(') {
          const end = findMatching(text, j, '(', ')');
          if (end === -1) return null;
          arg = text.slice(j + 1, end).trim();
          j = end + 1;
        }
        if ((name === 'nth-child' || name === 'nth-of-type')) {
          const nth = parseNth(arg || '');
          if (!nth) return null;
          compound.pseudos.push({ name: name, nth: nth });
        } else {
          compound.pseudos.push({ name: name, arg: arg });
        }
        i = j;
        continue;
      }
      if (ch === '*' && i === 0) { i++; continue; }
      // 非法字符
      return null;
    }
    return compound;
  }

  function parseAttr(inner) {
    const m = inner.match(/^([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*([is])?)?$/);
    if (!m) return null;
    const value = m[3] != null ? m[3] : (m[4] != null ? m[4] : (m[5] != null ? m[5] : ''));
    return {
      name: m[1].toLowerCase(),
      op: m[2] || null,
      value: value,
      caseInsensitive: (m[6] || '').toLowerCase() === 'i'
    };
  }

  function parseSelector(text) {
    const s = text.trim();
    if (!s) return null;

    const parts = [];
    let i = 0;
    let combinator = null;
    let pendingSpace = false;

    while (i < s.length) {
      while (i < s.length && /\s/.test(s[i])) { i++; pendingSpace = true; }
      if (i >= s.length) break;

      if (s[i] === '>' || s[i] === '+' || s[i] === '~') {
        if (!parts.length) return null;
        combinator = s[i];
        i++;
        pendingSpace = false;
        continue;
      }

      let start = i;
      let depth = 0;
      let quote = null;
      while (i < s.length) {
        const ch = s[i];
        if (quote) {
          if (ch === '\\') { i += 2; continue; }
          if (ch === quote) quote = null;
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
        if (ch === '[' || ch === '(') { depth++; i++; continue; }
        if (ch === ']' || ch === ')') { depth = Math.max(0, depth - 1); i++; continue; }
        if (depth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) break;
        i++;
      }

      const compoundText = s.slice(start, i);
      if (!compoundText) return null;
      const compound = parseCompound(compoundText);
      if (!compound) return null;

      if (parts.length && !combinator) combinator = ' ';
      parts.push({ combinator: parts.length ? (combinator || ' ') : null, compound: compound });
      combinator = null;
      pendingSpace = false;
    }

    if (!parts.length) return null;

    // 伪元素只允许出现在最末一个复合选择器上
    let pseudoElement = null;
    for (let k = 0; k < parts.length; k++) {
      const pe = parts[k].compound.pseudoElement;
      if (!pe) continue;
      if (k !== parts.length - 1 || pseudoElement) return null;
      pseudoElement = pe;
    }

    let a = 0, b = 0, c = 0;
    for (let k = 0; k < parts.length; k++) {
      const comp = parts[k].compound;
      if (comp.id) a++;
      b += comp.classes.length + comp.attrs.length;
      if (comp.tag) c++;
      if (comp.pseudoElement) c++;
      for (let p = 0; p < comp.pseudos.length; p++) {
        const ps = comp.pseudos[p];
        if (ps.name === 'not') {
          const inner = parseSelector(ps.arg || '');
          if (!inner) return null;
          a += inner.specificity[0];
          b += inner.specificity[1];
          c += inner.specificity[2];
        } else {
          b++;
        }
      }
    }

    return {
      text: text.trim(),
      parts: parts,
      pseudoElement: pseudoElement,
      specificity: [a, b, c],
      key: parts.map(function (p) { return (p.combinator || '') + compoundKey(p.compound); }).join('') +
        (pseudoElement ? '::' + pseudoElement : '')
    };
  }

  function compoundKey(c) {
    return (c.tag || '*') + (c.id ? '#' + c.id : '') +
      c.classes.map(function (x) { return '.' + x; }).join('') +
      c.attrs.map(function (a) { return '[' + a.name + a.op + a.value + ']'; }).join('') +
      c.pseudos.map(function (p) { return ':' + p.name + (p.arg ? '(' + p.arg + ')' : ''); }).join('') +
      (c.pseudoElement ? '::' + c.pseudoElement : '');
  }

  function parseList(text) {
    const parts = splitList(text);
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const sel = parseSelector(parts[i]);
      if (sel) out.push(sel);
    }
    return out;
  }

  /* ---------- 匹配 ---------- */

  function elementSiblings(el) {
    const parent = el.parent;
    if (!parent || !parent.children) return [el];
    return parent.children.filter(function (n) { return n.nodeType === 1; });
  }

  // 每个父节点只遍历一次子节点，缓存序号 / 同类序号，避免 O(n²) 反复建数组
  function ensureSiblingIndex(parent) {
    if (parent._sibIdx) return parent._sibIdx;
    const idx = new Map();
    const typeIdx = new Map();
    const typeCount = {};
    let count = 0;
    const kids = parent.children || [];
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (c.nodeType !== 1) continue;
      count++;
      idx.set(c, count);
      typeCount[c.tagName] = (typeCount[c.tagName] || 0) + 1;
      typeIdx.set(c, { index: typeCount[c.tagName], count: 0 });
    }
    // 回填每种标签的总数
    typeIdx.forEach(function (v, k) { v.count = typeCount[k.tagName]; });
    parent._sibIdx = idx;
    parent._sibTypeIdx = typeIdx;
    parent._sibCount = count;
    return idx;
  }

  function elementIndex(el) {
    const parent = el.parent;
    if (!parent || !parent.children) return 1;
    return ensureSiblingIndex(parent).get(el) || 0;
  }

  function siblingCount(el) {
    const parent = el.parent;
    if (!parent || !parent.children) return 1;
    ensureSiblingIndex(parent);
    return parent._sibCount;
  }

  function typeIndex(el) {
    const parent = el.parent;
    if (!parent || !parent.children) return { index: 1, count: 1 };
    ensureSiblingIndex(parent);
    return (parent._sibTypeIdx && parent._sibTypeIdx.get(el)) || { index: 1, count: 1 };
  }

  function prevElement(el) {
    if (!el.parent) return null;
    const siblings = el.parent.children;
    let idx = siblings.indexOf(el);
    for (let i = idx - 1; i >= 0; i--) {
      if (siblings[i].nodeType === 1) return siblings[i];
    }
    return null;
  }

  function matchNth(nth, index) {
    if (nth.a === 0) return index === nth.b;
    const n = (index - nth.b) / nth.a;
    return n >= 0 && Math.floor(n) === n;
  }

  function matchCompound(el, compound, state) {
    if (compound.tag && el.tagName !== compound.tag) return false;
    if (compound.id && el.attributes.id !== compound.id) return false;

    for (let i = 0; i < compound.classes.length; i++) {
      if (el.classes.indexOf(compound.classes[i]) === -1) return false;
    }

    for (let i = 0; i < compound.attrs.length; i++) {
      const attr = compound.attrs[i];
      if (!(attr.name in el.attributes)) return false;
      if (!attr.op) continue;
      let actual = String(el.attributes[attr.name]);
      let expected = attr.value;
      if (attr.caseInsensitive) {
        actual = actual.toLowerCase();
        expected = expected.toLowerCase();
      }
      switch (attr.op) {
        case '=': if (actual !== expected) return false; break;
        case '~=': if ((' ' + actual + ' ').indexOf(' ' + expected + ' ') === -1) return false; break;
        case '|=': if (!(actual === expected || actual.indexOf(expected + '-') === 0)) return false; break;
        case '^=': if (!expected || actual.indexOf(expected) !== 0) return false; break;
        case '$=': if (!expected || actual.slice(-expected.length) !== expected) return false; break;
        case '*=': if (!expected || actual.indexOf(expected) === -1) return false; break;
      }
    }

    for (let i = 0; i < compound.pseudos.length; i++) {
      const ps = compound.pseudos[i];
      switch (ps.name) {
        case 'hover':
          if (!state || !state.hover || !state.hover.has(el)) return false;
          break;
        case 'active':
          if (!state || state.active !== el) return false;
          break;
        case 'focus':
          if (!state || state.focus !== el) return false;
          break;
        case 'link':
        case 'visited':
          if (el.tagName !== 'a' || !('href' in el.attributes)) return false;
          break;
        case 'root':
          if (!el.parent || el.parent.nodeType !== 9) return false;
          break;
        case 'first-child':
          if (elementIndex(el) !== 1) return false;
          break;
        case 'last-child':
          if (elementIndex(el) !== siblingCount(el)) return false;
          break;
        case 'only-child':
          if (siblingCount(el) !== 1) return false;
          break;
        case 'first-of-type':
          if (typeIndex(el).index !== 1) return false;
          break;
        case 'last-of-type': {
          const ti = typeIndex(el);
          if (ti.index !== ti.count) return false;
          break;
        }
        case 'nth-child':
          if (!matchNth(ps.nth, elementIndex(el))) return false;
          break;
        case 'nth-of-type':
          if (!matchNth(ps.nth, typeIndex(el).index)) return false;
          break;
        case 'not': {
          const list = ps._list || (ps._list = parseList(ps.arg || ''));
          if (!list.length) return false;
          for (let k = 0; k < list.length; k++) {
            if (matches(el, list[k], state)) return false;
          }
          break;
        }
        case 'is':
        case 'where': {
          const list = ps._list || (ps._list = parseList(ps.arg || ''));
          if (!list.length) return false;
          let hit = false;
          for (let k = 0; k < list.length; k++) {
            if (matches(el, list[k], state)) { hit = true; break; }
          }
          if (!hit) return false;
          break;
        }
        case 'any-link':
          if (!((el.tagName === 'a' || el.tagName === 'area') && ('href' in el.attributes))) return false;
          break;
        case 'focus-visible':
          if (!state || state.focus !== el) return false;
          break;
        case 'focus-within': {
          let node = state && state.focus;
          while (node && node !== el) node = node.parent;
          if (!node) return false;
          break;
        }
        case 'empty': {
          for (let k = 0; k < el.children.length; k++) {
            const child = el.children[k];
            if (child.nodeType === 1) return false;
            if (child.nodeType === 3 && child.data.length > 0) return false;
          }
          break;
        }
        case 'checked': {
          if (!(el.tagName === 'input' || el.tagName === 'option')) return false;
          const isChecked = el._checked != null ? el._checked : ('checked' in el.attributes);
          if (!isChecked) return false;
          break;
        }
        case 'disabled':
          if (!('disabled' in el.attributes)) return false;
          break;
        case 'enabled':
          if (('disabled' in el.attributes) ||
              !['input', 'button', 'select', 'textarea', 'option', 'fieldset'].includes(el.tagName)) return false;
          break;
        case 'required':
          if (!('required' in el.attributes)) return false;
          break;
        case 'optional':
          if (('required' in el.attributes)) return false;
          break;
        default:
          return false;
      }
    }

    return true;
  }

  function matches(el, selector, state) {
    if (!el || el.nodeType !== 1) return false;
    const parts = selector.parts;
    function walk(node, idx) {
      if (!node || node.nodeType !== 1) return false;
      if (!matchCompound(node, parts[idx].compound, state)) return false;
      if (idx === 0) return true;
      const comb = parts[idx].combinator || ' ';
      if (comb === '>') return walk(node.parent, idx - 1);
      if (comb === '+') return walk(prevElement(node), idx - 1);
      if (comb === '~') {
        let prev = prevElement(node);
        while (prev) {
          if (walk(prev, idx - 1)) return true;
          prev = prevElement(prev);
        }
        return false;
      }
      // 后代组合器
      let parent = node.parent;
      while (parent && parent.nodeType === 1) {
        if (walk(parent, idx - 1)) return true;
        parent = parent.parent;
      }
      return false;
    }
    return walk(el, parts.length - 1);
  }

  global.Aurora.Selector = {
    parseSelector: parseSelector,
    parseList: parseList,
    matches: matches,
    matchCompound: matchCompound
  };
})(window);
