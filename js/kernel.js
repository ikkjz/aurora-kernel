/* Aurora 内核 · C++/WASM 桥：负责加载、ABI 握手与回退判定
 *
 * 约定：
 * - 加载失败、ABI 不匹配、导出缺失，一律视为不可用，调用方继续用纯 JS 实现；
 * - 本文件不改变任何渲染行为，仅提供能力查询与内存视图访问。
 */
(function (global) {
  'use strict';

  var WASM_URL = 'assets/kernel.wasm';
  var EXPECTED_NODE_SIZE = 28;
  var EXPECTED_BOX_SIZE = 40;
  var EXPECTED_OP_SIZE = 44;
  var EXPECTED_ABI = 1;

  var state = {
    status: 'idle',      // idle | loading | ready | js-fallback | unsupported
    version: 0,
    layoutReady: false,  // C++ 布局是否已实现（P0 为 false）
    cssReady: false,     // C++ CSS 解析是否可用（P1a）
    mediaReady: false,   // C++ 媒体查询求值是否可用（P1b）
    selectorReady: false, // C++ 选择器解析是否可用（P1c）
    matchReady: false,    // C++ 选择器匹配是否可用（P1c-2）
    styleReady: false,    // C++ 样式级联是否可用（P4-1，默认渲染仍走 JS）
    layoutTreeReady: false, // C++ 盒树 / 块级布局是否可用（P2a，仅用于对照）
    layoutInlineReady: false, // C++ 行内布局是否可用（P2b，仅用于对照）
    flexReady: false,     // C++ flex 布局是否可用（P2c-1，仅用于对照）
    fullReady: false,     // C++ 整树（含行内）布局是否可用（P2b 集成，仅用于对照）
    paintReady: false,    // C++ 绘制指令生成是否可用（P3，默认渲染仍走 JS）
    diag: '',             // 最近一次 layoutFull/recordDisplayList 失败原因（探针诊断用）
    error: '',
    instance: null,
    exports: null
  };

  // CSS 解析的输入 / 临时 / 输出区从 wasm 堆起点开始，避开静态数据与栈；
  // 老版本模块没有 aurora_mem_base 时退回到 4MB 处（远高于栈）。
  var cssBase = 0;

  function cssBasePtr() {
    if (cssBase) return cssBase;
    var ex = state.exports;
    var base = 0;
    if (ex && typeof ex.aurora_mem_base === 'function') base = ex.aurora_mem_base() >>> 0;
    // 栈固定在初始内存顶部向下增长，缓冲区放在初始内存之外才绝对安全
    var mem = ex && ex.memory;
    if (mem && mem.buffer.byteLength > base) base = mem.buffer.byteLength;
    if (!base) base = 4194304;
    cssBase = (base + 15) & ~15;
    return cssBase;
  }

  var decoder = (typeof TextDecoder === 'function') ? new TextDecoder('utf-8') : null;

  var loading = null;
  var listeners = [];

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](state); } catch (e) { /* ignore */ }
    }
  }

  // ABI 自检：编码为 node<<20 | box<<10 | op，与 C++ 侧一致
  function checkAbi(exports) {
    if (typeof exports.aurora_self_check !== 'function') return 'missing self_check';
    var packed = exports.aurora_self_check() >>> 0;
    var nodeSize = (packed >>> 20) & 0x3FF;
    var boxSize = (packed >>> 10) & 0x3FF;
    var opSize = packed & 0x3FF;
    if (nodeSize !== EXPECTED_NODE_SIZE) return 'node size ' + nodeSize;
    if (boxSize !== EXPECTED_BOX_SIZE) return 'box size ' + boxSize;
    if (opSize !== EXPECTED_OP_SIZE) return 'op size ' + opSize;
    return '';
  }

  /* ---------------- CSS 解析桥（P1a） ---------------- */

  function u32At(buf, p) {
    return (buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16) | (buf[p + 3] << 24)) >>> 0;
  }

  function utf8Encode(str) {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xD800 && c <= 0xDBFF) {
        var d = str.charCodeAt(++i) || 0;
        c = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00);
        out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63),
                 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      } else {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return new Uint8Array(out);
  }

  function utf8Decode(buf, start, len) {
    var slice = buf.subarray(start, start + len);
    if (decoder) return decoder.decode(slice);
    var s = '';
    for (var i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
    return s;
  }

  function decodeDecls(buf, pos) {
    var p = pos;
    var count = u32At(buf, p); p += 4;
    var decls = [];
    for (var i = 0; i < count; i++) {
      var pl = u32At(buf, p); p += 4;
      var prop = utf8Decode(buf, p, pl); p += pl;
      var vl = u32At(buf, p); p += 4;
      var val = utf8Decode(buf, p, vl); p += vl;
      var important = buf[p] !== 0; p += 1;
      decls.push({ property: prop, value: val, important: important });
    }
    return { decls: decls, next: p };
  }

  function decodeRule(buf, pos) {
    var p = pos;
    var type = buf[p]; p += 4;                 // u8 + flags + u16 保留位
    var order = u32At(buf, p); p += 4;
    var aLen = u32At(buf, p); p += 4;
    var a = utf8Decode(buf, p, aLen); p += aLen;
    var d = decodeDecls(buf, p); p = d.next;
    var childCount = u32At(buf, p); p += 4;

    var children = [];
    for (var i = 0; i < childCount; i++) {
      var c = decodeRule(buf, p);
      p = c.next;
      children.push(c.rule);
    }
    var rule;
    if (type === 0) {
      rule = { type: 'style', selectorText: a, selectors: null, declarations: d.decls, order: order };
    } else if (type === 1) {
      rule = { type: 'media', query: a, rules: children, order: order };
    } else if (type === 2) {
      rule = { type: 'font-face', declarations: d.decls, order: order };
    } else if (type === 3) {
      var offsets = global.Aurora && global.Aurora.CSS && global.Aurora.CSS.keyframeOffsets;
      if (!offsets) throw new Error('keyframe decoder unavailable');
      var frames = [];
      for (var k = 0; k < children.length; k++) {
        var frame = children[k];
        if (frame.type !== 'keyframe') throw new Error('invalid keyframe child');
        var positions = offsets(frame.offsetText);
        var decls = frame.declarations.filter(function (decl) { return !decl.important; });
        if (positions.length && decls.length) frames.push({ offsets: positions, declarations: decls });
      }
      rule = { type: 'keyframes', name: a, keyframes: frames, order: order };
    } else if (type === 4) {
      rule = { type: 'keyframe', offsetText: a, declarations: d.decls };
    } else throw new Error('unknown CSS rule type ' + type);
    return { rule: rule, next: p };
  }

  function cssCapabilities() {
    var ex = state.exports;
    var flags = ex && typeof ex.aurora_css_capabilities === 'function' ? ex.aurora_css_capabilities() >>> 0 : 0;
    return { flags: flags, keyframes: !!(flags & 1) };
  }

  function cssParse(text) {
    var ex = state.exports;
    // 直接使用桥的调用方也不能在老内核上悄悄丢掉 keyframes。
    if (/@(?:-webkit-)?keyframes\b/i.test(String(text)) && !cssCapabilities().keyframes) return null;
    if (!ex || typeof ex.aurora_css_parse !== 'function') return null;
    if (typeof ex.aurora_css_ready !== 'function' || ex.aurora_css_ready() !== 1) return null;
    var mem = ex.memory;
    if (!mem) return null;

    var bytes = utf8Encode(String(text == null ? '' : text));
    if (bytes.length === 0) return [];
    var inLen = bytes.length;
    // 布局：输入 cssLen + 去注释临时区 cssLen + 输出区
    var base = cssBasePtr();
    var outPtr = (base + inLen * 2 + 7) & ~7;
    var cap = inLen * 8 + 65536;

    for (var attempt = 0; attempt < 4; attempt++) {
      var need = outPtr + cap;
      if (mem.buffer.byteLength < need) {
        var pages = Math.ceil((need - mem.buffer.byteLength) / 65536);
        try { mem.grow(pages); } catch (e) { return null; }
      }
      var heap = new Uint8Array(mem.buffer);
      heap.set(bytes, base);
      var written = ex.aurora_css_parse(base, inLen, outPtr, cap);
      if (written > 0) {
        // 逐条解码，保持原有嵌套结构
        var p = outPtr;
        var count = u32At(heap, p); p += 4;
        var rules = [];
        for (var i = 0; i < count; i++) {
          var r = decodeRule(heap, p);
          p = r.next;
          rules.push(r.rule);
        }
        return rules;
      }
      cap *= 2;
    }
    return null;
  }

  function cssParseDeclarations(text) {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_css_parse_declarations !== 'function') return null;
    if (typeof ex.aurora_css_ready !== 'function' || ex.aurora_css_ready() !== 1) return null;
    var mem = ex.memory;
    if (!mem) return null;

    var bytes = utf8Encode(String(text == null ? '' : text));
    if (bytes.length === 0) return [];
    var inLen = bytes.length;
    var base = cssBasePtr();
    var outPtr = (base + inLen * 2 + 7) & ~7;
    var cap = inLen * 4 + 4096;

    for (var attempt = 0; attempt < 4; attempt++) {
      var need = outPtr + cap;
      if (mem.buffer.byteLength < need) {
        var pages = Math.ceil((need - mem.buffer.byteLength) / 65536);
        try { mem.grow(pages); } catch (e) { return null; }
      }
      var heap = new Uint8Array(mem.buffer);
      heap.set(bytes, base);
      var written = ex.aurora_css_parse_declarations(base, inLen, outPtr, cap);
      if (written > 0) return decodeDecls(heap, outPtr).decls;
      cap *= 2;
    }
    return null;
  }

  /* ---------------- 媒体查询求值桥（P1b） ---------------- */

  // 返回 true / false；null 表示 C++ 不可用（调用方回退 JS）
  function mediaMatches(query, vw, vh) {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_media_matches !== 'function') return null;
    if (typeof ex.aurora_media_ready === 'function' && ex.aurora_media_ready() !== 1) return null;
    var mem = ex.memory;
    if (!mem) return null;

    var text = String(query == null ? '' : query);
    if (!text) return true;
    var bytes = utf8Encode(text);
    var base = cssBasePtr();
    var need = base + bytes.length;

    for (var attempt = 0; attempt < 2; attempt++) {
      if (mem.buffer.byteLength < need) {
        var pages = Math.ceil((need - mem.buffer.byteLength) / 65536);
        try { mem.grow(pages); } catch (e) { return null; }
      }
      var heap = new Uint8Array(mem.buffer);
      heap.set(bytes, base);
      var r = ex.aurora_media_matches(base, bytes.length, Number(vw), Number(vh)) >>> 0;
      if (r === 0xFFFFFFFF) return null;
      return r === 1;
    }
    return null;
  }

  /* ---------------- 选择器解析桥（P1c-1） ---------------- */

  var PSEUDO_NAMES = [null,
    'hover', 'focus', 'active', 'link', 'visited', 'first-child', 'last-child', 'only-child',
    'first-of-type', 'last-of-type', 'nth-child', 'nth-of-type', 'not', 'is', 'where', 'has',
    'root', 'empty', 'checked', 'disabled', 'enabled', 'required', 'optional', 'any-link',
    'focus-visible', 'focus-within'];
  var ATTR_OPS = [null, '=', '~=', '|=', '^=', '$=', '*='];
  var COMBINATORS = [null, ' ', '>', '+', '~'];
  var PSEUDO_ELEMENT_NAMES = [null, 'before', 'after'];

  function s32At(buf, p) {
    return (buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16) | (buf[p + 3] << 24)) | 0;
  }

  function decodeSelector(buf, pos) {
    var p = pos;
    var textLen = u32At(buf, p); p += 4;
    var text = utf8Decode(buf, p, textLen); p += textLen;

    var partCount = u32At(buf, p); p += 4;
    var parts = [];
    for (var i = 0; i < partCount; i++) {
      var comb = buf[p]; p += 1;

      var tagLen = u32At(buf, p); p += 4;
      var tag = tagLen ? utf8Decode(buf, p, tagLen) : null; p += tagLen;

      var idLen = u32At(buf, p); p += 4;
      var id = idLen ? utf8Decode(buf, p, idLen) : null; p += idLen;

      var classCount = u32At(buf, p); p += 4;
      var classes = [];
      for (var c = 0; c < classCount; c++) {
        var cl = u32At(buf, p); p += 4;
        classes.push(utf8Decode(buf, p, cl)); p += cl;
      }

      var attrCount = u32At(buf, p); p += 4;
      var attrs = [];
      for (var a = 0; a < attrCount; a++) {
        var nl = u32At(buf, p); p += 4;
        var name = utf8Decode(buf, p, nl); p += nl;
        var op = ATTR_OPS[buf[p]] || null; p += 1;
        var ci = buf[p] !== 0; p += 1;
        var vl = u32At(buf, p); p += 4;
        var value = vl ? utf8Decode(buf, p, vl) : ''; p += vl;
        attrs.push({ name: name, op: op, value: value, caseInsensitive: ci });
      }

      var pseudoCount = u32At(buf, p); p += 4;
      var pseudos = [];
      for (var q = 0; q < pseudoCount; q++) {
        var code = buf[p]; p += 1;
        var hasNth = buf[p] !== 0; p += 1;
        var na = s32At(buf, p); p += 4;
        var nb = s32At(buf, p); p += 4;
        var hasArg = buf[p] !== 0; p += 1;
        var al = u32At(buf, p); p += 4;
        var arg = hasArg ? utf8Decode(buf, p, al) : null; p += al;
        var ps = { name: PSEUDO_NAMES[code] };
        if (hasNth) ps.nth = { a: na, b: nb };
        else ps.arg = arg;
        pseudos.push(ps);
      }

      var pe = PSEUDO_ELEMENT_NAMES[buf[p]] || null; p += 1;

      parts.push({
        combinator: COMBINATORS[comb] || null,
        compound: {
          tag: tag, id: id, classes: classes, attrs: attrs,
          pseudos: pseudos, pseudoElement: pe
        }
      });
    }

    var selPE = PSEUDO_ELEMENT_NAMES[buf[p]] || null; p += 1;
    var specA = u32At(buf, p); p += 4;
    var specB = u32At(buf, p); p += 4;
    var specC = u32At(buf, p); p += 4;

    return {
      sel: { text: text, parts: parts, pseudoElement: selPE, specificity: [specA, specB, specC] },
      next: p
    };
  }

  // 返回选择器数组；null 表示 C++ 不可用（调用方回退 JS）
  function selectorParse(text) {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_selector_parse !== 'function') return null;
    if (typeof ex.aurora_selector_ready === 'function' && ex.aurora_selector_ready() !== 1) return null;
    var mem = ex.memory;
    if (!mem) return null;

    var bytes = utf8Encode(String(text == null ? '' : text));
    var base = cssBasePtr();
    var outPtr = (base + bytes.length + 7) & ~7;
    var cap = bytes.length * 8 + 65536;

    for (var attempt = 0; attempt < 4; attempt++) {
      var need = outPtr + cap;
      if (mem.buffer.byteLength < need) {
        var pages = Math.ceil((need - mem.buffer.byteLength) / 65536);
        try { mem.grow(pages); } catch (e) { return null; }
      }
      var heap = new Uint8Array(mem.buffer);
      if (bytes.length) heap.set(bytes, base);
      var written = ex.aurora_selector_parse(base, bytes.length, outPtr, cap);
      if (written > 0) {
        var p = outPtr;
        var count = u32At(heap, p); p += 4;
        var list = [];
        for (var i = 0; i < count; i++) {
          var r = decodeSelector(heap, p);
          p = r.next;
          list.push(r.sel);
        }
        return list;
      }
      cap *= 2;
    }
    return null;
  }

  /* ---------------- 选择器匹配桥（P1c-2） ---------------- */

  // 快照 / 选择器记录的持久区：与 CSS 临时区错开 4MB，避免互相覆盖
  var arenaStart = 0;
  var arenaPos = 0;

  function arenaBaseAddr() {
    if (!arenaStart) arenaStart = (cssBasePtr() + 4194304 + 15) & ~15;
    return arenaStart;
  }

  function arenaAlloc(size) {
    var ex = state.exports;
    var mem = ex && ex.memory;
    if (!mem) return 0;
    var addr = arenaBaseAddr() + arenaPos;
    var need = addr + size;
    if (mem.buffer.byteLength < need) {
      var pages = Math.ceil((need - mem.buffer.byteLength) / 65536);
      try { mem.grow(pages); } catch (e) { return 0; }
    }
    arenaPos += (size + 7) & ~7;
    return addr;
  }

  function arenaReset() { arenaPos = 0; }

  var NONE_ID = 0xFFFFFFFF;

  // 把 DOM 快照成扁平节点表；返回 { addr, count, ids: Map<element, id> }
  function domBuild(doc, engineState) {
    var ex = state.exports;
    var mem = ex && ex.memory;
    if (!mem || !doc) return null;
    var rootEl = doc.documentElement || (doc.children && doc.children[0]);
    if (!rootEl) return null;

    arenaReset();

    // 1) 广度优先收集节点，父节点先于子节点编号
    var nodes = [];
    var ids = new Map();
    nodes.push({ el: doc, parent: -1, kids: [] });
    ids.set(doc, 0);
    var queue = [{ el: rootEl, parent: 0 }];
    var qi = 0;
    while (qi < queue.length) {
      var item = queue[qi++];
      var id = nodes.length;
      nodes.push({ el: item.el, parent: item.parent, kids: [] });
      ids.set(item.el, id);
      nodes[item.parent].kids.push(id);
      var kids = item.el.children || [];
      for (var k = 0; k < kids.length; k++) queue.push({ el: kids[k], parent: id });
    }

    var count = nodes.length;
    var attrTotal = 0;
    var strChunks = [];
    var strTotal = 0;

    function addStr(s) {
      var b = utf8Encode(String(s == null ? '' : s));
      var off = strTotal;
      if (b.length) { strChunks.push(b); strTotal += b.length; }
      return { off: off, len: b.length };
    }

    // 2) 预计算每个节点所需的字符串 / 属性
    var meta = new Array(count);
    for (var i = 0; i < count; i++) {
      var node = nodes[i];
      var el = node.el;
      var type = el.nodeType || 0;
      var m = { type: type, attrs: [], tag: null, cls: null, empty: 0, checked: 2 };
      if (type === 1) {
        m.tag = addStr(el.tagName || '');
        var classes = el.classes || [];
        m.cls = addStr(classes.length ? ' ' + classes.join(' ') + ' ' : '');
        var attrs = el.attributes || {};
        for (var name in attrs) {
          if (!Object.prototype.hasOwnProperty.call(attrs, name)) continue;
          m.attrs.push({ name: addStr(name), value: addStr(attrs[name]) });
        }
        attrTotal += m.attrs.length;
        var empty = 1;
        var kids2 = el.children || [];
        for (var c = 0; c < kids2.length; c++) {
          var child = kids2[c];
          if (child.nodeType === 1) { empty = 0; break; }
          if (child.nodeType === 3 && child.data && child.data.length) { empty = 0; break; }
        }
        m.empty = empty;
        m.checked = el._checked != null ? (el._checked ? 1 : 0) : 2;
      }
      meta[i] = m;
    }

    // 3) 兄弟序号 / 同标签序号
    var sibIndex = new Uint32Array(count);
    var sibCount = new Uint32Array(count);
    var typeIndex = new Uint32Array(count);
    var typeCount = new Uint32Array(count);
    for (var p = 0; p < count; p++) {
      var kids3 = nodes[p].kids;
      var elementTotal = 0;
      var typeMap = Object.create(null);
      for (var q = 0; q < kids3.length; q++) {
        var kn = nodes[kids3[q]].el;
        if (kn.nodeType !== 1) continue;
        elementTotal++;
        var tag = kn.tagName || '';
        typeMap[tag] = (typeMap[tag] || 0) + 1;
      }
      var ei = 0;
      var tSeen = Object.create(null);
      for (var r = 0; r < kids3.length; r++) {
        var kidId = kids3[r];
        var kel = nodes[kidId].el;
        if (kel.nodeType !== 1) continue;
        ei++;
        sibIndex[kidId] = ei;
        sibCount[kidId] = elementTotal;
        var ktag = kel.tagName || '';
        tSeen[ktag] = (tSeen[ktag] || 0) + 1;
        typeIndex[kidId] = tSeen[ktag];
        typeCount[kidId] = typeMap[ktag];
      }
    }

    // 4) 写入内存
    var HEADER = 32;
    var NODE = 64;
    var ATTR = 16;
    var nodeOff = HEADER;
    var attrOff = nodeOff + count * NODE;
    var strOff = attrOff + attrTotal * ATTR;
    var hoverOff = (strOff + strTotal + 7) & ~7;

    var hoverList = [];
    if (engineState && engineState.hover && engineState.hover.forEach) {
      engineState.hover.forEach(function (el) {
        var id = ids.get(el);
        if (id !== undefined) hoverList.push(id);
      });
    }

    var total = hoverOff + hoverList.length * 4;
    var addr = arenaAlloc(total);
    if (!addr) return null;

    var heap = new Uint8Array(mem.buffer);
    var view = new DataView(mem.buffer);

    var strBase = strOff;
    // 写入字符串区
    var so = 0;
    for (var s = 0; s < strChunks.length; s++) {
      heap.set(strChunks[s], addr + strBase + so);
      so += strChunks[s].length;
    }

    // 字符串偏移都是「相对 domPtr」
    for (var t = 0; t < count; t++) {
      meta[t].tagOff = strBase + (meta[t].tag ? meta[t].tag.off : 0);
      meta[t].tagLen = meta[t].tag ? meta[t].tag.len : 0;
      meta[t].clsOff = strBase + (meta[t].cls ? meta[t].cls.off : 0);
      meta[t].clsLen = meta[t].cls ? meta[t].cls.len : 0;
      var alist = meta[t].attrs;
      // 属性表每项 16 字节：前缀累计是条数，必须乘以 ATTR 才是字节偏移
      meta[t].attrStart = attrOff + (t === 0 ? 0 : meta[t - 1].attrNext) * ATTR;
      meta[t].attrNext = (t === 0 ? 0 : meta[t - 1].attrNext) + alist.length;
    }

    // 属性表
    var ai = 0;
    for (var u = 0; u < count; u++) {
      var lst = meta[u].attrs;
      for (var v = 0; v < lst.length; v++) {
        var at = attrOff + ai * ATTR;
        view.setUint32(addr + at, strBase + lst[v].name.off, true);
        view.setUint32(addr + at + 4, lst[v].name.len, true);
        view.setUint32(addr + at + 8, strBase + lst[v].value.off, true);
        view.setUint32(addr + at + 12, lst[v].value.len, true);
        ai++;
      }
    }

    // 节点表
    var focusId = engineState && engineState.focus ? ids.get(engineState.focus) : undefined;
    var activeId = engineState && engineState.active ? ids.get(engineState.active) : undefined;

    view.setUint32(addr + 0, count, true);
    view.setUint32(addr + 4, nodeOff, true);
    view.setUint32(addr + 8, focusId === undefined ? NONE_ID : focusId, true);
    view.setUint32(addr + 12, activeId === undefined ? NONE_ID : activeId, true);
    view.setUint32(addr + 16, hoverList.length, true);
    view.setUint32(addr + 20, hoverList.length ? hoverOff : 0, true);
    view.setUint32(addr + 24, ids.get(rootEl) || 0, true);
    view.setUint32(addr + 28, 0, true);

    // 节点表：先独立计算 first / next / prev，避免互相覆盖
    var firstArr = new Uint32Array(count);
    var nextArr = new Uint32Array(count);
    var prevArr = new Uint32Array(count);
    for (var f = 0; f < count; f++) { firstArr[f] = NONE_ID; nextArr[f] = NONE_ID; prevArr[f] = NONE_ID; }
    for (var p2 = 0; p2 < count; p2++) {
      var kk = nodes[p2].kids;
      if (kk.length) firstArr[p2] = kk[0];
      for (var x = 0; x < kk.length; x++) {
        nextArr[kk[x]] = x + 1 < kk.length ? kk[x + 1] : NONE_ID;
        prevArr[kk[x]] = x === 0 ? NONE_ID : kk[x - 1];
      }
    }

    for (var w = 0; w < count; w++) {
      var nd = nodes[w];
      var md = meta[w];
      var base = addr + nodeOff + w * NODE;
      view.setUint32(base + 0, nd.parent === -1 ? NONE_ID : nd.parent, true);
      view.setUint32(base + 4, firstArr[w], true);
      view.setUint32(base + 8, nextArr[w], true);
      view.setUint32(base + 12, prevArr[w], true);
      view.setUint32(base + 16, md.tagOff, true);
      view.setUint32(base + 20, md.tagLen, true);
      view.setUint32(base + 24, md.clsOff, true);
      view.setUint32(base + 28, md.clsLen, true);
      view.setUint32(base + 32, md.attrs.length ? md.attrStart : 0, true);
      view.setUint32(base + 36, md.attrs.length, true);
      view.setUint32(base + 40, sibIndex[w], true);
      view.setUint32(base + 44, sibCount[w], true);
      view.setUint32(base + 48, typeIndex[w], true);
      view.setUint32(base + 52, typeCount[w], true);
      view.setUint32(base + 56, 0, true);
      heap[base + 60] = md.type;     // nodeType
      heap[base + 61] = md.empty;    // empty
      heap[base + 62] = md.checked;  // checked
      heap[base + 63] = 0;
    }

    for (var h = 0; h < hoverList.length; h++) {
      view.setUint32(addr + hoverOff + h * 4, hoverList[h], true);
    }

    return { addr: addr, count: count, ids: ids };
  }

  // 把一条选择器序列化进持久区，返回记录地址（失败返回 null）
  function selectorSerialize(text) {
    var ex = state.exports;
    var mem = ex && ex.memory;
    if (!mem) return null;
    if (typeof ex.aurora_selector_parse !== 'function') return null;

    var bytes = utf8Encode(String(text == null ? '' : text));
    if (!bytes.length) return null;

    var inAddr = arenaAlloc(bytes.length);
    if (!inAddr) return null;
    var cap = bytes.length * 8 + 4096;
    var outAddr = arenaAlloc(cap);
    if (!outAddr) return null;

    var heap = new Uint8Array(mem.buffer);
    heap.set(bytes, inAddr);
    var written = ex.aurora_selector_parse(inAddr, bytes.length, outAddr, cap);
    if (!written) return null;

    var p = outAddr;
    var count = u32At(heap, p); p += 4;
    var addrs = [];
    for (var i = 0; i < count; i++) {
      var start = p;
      var r = decodeSelector(heap, p);
      p = r.next;
      addrs.push(start);
    }
    return addrs;
  }

  /* ---------------- 样式级联桥（P4-1） ---------------- */

  function styleReady() {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_style_ready !== 'function') return false;
    return ex.aurora_style_ready() === 1;
  }

  /**
   * 把规则表写入 wasm，调用 C++ 级联，返回按 nodeId 索引的声明数组。
   * matchCtx 来自 Aurora.Selector.getMatchContext()（含 selector→记录地址映射）。
   * 返回 { byNode, count } 或 null（调用方回退 JS）。
   */
  function styleCascade(matchCtx, rules) {
    var ex = state.exports;
    var mem = ex && ex.memory;
    if (!mem || !matchCtx || !rules) return null;
    if (typeof ex.aurora_style_cascade !== 'function') return null;
    if (typeof ex.aurora_style_ready === 'function' && ex.aurora_style_ready() !== 1) return null;

    // 1) 收集规则（只保留非伪元素选择器）并计算规则表字节数
    function keyOfSel(sel) {
      var parts = sel.parts;
      if (!parts || !parts.length) return { t: 0, s: '' };
      var c = parts[parts.length - 1].compound || {};
      if (c.id) return { t: 1, s: c.id };
      if (c.classes && c.classes.length) return { t: 2, s: c.classes[0] };
      if (c.tag) return { t: 3, s: c.tag };
      return { t: 0, s: '' };
    }

    var plan = [];
    var total = 4;
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      var sels = rule.selectors;
      if (!sels || !sels.length) continue;
      var list = [];
      var selBytes = 0;
      for (var k = 0; k < sels.length; k++) {
        var sel = sels[k];
        if (!sel || sel.pseudoElement) continue;
        var addr = matchCtx.map.get(sel);
        if (addr === undefined) return null;
        var spec = sel.specificity || [0, 0, 0];
        var key = keyOfSel(sel);
        var kb = key.s ? utf8Encode(key.s) : new Uint8Array(0);
        list.push({ addr: addr, a: spec[0] | 0, b: spec[1] | 0, c: spec[2] | 0, kt: key.t, kb: kb });
        selBytes += 16 + ((kb.length + 3) & ~3);
      }
      if (!list.length) continue;
      var decls = rule.declarations || [];
      var pbytes = [];
      var vbytes = [];
      var declBytes = 0;
      for (var d = 0; d < decls.length; d++) {
        var pb = utf8Encode(String(decls[d].property == null ? '' : decls[d].property));
        var vb = utf8Encode(String(decls[d].value == null ? '' : decls[d].value));
        pbytes.push(pb);
        vbytes.push(vb);
        declBytes += 4 + ((pb.length + 3) & ~3) + 4 + ((vb.length + 3) & ~3) + 4;
      }
      total += 4 + 4 + selBytes + 4 + declBytes;
      plan.push({ order: rule._order | 0, sels: list, decls: decls, pbytes: pbytes, vbytes: vbytes });
    }

    var tableAddr = arenaAlloc(total);
    if (!tableAddr) return null;

    var heap = new Uint8Array(mem.buffer);
    var view = new DataView(mem.buffer);
    var p = tableAddr;
    function w32(v) { view.setUint32(p, v >>> 0, true); p += 4; }
    function w16(v) { view.setUint16(p, v & 0xFFFF, true); p += 2; }
    function wb(b) { heap.set(b, p); p += b.length; }
    function wp(n) { p += n; }

    w32(plan.length);
    for (var r = 0; r < plan.length; r++) {
      var pr = plan[r];
      w32(pr.order);
      w32(pr.sels.length);
      for (var s = 0; s < pr.sels.length; s++) {
        var se = pr.sels[s];
        w32(se.addr);
        w16(se.a); w16(se.b); w16(se.c); w16(se.kt);
        w32(se.kb.length); wb(se.kb); wp(((se.kb.length + 3) & ~3) - se.kb.length);
      }
      w32(pr.decls.length);
      for (var q = 0; q < pr.decls.length; q++) {
        var pb2 = pr.pbytes[q];
        var vb2 = pr.vbytes[q];
        w32(pb2.length); wb(pb2); wp(((pb2.length + 3) & ~3) - pb2.length);
        w32(vb2.length); wb(vb2); wp(((vb2.length + 3) & ~3) - vb2.length);
        heap[p] = pr.decls[q].important ? 1 : 0; p += 4;
      }
    }

    // 2) 先探测所需输出字节数，再精确分配
    var need = ex.aurora_style_cascade(matchCtx.addr, tableAddr, 0, 0) >>> 0;
    if (!need) return null;
    var outAddr = arenaAlloc(need);
    if (!outAddr) return null;
    var got = ex.aurora_style_cascade(matchCtx.addr, tableAddr, outAddr, need) >>> 0;
    if (got !== need) return null;

    // 3) 解码为按 nodeId 索引的声明数组；null 表示该节点需回退 JS
    heap = new Uint8Array(mem.buffer);
    var rp = outAddr;
    var count = u32At(heap, rp); rp += 4;
    var byNode = new Array(count);
    for (var n = 0; n < count; n++) {
      var dc = u32At(heap, rp); rp += 4;
      if (dc === 0xFFFFFFFF) { byNode[n] = null; continue; }
      var arr = new Array(dc);
      for (var j = 0; j < dc; j++) {
        var pl = u32At(heap, rp); rp += 4;
        var prop = utf8Decode(heap, rp, pl); rp += (pl + 3) & ~3;
        var vl = u32At(heap, rp); rp += 4;
        var value = utf8Decode(heap, rp, vl); rp += (vl + 3) & ~3;
        var imp = heap[rp] !== 0;
        var inlineFlag = heap[rp + 1] !== 0;
        var sa = heap[rp + 2] | (heap[rp + 3] << 8);
        var sb = heap[rp + 4] | (heap[rp + 5] << 8);
        var sc = heap[rp + 6] | (heap[rp + 7] << 8);
        var ord = u32At(heap, rp + 8);
        rp += 12;
        arr[j] = { prop: prop, value: value, important: imp, spec: [sa, sb, sc], order: ord, inline: inlineFlag };
      }
      byNode[n] = arr;
    }
    return { byNode: byNode, count: count };
  }

  // 返回 true / false；null 表示无法判定（调用方回退 JS）
  function selectorMatches(domAddr, nodeId, selAddr) {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_selector_matches !== 'function') return null;
    if (typeof ex.aurora_match_ready === 'function' && ex.aurora_match_ready() !== 1) return null;
    var r = ex.aurora_selector_matches(domAddr, nodeId, selAddr) >>> 0;
    if (r === 0xFFFFFFFF) return null;
    return r === 1;
  }

  // 读取包内 wasm：自定义协议下 XHR 的 status 恒为 0，因此只校验数据本身
  function readWasm(url) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.onload = function () {
        var buf = xhr.response;
        if (!buf || buf.byteLength < 8) { reject(new Error('wasm 为空')); return; }
        var head = new Uint8Array(buf, 0, 4);
        if (head[0] !== 0x00 || head[1] !== 0x61 || head[2] !== 0x73 || head[3] !== 0x6d) {
          reject(new Error('wasm 魔数不符'));
          return;
        }
        resolve(buf);
      };
      xhr.onerror = function () { reject(new Error('wasm 请求失败')); };
      xhr.send();
    });
  }

  function load() {
    if (loading) return loading;
    loading = new Promise(function (resolve) {
      // 自检可显式关闭 WASM，确保性能报告测到完整 JS 回退，而不是仅布局后端的局部回退。
      if (global.__AURORA_DISABLE_WASM__ === true) {
        state.status = 'js-fallback';
        state.error = 'disabled by host self-test';
        notify();
        resolve(state);
        return;
      }
      if (typeof WebAssembly !== 'object' || typeof XMLHttpRequest !== 'function') {
        state.status = 'unsupported';
        notify();
        resolve(state);
        return;
      }
      state.status = 'loading';
      notify();
      readWasm(WASM_URL)
        .then(function (buffer) {
          return WebAssembly.instantiate(buffer, {});
        })
        .then(function (result) {
          var exports = result.instance.exports || {};
          if (typeof exports.aurora_kernel_version !== 'function') {
            throw new Error('missing aurora_kernel_version');
          }
          var version = exports.aurora_kernel_version() >>> 0;
          if (version !== EXPECTED_ABI) throw new Error('abi ' + version);
          var abiError = checkAbi(exports);
          if (abiError) throw new Error(abiError);

          state.instance = result.instance;
          state.exports = exports;
          state.version = version;
          // 仅当 C++ 侧显式报告布局就绪（P0 返回 0）才切换后端
          state.layoutReady = typeof exports.aurora_layout_ready === 'function' &&
            exports.aurora_layout_ready() === 1;
          state.cssReady = typeof exports.aurora_css_ready === 'function' &&
            exports.aurora_css_ready() === 1;
          state.mediaReady = typeof exports.aurora_media_ready === 'function' &&
            exports.aurora_media_ready() === 1;
          state.selectorReady = typeof exports.aurora_selector_ready === 'function' &&
            exports.aurora_selector_ready() === 1;
          state.matchReady = typeof exports.aurora_match_ready === 'function' &&
            exports.aurora_match_ready() === 1;
          state.styleReady = typeof exports.aurora_style_ready === 'function' &&
            exports.aurora_style_ready() === 1;
          state.layoutTreeReady = typeof exports.aurora_layout_tree_ready === 'function' &&
            exports.aurora_layout_tree_ready() === 1;
          state.layoutInlineReady = typeof exports.aurora_layout_inline_ready === 'function' &&
            exports.aurora_layout_inline_ready() === 1;
          state.flexReady = typeof exports.aurora_layout_flex_ready === 'function' &&
            exports.aurora_layout_flex_ready() === 1;
          state.fullReady = typeof exports.aurora_layout_full_ready === 'function' &&
            exports.aurora_layout_full_ready() === 1;
          state.paintReady = typeof exports.aurora_paint_ready === 'function' &&
            exports.aurora_paint_ready() === 1;
          state.status = state.layoutReady ? 'ready' : 'js-fallback';
          notify();
          resolve(state);
        })
        .catch(function (err) {
          state.status = 'js-fallback';
          state.error = String(err && err.message ? err.message : err);
          notify();
          resolve(state);
        });
    });
    return loading;
  }

  /* ---------------- 布局盒树桥（P2a） ---------------- */

  var LT_HEADER_SIZE = 32;
  var LT_FULL_HEADER_SIZE = 64;   // P3：末尾追加 paintMetaOff/Count（原 56）
  var LT_INLINE_ENTRY_SIZE = 16;
  var LT_NODE_SIZE = 148;
  var TABLE_META_SIZE = 16;
  var PAINT_META_SIZE = 56;       // AuroraPaintStyle，与 aurora_paint.h 一致
  var OP_SIZE = 44;               // AuroraDisplayOp
  // op kind（与 aurora_kernel.h AuroraOpKind 一致）
  var OP_FILL_RECT = 1, OP_FILL_TEXT = 2, OP_PUSH_CLIP = 4, OP_POP = 6, OP_CALLBACK = 7;
  // AuroraPaintStyle.flags 位（与 aurora_paint.h 一致）
  var PAINT_COMPLEX = 0x0001, PAINT_HAS_BG = 0x0002, PAINT_HAS_BORDER = 0x0004,
      PAINT_HAS_TEXT = 0x0008, PAINT_VIS_HIDDEN = 0x0010, PAINT_IS_TEXT = 0x0020,
      PAINT_IS_ANON = 0x0040, PAINT_IS_INLINE = 0x0080, PAINT_OVERFLOW = 0x0100,
      PAINT_OPACITY = 0x0200, PAINT_POSITIONED = 0x0400, PAINT_IS_CONTROL = 0x0800,
      PAINT_IS_IMAGE = 0x1000, PAINT_HAS_RADII = 0x2000, PAINT_HAS_BG_IMAGE = 0x4000,
      PAINT_HAS_SHADOW = 0x8000;
  var LEN_AUTO = 0;
  var LEN_PX = 1;
  var LEN_PERCENT = 2;
  var LEN_UNSUPPORTED = 3;
  var LEN_ZERO = 4;

  function ltDisplayCode(d) {
    switch (d) {
      case 'block': return 0;
      case 'inline': return 1;
      case 'inline-block': return 2;
      case 'flex': return 3;
      case 'inline-flex': return 4;
      case 'grid': return 5;
      case 'inline-grid': return 6;
      case 'inline-table': return 7;
      case 'table': return 8;
      case 'table-row': return 9;
      case 'table-cell': return 10;
      case 'table-row-group': return 11;
      case 'list-item': return 12;
      case 'contents': return 13;
      case 'none': return 14;
      default: return 15;
    }
  }

  function ltTagCode(tag) {
    switch (tag) {
      case 'img': return 1;
      case 'svg': return 2;
      case 'br': return 3;
      case 'input': return 4;
      case 'textarea': return 5;
      case 'select': return 6;
      case 'button': return 7;
      default: return 0;
    }
  }

  function ltZeroLen(kind) {
    return { kind: kind, value: 0 };
  }

  // 把计算后的 CSS 长度归一化：px / 百分比 / auto / 不支持
  // mode: width | height | min | max | margin | pad
  function ltLength(raw, mode, style, ctx) {
    var s = raw == null ? '' : String(raw).trim();
    if (typeof raw === 'number') {
      if (raw === 0) return ltZeroLen(LEN_AUTO);
      return { kind: LEN_PX, value: raw };
    }
    if (mode === 'margin') {
      if (s === 'auto') return ltZeroLen(LEN_AUTO);
      if (!s) return ltZeroLen(LEN_ZERO);
    } else if (mode === 'width' || mode === 'height') {
      if (!s || s === 'auto') return ltZeroLen(LEN_AUTO);
    } else {
      if (!s || s === 'auto' || s === 'none' || s === 'normal') return ltZeroLen(LEN_AUTO);
    }
    var m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+))([a-zA-Z%]*)$/);
    if (!m) return ltZeroLen(LEN_UNSUPPORTED);
    var n = parseFloat(m[1]);
    if (!isFinite(n)) return ltZeroLen(LEN_UNSUPPORTED);
    var unit = (m[2] || '').toLowerCase();
    if (unit === '' || unit === 'px') return { kind: LEN_PX, value: n };
    if (unit === '%') return { kind: LEN_PERCENT, value: n };
    // em/rem/vw/vh 等与包含块无关的单位在 JS 侧就地解析，保持两端一致
    var Style = global.Aurora.Style;
    var px = Style && Style.resolveLength ? Style.resolveLength(s, {
      base: null,
      fontSize: style.fontSize || 16,
      rootFontSize: ctx.rootFontSize,
      viewport: ctx.viewport
    }) : null;
    if (px == null || !isFinite(px)) return ltZeroLen(LEN_UNSUPPORTED);
    return { kind: LEN_PX, value: px };
  }

  function ltBorderWidth(b) {
    if (!b) return 0;
    var v = b.width;
    if (typeof v === 'number') return v;
    var n = parseFloat(v);
    return isFinite(n) ? n : 0;
  }

  // flex 归一化编码（与 aurora_layout_flex.h 的枚举一一对应）
  var FLEX_META_SIZE = 40;
  function ltFlexDirCode(d) {
    switch (d) {
      case 'row-reverse': return 1;
      case 'column': return 2;
      case 'column-reverse': return 3;
      default: return 0;
    }
  }
  function ltFlexWrapCode(w) {
    if (w === 'wrap') return 1;
    if (w === 'wrap-reverse') return 2;
    return 0;
  }
  function ltFlexJustifyCode(j) {
    switch (j) {
      case 'center': return 1;
      case 'flex-end': case 'end': return 2;
      case 'space-between': return 3;
      case 'space-around': return 4;
      case 'space-evenly': return 5;
      default: return 0;   // flex-start / start / 其它
    }
  }
  function ltFlexAlignCode(a) {
    switch (a) {
      case 'center': return 2;
      case 'flex-end': case 'end': return 3;
      case 'stretch': case 'normal': return 0;
      default: return 1;   // flex-start / baseline / start / 其它
    }
  }
  function ltFlexAlignSelfCode(a) {
    if (!a || a === 'auto') return 4;
    return ltFlexAlignCode(a);
  }

  // P3：判定一个已布局富盒能否走原生绘制（simple），返回 AuroraPaintStyle.flags。
  // complex 盒由 C++ 写 CALLBACK，交 JS paintBox 绘制整子树，保证像素零差异。
  // 判定保守：paintBox 中有特殊处理的特性一律归 complex；原生路径覆盖
  // 「纯色背景 + 纯色边框 + plain 行内文字」的块级盒；行内装饰与其它复杂特性仍走回调。
  function pxValue(v) {
    if (v == null) return 0;
    if (typeof v === 'number') return v;
    var n = parseFloat(String(v));
    return isNaN(n) ? 0 : n;
  }
  // 行内容器是否含「行内装饰」：inline 子盒带背景或边框（由 paintInlineDecorations 绘制）。
  // 含装饰的容器必须归 complex，交由 paintBox 正确绘制；plain 容器可走原生文字。
  function hasDecoratedInline(box) {
    if (!box.lines) return false;
    for (var li = 0; li < box.lines.length; li++) {
      var ln = box.lines[li];
      if (!ln.ranges) continue;
      for (var ri = 0; ri < ln.ranges.length; ri++) {
        var rb = ln.ranges[ri] && ln.ranges[ri].box;
        if (!rb || !rb.style) continue;
        var sd = rb.style;
        if (sd.backgroundColor && sd.backgroundColor !== 'transparent') return true;
        if (sd.border) {
          var ss = ['top', 'right', 'bottom', 'left'];
          for (var s = 0; s < 4; s++) {
            if (sd.border[ss[s]] && sd.border[ss[s]].width > 0) return true;
          }
        }
      }
    }
    return false;
  }
  function paintFlagsForBox(box, st) {
    var f = 0;
    var s = st || (box && box.style);
    if (!box || !s) return PAINT_COMPLEX;
    var complex = false;
    if (box.anonymous) f |= PAINT_IS_ANON;
    if (box.type === 'inline') f |= PAINT_IS_INLINE;
    if (box.type === 'control') f |= PAINT_IS_CONTROL;
    if (box.type === 'image') f |= PAINT_IS_IMAGE;

    if (s.visibility === 'hidden') { f |= PAINT_VIS_HIDDEN; complex = true; }
    if (s.opacity != null && Math.abs(Number(s.opacity) - 1) > 1e-9) { f |= PAINT_OPACITY; complex = true; }
    var pos = s.position;
    if (pos && pos !== 'static') { f |= PAINT_POSITIONED; complex = true; }
    if (s.translate) complex = true;
    if (s.float && s.float !== 'none') complex = true;
    if (s.clip || s.clipPath) complex = true;
    if ((s.overflowX && s.overflowX !== 'visible') ||
        (s.overflowY && s.overflowY !== 'visible')) { f |= PAINT_OVERFLOW; complex = true; }

    var br = s.borderRadius || {};
    if (pxValue(br.tl) || pxValue(br.tr) || pxValue(br.br) || pxValue(br.bl)) { f |= PAINT_HAS_RADII; complex = true; }
    if (s.boxShadow && s.boxShadow.length) { f |= PAINT_HAS_SHADOW; complex = true; }
    var bgi = s.backgroundImage;
    if (bgi && bgi !== 'none' && bgi !== 'transparent') { f |= PAINT_HAS_BG_IMAGE; complex = true; }
    if (s.backgroundClip && s.backgroundClip !== 'border-box') complex = true;

    if (s.display === 'list-item') complex = true;
    var bt = box.type;
    if (bt !== 'block' && bt !== 'flex' && bt !== 'cell') complex = true;

    var hasBorder = false;
    var bd = s.border || {};
    var sides = ['top', 'right', 'bottom', 'left'];
    for (var si = 0; si < 4; si++) {
      var e = bd[sides[si]] || {};
      if (e.width > 0) {
        if (e.style !== 'solid' || !e.color || e.color === 'transparent') complex = true;
        else hasBorder = true;
      }
    }

    // 行内容器：仅当无行内装饰（inline 子盒背景/边框）时可走原生文字；
    // 否则归 complex，由 paintBox 的 paintInlineDecorations 正确绘制。
    if (box.lines && box.lines.length) {
      if (hasDecoratedInline(box)) complex = true;
      else f |= PAINT_HAS_TEXT;
    } else {
      var ch = box.children || [];
      for (var ci = 0; ci < ch.length; ci++) {
        var ct = ch[ci].type;
        if (ct === 'inline-block' || ct === 'br') { complex = true; break; }
      }
    }

    if (s.letterSpacing) complex = true;
    if (s.textDecorationLine && s.textDecorationLine !== 'none') complex = true;

    if (complex) f |= PAINT_COMPLEX;
    if (s.backgroundColor && s.backgroundColor !== 'transparent') f |= PAINT_HAS_BG;
    if (hasBorder) f |= PAINT_HAS_BORDER;
    return f;
  }

  // 把当前 DOM + 计算样式序列化为 ABI 输入；返回 null 表示无法序列化。
  // withFlex 为 true 时追加 AuroraFlexStyle 表（header.reserved2/3 挂接）。
  // withFull 为 true 时使用 AuroraLtFullHeader（64 字节头，含 table / paint 表偏移）。
  // withPaint 为 true 时追加 AuroraPaintStyle 表（P3，按节点 id 索引）。
  function ltSerialize(doc, engine, withFlex, withFull, withPaint) {
    if (!doc || !engine || !engine.viewport) return null;
    var rootEl = doc.documentElement || (doc.children && doc.children[0]);
    if (!rootEl) return null;
    var headerSize = withFull ? LT_FULL_HEADER_SIZE : LT_HEADER_SIZE;
    var viewport = { width: engine.viewport.width, height: engine.viewport.height };
    var ctx = {
      viewport: viewport,
      rootFontSize: (rootEl._style && rootEl._style.fontSize) || 16
    };

    // 广度优先收集元素 / 文本节点，父节点先于子节点编号
    var list = [];
    var queue = [{ el: rootEl, parent: -1 }];
    var qi = 0;
    while (qi < queue.length) {
      var item = queue[qi++];
      var id = list.length;
      list.push({ el: item.el, parent: item.parent, kids: [] });
      if (item.parent >= 0) list[item.parent].kids.push(id);
      var kids = item.el.children || [];
      for (var k = 0; k < kids.length; k++) {
        var kk = kids[k];
        if (kk.nodeType === 1 || kk.nodeType === 3) queue.push({ el: kk, parent: id });
      }
    }
    var count = list.length;
    if (!count) return null;

    // P3：绘制样式表按「盒的 DFS 前序扁平索引」编写（与 CALLBACK.arg0 / gFlatIndex 一致），
    // 而非元素 id —— 因为持有文字/lines 的匿名盒没有对应元素，必须为每个盒（含匿名盒）
    // 都写一条样式，C++ 才能对其判定 simple/complex 并发射原生 op。
    var paintBoxes = null;
    var paintCount = 0;
    if (withFull && withPaint && rootEl._box) {
      paintBoxes = [];
      (function walk(b) {
        paintBoxes.push(b);
        var ch = b.children || [];
        for (var i = 0; i < ch.length; i++) walk(ch[i]);
      })(rootEl._box);
      paintCount = paintBoxes.length;
    }

    var meta = new Array(count);
    for (var i = 0; i < count; i++) {
      var el = list[i].el;
      var st = el._style;
      if (!st) return null;
      var isText = el.nodeType === 3;
      var flags = 0;
      if (isText) {
        if (!el.data) flags |= 0x40;
        if (/\S/.test(el.data || '')) flags |= 0x20;
        meta[i] = { st: st, isText: true, flags: flags, display: 0, tag: 0, boxSizing: 0 };
        continue;
      }
      if (st.position === 'absolute' || st.position === 'fixed') flags |= 0x1;
      if (el._before || el._after) flags |= 0x2;
      if (st.float && st.float !== 'none') flags |= 0x4;
      if (st.position === 'relative' &&
          ((st.left != null && st.left !== 'auto') ||
           (st.right != null && st.right !== 'auto') ||
           (st.top != null && st.top !== 'auto') ||
           (st.bottom != null && st.bottom !== 'auto'))) flags |= 0x8;
      if (st.aspectRatio && st.aspectRatio !== 'auto' && st.aspectRatio !== 'none') flags |= 0x10;
      meta[i] = {
        st: st,
        isText: false,
        flags: flags,
        display: ltDisplayCode(st.display),
        tag: ltTagCode(String(el.tagName || '').toLowerCase()),
        boxSizing: st.boxSizing === 'border-box' ? 1 : 0
      };
    }

    var flexOff = 0;
    var tableOff = 0;
    var paintOff = 0;
    var size = headerSize + count * LT_NODE_SIZE;
    if (withFlex) {
      flexOff = (size + 7) & ~7;
      size = flexOff + count * FLEX_META_SIZE;
    }
    if (withFull) {
      tableOff = (size + 7) & ~7;
      size = tableOff + count * TABLE_META_SIZE;
    }
    if (withFull && withPaint) {
      paintOff = (size + 7) & ~7;
      size = paintOff + paintCount * PAINT_META_SIZE;
    }
    var addr = arenaAlloc(size);
    if (!addr) return null;
    var mem = state.exports.memory;
    var heap = new Uint8Array(mem.buffer);
    var view = new DataView(mem.buffer);

    view.setUint32(addr + 0, count, true);
    view.setUint32(addr + 4, headerSize, true);
    view.setUint32(addr + 8, 0, true);      // rootId：下面固定为 0
    view.setUint32(addr + 12, 0, true);
    view.setFloat32(addr + 16, viewport.width, true);
    view.setFloat32(addr + 20, viewport.height, true);
    view.setUint32(addr + 24, flexOff, true);   // reserved2：flex 样式表偏移
    view.setUint32(addr + 28, withFlex ? count : 0, true); // reserved3：flex 样式表条数
    if (withFull) {
      view.setUint32(addr + 32, 0, true);      // inlineTableOff：由 attachInlineData 回填
      view.setUint32(addr + 36, 0, true);      // inlineTableCount
      view.setUint32(addr + 40, 0, true);      // textWidthOff
      view.setUint32(addr + 44, 0, true);      // textWidthCount
      view.setUint32(addr + 48, 0, true);      // tableMetaOff
      view.setUint32(addr + 52, 0, true);      // tableMetaCount
      view.setUint32(addr + 56, withPaint ? paintOff : 0, true);   // paintMetaOff
      view.setUint32(addr + 60, withPaint ? paintCount : 0, true); // paintMetaCount（盒数，非元素数）
    }

    function putLen(p, L) {
      view.setUint8(p, L.kind);
      view.setUint8(p + 1, 0);
      view.setUint8(p + 2, 0);
      view.setUint8(p + 3, 0);
      view.setFloat32(p + 4, L.value, true);
    }

    for (var n = 0; n < count; n++) {
      var base = addr + headerSize + n * LT_NODE_SIZE;
      var m = meta[n];
      var st2 = m.st;
      var kidsN = list[n].kids;
      view.setUint32(base + 0, list[n].parent < 0 ? NONE_ID : list[n].parent, true);
      view.setUint32(base + 4, kidsN.length ? kidsN[0] : NONE_ID, true);
      // nextSibling：由父节点在写入子节点后回填
      view.setUint32(base + 8, NONE_ID, true);
      view.setUint16(base + 12, m.display, true);
      view.setUint16(base + 14, m.flags, true);
      view.setUint8(base + 16, m.isText ? 1 : 0);
      view.setUint8(base + 17, m.tag);
      view.setUint8(base + 18, m.boxSizing);
      view.setUint8(base + 19, 0);
      if (!m.isText) {
        putLen(base + 20, ltLength(st2.width, 'width', st2, ctx));
        putLen(base + 28, ltLength(st2.height, 'height', st2, ctx));
        putLen(base + 36, ltLength(st2.minWidth, 'min', st2, ctx));
        putLen(base + 44, ltLength(st2.maxWidth, 'max', st2, ctx));
        putLen(base + 52, ltLength(st2.minHeight, 'min', st2, ctx));
        putLen(base + 60, ltLength(st2.maxHeight, 'max', st2, ctx));
        var sides = ['top', 'right', 'bottom', 'left'];
        var mg = st2.margin || {};
        var pd = st2.padding || {};
        var bd = st2.border || {};
        for (var s = 0; s < 4; s++) {
          putLen(base + 68 + s * 8, ltLength(mg[sides[s]], 'margin', st2, ctx));
          putLen(base + 100 + s * 8, ltLength(pd[sides[s]], 'pad', st2, ctx));
          view.setFloat32(base + 132 + s * 4, ltBorderWidth(bd[sides[s]]), true);
        }
      } else {
        // 文本节点不参与 P2a 布局，字段清零即可
        for (var z = 0; z < 6; z++) putLen(base + 20 + z * 8, ltZeroLen(LEN_AUTO));
        for (var z2 = 0; z2 < 8; z2++) putLen(base + 68 + z2 * 8, ltZeroLen(LEN_ZERO));
        for (var z3 = 0; z3 < 4; z3++) view.setFloat32(base + 132 + z3 * 4, 0, true);
      }
    }
    // 回填 nextSibling
    for (var p2 = 0; p2 < count; p2++) {
      var ks = list[p2].kids;
      for (var q = 0; q + 1 < ks.length; q++) {
        view.setUint32(addr + headerSize + ks[q] * LT_NODE_SIZE + 8, ks[q + 1], true);
      }
    }
    // flex 样式表：按节点 id 索引；文本节点保持全零
    if (withFlex) {
      for (var f = 0; f < count; f++) {
        var fm = meta[f];
        if (fm.isText) continue;
        var st3 = fm.st;
        var fp = addr + flexOff + f * FLEX_META_SIZE;
        view.setUint8(fp + 0, ltFlexDirCode(st3.flexDirection));
        view.setUint8(fp + 1, ltFlexWrapCode(st3.flexWrap));
        view.setUint8(fp + 2, ltFlexJustifyCode(st3.justifyContent));
        view.setUint8(fp + 3, ltFlexAlignCode(st3.alignItems || 'stretch'));
        view.setUint8(fp + 4, ltFlexAlignSelfCode(st3.alignSelf));
        view.setUint8(fp + 5, 0);
        view.setUint8(fp + 6, 0);
        view.setUint8(fp + 7, 0);
        view.setFloat32(fp + 8, st3.flexGrow || 0, true);
        view.setFloat32(fp + 12, st3.flexShrink != null ? st3.flexShrink : 1, true);
        var basis = st3.flexBasis;
        if (basis === 'content') basis = 'auto';   // JS 把 content 与 auto 同等对待
        putLen(fp + 16, ltLength(basis, 'basis', st3, ctx));
        putLen(fp + 24, ltLength(st3.rowGap, 'gap', st3, ctx));
        putLen(fp + 32, ltLength(st3.columnGap, 'gap', st3, ctx));
      }
    }
    // table 样式表：按节点 id 索引；文本节点保持全零
    if (withFull) {
      for (var t = 0; t < count; t++) {
        var tm = meta[t];
        if (tm.isText) continue;
        var st4 = tm.st;
        var tp = addr + tableOff + t * TABLE_META_SIZE;
        view.setUint8(tp + 0, st4.borderCollapse === 'collapse' ? 1 : 0);
        var va = st4.verticalAlign || 'top';
        view.setUint8(tp + 1, va === 'middle' ? 1 : va === 'bottom' ? 2 : 0);
        view.setUint8(tp + 2, 0);
        view.setUint8(tp + 3, 0);
        var bs = parseFloat(String(st4.borderSpacing || '2').split(/\s+/)[0]) || 0;
        view.setFloat32(tp + 4, bs, true);
        view.setUint32(tp + 8, 0, true);
        view.setUint32(tp + 12, 0, true);
      }
    }
    // P3 绘制样式表：按盒的 DFS 前序扁平索引（paintBoxes）编写，与 CALLBACK.arg0 /
    // C++ gFlatIndex 一致——每个盒（含持有文字的匿名盒）都有一条样式。
    // simple 盒由 C++ 写原生 FILL_RECT/FILL_TEXT；complex 盒写 CALLBACK 由 JS paintBox
    // 绘制整子树，保证像素零差异。颜色字段不打包：执行器直接从 JS 富盒取色。
    if (withFull && withPaint) {
      for (var pi = 0; pi < paintCount; pi++) {
        var pp = addr + paintOff + pi * PAINT_META_SIZE;
        for (var pz = 0; pz < PAINT_META_SIZE; pz++) view.setUint8(pp + pz, 0);
        var box = paintBoxes[pi];
        var flags = paintFlagsForBox(box, box && box.style);
        view.setUint32(pp + 0, flags, true);
        // zIndex：auto 用 INT32_MIN 哨兵（C++ effectiveZOf 视为 0），供 positioned 子盒排序
        var st = box && box.style;
        var zIdx = -2147483648;            // INT32_MIN
        var pk = 0;
        if (st && st.position && st.position !== 'static') {
          if (st.zIndex != null && st.zIndex !== 'auto') {
            var zn = parseInt(st.zIndex, 10);
            if (!isNaN(zn)) zIdx = zn;
          }
          pk = st.position === 'relative' ? 1 : st.position === 'absolute' ? 2
             : st.position === 'fixed' ? 3 : st.position === 'sticky' ? 4 : 0;
        }
        view.setInt32(pp + 48, zIdx, true);
        view.setUint8(pp + 52, pk, true);
      }
    }
    return { addr: addr, count: count, list: list, headerSize: headerSize,
             tableOff: tableOff, paintOff: paintOff };
  }

  // C++ 盒树 + 块级布局；返回 { boxes: [...] }，null 表示不可用（调用方回退 JS）
  function layoutTree(doc, engine) {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_layout_tree !== 'function') return null;
    if (typeof ex.aurora_layout_tree_ready === 'function' && ex.aurora_layout_tree_ready() !== 1) return null;

    var built = ltSerialize(doc, engine);
    if (!built) return null;

    var cap = built.count * 2 + 16;
    var outAddr = arenaAlloc(cap * 40);
    if (!outAddr) return null;

    var written = ex.aurora_layout_tree(built.addr, outAddr, cap) >>> 0;
    if (!written || written > cap) return null;
    return decodeBoxes(ex.memory, built.list, outAddr, written);
  }

  // 解码 40 字节的 AuroraBox 数组
  function decodeBoxes(mem, list, outAddr, written) {
    var view = new DataView(mem.buffer);
    var boxes = [];
    for (var i = 0; i < written; i++) {
      var p = outAddr + i * 40;
      var nodeId = view.getUint32(p, true);
      boxes.push({
        node: nodeId === NONE_ID ? null : list[nodeId].el,
        x: view.getFloat32(p + 4, true),
        y: view.getFloat32(p + 8, true),
        w: view.getFloat32(p + 12, true),
        h: view.getFloat32(p + 16, true),
        contentX: view.getFloat32(p + 20, true),
        contentY: view.getFloat32(p + 24, true),
        contentW: view.getFloat32(p + 28, true),
        contentH: view.getFloat32(p + 32, true),
        scrollHeight: view.getFloat32(p + 36, true)
      });
    }
    return { count: written, boxes: boxes };
  }

  // C++ flex 布局（P2c-1）；输入在 P2a 快照上追加 flex 样式表，
  // 返回 { count, boxes }，null 表示不可用（调用方回退 JS）。
  function layoutFlex(doc, engine) {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_layout_flex !== 'function') return null;
    if (!state.flexReady) return null;

    var built = ltSerialize(doc, engine, true);
    if (!built) return null;

    var cap = built.count * 2 + 16;
    var outAddr = arenaAlloc(cap * 40);
    if (!outAddr) return null;

    var written = ex.aurora_layout_flex(built.addr, outAddr, cap) >>> 0;
    if (!written || written > cap) return null;
    return decodeBoxes(ex.memory, built.list, outAddr, written);
  }

  /* ---------------- 整树布局桥（P2b 集成） ---------------- */

  // 整树（full）输入的公共前段：收集行内容器快照 + 文本固有宽度，
  // 分配并写入条目表 / 行内负载 / 文本宽度表，回填 header 偏移（32~52）。
  // layoutFull 与 recordDisplayList 共用，保证两端构建的盒树完全一致，
  // 从而 CALLBACK.arg0（DFS 扁平索引）与 JS rootBox 展平下标对齐。
  function attachInlineData(built, rootBox, rootEl, engine, ex) {
    var Layout = global.Aurora && global.Aurora.Layout;
    if (!Layout || typeof Layout.inlineSnapshot !== 'function') return false;
    var idOf = new Map();
    for (var i = 0; i < built.list.length; i++) idOf.set(built.list[i].el, i);

    var ctx = {
      engine: engine,
      viewport: { width: engine.viewport.width, height: engine.viewport.height },
      mctx: engine.measureCtx,
      rootFontSize: (rootEl._style && rootEl._style.fontSize) || 16
    };

    // 收集行内容器：匿名行盒按「父节点 + 序号」，元素盒按自身节点（ordinal = NONE）
    // 同时记录每个文本盒的单行固有宽度（与 JS maxContentWidth 同一测量口径）
    var entries = [];
    var textWidths = new Float32Array(built.count);
    var fail = false;
    (function walk(box) {
      if (fail) return;
      if (box.type === 'text' && box.node) {
        var tid = idOf.get(box.node);
        if (tid !== undefined) textWidths[tid] = Layout.maxContentWidth(box, ctx);
      }
      if (box.lines) {
        var ownerId = -1;
        var ordinal = NONE_ID;
        if (box.anonymous) {
          var parent = box.parent;
          if (!parent || !parent.element) { fail = true; return; }
          ownerId = idOf.get(parent.element);
          if (ownerId === undefined) { fail = true; return; }
          var seq = 0;
          for (var k = 0; k < parent.children.length; k++) {
            if (parent.children[k] === box) break;
            if (parent.children[k].anonymous) seq++;
          }
          ordinal = seq;
        } else {
          if (!box.element) { fail = true; return; }
          ownerId = idOf.get(box.element);
          if (ownerId === undefined) { fail = true; return; }
        }
        var snap = Layout.inlineSnapshot(box, ctx);
        if (!snap) { fail = true; return; }
        entries.push({ ownerId: ownerId, ordinal: ordinal, snap: snap });
      }
      for (var j = 0; j < box.children.length; j++) walk(box.children[j]);
    })(rootBox);
    if (fail) { state.diag = 'inline-snapshot-fail'; return false; }

    // 条目表与行内负载单独分配；dataOff 均相对输入基址
    var payloadBytes = 0;
    for (var q = 0; q < entries.length; q++) {
      var sz = ltInlinePayloadSize(entries[q].snap);
      payloadBytes += (sz + 3) & ~3;
    }
    var entryAddr = entries.length ? arenaAlloc(entries.length * LT_INLINE_ENTRY_SIZE) : 0;
    if (entries.length && !entryAddr) { state.diag = 'inline-arena-entry'; return false; }
    var payloadAddr = payloadBytes ? arenaAlloc(payloadBytes) : 0;
    if (payloadBytes && !payloadAddr) { state.diag = 'inline-arena-payload'; return false; }
    var textWidthAddr = arenaAlloc(built.count * 4);
    if (!textWidthAddr) { state.diag = 'inline-arena-textwidth'; return false; }

    var mem = ex.memory;
    var view = new DataView(mem.buffer);
    var twf = new Float32Array(mem.buffer, textWidthAddr, built.count);
    for (var tw = 0; tw < built.count; tw++) twf[tw] = textWidths[tw];
    view.setUint32(built.addr + 40, textWidthAddr - built.addr, true);
    view.setUint32(built.addr + 44, built.count, true);
    if (built.tableOff) {
      view.setUint32(built.addr + 48, built.tableOff, true);
      view.setUint32(built.addr + 52, built.count, true);
    }
    var off = 0;
    for (var e = 0; e < entries.length; e++) {
      var ent = entries[e];
      var len = ltInlinePayloadSize(ent.snap);
      ltWriteInlinePayload(mem, payloadAddr + off, ent.snap);
      var ep = entryAddr + e * LT_INLINE_ENTRY_SIZE;
      view.setUint32(ep + 0, ent.ownerId, true);
      view.setUint32(ep + 4, ent.ordinal, true);
      view.setUint32(ep + 8, (payloadAddr + off) - built.addr, true);
      view.setUint32(ep + 12, len, true);
      off += (len + 3) & ~3;
    }
    view.setUint32(built.addr + 32, entries.length ? entryAddr - built.addr : 0, true);
    view.setUint32(built.addr + 36, entries.length, true);
    return true;
  }

  // C++ 整树布局：盒树 + flex + 行内格式化。
  // 调用前需先执行 Aurora.Layout.layout 以生成行盒（inlineSnapshot 依赖 box.lines）。
  // 返回 { count, boxes }；null 表示不可用（调用方回退 JS）。
  function layoutFull(doc, engine) {
    var ex = state.exports;
    state.diag = '';
    if (!ex || typeof ex.aurora_layout_full !== 'function') { state.diag = 'no-export'; return null; }
    if (!state.fullReady) { state.diag = 'not-ready'; return null; }
    var rootEl = doc && (doc.documentElement || (doc.children && doc.children[0]));
    var rootBox = rootEl && rootEl._box;
    if (!rootBox) { state.diag = 'no-rootBox'; return null; }   // 尚未执行 JS 布局

    var built = ltSerialize(doc, engine, true, true);
    if (!built) { state.diag = state.diag || 'ltSerialize-null'; return null; }
    if (!attachInlineData(built, rootBox, rootEl, engine, ex)) { state.diag = state.diag || 'attach-false'; return null; }

    var cap = built.count * 2 + 16;
    var outAddr = arenaAlloc(cap * 40);
    if (!outAddr) { state.diag = 'arena-out'; return null; }
    var written = ex.aurora_layout_full(built.addr, outAddr, cap) >>> 0;
    if (!written || written > cap) { state.diag = 'cpp-returned-' + written; return null; }
    return decodeBoxes(ex.memory, built.list, outAddr, written);
  }

  // 解码 44 字节的 AuroraDisplayOp 数组
  function decodeOps(mem, outAddr, written) {
    var view = new DataView(mem.buffer);
    var ops = [];
    for (var i = 0; i < written; i++) {
      var p = outAddr + i * OP_SIZE;
      ops.push({
        kind: view.getUint16(p, true),
        flags: view.getUint16(p + 2, true),
        arg0: view.getUint32(p + 4, true),
        arg1: view.getUint32(p + 8, true),
        x: view.getFloat32(p + 12, true),
        y: view.getFloat32(p + 16, true),
        w: view.getFloat32(p + 20, true),
        h: view.getFloat32(p + 24, true),
        a: view.getFloat32(p + 28, true),
        b: view.getFloat32(p + 32, true),
        c: view.getFloat32(p + 36, true),
        d: view.getFloat32(p + 40, true)
      });
    }
    return { count: written, ops: ops };
  }

  /* ---------------- 绘制指令桥（P3） ---------------- */

  // C++ 生成扁平绘制指令列表。内部完成盒树构建与布局（与 layoutFull 同一棵树），
  // 遍历生成 AuroraDisplayOp 数组；返回 { count, ops }，null 表示回退 JS。
  // 调用前需先执行 Aurora.Layout.layout（attachInlineData 依赖 box.lines）。
  function recordDisplayList(doc, engine) {
    var ex = state.exports;
    state.diag = '';
    if (!ex || typeof ex.aurora_record_display_list !== 'function') { state.diag = 'no-export'; return null; }
    if (!state.paintReady || !state.fullReady) { state.diag = 'not-ready'; return null; }
    var rootEl = doc && (doc.documentElement || (doc.children && doc.children[0]));
    var rootBox = rootEl && rootEl._box;
    if (!rootBox) { state.diag = 'no-rootBox'; return null; }   // 尚未执行 JS 布局

    // 附带 paint 表（withPaint=true），C++ 据此决定 simple/complex
    var built = ltSerialize(doc, engine, true, true, true);
    if (!built) { state.diag = state.diag || 'ltSerialize-null'; return null; }
    if (!attachInlineData(built, rootBox, rootEl, engine, ex)) { state.diag = state.diag || 'attach-false'; return null; }

    // op 数上界：simple 盒最多背景(1)+边框(4)+文字片段；留足余量，不足则 C++ 置 gFail 返回 0
    var cap = built.count * 8 + 256;
    var outAddr = arenaAlloc(cap * OP_SIZE);
    if (!outAddr) { state.diag = 'arena-out'; return null; }
    var written = ex.aurora_record_display_list(built.addr, outAddr, cap) >>> 0;
    if (!written || written > cap) { state.diag = 'cpp-returned-' + written; return null; }
    return decodeOps(ex.memory, outAddr, written);
  }

  // 诊断：C++ prepareLayout 最近一次失败阶段码（0=成功）。仅探针用。
  function paintDebugStage() {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_paint_debug_stage !== 'function') return -1;
    return ex.aurora_paint_debug_stage();
  }

  /* ---------------- 行内布局桥（P2b-1） ---------------- */

  var LI_HEADER_SIZE = 80;
  var LI_ITEM_SIZE = 52;
  var LI_LINE_SIZE = 36;
  var LI_FRAG_SIZE = 40;
  var LI_RANGE_SIZE = 20;

  // 行内负载的字节数（与 ltWriteInlinePayload 的字段布局严格一致）
  function ltInlinePayloadSize(snap) {
    var count = snap.items.length;
    var poolLen = (snap.pool || '').length;
    var chainLen = (snap.chain || []).length;
    var boxCount = (snap.inlineBoxes || []).length;
    var ellipsisOn = !!(snap.ellipsis && snap.ellipsis.enabled);
    var textOff = LI_HEADER_SIZE + count * LI_ITEM_SIZE;
    var chainPoolOff = (textOff + poolLen * 2 + 3) & ~3;
    var inlineBoxOff = (chainPoolOff + chainLen * 4 + 3) & ~3;
    var charWidthOff = (inlineBoxOff + boxCount * 16 + 3) & ~3;
    return charWidthOff + (ellipsisOn ? poolLen * 4 : 0);
  }

  // 把 Aurora.Layout.inlineSnapshot 的纯数据写入 base 起始的线性内存
  function ltWriteInlinePayload(mem, base, snap) {
    var items = snap.items;
    var count = items.length;
    var pool = snap.pool || '';
    var poolLen = pool.length;
    var chain = snap.chain || [];
    var chainLen = chain.length;
    var inlineBoxes = snap.inlineBoxes || [];
    var boxCount = inlineBoxes.length;
    var ell = snap.ellipsis || {};
    var ellipsisOn = !!ell.enabled;

    var itemOff = LI_HEADER_SIZE;
    var textOff = itemOff + count * LI_ITEM_SIZE;
    var chainPoolOff = (textOff + poolLen * 2 + 3) & ~3;
    var inlineBoxOff = (chainPoolOff + chainLen * 4 + 3) & ~3;
    var charWidthOff = (inlineBoxOff + boxCount * 16 + 3) & ~3;

    var view = new DataView(mem.buffer);
    view.setUint32(base + 0, NONE_ID, true);   // boxNodeId（诊断占位）
    view.setUint32(base + 4, count, true);
    view.setUint32(base + 8, itemOff, true);
    view.setUint32(base + 12, textOff, true);
    view.setUint32(base + 16, poolLen, true);
    view.setFloat32(base + 20, snap.contentX, true);
    view.setFloat32(base + 24, snap.contentY, true);
    view.setFloat32(base + 28, snap.contentW, true);
    view.setUint16(base + 32, snap.noWrap ? 1 : 0, true);
    view.setUint8(base + 34, snap.textAlign || 0);
    view.setUint8(base + 35, 0);
    view.setUint32(base + 36, chainPoolOff, true);
    view.setUint32(base + 40, chainLen, true);
    view.setUint32(base + 44, inlineBoxOff, true);
    view.setUint32(base + 48, boxCount, true);
    view.setUint32(base + 52, ellipsisOn ? 1 : 0, true);
    view.setFloat32(base + 56, ell.ellipsisWidth || 0, true);
    view.setUint32(base + 60, charWidthOff, true);
    view.setFloat32(base + 64, ell.boxFontSize || 0, true);
    view.setFloat32(base + 68, ell.boxLineHeight || 0, true);
    view.setUint32(base + 72, ell.boxVerticalAlign || 0, true);
    view.setUint32(base + 76, ell.ellipsisTextOff || 0, true);

    for (var i = 0; i < count; i++) {
      var it = items[i];
      var p = base + itemOff + i * LI_ITEM_SIZE;
      view.setUint32(p + 0, it.nodeId < 0 ? NONE_ID : it.nodeId, true);
      view.setUint32(p + 4, it.textOffset, true);
      view.setUint32(p + 8, it.textLength, true);
      view.setUint8(p + 12, it.kind);
      view.setUint8(p + 13, it.verticalAlign);
      view.setUint8(p + 14, it.flags);
      view.setUint8(p + 15, 0);
      view.setFloat32(p + 16, it.width, true);
      view.setFloat32(p + 20, it.lineHeight, true);
      view.setFloat32(p + 24, it.fontSize, true);
      view.setFloat32(p + 28, it.height || 0, true);
      view.setFloat32(p + 32, it.marginTop || 0, true);
      view.setFloat32(p + 36, it.marginBottom || 0, true);
      view.setFloat32(p + 40, it.baselineFromTop || 0, true);
      view.setUint32(p + 44, it.chainOff || 0, true);
      view.setUint32(p + 48, it.chainCount || 0, true);
    }
    // 文本池按 UTF-16 码元写入，偏移与 JS 字符串下标一致
    var u16 = new Uint16Array(mem.buffer, base + textOff, poolLen);
    for (var c = 0; c < poolLen; c++) u16[c] = pool.charCodeAt(c);
    // 行内链池与行内盒表
    var u32 = new Uint32Array(mem.buffer, base + chainPoolOff, chainLen);
    for (var q = 0; q < chainLen; q++) u32[q] = chain[q];
    for (var b = 0; b < boxCount; b++) {
      var ib = inlineBoxes[b];
      var bp = base + inlineBoxOff + b * 16;
      view.setFloat32(bp + 0, ib.paddingTop || 0, true);
      view.setFloat32(bp + 4, ib.paddingBottom || 0, true);
      view.setFloat32(bp + 8, ib.borderTop || 0, true);
      view.setFloat32(bp + 12, ib.borderBottom || 0, true);
    }
    // 逐码元宽度表（仅在启用省略号时写入）
    if (ellipsisOn && ell.charWidths && poolLen > 0) {
      var cwf = new Float32Array(mem.buffer, base + charWidthOff, poolLen);
      for (var z = 0; z < poolLen; z++) cwf[z] = ell.charWidths[z] || 0;
    }
    return charWidthOff + (ellipsisOn ? poolLen * 4 : 0);
  }

  // C++ 行内布局：输入由 Aurora.Layout.inlineSnapshot 产出，
  // 返回 { lines, contentBottom }；null 表示不可用（调用方回退 JS）。
  function layoutInline(snap) {
    var ex = state.exports;
    if (!ex || typeof ex.aurora_layout_inline !== 'function') return null;
    if (typeof ex.aurora_layout_inline_ready === 'function' && ex.aurora_layout_inline_ready() !== 1) return null;
    if (!snap || !snap.items) return null;
    var mem = ex.memory;
    if (!mem) return null;

    var items = snap.items;
    var count = items.length;
    var pool = snap.pool || '';
    var inlineBoxes = snap.inlineBoxes || [];
    var boxCount = inlineBoxes.length;

    var inSize = ltInlinePayloadSize(snap);
    var inAddr = arenaAlloc(inSize);
    if (!inAddr) return null;

    var cap = 40 + (count + 1) * LI_LINE_SIZE + (count + 1) * LI_FRAG_SIZE +
      (boxCount * (count + 1) + 8) * LI_RANGE_SIZE + 64;
    var outAddr = arenaAlloc(cap);
    if (!outAddr) return null;

    ltWriteInlinePayload(mem, inAddr, snap);

    var written = ex.aurora_layout_inline(inAddr, outAddr, cap) >>> 0;
    if (!written) return null;

    var view = new DataView(mem.buffer);
    var lineCount = view.getUint32(outAddr + 0, true);
    var lineOff = view.getUint32(outAddr + 4, true);
    var fragCount = view.getUint32(outAddr + 8, true);
    var fragOff = view.getUint32(outAddr + 12, true);
    var contentBottom = view.getFloat32(outAddr + 16, true);
    var rangeCount = view.getUint32(outAddr + 24, true);
    var rangeOff = view.getUint32(outAddr + 28, true);

    var lines = [];
    for (var l = 0; l < lineCount; l++) {
      var lp = outAddr + lineOff + l * LI_LINE_SIZE;
      var line = {
        top: view.getFloat32(lp + 0, true),
        height: view.getFloat32(lp + 4, true),
        ascent: view.getFloat32(lp + 8, true),
        width: view.getFloat32(lp + 12, true),
        baseline: view.getFloat32(lp + 16, true),
        fragments: [],
        ranges: []
      };
      var first = view.getUint32(lp + 20, true);
      var fc = view.getUint32(lp + 24, true);
      var firstRange = view.getUint32(lp + 28, true);
      var rc = view.getUint32(lp + 32, true);
      for (var k = 0; k < fc; k++) {
        var fp = outAddr + fragOff + (first + k) * LI_FRAG_SIZE;
        var nid = view.getUint32(fp + 0, true);
        var toff = view.getUint32(fp + 4, true);
        var tlen = view.getUint32(fp + 8, true);
        var itemIndex = view.getUint32(fp + 12, true);
        line.fragments.push({
          kind: view.getUint8(fp + 16),
          verticalAlign: view.getUint8(fp + 17),
          itemIndex: itemIndex,
          textOffset: toff,
          textLength: tlen,
          item: items[itemIndex] || null,
          node: nid === NONE_ID ? null : (snap.nodes[nid] || null),
          text: pool.substr(toff, tlen),
          x: view.getFloat32(fp + 20, true),
          y: view.getFloat32(fp + 24, true),
          w: view.getFloat32(fp + 28, true),
          ascent: view.getFloat32(fp + 32, true),
          descent: view.getFloat32(fp + 36, true)
        });
      }
      for (var r = 0; r < rc; r++) {
        var rp = outAddr + rangeOff + (firstRange + r) * LI_RANGE_SIZE;
        var boxId = view.getUint32(rp + 0, true);
        line.ranges.push({
          box: (inlineBoxes[boxId] && inlineBoxes[boxId].box) || null,
          boxId: boxId,
          x: view.getFloat32(rp + 4, true),
          y: view.getFloat32(rp + 8, true),
          w: view.getFloat32(rp + 12, true),
          h: view.getFloat32(rp + 16, true)
        });
      }
      lines.push(line);
    }
    return {
      lineCount: lineCount,
      fragCount: fragCount,
      rangeCount: rangeCount,
      contentBottom: contentBottom,
      lines: lines
    };
  }

  global.AuroraKernel = {
    load: load,
    /** 供引擎同步读取的当前状态快照 */
    getState: function () {
      return {
        status: state.status,
        version: state.version,
        layoutReady: state.layoutReady,
        layoutTreeReady: state.layoutTreeReady,
        layoutInlineReady: state.layoutInlineReady,
        flexReady: state.flexReady,
        fullReady: state.fullReady,
        paintReady: state.paintReady,
        cssReady: state.cssReady,
        cssKeyframes: cssCapabilities().keyframes,
        cssCapabilities: cssCapabilities().flags,
        diag: state.diag,
        mediaReady: state.mediaReady,
        selectorReady: state.selectorReady,
        matchReady: state.matchReady,
        styleReady: state.styleReady,
        error: state.error
      };
    },
    /** C++ 解析 CSS 规则；返回 null 表示不可用（调用方回退 JS） */
    cssParse: cssParse,
    /** 可叠加 CSS 格式能力；缺失新导出时 keyframes=false。 */
    cssCapabilities: cssCapabilities,
    /** C++ 解析声明列表；返回 null 表示不可用 */
    cssParseDeclarations: cssParseDeclarations,
    /** C++ 媒体查询求值；返回 null 表示不可用 */
    mediaMatches: mediaMatches,
    /** C++ 解析选择器列表；返回 null 表示不可用 */
    selectorParse: selectorParse,
    /** 把 DOM 快照进 wasm；返回 null 表示不可用 */
    domBuild: domBuild,
    /** 把一条选择器写入持久区；返回记录地址数组或 null */
    selectorSerialize: selectorSerialize,
    /** C++ 选择器匹配；返回 null 表示无法判定（调用方回退 JS） */
    selectorMatches: selectorMatches,
    /** P4-1：C++ 样式级联；返回 { byNode, count } 或 null */
    styleCascade: styleCascade,
    /** P4-1：C++ 样式级联是否就绪 */
    styleReady: styleReady,
    /** C++ 盒树 + 块级布局（P2a 对照用）；返回 null 表示不可用 */
    layoutTree: layoutTree,
    /** C++ 行内布局（P2b 对照用）；输入为 Aurora.Layout.inlineSnapshot 的结果 */
    layoutInline: layoutInline,
    /** C++ flex 布局（P2c-1 对照用）；返回 null 表示不可用 */
    layoutFlex: layoutFlex,
    /** C++ 整树布局（P2b 集成对照用）；需先执行 Aurora.Layout.layout */
    layoutFull: layoutFull,
    /** P3：C++ 生成扁平绘制指令列表；需先执行 Aurora.Layout.layout。返回 {count,ops} 或 null */
    recordDisplayList: recordDisplayList,
    /** 诊断：C++ prepareLayout 失败阶段码（0=成功），探针用 */
    paintDebugStage: paintDebugStage,
    /** 线性内存视图：后续迁移布局时，JS 直接写入节点表 */
    memory: function () {
      if (!state.exports || !state.exports.memory) return null;
      return new Uint8Array(state.exports.memory.buffer);
    },
    onReady: function (fn) {
      if (typeof fn !== 'function') return function () {};
      if (state.status === 'ready' || state.status === 'js-fallback') {
        fn(state);
        return function () {};
      }
      listeners.push(fn);
      return function () {
        var index = listeners.indexOf(fn);
        if (index >= 0) listeners.splice(index, 1);
      };
    }
  };
})(window);
