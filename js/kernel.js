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
    error: '',
    instance: null,
    exports: null
  };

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

  function load() {
    if (loading) return loading;
    loading = new Promise(function (resolve) {
      if (typeof WebAssembly !== 'object' || typeof fetch !== 'function') {
        state.status = 'unsupported';
        notify();
        resolve(state);
        return;
      }
      state.status = 'loading';
      notify();
      fetch(WASM_URL, { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.arrayBuffer();
        })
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
          state.layoutReady = typeof exports.aurora_layout === 'function';
          // P0：布局尚未迁移，标记为 js-fallback，保证后端信息真实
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
        error: state.error
      };
    },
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
