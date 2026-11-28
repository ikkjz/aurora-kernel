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

    var rule;
    if (type === 0) {
      rule = { type: 'style', selectorText: a, selectors: null, declarations: d.decls, order: order };
    } else if (type === 1) {
      var children = [];
      for (var i = 0; i < childCount; i++) {
        var c = decodeRule(buf, p);
        p = c.next;
        children.push(c.rule);
      }
      rule = { type: 'media', query: a, rules: children, order: order };
    } else {
      rule = { type: 'font-face', declarations: d.decls, order: order };
    }
    return { rule: rule, next: p };
  }

  function cssParse(text) {
    var ex = state.exports;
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
      meta[t].attrStart = attrOff + (t === 0 ? 0 : meta[t - 1].attrNext);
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

  global.AuroraKernel = {
    load: load,
    /** 供引擎同步读取的当前状态快照 */
    getState: function () {
      return {
        status: state.status,
        version: state.version,
        layoutReady: state.layoutReady,
        cssReady: state.cssReady,
        mediaReady: state.mediaReady,
        selectorReady: state.selectorReady,
        matchReady: state.matchReady,
        error: state.error
      };
    },
    /** C++ 解析 CSS 规则；返回 null 表示不可用（调用方回退 JS） */
    cssParse: cssParse,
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
