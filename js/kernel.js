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
