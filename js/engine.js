/* Aurora 内核 · 引擎门面：导航、样式/布局/绘制流水线、交互与命中测试 */
(function (global) {
  'use strict';

  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

  // 页面脚本可以向宿主申请的站点权限
  const SITE_PERMISSION_KINDS = new Set(['geolocation', 'camera', 'microphone', 'notifications']);

  /**
   * 不带协议的地址补默认协议：IPv4 / IPv6 字面量与 localhost（路由器、NAS 等内网设备）
   * 基本只提供 HTTP，补 https 会让它们直接打不开；域名仍默认 HTTPS。
   */
  function defaultSchemeForHost(host) {
    const name = String(host || '').toLowerCase();
    if (name === 'localhost' || name.charAt(0) === '[') return 'http://';
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name) && name.split('.').every(function (n) { return Number(n) <= 255; })) {
      return 'http://';
    }
    return 'https://';
  }

  function setEquals(a, b) {
    if (a.size !== b.size) return false;
    let same = true;
    a.forEach(function (v) { if (!b.has(v)) same = false; });
    return same;
  }

  /* ---------------- CSS 过渡运行时 ---------------- */

  const TRANSITION_SIDES = ['top', 'right', 'bottom', 'left'];

  // transition: all 时参与过渡的可插值属性（与 paint/layout 实际使用的字段对齐）
  const TRANSITION_ALL_KEYS = [
    'opacity', 'backgroundColor', 'color', 'width', 'height', 'fontSize',
    'top', 'right', 'bottom', 'left', 'translate.x', 'translate.y',
    'margin.top', 'margin.right', 'margin.bottom', 'margin.left',
    'padding.top', 'padding.right', 'padding.bottom', 'padding.left'
  ];

  // 影响布局的属性：动画过程中需要重排，其余只重绘
  const TRANSITION_LAYOUT_KEYS = {
    width: 1, height: 1, fontSize: 1, top: 1, right: 1, bottom: 1, left: 1,
    'margin.top': 1, 'margin.right': 1, 'margin.bottom': 1, 'margin.left': 1,
    'padding.top': 1, 'padding.right': 1, 'padding.bottom': 1, 'padding.left': 1
  };

  const TRANSITION_PROP_KEYS = {
    'opacity': ['opacity'],
    'color': ['color'],
    'background-color': ['backgroundColor'],
    'background': ['backgroundColor'],
    'width': ['width'],
    'height': ['height'],
    'font-size': ['fontSize'],
    'top': ['top'], 'right': ['right'], 'bottom': ['bottom'], 'left': ['left'],
    'transform': ['translate.x', 'translate.y'],
    'translate': ['translate.x', 'translate.y']
  };

  function transitionKeysFor(property) {
    const p = String(property || '').trim().toLowerCase();
    if (p === 'all' || p === '*') return TRANSITION_ALL_KEYS;
    if (p === 'margin' || p === 'padding') {
      return TRANSITION_SIDES.map(function (s) { return p + '.' + s; });
    }
    return TRANSITION_PROP_KEYS[p] || null;
  }

  // 支持 a.b 形式的嵌套取值（如 margin.top）
  function transitionGet(style, key) {
    if (key.indexOf('.') === -1) return style[key];
    const parts = key.split('.');
    let v = style;
    for (let i = 0; i < parts.length; i++) {
      if (v == null) return undefined;
      v = v[parts[i]];
    }
    return v;
  }

  function transitionSet(style, key, value) {
    if (key.indexOf('.') === -1) { style[key] = value; return; }
    const parts = key.split('.');
    let v = style;
    for (let i = 0; i < parts.length - 1; i++) {
      if (v[parts[i]] == null) v[parts[i]] = {};
      v = v[parts[i]];
    }
    v[parts[parts.length - 1]] = value;
  }

  const TRANSITION_EASING = {
    'ease': [0.25, 0.1, 0.25, 1],
    'ease-in': [0.42, 0, 1, 1],
    'ease-out': [0, 0, 0.58, 1],
    'ease-in-out': [0.42, 0, 0.58, 1]
  };

  // 三次贝塞尔缓动：牛顿迭代解 x(u)=t，再取 y(u)
  function transitionEase(name, t) {
    if (global.Aurora.Timeline) return global.Aurora.Timeline.ease(name, t);
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const key = String(name || 'ease').trim().toLowerCase();
    if (global.Aurora.Timeline) return global.Aurora.Timeline.ease(key, t);
    if (key === 'linear') return t;
    let pts = TRANSITION_EASING[key];
    if (pts === undefined) {
      const m = key.match(/^cubic-bezier\(([^)]+)\)$/);
      if (m) {
        const arr = m[1].split(',').map(parseFloat);
        if (arr.length === 4 && arr.every(isFinite)) pts = arr;
      }
    }
    if (!pts) return t;
    const x1 = pts[0], y1 = pts[1], x2 = pts[2], y2 = pts[3];
    function bez(a, b, u) { return 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u; }
    function dBez(a, b, u) { return 3 * a * (1 - 4 * u + 3 * u * u) + 3 * b * (2 * u - 3 * u * u) + 3 * u * u; }
    let u = t;
    for (let i = 0; i < 8; i++) {
      const x = bez(x1, x2, u) - t;
      const d = dBez(x1, x2, u);
      if (Math.abs(x) < 1e-5 || Math.abs(d) < 1e-6) break;
      u -= x / d;
      if (u < 0) u = 0;
      if (u > 1) u = 1;
    }
    return bez(y1, y2, u);
  }

  function transitionColor(value) {
    if (typeof value !== 'string') return null;
    const v = value.trim().toLowerCase();
    if (v === 'transparent') return [0, 0, 0, 0];
    const m = v.match(/^rgba?\(([^)]+)\)$/);
    if (!m) return null;
    const parts = m[1].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const n = parts.map(parseFloat);
    if (n.some(function (x) { return !isFinite(x); })) return null;
    return [n[0], n[1], n[2], parts[3] != null ? n[3] : 1];
  }

  function transitionColorCss(c) {
    return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' +
      (Math.round(c[3] * 1000) / 1000) + ')';
  }

  // 仅支持 px 数值与纯数字；百分比/auto 等无法安全插值
  function transitionLength(value) {
    const m = String(value == null ? '' : value).trim().match(/^(-?(?:\d+|\d*\.\d+))(px)?$/);
    if (!m) return null;
    return parseFloat(m[1]);
  }

  function transitionInterpolable(a, b) {
    if (typeof a === 'number' || typeof b === 'number') {
      return typeof a === 'number' && typeof b === 'number';
    }
    const ca = transitionColor(a);
    const cb = transitionColor(b);
    if (ca && cb) return true;
    return transitionLength(a) != null && transitionLength(b) != null;
  }

  function transitionMix(a, b, p) {
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * p;
    const ca = transitionColor(a);
    const cb = transitionColor(b);
    if (ca && cb) {
      return transitionColorCss([0, 1, 2, 3].map(function (i) { return ca[i] + (cb[i] - ca[i]) * p; }));
    }
    const la = transitionLength(a);
    const lb = transitionLength(b);
    if (la != null && lb != null) {
      return (Math.round((la + (lb - la) * p) * 100) / 100) + 'px';
    }
    return p < 0.5 ? a : b;
  }

  function transitionValueAt(anim, now) {
    if (now < anim.start) return anim.from;
    const p = Math.min(1, (now - anim.start) / anim.dur);
    return transitionMix(anim.from, anim.to, transitionEase(anim.easing, p));
  }

  class Engine {
    constructor(canvas, overlay, options) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.overlay = overlay;
      this.octx = overlay.getContext('2d');
      this.measureCanvas = document.createElement('canvas');
      this.measureCtx = this.measureCanvas.getContext('2d');

      this.viewport = { width: 1200, height: 800 };
      this.dpr = window.devicePixelRatio || 1;
      this.images = new Map();
      this.perf = new global.Aurora.Perf.Governor();
      this.docGen = 0;
      this._paintGen = 0;
      this._paintSeq = 0;
      this._paintRAF = null;
      this._paintTimer = null;
      this._paintIdleResolvers = [];
      this._active = true;
      this._wheelRAF = null;
      this._wheelTimer = null;
      this._lastTransitionTick = 0;
      this._paintCount = 0;

      this.doc = null;
      this.sheets = [];
      this.layoutResult = null;
      // 最近一次完整绘制提交的布局：分带绘制期间命中测试以屏幕上已显示的内容为准
      this._committedLayout = null;
      this.styleResult = null;
      this.source = '';
      this.url = 'about:start';
      this.title = '起始页';
      this.baseURL = location.href;

      this.scrollX = 0;
      this.scrollY = 0;
      this.state = { hover: new Set(), focus: null, active: null };
      this.focusElement = null;
      this.caretVisible = true;
      this.caretTimer = null;

      this.history = [];
      this.historyIndex = -1;

      this.selectedElement = null;
      this.logs = [];
      this.stats = { parse: 0, style: 0, layout: 0, paint: 0, nodes: 0, boxes: 0, rules: 0, sandbox: 0, load: 0, htmlParse: 0, sheets: 0, docStyles: 0 };
      // 计算后端：js 为纯 JS 实现；C++/WASM 迁移完成后切换为 wasm
      this.backend = 'js';
      this.wasmStatus = 'idle';
      // P3：是否走 C++ display list 绘制。默认关（纯 JS 绘制）；探针可开启做逐像素对照。
      this.useKernelPaint = false;
      // P4-1：是否走 C++ 样式级联。默认关（纯 JS 级联）；探针可开启做逐属性对照。
      this.useKernelStyle = false;
      // display list 缓存：{ styleResult, layoutResult, ops }，仅静态/滚动等不变结构的重绘命中
      this._dlCache = null;
      this._refreshScheduled = false;
      this._hoverElement = null;
      this._fonts = new Set();
      this._fontKeys = new Set();
      this._sandboxBusy = false;
      // 过渡运行时状态：presented 记录当前视觉值（动画中的值），anims 记录进行中的动画
      this._transitionPresented = new Map();
      this._transitionAnims = new Map();
      this._transitionRAF = null;
      this.jsEnabled = true;
      this._navigationGen = 0;
      this._resourceControllers = new Set();
      this._loading = false;
      this._requestMethod = 'GET';
      this._requestBody = null;
      this._requestHeaders = {};
      this._listeners = [];
      this._inputSamples = [];
      this._frameGeneration = 0;
      this._fallbackUsed = false;
      this.invalidation = new global.Aurora.Invalidation(this);
      this.textInput = new global.Aurora.TextInput.Adapter(this);
      this.timeline = new global.Aurora.Timeline.Runtime(this);

      this.onUpdate = options && options.onUpdate || function () {};
      this.onLog = options && options.onLog || function () {};
      this.onFormSubmit = options && options.onFormSubmit || null;
      this.onDocumentReady = options && options.onDocumentReady || null;
      // 页面脚本申请定位 / 摄像头 / 麦克风 / 通知时调用，返回 boolean 或 Promise<boolean>
      this.onPermissionRequest = options && options.onPermissionRequest || null;
      // 用户脚本请求打开标签页 / 通知等宿主能力时回调外壳；脚本不能直接调用原生对象
      this.onUserScriptRequest = options && options.onUserScriptRequest || null;

      // 沙箱存储桥：页面脚本的 localStorage / sessionStorage / cookie 按 origin 落到宿主存储
      this._sandboxIframe = null;
      this._sandboxOrigin = null;
      // 标签关闭后置为 true：rAF / 定时器 / 消息回调据此直接返回，避免操作已销毁的画布
      this._destroyed = false;
      this._dormant = false;
      // M3：原生 QuickJS 页面脚本运行时（默认关闭，不影响 M2 渲染路径）
      this._pageScriptEnabled = !!(typeof window !== 'undefined' && window.__auroraNativePageScript);
      this._pageScriptDocId = null;
      this._pageScriptUrl = '';
      this._pageScriptSources = [];
      this._pageScriptSeq = 0;
      this._pageScriptCallbacks = Object.create(null);
      // M3-03：内核侧 DOM 桥。页面脚本（QuickJS）经原生同步通道调用 window.__auroraDomBridge.call，
      // 在 engine.doc 上以不透明整数句柄操作节点；currentDocId 守卫跨文档/失效句柄。
      this._domBridge = { currentDocId: null, maps: new Map() };
      if (typeof window !== 'undefined') {
        const self = this;
        window.__auroraDomBridge = {
          call: function (docId, op, args) {
            const eng = (window.AuroraApp && window.AuroraApp.engine) || self;
            return eng._domCall(docId, op, args);
          }
        };
      }
      if (typeof window !== 'undefined' && window.addEventListener) {
        const self = this;
        this._messageListener = function (ev) {
          if (self._destroyed) return;
          if (!self._sandboxIframe || ev.source !== self._sandboxIframe.contentWindow) return;
          const d = ev.data;
          if (!d) return;
          // 页面脚本申请定位 / 摄像头 / 麦克风 / 通知：交给宿主界面询问，决定回传沙箱
          if (d.__auroraPermission === 1) {
            if (typeof d.id === 'string' && self._sandboxOrigin) self._answerPermission(d);
            return;
          }
          if (d.__auroraUserscript === 1) {
            if (typeof self.onUserScriptRequest === 'function') {
              try { self.onUserScriptRequest(String(d.action || ''), d); }
              catch (e) { self.log('warn', '用户脚本宿主请求失败: ' + (e && e.message || e)); }
            }
            return;
          }
          if (d.__auroraStorage !== 1 || !self._sandboxOrigin) return;
          self.saveOriginValue(self._sandboxOrigin, d.kind, d.key, d.value);
        };
        window.addEventListener('message', this._messageListener);
        // M3：原生侧通过该全局回调回传 eval / diagnostics 结果
        window.__auroraPageScriptReply = function (id, payload) {
          const cb = self._pageScriptCallbacks[id];
          if (cb) { delete self._pageScriptCallbacks[id]; cb.resolve(payload); }
        };
      }

      // 沙箱内的 fetch 代理回父页面（父页面的 fetch 已被原生桥接管）
      if (typeof window !== 'undefined' && !window.__auroraProxyFetch) {
        window.__auroraProxyFetch = function (input, init) {
          return window.fetch(input, init);
        };
      }

      this.setupCanvas();
      this.bindEvents();
      this.probeWasmBackend();
    }

    /**
     * 探测 C++/WASM 内核是否可用。
     * 只更新状态，不改变当前渲染路径；加载失败时保持纯 JS，页面行为不变。
     */
    probeWasmBackend() {
      const bridge = typeof global !== 'undefined' ? global.AuroraKernel : null;
      if (!bridge || typeof bridge.load !== 'function') {
        this.wasmStatus = 'unavailable';
        return;
      }
      const self = this;
      bridge.load().then(function (state) {
        if (self._destroyed) return;
        self.wasmStatus = state.status;
        // 仅当 C++ 布局真正实现后才切换后端，避免出现「声称 wasm 实际仍走 JS」
        if (state.status === 'ready' && state.layoutReady) {
          self.backend = 'wasm';
        }
        self.log('info', '内核后端：' + self.backend +
          (state.version ? '（wasm ABI ' + state.version + '）' : ''));
      });
    }

    setJavaScriptEnabled(on) {
      this.jsEnabled = !!on;
      this.log('info', '站点脚本执行：' + (this.jsEnabled ? '已启用' : '已关闭'));
    }

    /* ---------------- M3 页面脚本运行时 ---------------- */

    _pageScriptPost(action, payload) {
      if (!this._pageScriptEnabled || this._destroyed) return null;
      const handler = typeof window !== 'undefined' && window.webkit &&
        window.webkit.messageHandlers && window.webkit.messageHandlers.auroraPageScript;
      if (!handler) return null;
      try { handler.postMessage(Object.assign({ action: action }, payload || {})); }
      catch (e) { return null; }
      return true;
    }

    _pageScriptCall(action, payload, timeoutMs) {
      return new Promise((resolve) => {
        if (!this._pageScriptEnabled || this._destroyed) { resolve(null); return; }
        const id = 'ps' + (++this._pageScriptSeq);
        const timer = setTimeout(() => {
          delete this._pageScriptCallbacks[id];
          resolve(null);
        }, timeoutMs || 2000);
        this._pageScriptCallbacks[id] = { resolve: (p) => { clearTimeout(timer); resolve(p); } };
        if (!this._pageScriptPost(action, Object.assign({ id: id }, payload || {}))) {
          clearTimeout(timer);
          delete this._pageScriptCallbacks[id];
          resolve(null);
        }
      });
    }

    /// 暴露给探针/诊断：查询原生侧 runtime 统计（live/created/released/leaked 与各 runtime 错误分类）
    pageScriptDiagnostics() {
      return this._pageScriptCall('diagnostics', {}, 2000);
    }

    /// 提取原始 HTML 中的内联 <script> 源码；带 src 的外链脚本暂不执行（M3-02 如实披露）。
    _extractInlineScripts(html) {
      const out = [];
      if (!html) return out;
      const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
      let m;
      while ((m = re.exec(html))) {
        const attrs = m[1] || '';
        if (/\bsrc\s*=/.test(attrs)) continue;
        const src = m[2];
        if (src && src.trim()) out.push(src);
      }
      return out;
    }

    /// 为当前文档创建 runtime（先释放上一个文档的），并执行本文档的内联脚本。
    _pageScriptOnDocument(url) {
      if (!this._pageScriptEnabled) return;
      if (this._pageScriptDocId) this._pageScriptPost('release', { docId: this._pageScriptDocId });
      const oldId = this._pageScriptDocId;
      const newId = 'doc-' + (this._docGen || 0) + '-' + Date.now();
      this._pageScriptDocId = newId;
      this._pageScriptUrl = url || '';
      // DOM 桥切换到新文档：旧文档句柄图在此丢弃，旧句柄随后访问会因 docId 不匹配被拒绝。
      this._domBridge.currentDocId = newId;
      if (oldId) this._domBridge.maps.delete(oldId);
      this._domBridge.maps.delete(newId);
      this._pageScriptPost('create', { docId: newId, url: this._pageScriptUrl, heapMB: 32 });
      const sources = this._pageScriptSources;
      for (let i = 0; i < sources.length; i++) {
        // 页面脚本每次 DOM 访问都是一次同步主线程往返，100ms 预算在冷启动/多操作脚本下不够，
        // 会被中断导致只执行一半；页面脚本预算放宽到 1000ms（批量合并见 M3-05，资源上限见 M3-09）。
        this._pageScriptPost('eval', { docId: newId, source: sources[i], budgetMs: 1000 });
      }
    }

    _pageScriptReleaseCurrent() {
      if (!this._pageScriptEnabled) return;
      if (this._pageScriptDocId) {
        this._pageScriptPost('release', { docId: this._pageScriptDocId });
        this._domBridge.maps.delete(this._pageScriptDocId);
        this._pageScriptDocId = null;
      }
      this._domBridge.currentDocId = null;
    }

    /* ---------------- M3-03 内核 DOM 桥 ---------------- */
    // 页面脚本经原生同步通道调用 window.__auroraDomBridge.call(docId, op, args)。
    // 这里操作 engine.doc，以不透明整数句柄映射节点；变更映射到失效合并，下帧 refresh 重算。

    _domCall(docId, op, args) {
      const db = this._domBridge;
      if (db.currentDocId !== docId) {
        return JSON.stringify({ ok: false, error: 'document not active: ' + docId +
          ' (current=' + db.currentDocId + ')' });
      }
      if (!this.doc) return JSON.stringify({ ok: false, error: 'no document loaded' });
      const map = this._domMapFor(docId);
      try {
        const value = this._domDispatch(map, op, args || {});
        return JSON.stringify({ ok: true, value: value });
      } catch (e) {
        return JSON.stringify({ ok: false, error: String((e && e.message) || e) });
      }
    }

    _domMapFor(docId) {
      let m = this._domBridge.maps.get(docId);
      if (!m) {
        m = { handles: new Map(), nodeToHandle: new Map(), next: 0 };
        this._domBridge.maps.set(docId, m);
      }
      return m;
    }

    _domHandleFor(map, node) {
      if (node == null) return null;
      let h = map.nodeToHandle.get(node);
      if (h == null) {
        h = ++map.next;
        map.nodeToHandle.set(node, h);
        map.handles.set(h, node);
      }
      return h;
    }

    _domNodeFor(map, h) {
      if (h == null) throw new Error('null handle');
      const n = map.handles.get(h);
      if (!n) throw new Error('invalid handle ' + h);
      return n;
    }

    /// 前序收集：includeScope 时含 scope 自身；predicate 命中的节点按文档序返回。
    _domCollect(scope, predicate, includeScope) {
      const out = [];
      const stack = [];
      const kids = (scope && scope.children) || [];
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      if (includeScope && predicate(scope)) out.push(scope);
      while (stack.length) {
        const n = stack.pop();
        if (predicate(n)) out.push(n);
        const c = n.children;
        if (c) for (let i = c.length - 1; i >= 0; i--) stack.push(c[i]);
      }
      return out;
    }

    _domMatches(el, selectorText) {
      const S = Aurora.Selector;
      if (!S || !el || el.nodeType !== 1) return false;
      let list;
      try { list = S.parseList(selectorText); } catch (e) { return false; }
      if (!Array.isArray(list)) list = [list];
      const state = this.state || {};
      for (let i = 0; i < list.length; i++) {
        if (list[i] && S.matches(el, list[i], state)) return true;
      }
      return false;
    }

    _domTextContent(node) {
      if (!node) return '';
      if (node.nodeType === 3) return node.data || '';
      if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return '';
      let out = '';
      const kids = node.children || [];
      for (let i = 0; i < kids.length; i++) out += this._domTextContent(kids[i]);
      return out;
    }

    _domDetach(node) {
      const p = node && node.parent;
      if (!p || !p.children) return;
      const idx = p.children.indexOf(node);
      if (idx >= 0) p.children.splice(idx, 1);
      node.parent = null;
    }

    /// 变更 → 失效合并：M3-03 统一请求 style 级（refresh 重算样式+布局+绘制）以保证正确，
    /// M3-05 会按结构/属性/文本降级并批量合并。
    _domMutated(node, kind) {
      if (this._destroyed) return;
      const inv = this.invalidation;
      if (kind === 'structure') inv.bump('structure');
      inv.bump('style');
      const el = (node && node.nodeType === 1) ? node : (this.doc && this.doc.body);
      inv.request('style', el, 'dom-' + kind);
    }

    _domDispatch(map, op, a) {
      const H = global.Aurora.HTML;
      switch (op) {
        case 'getDocument':
          return this._domHandleFor(map, this.doc);
        case 'getDocumentElement':
          return this._domHandleFor(map, this.doc.documentElement);
        case 'getBody':
          return this._domHandleFor(map, this.doc.body);
        case 'getHead':
          return this._domHandleFor(map, this.doc.head);

        case 'getElementById': {
          const id = String(a.id || '');
          const hit = this._domCollect(this.doc, function (n) {
            return n.nodeType === 1 && (n.id === id || n.attributes && n.attributes.id === id);
          }, false)[0];
          return this._domHandleFor(map, hit || null);
        }

        case 'querySelector': {
          const scope = this._domNodeFor(map, a.handle);
          const hit = this._domCollect(scope, (n) => n.nodeType === 1 && this._domMatches(n, a.selector), false)[0];
          return this._domHandleFor(map, hit || null);
        }
        case 'querySelectorAll': {
          const scope = this._domNodeFor(map, a.handle);
          const hits = this._domCollect(scope, (n) => n.nodeType === 1 && this._domMatches(n, a.selector), false);
          return hits.map((n) => this._domHandleFor(map, n));
        }
        case 'getElementsByTagName': {
          const scope = this._domNodeFor(map, a.handle);
          const tag = String(a.tag || '').toLowerCase();
          const hits = this._domCollect(scope, (n) => n.nodeType === 1 && (n.tagName || '').toLowerCase() === tag, false);
          return hits.map((n) => this._domHandleFor(map, n));
        }

        case 'getChildNodes': {
          const n = this._domNodeFor(map, a.handle);
          return (n.children || []).map((c) => this._domHandleFor(map, c));
        }
        case 'getChildElements': {
          const n = this._domNodeFor(map, a.handle);
          return (n.children || []).filter((c) => c.nodeType === 1).map((c) => this._domHandleFor(map, c));
        }
        case 'getParent': {
          const n = this._domNodeFor(map, a.handle);
          return this._domHandleFor(map, n.parent || null);
        }
        case 'getFirstChild': {
          const n = this._domNodeFor(map, a.handle);
          return this._domHandleFor(map, (n.children && n.children[0]) || null);
        }
        case 'getLastChild': {
          const n = this._domNodeFor(map, a.handle);
          const c = n.children || [];
          return this._domHandleFor(map, c.length ? c[c.length - 1] : null);
        }
        case 'getNextSibling': {
          const n = this._domNodeFor(map, a.handle);
          const p = n.parent;
          if (!p || !p.children) return null;
          const idx = p.children.indexOf(n);
          return this._domHandleFor(map, (idx >= 0 && p.children[idx + 1]) || null);
        }
        case 'getPreviousSibling': {
          const n = this._domNodeFor(map, a.handle);
          const p = n.parent;
          if (!p || !p.children) return null;
          const idx = p.children.indexOf(n);
          return this._domHandleFor(map, (idx > 0 && p.children[idx - 1]) || null);
        }

        case 'getProperty': {
          const n = this._domNodeFor(map, a.handle);
          switch (a.name) {
            case 'nodeType': return n.nodeType;
            case 'nodeName': return n.nodeName || '';
            case 'tagName': return (n.tagName || '').toUpperCase();
            case 'data': return n.data || '';
            default: return null;
          }
        }
        case 'getAttribute': {
          const n = this._domNodeFor(map, a.handle);
          if (n.nodeType !== 1) return null;
          const v = (n.attributes || {})[a.name];
          return (v == null) ? null : String(v);
        }
        case 'setAttribute': {
          const n = this._domNodeFor(map, a.handle);
          if (n.nodeType !== 1) throw new Error('setAttribute on non-element');
          n.attributes = n.attributes || {};
          n.attributes[a.name] = String(a.value);
          if (a.name === 'id') n.id = String(a.value);
          if (a.name === 'class') n.classes = String(a.value).split(/\s+/).filter(Boolean);
          this._domMutated(n, 'attribute');
          return true;
        }
        case 'removeAttribute': {
          const n = this._domNodeFor(map, a.handle);
          if (n.nodeType !== 1) throw new Error('removeAttribute on non-element');
          if (n.attributes) delete n.attributes[a.name];
          if (a.name === 'id') n.id = '';
          if (a.name === 'class') n.classes = [];
          this._domMutated(n, 'attribute');
          return true;
        }

        case 'getTextContent': {
          const n = this._domNodeFor(map, a.handle);
          return this._domTextContent(n);
        }
        case 'setTextContent': {
          const n = this._domNodeFor(map, a.handle);
          if (n.nodeType === 3) {
            n.data = String(a.data);
          } else {
            n.children = [];
            if (a.data != null && a.data !== '') {
              const t = H.createText(String(a.data));
              t.parent = n;
              n.children.push(t);
            }
          }
          this._domMutated(n, n.nodeType === 3 ? 'text' : 'structure');
          return true;
        }
        case 'setTextData': {
          const n = this._domNodeFor(map, a.handle);
          if (n.nodeType !== 3) throw new Error('setTextData on non-text');
          n.data = String(a.data);
          this._domMutated(n, 'text');
          return true;
        }

        case 'appendChild': {
          const parent = this._domNodeFor(map, a.parent);
          const child = this._domNodeFor(map, a.child);
          this._domDetach(child);
          child.parent = parent;
          parent.children = parent.children || [];
          parent.children.push(child);
          this._domMutated(parent, 'structure');
          return true;
        }
        case 'insertBefore': {
          const parent = this._domNodeFor(map, a.parent);
          const child = this._domNodeFor(map, a.child);
          const ref = a.ref == null ? null : this._domNodeFor(map, a.ref);
          this._domDetach(child);
          child.parent = parent;
          parent.children = parent.children || [];
          if (ref == null) {
            parent.children.push(child);
          } else {
            const idx = parent.children.indexOf(ref);
            if (idx < 0) parent.children.push(child);
            else parent.children.splice(idx, 0, child);
          }
          this._domMutated(parent, 'structure');
          return true;
        }
        case 'removeChild': {
          const parent = this._domNodeFor(map, a.parent);
          const child = this._domNodeFor(map, a.child);
          if (child.parent !== parent) throw new Error('removeChild: child not in parent');
          this._domDetach(child);
          this._domMutated(parent, 'structure');
          return true;
        }

        case 'createElement': {
          const el = H.createElement(String(a.tag || 'div').toLowerCase(), {});
          return this._domHandleFor(map, el);
        }
        case 'createTextNode': {
          const t = H.createText(String(a.data == null ? '' : a.data));
          return this._domHandleFor(map, t);
        }

        default:
          throw new Error('unknown dom op: ' + op);
      }
    }

    /* ---------------- 画布 ---------------- */

    setupCanvas() {
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, this.perf.quality.dpr));
      this.dpr = dpr;
      const w = this.viewport.width;
      const h = this.viewport.height;
      [this.canvas, this.overlay].forEach(function (c) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        c.style.width = w + 'px';
        c.style.height = h + 'px';
      });
      this.overlay.style.pointerEvents = 'none';
    }

    setViewport(width, height) {
      const nextWidth = Math.round(width);
      const nextHeight = Math.round(height);
      const changed = this.viewport.width !== nextWidth || this.viewport.height !== nextHeight;
      if (!changed) return;
      const oldH = this.viewport.height;
      const ratioY = oldH ? this.scrollY / Math.max(1, this.docHeight || oldH) : 0;
      this.viewport.width = nextWidth;
      this.viewport.height = nextHeight;
      global.Aurora.Paint.clearMeasureCache();
      if (this._dormant) return;
      this.setupCanvas();
      if (this.doc) this.refresh({ scrollRatio: ratioY });
    }

    setViewportWidth(width) {
      this.setViewport(width, this.viewport.height);
    }

    /** 后台标签仅保留文档与交互状态，释放像素画布、图片、布局结果和绘制缓存 */
    setDormant(on) {
      const dormant = !!on;
      if (this._destroyed || this._dormant === dormant) return;
      this._dormant = dormant;
      if (dormant) {
        this.setActive(false);
        this._pageScriptReleaseCurrent();
        this._suppressRefresh = false;
        this._dlCache = null;
        this.layoutResult = null;
        this._committedLayout = null;
        this.styleResult = null;
        this.stopCaretBlink();
        if (this._relayoutTimer) clearTimeout(this._relayoutTimer);
        this._relayoutTimer = null;
        this._relayoutScheduled = false;
        this.images.forEach(function (img) { img.onload = null; img.onerror = null; });
        this.images = new Map();
        global.Aurora.Paint.clearMeasureCache();
        [this.canvas, this.overlay, this.measureCanvas].forEach(function (c) {
          c.width = 1;
          c.height = 1;
        });
      } else {
        this.setupCanvas();
        this.setActive(true);
        if (this.doc) {
          // M3：恢复时重建页面脚本 runtime，从当前文档继续
          if (this._pageScriptEnabled && !this._pageScriptDocId) this._pageScriptOnDocument(this.url);
          this.refresh();
          this.preloadImages();
        }
      }
    }

    maxScrollY() {
      if (!this.layoutResult) return 0;
      return Math.max(0, this.layoutResult.docHeight - this.viewport.height);
    }

    /* ---------------- 日志 / 更新 ---------------- */

    log(level, message) {
      const entry = { time: new Date(), level: level, message: message };
      this.logs.push(entry);
      if (this.logs.length > 200) this.logs.shift();
      this.onLog(entry);
    }

    emitUpdate(light) {
      if (this._destroyed) return;
      if (global.AuroraShell && typeof global.AuroraShell.historySync === 'function') {
        global.AuroraShell.historySync(this.shellState());
      }
      this.onUpdate(this, light ? { light: true } : null);
    }

    shellState() {
      return { url: this.url, title: this.title, canGoBack: this.canGoBack(),
        canGoForward: this.canGoForward(), loading: this._loading, method: this._requestMethod,
        failed: !!this._loadError, documentGeneration: this.docGen,
        scrollX: this.scrollX, scrollY: this.scrollY };
    }

    beginNavigation() {
      this.captureHistory();
      this._navigationGen++;
      this._resourceControllers.forEach(function (controller) { controller.abort(); });
      this._resourceControllers.clear();
      this._sheetCache = new Map();
      this.invalidation.cancel(true);
      this.textInput.blur();
      this.closeSelect();
      this.stopCaretBlink();
      this.invalidation.cancel(true);
      this._pressedElement = null;
      this.cancelProgressivePaint();
      this._loading = true;
      this._loadError = null;
      return this._navigationGen;
    }

    fetchResource(url, options) {
      const init = Object.assign({}, options || {});
      const controller = new AbortController();
      init.signal = controller.signal;
      this._resourceControllers.add(controller);
      return fetch(url, init).then(async (response) => {
        // 读取正文也属于请求生命周期，导航取消后不可再提交。
        const text = await response.text();
        return { ok: response.ok, status: response.status, statusText: response.statusText,
          url: response.url || url, headers: response.headers, text: function () { return Promise.resolve(text); } };
      }).finally(() => this._resourceControllers.delete(controller));
    }

    /* ---------------- 加载 ---------------- */

    async load(html, url, options) {
      const opts = options || {};
      const nav = opts.navigationGeneration != null ? opts.navigationGeneration : this.beginNavigation();
      if (this._destroyed || nav !== this._navigationGen) return;
      this._requestMethod = opts.method || 'GET';
      this._requestBody = opts.body || null;
      this._requestHeaders = opts.headers || {};
      const t0 = performance.now();
      const base = /^https?:/i.test(url) ? url : location.href;
      this.stats.userscripts = this._userscriptsFor(url).length;
      // M3：从原始 HTML 提取内联脚本，待文档应用后交由原生 QuickJS 执行
      if (this._pageScriptEnabled) this._pageScriptSources = this._extractInlineScripts(html);
      // 轻量时间线：排查首屏/沙箱耗时的顺序问题（探针可读）
      this._progTrace = [];
      const self0 = this;
      this._progMark = function (name) {
        self0._progTrace.push(name + ':' + Math.round(performance.now() - t0));
      };
      this.stats.firstPaint = 0;

      // 站点脚本沙箱要等 DOM 稳定（通常 1~3s），期间可先并行预取外链样式表，
      // 让网络耗时与沙箱等待重叠，显著缩短首屏时间
      this.prefetchStylesheets(html, base);

      let sandboxWait = 0;

      if (!opts._sandboxed && this.shouldExecuteScripts(url, html)) {
        // 渐进首屏：先把静态 HTML 画出来，再跑脚本沙箱。
        // 两者串行而非并行——并行时首屏渲染的长任务会把沙箱的"静默检测"误判为
        // DOM 已稳定（实测百度只序列化出 31 个节点），还会互相拖慢到 2 倍耗时
        const firstPaintT0 = performance.now();
        await this.applyDocument(html, url, {
          pushHistory: false,
          light: true,
          sheetsTimeout: 600,
          navigationGeneration: nav
        });
        if (this._destroyed || nav !== this._navigationGen) return;
        this.stats.firstPaint = performance.now() - firstPaintT0;
        this._progMark('static-end');

        // 静态版即将被脚本结果替换：这期间收到的样式/字体/图片回调不必再整页重绘，
        // 否则每次回调都要占用主线程几百毫秒，还会拖慢沙箱的稳定性判断
        this._suppressRefresh = true;

        const sandboxT0 = performance.now();
        this._progMark('sandbox-start');
        const rendered = await this.executeInSandbox(html, url);
        if (this._destroyed || nav !== this._navigationGen) return;
        sandboxWait = performance.now() - sandboxT0;
        this._progMark('sandbox-end');
        if (rendered && rendered.html) html = rendered.html;
      }

      if (this._destroyed || nav !== this._navigationGen) return;
      await this.applyDocument(html, url, { pushHistory: opts.pushHistory, navigationGeneration: nav, state: opts.state });
      if (this._destroyed || nav !== this._navigationGen) return;
      this._loading = false;
      this._progMark('final-end');
      this.stats.sandbox = sandboxWait;
      this.stats.load = performance.now() - t0;
      this.emitUpdate();
      this.notifyDocumentReady();
    }

    /** 应用一份 HTML：解析 → 样式 → 布局 → 绘制 → 通知外壳 */
    async applyDocument(html, url, options) {
      const opts = options || {};
      const t0 = performance.now();
      // 标签已关闭：放弃后续解析/布局，避免操作已销毁的画布
      if (this._destroyed || (opts.navigationGeneration != null && opts.navigationGeneration !== this._navigationGen)) return;
      const nav = this._navigationGen;
      this._suppressRefresh = false;
      this.textInput.blur();
      this.invalidation.cancel(true);
      this.invalidation.bump('structure');
      this.timeline.reset();
      // 新文档不得沿用旧文档的已提交命中几何
      this._committedLayout = null;

      this.images.forEach(function (image) { image.onload = null; image.onerror = null; });
      this.images = new Map();
      this.source = html;
      this.url = url;
      this.baseURL = /^https?:/i.test(url) ? url : location.href;
      // 文档代次：渐进渲染时旧文档迟到的样式回调不应写入新文档
      this._docGen = (this._docGen || 0) + 1;
      this.docGen = this._docGen;
      // 新文档重新调度自己的 @font-face：旧文档（含静态首屏）迟到的字体加载会被
      // registerFontFaces 里的 generation 守卫丢弃。若不重置 _fontKeys，终态文档的
      // registerFontFaces 会因 key 已存在而跳过调度 → 字体永不注册、测量缓存不刷新、
      // 重绘不触发 → 图标/角标持续显示豆腐块。慢字体（多标签争抢）下必现。
      this._fontKeys = new Set();
      this._fonts = new Set();
      // M3：非渐进首屏的文档才创建页面脚本 runtime，避免静态首屏与终态各建一个
      if (this._pageScriptEnabled && !opts.light) this._pageScriptOnDocument(this.url);
      this.cancelProgressivePaint();
      const htmlT0 = performance.now();
      this.doc = global.Aurora.HTML.parse(html);
      global.Aurora.Forms.initialize(this.doc);
      if (opts.state && opts.state.controls) global.Aurora.Forms.restore(this.doc, opts.state.controls);
      const baseElement = this.findTag(this.doc, 'base');
      if (baseElement && baseElement.attributes.href) {
        try { this.baseURL = new URL(baseElement.attributes.href, this.baseURL).href; } catch (e) { /* ignore */ }
      }
      this.stats.htmlParse = performance.now() - htmlT0;
      this.sheets = [];
      this._forcedReveal = false;
      this._pendingSheets = 0;
      this._stalledSheets = 0;
      this.scrollX = 0;
      this.scrollY = 0;
      this.state = { hover: new Set(), focus: null, active: null };
      this.focusElement = null;
      this.selectedElement = null;
      this.stopCaretBlink();
      this.resetTransitions();

      const docStylesT0 = performance.now();
      this.collectDocumentStyles();
      this.stats.docStyles = performance.now() - docStylesT0;
      this.stats.parse = performance.now() - t0;
      this.stats.nodes = this.countNodes(this.doc);

      // 与浏览器一致：先拿到外链样式再首次布局，避免首屏无样式
      const links = this.collectStylesheetLinks();
      const sheetT0 = performance.now();
      if (links.length) await this.loadExternalSheets(links, opts.sheetsTimeout);
      if (this._destroyed || nav !== this._navigationGen) return;
      this.stats.sheets = performance.now() - sheetT0;

      this.title = this.extractTitle();
      if (opts.state) this.restoreViewState(opts.state);
      this.refresh();
      if (opts.state) { this.restoreViewState(opts.state); this.paint(); }

      this.preloadImages();

      if (opts.pushHistory !== false) this.pushHistory();

      this.updateAddress();
      this.emitUpdate(opts.light);
    }

    /* ---------------- 站点脚本沙箱 ---------------- */

    _userscriptsFor(url) {
      const bridge = global.AuroraUserScripts;
      if (!bridge || typeof bridge.list !== 'function' || typeof bridge.matchScripts !== 'function') return [];
      try { return bridge.matchScripts(bridge.list(), String(url || '')); }
      catch (e) { return []; }
    }

    shouldExecuteScripts(url, html) {
      if (!this.jsEnabled) return false;
      if (typeof document === 'undefined' || !document.body) return false;
      if (!/^https?:\/\//i.test(String(url || ''))) return false;
      return /<script[\s>]/i.test(String(html || '')) || this._userscriptsFor(url).length > 0;
    }

    /**
     * 优先用 srcdoc 沙箱执行站点脚本：HTML 已在手，无需二次导航，
     * 一般 1.5~2s 就能产出稳定 DOM；而真实 URL iframe 要重新 DNS/TLS 取页
     * （冷启动实测 2.4s 以上），且大量站点带 X-Frame-Options / CSP 根本嵌不进去。
     * 仅当 srcdoc 没产出有效 DOM 时，再回退到真实 URL iframe 换取正确的 origin。
     */
    executeInSandbox(html, url) {
      if (this._sandboxBusy) return Promise.resolve(null);
      this._sandboxBusy = true;
      const self = this;
      this.stats.sandboxMode = 'srcdoc';
      return this.executeInSrcdocSandbox(html, url).then(function (result) {
        if (result && result.html && result.html.length > 400) {
          self.log('info', '脚本沙箱渲染完成：' + result.html.length + ' 字节');
          return result;
        }
        self.stats.sandboxMode = 'url';
        return self.executeUrlSandbox(url).then(function (urlResult) {
          if (urlResult && urlResult.html && urlResult.html.length > 400) return urlResult;
          return result || null;
        }, function () { return result || null; });
      });
    }

    /** 真实 URL iframe：由 WebKit 执行站点脚本，再用 postMessage 取回序列化 DOM */
    executeUrlSandbox(url) {
      const self = this;
      return new Promise(function (resolve) {
        let iframe = null;
        let finished = false;
        let hardTimer = null;
        let pollTimer = null;
        let noResponseTimer = null;
        let lastLen = -1;
        let lastHtml = '';
        let lastTitle = '';
        let stable = 0;
        const started = performance.now();
        const token = 'sd' + Math.random().toString(36).slice(2);
        const mark = function (name) { if (self._progMark) self._progMark('url.' + name); };

        function cleanup() {
          window.removeEventListener('message', onMessage);
          if (hardTimer) clearTimeout(hardTimer);
          if (pollTimer) clearTimeout(pollTimer);
          if (noResponseTimer) clearTimeout(noResponseTimer);
          try { if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch (e) { /* ignore */ }
          if (self._sandboxCleanup === cleanup) self._sandboxCleanup = null;
        }
        // 标签关闭时由 destroy() 调用，立即停掉沙箱轮询与 iframe
        self._sandboxCleanup = cleanup;
        function done(result) {
          if (finished) return;
          finished = true;
          mark(result ? 'resolve-ok' : 'resolve-null');
          cleanup();
          resolve(result);
        }
        function onMessage(e) {
          const d = e.data;
          if (!d || d.type !== 'aurora-dom-result' || d.id !== token) return;
          if (!d.html || d.html.length <= 200) return;
          const len = d.html.length;
          if (lastLen >= 0 && Math.abs(len - lastLen) < Math.max(80, len * 0.02)) stable++;
          else stable = 0;
          lastLen = len;
          lastHtml = d.html;
          lastTitle = d.title || '';
          mark('msg');
          // DOM 连续两次长度接近，且已运行一段时间，视为稳定
          if ((stable >= 1 && performance.now() - started > 1200) || performance.now() - started > 7000) {
            done({ html: d.html, title: lastTitle });
          }
        }
        window.addEventListener('message', onMessage);

        try {
          iframe = document.createElement('iframe');
          iframe.setAttribute('aria-hidden', 'true');
          iframe.style.cssText =
            'position:fixed;left:-16000px;top:0;width:1280px;height:900px;border:0;opacity:0;pointer-events:none;z-index:-1;';
          iframe.src = url;
          document.body.appendChild(iframe);
          mark('iframe');
        } catch (e) {
          done(null);
          return;
        }

        iframe.addEventListener('load', function () {
          // load 可能被图片等子资源拖到 1s 之后，这里只补一次即时采样；
          // 实际轮询从 iframe 创建就开始，避免干等 load 事件
          request();
        });

        // 若站点被 X-Frame-Options / CSP frame-ancestors 拦截，则永远收不到回包。
        // 冷启动下正常站点首次回包也可能要 2s 以上（DNS/TLS + 站点脚本启动），
        // 因此窗口给到 2.6s，兼顾「被拦截站点」与「慢站点」
        noResponseTimer = setTimeout(function () {
          if (lastLen < 0) { mark('no-response'); done(null); }
        }, 2600);

        // 从创建开始按节奏采样：DOM 连续两次长度接近且已运行一段时间即完成
        const delays = [400, 500, 500, 600, 400, 400, 400, 400, 500, 600];
        let requestIndex = 0;
        function request() {
          if (finished) return;
          try {
            iframe.contentWindow.postMessage({ type: 'aurora-serialize-dom', id: token }, '*');
          } catch (e) { /* ignore */ }
          requestIndex++;
          if (requestIndex < delays.length && !finished) {
            pollTimer = setTimeout(request, delays[requestIndex - 1]);
          }
        }
        pollTimer = setTimeout(request, delays[0]);

        // 页面可能被 X-Frame-Options / CSP 拦截，或者一直不触发 load
        hardTimer = setTimeout(function () {
          done(lastHtml ? { html: lastHtml, title: lastTitle } : null);
        }, 8000);
      });
    }

    /** 回退方案：同源 srcdoc 沙箱（无正确 origin，但可在无法 iframe 嵌入时仍执行脚本） */
    executeInSrcdocSandbox(html, url) {
      const self = this;
      return new Promise(function (resolve) {
        let iframe = null;
        let finished = false;
        let hardTimer = null;
        let pollTimer = null;
        let observer = null;
        let lastMutation = 0;
        let started = performance.now();

        // 标签关闭时由 destroy() 调用，停掉 srcdoc 沙箱的定时器与观察器
        const cleanup = function () {
          if (hardTimer) clearTimeout(hardTimer);
          if (pollTimer) clearTimeout(pollTimer);
          try { if (observer) observer.disconnect(); } catch (e) { /* ignore */ }
          try { if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch (e) { /* ignore */ }
          if (self._sandboxCleanup === cleanup) self._sandboxCleanup = null;
        };
        self._sandboxCleanup = cleanup;

        function done(ok) {
          if (finished) return;
          finished = true;
          self._sandboxBusy = false;
          if (hardTimer) clearTimeout(hardTimer);
          if (pollTimer) clearTimeout(pollTimer);
          try { if (observer) observer.disconnect(); } catch (e) { /* ignore */ }
          let result = null;
          if (ok && iframe && iframe.contentDocument) {
            const bd = iframe.contentDocument.body;
            // 空 body 视为沙箱未产出（脚本报错/被拦截），交给 URL 沙箱兜底
            const meaningful = bd && (bd.childElementCount > 0 ||
              String(bd.textContent || '').trim().length > 40);
            if (meaningful) {
              try {
                result = self.serializeSandboxDocument(iframe.contentDocument, url);
              } catch (e) {
                self.log('warn', '脚本沙箱序列化失败: ' + e.message);
                result = null;
              }
            }
          }
          try { if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch (e) { /* ignore */ }
          if (self._sandboxIframe === iframe) {
            self._sandboxIframe = null;
            self._sandboxOrigin = null;
          }
          if (self._sandboxCleanup === cleanup) self._sandboxCleanup = null;
          if (result) self.log('info', '脚本沙箱渲染完成：' + result.html.length + ' 字节');
          else self.log('warn', '脚本沙箱未产出结果，回退到静态 HTML');
          resolve(result);
        }

        try {
          iframe = document.createElement('iframe');
          // allow-same-origin 让父页面可以读取并序列化脚本执行后的 DOM
          iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
          iframe.setAttribute('aria-hidden', 'true');
          iframe.style.cssText =
            'position:fixed;left:-16000px;top:0;width:1280px;height:900px;border:0;opacity:0;pointer-events:none;z-index:-1;';
          document.body.appendChild(iframe);
        } catch (e) {
          self._sandboxBusy = false;
          resolve(null);
          return;
        }

        const win = iframe.contentWindow;
        const doc = iframe.contentDocument;
        if (!win || !doc) { done(false); return; }

        // 记录本次沙箱的 origin 与 iframe，用于接收存储写回
        const sandboxOrigin = self.storageOrigin(url);
        self._sandboxIframe = iframe;
        self._sandboxOrigin = sandboxOrigin;
        const storageSeed = self.readOriginStore(sandboxOrigin);

        // 目标文档的相对地址解析到目标站点；fetch 代理回父页面原生桥
        try {
          win.fetch = function (input, init) {
            let target = typeof input === 'string' ? input : (input && input.url) || String(input);
            try { target = new URL(target, url).href; } catch (e) { /* ignore */ }
            return window.__auroraProxyFetch(target, init);
          };
        } catch (e) { /* ignore */ }

        const prepared = self.prepareSandboxHTML(html, url, storageSeed);
        // 沙箱网络在途计数（由注入的 net 垫片维护），供沙箱稳定性判断读取
        window.__auroraNetInflight = 0;
        try {
          doc.open();
          doc.write(prepared);
          doc.close();
        } catch (e) {
          self.log('warn', '脚本沙箱写入失败: ' + e.message);
          done(false);
          return;
        }

        // 从写入开始就观察 DOM 变化；不等待 readyState=complete，
        // 否则图片/广告等子资源会把首屏拖慢数秒。DOM 静默 700ms 且已运行 1.2s 即视为稳定
        hardTimer = setTimeout(function () { done(true); }, 7000);
        lastMutation = performance.now();

        function startObserve() {
          const d = iframe.contentDocument;
          if (!d || observer || !d.documentElement) return;
          try {
            const Ctor = iframe.contentWindow.MutationObserver;
            observer = new Ctor(function () { lastMutation = performance.now(); });
            // 只观察结构变化：样式/属性动画造成的噪声不应拖慢首屏
            observer.observe(d.documentElement, {
              childList: true, subtree: true
            });
          } catch (e) { /* ignore */ }
        }

        let lastTick = performance.now();
        // 站点脚本常先清空 SSR 内容再重新挂载（hydrate 失败/懒加载分片），
        // 这段"空壳窗口"内 DOM 是静默的，若照静默判定定稿，序列化出的页面会整页空白。
        // 用轻量结构计数识别这种空壳：原始 HTML 主体足够大、当前 body 却几乎没有节点/文字。
        const rawHTML = String(html || '');
        const bodyIndex = rawHTML.search(/<body[^>]*>/i);
        const bodyChars = bodyIndex >= 0 ? rawHTML.length - bodyIndex : rawHTML.length;
        const expectContent = bodyChars > 8000;
        function looksEmptyShell(d) {
          const b = d && d.body;
          if (!b) return true;
          if (b.getElementsByTagName('*').length >= 8) return false;
          if (String(b.textContent || '').length >= 120) return false;
          return String(b.innerHTML || '').length < 3000;
        }
        function poll() {
          if (finished) return;
          const d = iframe.contentDocument;
          if (!d) return done(false);
          if (!observer) startObserve();
          const now = performance.now();
          // 主线程被长任务占用时（首屏渲染、图片解码等），轮询空档会被误当成
          // "DOM 静默"而提前序列化半成品；这里把被阻塞的时间从静默计时中剔除
          const gap = now - lastTick;
          lastTick = now;
          if (gap > 400) lastMutation = now;
          // 静默 500ms 即视为稳定；带轮播/定时刷新的页面永远不会静默，
          // 因此再加一个 2.2s 上限（首屏内容通常早已就绪，剩余多是无意义的动画重绘）。
          // 两种"假稳定"必须排除：
          // 1) readyState 仍是 loading——同步外链脚本阻塞了 HTML 解析器，
          //    此时 body 只有解析到一半的节点，按静默定稿会得到残缺页面；
          // 2) body 几乎为空壳——站点脚本清空 SSR 内容后尚未重建。
          // 两者最多再等到 6.5s，避免个别挂起资源把首屏无限拖长。
          const settled = (now - lastMutation > 500 && now - started > 1000) || now - started > 2200;
          if (settled) {
            const parsing = d.readyState === 'loading';
            const emptyShell = expectContent && looksEmptyShell(d);
            // 首页的动态区域（登录态、推荐流…）要等站点自己的请求回来才渲染，
            // 网络未静默时再等一等，避免序列化出"半截页面"
            const inflight = window.__auroraNetInflight || 0;
            if ((!parsing && !emptyShell && inflight <= 0) || now - started > 6500) return done(true);
          }
          pollTimer = setTimeout(poll, 150);
        }
        pollTimer = setTimeout(poll, 150);
      });
    }

    /** 为沙箱文档准备 HTML：注入 base、fetch 代理、按 origin 隔离的存储，剥离 CSP / SRI / crossorigin */
    prepareSandboxHTML(html, url, storageSeed) {
      let out = String(html || '');
      out = out.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');
      out = out.replace(/\s(?:integrity|nonce)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      out = out.replace(/\scrossorigin(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi, '');

      const attr = String(url).replace(/[&"]/g, function (c) { return c === '&' ? '&amp;' : '&quot;'; });
      const baseTag = '<base href="' + attr + '">';
      // 按 origin 隔离的 localStorage / sessionStorage / cookie：页面读的是本次快照，
      // 写操作通过 postMessage 回传宿主存储，避免所有站点在 srcdoc 沙箱里共用同一份存储
      const origin = this.storageOrigin(url);
      const shim = this.sandboxStorageShim(storageSeed || this.readOriginStore(origin), origin);
      const patch = this.sandboxNetShim(url);
      const permission = this.sandboxPermissionShim();
      const bridge = global.AuroraUserScripts;
      const matched = this._userscriptsFor(url);
      const pageInfo = { url: url, title: this.title || '', tabId: 1 };
      const startTags = bridge && typeof bridge.injectionTags === 'function'
        ? bridge.injectionTags(matched, url, pageInfo, 'start') : '';
      const endTags = bridge && typeof bridge.injectionTags === 'function'
        ? bridge.injectionTags(matched, url, pageInfo, 'end') : '';
      const inject = baseTag + shim + patch + permission + startTags;

      if (/<head[^>]*>/i.test(out)) {
        out = out.replace(/<head[^>]*>/i, function (m) { return m + inject; });
      } else if (/<html[^>]*>/i.test(out)) {
        out = out.replace(/<html[^>]*>/i, function (m) { return m + '<head>' + inject + '</head>'; });
      } else {
        out = inject + out;
      }
      if (endTags) {
        if (/<\/body\s*>/i.test(out)) out = out.replace(/<\/body\s*>/i, function (m) { return endTags + m; });
        else out += endTags;
      }
      if (matched.length) this.log('info', '已加载 ' + matched.length + ' 个用户脚本');
      return out;
    }

    /** 沙箱里的权限申请：宿主界面询问用户后，把 allow / block 回传给沙箱 */
    _answerPermission(request) {
      const self = this;
      const origin = this._sandboxOrigin;
      const kind = SITE_PERMISSION_KINDS.has(request.kind) ? request.kind : '';
      const reply = function (allow) {
        const frame = self._sandboxIframe;
        if (self._destroyed || !frame || !frame.contentWindow) return;
        try {
          frame.contentWindow.postMessage({ __auroraPermissionReply: 1, id: request.id, allow: !!allow }, '*');
        } catch (e) { /* ignore */ }
      };
      if (!kind) { reply(false); return; }
      let decided;
      try {
        decided = this.onPermissionRequest ? this.onPermissionRequest(kind, origin) : false;
      } catch (e) {
        decided = false;
      }
      Promise.resolve(decided).then(reply, function () { reply(false); });
    }

    /**
     * 沙箱权限垫片：页面脚本调用摄像头 / 麦克风 / 定位 / 通知时，先交给宿主界面询问用户，
     * 得到允许后才继续。沙箱 iframe 没有权限策略，这些接口可能直接缺失或一律拒绝，
     * 站点脚本因此抛错会连带后面的渲染脚本中断，所以缺失的接口也补上会走询问流程的实现。
     */
    sandboxPermissionShim() {
      const source = [
        '(function () {',
        '  var seq = 0, pending = {};',
        '  function ask(kind) {',
        '    return new Promise(function (resolve) {',
        "      var id = 'p' + (++seq) + '_' + Math.random().toString(36).slice(2, 8);",
        '      pending[id] = resolve;',
        "      try { parent.postMessage({ __auroraPermission: 1, id: id, kind: kind }, '*'); }",
        '      catch (e) { delete pending[id]; resolve(false); return; }',
        '      setTimeout(function () {',
        '        if (pending[id]) { delete pending[id]; resolve(false); }',
        '      }, 120000);',
        '    });',
        '  }',
        "  window.addEventListener('message', function (e) {",
        '    var d = e.data;',
        '    if (!d || d.__auroraPermissionReply !== 1 || !pending[d.id]) return;',
        '    var resolve = pending[d.id];',
        '    delete pending[d.id];',
        '    resolve(d.allow === true);',
        '  });',
        "  function reject(name) {",
        "    var err = new Error('Permission denied');",
        '    err.name = name;',
        '    return Promise.reject(err);',
        '  }',
        "  function kindOf(constraints) {",
        "    return constraints && constraints.video ? 'camera' : 'microphone';",
        '  }',
        '  var nav = window.navigator;',
        "  if (!nav.mediaDevices) {",
        '    try {',
        "      Object.defineProperty(nav, 'mediaDevices', { configurable: true, value: {} });",
        '    } catch (e) {}',
        '  }',
        '  var media = nav.mediaDevices;',
        "  if (media && !media.__auroraPermissionShim) {",
        '    media.__auroraPermissionShim = 1;',
        "    if (typeof media.getUserMedia === 'function') {",
        '      var real = media.getUserMedia.bind(media);',
        '      try {',
        '        media.getUserMedia = function (constraints) {',
        "          return ask(kindOf(constraints)).then(function (ok) { return ok ? real(constraints) : reject('NotAllowedError'); });",
        '        };',
        '      } catch (e2) {}',
        '    } else {',
        '      // 沙箱没有采集能力：仍然走询问流程，避免站点脚本因接口缺失直接抛错',
        '      try {',
        "        Object.defineProperty(media, 'getUserMedia', { configurable: true, writable: true, value: function (constraints) {",
        "          return ask(kindOf(constraints)).then(function (ok) { return ok ? reject('NotSupportedError') : reject('NotAllowedError'); });",
        '        } });',
        '      } catch (e2) {}',
        '    }',
        '  }',
        '  var geo = nav.geolocation;',
        '  if (geo && !geo.__auroraPermissionShim) {',
        '    var realGet = typeof geo.getCurrentPosition === \'function\' && geo.getCurrentPosition.bind(geo);',
        '    var realWatch = typeof geo.watchPosition === \'function\' && geo.watchPosition.bind(geo);',
        "    var realClear = typeof geo.clearWatch === 'function' && geo.clearWatch.bind(geo);",
        '    var watches = {}, watchSeq = 0;',
        '    try {',
        "      if (realGet) geo.getCurrentPosition = function (ok, fail, opts) {",
        "        return ask('geolocation').then(function (allow) {",
        "          if (allow) return realGet(ok, fail, opts);",
        "          if (fail) fail({ code: 1, message: 'Permission denied' });",
        '        });',
        '      };',
        "      if (realWatch) geo.watchPosition = function (ok, fail, opts) {",
        '        // 同步返回数字 id（页面会拿它调用 clearWatch），授权后再启动真实的监听',
        '        var id = ++watchSeq, slot = watches[id] = { live: true, real: null };',
        "        ask('geolocation').then(function (allow) {",
        "          if (!allow) { if (fail && slot.live) fail({ code: 1, message: 'Permission denied' }); return; }",
        '          if (slot.live) slot.real = realWatch(ok, fail, opts);',
        '        });',
        '        return id;',
        '      };',
        '      geo.clearWatch = function (id) {',
        '        var slot = watches[id];',
        '        if (!slot) return;',
        '        slot.live = false;',
        '        if (slot.real != null && realClear) realClear(slot.real);',
        '      };',
        '      geo.__auroraPermissionShim = 1;',
        '    } catch (e3) {}',
        '  }',
        "  if (window.Notification && typeof window.Notification.requestPermission === 'function' && !window.Notification.__auroraPermissionShim) {",
        '    var realAsk = window.Notification.requestPermission.bind(window.Notification);',
        "    window.Notification.requestPermission = function (cb) {",
        "      var p = ask('notifications').then(function (allow) { return allow ? realAsk() : 'denied'; });",
        "      if (typeof cb === 'function') p.then(cb);",
        '      return p;',
        '    };',
        '    window.Notification.__auroraPermissionShim = 1;',
        '  }',
        '})();'
      ].join('\n');
      return '<script>' + source + '<\/script>';
    }

    /**
     * 沙箱网络垫片：把 fetch 与 XMLHttpRequest 都转给宿主的原生网络栈。
     * 沙箱是 about:srcdoc 的同源隔离文档，直接发 XHR/fetch 会被 CORS 拦掉，
     * 站点用 XHR（axios 等）取数据的部分（登录区、推荐流…）就会停在加载态。
     * 宿主桥只接受 method/headers/body/signal，这里把 credentials、mode 等
     * 无法转发的字段剥掉，避免整条请求被拒绝。
     */
    sandboxNetShim(baseURL) {
      const source = `(function(){
  var pageURL = ${JSON.stringify(String(baseURL || ''))};
  // srcdoc 文档在 <base> 生效前，baseURI 是宿主页的 aurora:// 地址，
  // 协议相对地址（//api.example.com/x）会被拼成 aurora://api.example.com/x 而失败
  var base = pageURL;
  try { if (/^https?:/i.test(document.baseURI)) base = document.baseURI; } catch (e) {}
  var proxy = parent && parent.__auroraProxyFetch;
  if (typeof proxy !== 'function') return;
  function clean(init) {
    init = init || {};
    var method = String(init.method || 'GET').toUpperCase();
    var out = {};
    if (init.method) out.method = method;
    if (init.headers) out.headers = init.headers;
    var body = init.body;
    if (body instanceof URLSearchParams) body = body.toString();
    // 宿主桥拒绝"GET 带 body"，而 axios 等库对 GET 也可能传空串，这里按规范丢弃
    if (body != null && typeof body === 'string' && method !== 'GET' && method !== 'HEAD') out.body = body;
    if (init.signal) out.signal = init.signal;
    return out;
  }
  // 站点常用 location.href 解析协议相对地址；沙箱文档的 URL 是 aurora://kernel…，
  // 会被拼成 aurora://api.example.com/x。这里把它还原成页面本身的协议与主机。
  var pageScheme = pageURL.indexOf(':') > 0 ? pageURL.slice(0, pageURL.indexOf(':')) : 'https';
  function absolute(u) {
    try {
      var url = new URL(u, base);
      if (url.protocol === 'aurora:' && url.hostname && url.hostname !== 'kernel' && url.hostname !== 'start') {
        return pageScheme + '://' + url.host + url.pathname + url.search + url.hash;
      }
      return url.href;
    } catch (e) { return String(u); }
  }
  // 一次请求 = 一个在途计数：宿主据此把"网络未静默"也算进沙箱稳定性判断
  function net(u, init) {
    var host = parent;
    if (host) host.__auroraNetInflight = (host.__auroraNetInflight || 0) + 1;
    function settle() { if (host) host.__auroraNetInflight = Math.max(0, (host.__auroraNetInflight || 1) - 1); }
    return proxy(u, init).then(function (r) { settle(); return r; },
      function (e) { settle(); throw e; });
  }
  window.fetch = function (input, init) {
    var u = absolute(typeof input === 'string' ? input : (input && input.url) || String(input));
    return net(u, clean(init));
  };
  if (window.XMLHttpRequest && !window.XMLHttpRequest.__auroraShim) {
    function XHR() {
      this.readyState = 0; this.status = 0; this.statusText = '';
      this.responseText = ''; this.response = null; this.responseType = '';
      this.withCredentials = false; this.timeout = 0;
      this._h = {}; this._l = {}; this._rh = {}; this._abort = false;
    }
    XHR.prototype.open = function (method, url) {
      this._m = String(method || 'GET').toUpperCase();
      this._u = absolute(url);
      this.readyState = 1;
      this._fire('readystatechange');
    };
    XHR.prototype.setRequestHeader = function (k, v) { this._h[k] = v; };
    XHR.prototype.getResponseHeader = function (k) {
      var key = String(k).toLowerCase(), h = this._rh;
      for (var n in h) if (n.toLowerCase() === key) return h[n];
      return null;
    };
    XHR.prototype.getAllResponseHeaders = function () {
      var h = this._rh, out = '';
      for (var n in h) out += n.toLowerCase() + ': ' + h[n] + '\\r\\n';
      return out;
    };
    XHR.prototype.abort = function () { this._abort = true; if (this._c) this._c.abort(); };
    XHR.prototype.addEventListener = function (t, f) { (this._l[t] = this._l[t] || []).push(f); };
    XHR.prototype.removeEventListener = function (t, f) {
      var l = this._l[t]; if (!l) return;
      var i = l.indexOf(f); if (i >= 0) l.splice(i, 1);
    };
    XHR.prototype._fire = function (t) {
      var ev = { type: t, target: this, currentTarget: this };
      var h = this['on' + t];
      if (typeof h === 'function') { try { h.call(this, ev); } catch (e) {} }
      var l = this._l[t];
      if (l) for (var i = 0; i < l.length; i++) { try { l[i].call(this, ev); } catch (e2) {} }
    };
    XHR.prototype.send = function (body) {
      var self = this;
      if (this._abort) return;
      var init = { method: this._m, headers: this._h };
      if (body != null && this._m !== 'GET' && this._m !== 'HEAD') {
        init.body = typeof body === 'string' ? body : String(body);
      }
      if (typeof AbortController !== 'undefined') {
        this._c = new AbortController();
        init.signal = this._c.signal;
      }
      net(this._u, init).then(function (res) {
        if (self._abort) return;
        self.status = res.status;
        self.statusText = res.statusText || '';
        try { res.headers.forEach(function (v, k) { self._rh[k] = v; }); } catch (e) {}
        self.readyState = 2; self._fire('readystatechange');
        self.readyState = 3; self._fire('readystatechange');
        return res.text().then(function (text) {
          if (self._abort) return;
          self.responseText = text;
          if (self.responseType === 'json') {
            try { self.response = JSON.parse(text); } catch (e3) { self.response = null; }
          } else if (self.responseType === 'arraybuffer' || self.responseType === 'blob') {
            self.response = null;
          } else {
            self.response = text;
          }
          self.readyState = 4;
          self._fire('readystatechange');
          self._fire('load');
          self._fire('loadend');
        });
      }).catch(function () {
        if (self._abort) {
          self.readyState = 4; self._fire('readystatechange');
          self._fire('abort'); self._fire('loadend');
          return;
        }
        self.readyState = 4; self.status = 0;
        self._fire('readystatechange');
        self._fire('error');
        self._fire('loadend');
      });
    };
    XHR.__auroraShim = 1;
    window.XMLHttpRequest = XHR;
  }
})();`;
      return '<script>' + source + '<\/script>';
    }

    /* ---------------- 沙箱按 origin 隔离的存储 ---------------- */

    storageOrigin(url) {
      try { return new URL(String(url), this.baseURL || location.href).origin; }
      catch (e) { return 'null'; }
    }

    /** 宿主存储（外壳页面的 localStorage）；不可用时返回 null，退化为内存态 */
    hostStorage() {
      if (this.__hostStorage !== undefined) return this.__hostStorage;
      let st = null;
      try {
        const probe = '__aurora_probe__';
        window.localStorage.setItem(probe, '1');
        window.localStorage.removeItem(probe);
        st = window.localStorage;
      } catch (e) {
        st = null;
      }
      this.__hostStorage = st;
      return st;
    }

    /** 读取某个 origin 下已持久化的存储快照 */
    readOriginStore(origin) {
      const out = { ls: {}, ss: {}, cookie: '' };
      const st = this.hostStorage();
      if (!st || !origin) return out;
      const prefix = 'aurora.origin.' + origin + '.';
      try {
        const keys = [];
        for (let i = 0; i < st.length; i++) keys.push(st.key(i));
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (!k || k.indexOf(prefix) !== 0) continue;
          const rest = k.slice(prefix.length);
          const v = st.getItem(k);
          if (rest === 'cookie') out.cookie = v || '';
          else if (rest.indexOf('ls.') === 0) out.ls[rest.slice(3)] = v;
          else if (rest.indexOf('ss.') === 0) out.ss[rest.slice(3)] = v;
        }
      } catch (e) { /* ignore */ }
      return out;
    }

    /** 把沙箱里的存储写入落到宿主存储（按 origin 前缀隔离） */
    saveOriginValue(origin, kind, key, value) {
      const st = this.hostStorage();
      if (!st || !origin) return;
      const prefix = 'aurora.origin.' + origin + '.';
      try {
        if (kind === 'cookie') {
          if (value) st.setItem(prefix + 'cookie', String(value));
          else st.removeItem(prefix + 'cookie');
        } else if (kind === 'ls' || kind === 'ss') {
          if (value == null) st.removeItem(prefix + kind + '.' + key);
          else st.setItem(prefix + kind + '.' + key, String(value));
        }
      } catch (e) { /* 配额不足等忽略 */ }
    }

    /**
     * 沙箱内存储 shim：用本 origin 的快照初始化内存表，读写语义与 Storage 一致；
     * 写操作 fire-and-forget 回传宿主存储，因此同步读立即生效、跨页面加载可持久化。
     * cookie 同时提供 document.cookie 的 getter/setter（不参与真实 HTTP 请求）。
     */
    sandboxStorageShim(seed, origin) {
      const data = JSON.stringify({
        origin: origin,
        ls: seed && seed.ls || {},
        ss: seed && seed.ss || {},
        cookie: seed && seed.cookie || ''
      });
      const code = [
        '(function(){',
        'var D=' + data + ';',
        'function post(kind,key,value){try{parent.postMessage({__auroraStorage:1,kind:kind,key:key,value:value},"*");}catch(e){}}',
        'function mkStorage(kind,init){',
        'var m={};for(var k in init){if(Object.prototype.hasOwnProperty.call(init,k))m[k]=String(init[k]);}',
        'this.getItem=function(k){k=String(k);return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null;};',
        'this.setItem=function(k,v){k=String(k);v=String(v);m[k]=v;post(kind,k,v);};',
        'this.removeItem=function(k){k=String(k);delete m[k];post(kind,k,null);};',
        'this.clear=function(){for(var k in m){post(kind,k,null);}m={};};',
        'this.key=function(i){var ks=Object.keys(m);return i>=0&&i<ks.length?ks[i]:null;};',
        'Object.defineProperty(this,"length",{get:function(){return Object.keys(m).length;}});',
        '}',
        'try{Object.defineProperty(window,"localStorage",{value:new mkStorage("ls",D.ls),configurable:true});}catch(e){}',
        'try{Object.defineProperty(window,"sessionStorage",{value:new mkStorage("ss",D.ss),configurable:true});}catch(e){}',
        'try{',
        'function parseCookie(s){var o={};String(s||"").split(";").forEach(function(p){p=p.trim();if(!p)return;var i=p.indexOf("=");if(i<0)return;o[p.slice(0,i).trim()]=p.slice(i+1).trim();});return o;}',
        'function buildCookie(o){var a=[];for(var k in o){a.push(k+"="+o[k]);}return a.join("; ");}',
        'var ck=parseCookie(D.cookie||"");',
        'Object.defineProperty(Document.prototype,"cookie",{configurable:true,',
        'get:function(){return buildCookie(ck);},',
        'set:function(v){v=String(v);var seg=v.split(";");var first=seg.shift()||"";var i=first.indexOf("=");if(i<0)return;',
        'var name=first.slice(0,i).trim();var val=first.slice(i+1).trim();var del=false;',
        'seg.forEach(function(s){var t=s.trim().toLowerCase();',
        'if(t.indexOf("max-age=0")===0)del=true;',
        'if(t.indexOf("expires=")===0){var d=new Date(s.split("=")[1]);if(!isNaN(d.getTime())&&d.getTime()<Date.now())del=true;}});',
        'if(del){delete ck[name];}else{ck[name]=val;}post("cookie","",buildCookie(ck));}});',
        '}catch(e){}',
        '})();'
      ].join('');
      return '<script>' + code + '<\/script>';
    }

    /** 序列化沙箱 DOM：展开 shadowRoot，剔除脚本与注入痕迹 */
    serializeSandboxDocument(doc, url) {
      const VOID = global.Aurora.HTML.VOID;
      const parts = ['<!DOCTYPE html>'];
      function escText(s) {
        return String(s).replace(/[&<>]/g, function (c) {
          return c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;';
        });
      }
      function escAttr(s) {
        return String(s).replace(/[&<>"]/g, function (c) {
          return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;';
        });
      }
      function serializeNode(node) {
        if (!node) return;
        if (node.nodeType === 3) { parts.push(escText(node.nodeValue)); return; }
        if (node.nodeType !== 1) return;
        const tag = (node.localName || node.tagName || '').toLowerCase();
        if (!tag || tag === 'script' || tag === 'noscript') return;
        let attrs = '';
        const list = node.attributes || [];
        for (let i = 0; i < list.length; i++) {
          const name = list[i].name;
          if (/^(integrity|nonce|onload|onerror)$/i.test(name)) continue;
          attrs += ' ' + name + '="' + escAttr(list[i].value) + '"';
        }
        // <style> 内是原始 CSS，转义 > & 会直接破坏选择器与 url()
        if (tag === 'style') {
          parts.push('<style' + attrs + '>');
          parts.push(node.textContent || '');
          parts.push('</style>');
          return;
        }
        parts.push('<' + tag + attrs + '>');
        const kids = node.childNodes || [];
        for (let i = 0; i < kids.length; i++) serializeNode(kids[i]);
        // Shadow DOM：以声明式模板形式输出，交给内核解析器展开
        if (node.shadowRoot) {
          parts.push('<template shadowrootmode="open">');
          const sk = node.shadowRoot.childNodes || [];
          for (let i = 0; i < sk.length; i++) serializeNode(sk[i]);
          parts.push('</template>');
        }
        if (!VOID[tag]) parts.push('</' + tag + '>');
      }
      if (doc && doc.documentElement) serializeNode(doc.documentElement);
      return { html: parts.join(''), title: doc ? (doc.title || '') : '' };
    }

    countNodes(node) {
      let n = node.nodeType === 1 ? 1 : 0;
      if (node.children) {
        for (let i = 0; i < node.children.length; i++) n += this.countNodes(node.children[i]);
      }
      return n;
    }

    extractTitle() {
      if (!this.doc) return '';
      let title = '';
      (function walk(node) {
        if (title) return;
        if (node.nodeType === 1 && node.tagName === 'title') {
          title = (node.children || []).map(function (c) { return c.data || ''; }).join('').trim();
          return;
        }
        if (node.children) {
          for (let i = 0; i < node.children.length; i++) walk(node.children[i]);
        }
      })(this.doc);
      if (!title) {
        let h1 = '';
        (function walk2(node) {
          if (!node || !node.children || h1) return;
          for (let i = 0; i < node.children.length; i++) {
            const c = node.children[i];
            if (c.nodeType === 1 && c.tagName === 'h1') {
              h1 = (c.children || []).map(function (x) { return x.data || ''; }).join('').trim();
              return;
            }
            walk2(c);
          }
        })(this.doc.body);
        title = h1 || '无标题页面';
      }
      return title;
    }

    /** 解析 CSS 文本并按文本缓存结果：跨刷新、跨页面复用，省去重复解析 */
    parseSheet(text) {
      if (!this._cssCache) this._cssCache = new Map();
      const cache = this._cssCache;
      let sheet = cache.get(text);
      if (!sheet) {
        sheet = global.Aurora.CSS.parse(text);
        cache.set(text, sheet);
        if (cache.size > 40) cache.delete(cache.keys().next().value);
      }
      return sheet;
    }

    collectDocumentStyles() {
      const self = this;
      const styleEls = [];
      const linkEls = [];
      (function walk(node) {
        if (!node.children) return;
        for (let i = 0; i < node.children.length; i++) {
          const c = node.children[i];
          if (c.nodeType !== 1) continue;
          if (c.tagName === 'style') styleEls.push(c);
          else if (c.tagName === 'link' && /stylesheet/i.test(c.attributes.rel || '') && c.attributes.href) linkEls.push(c);
          walk(c);
        }
      })(this.doc);

      // 去重：同一段内联样式常被重复插入多次，解析结果完全一致
      const seenText = new Set();
      styleEls.forEach(function (el) {
        const text = (el.children || []).map(function (c) { return c.data || ''; }).join('');
        if (!text.trim() || seenText.has(text)) return;
        seenText.add(text);
        try {
          const sheet = self.parseSheet(text);
          self.sheets.push(sheet);
          self.registerFontFaces(sheet, self.baseURL);
        } catch (err) {
          self.log('error', '内联样式解析失败: ' + err.message);
        }
      });

      this._pendingLinks = linkEls;
      this.log('info', '解析完成：' + this.stats.nodes + ' 个元素，' + styleEls.length + ' 个 <style>，' + linkEls.length + ' 个外链样式');
    }

    collectStylesheetLinks() {
      return this._pendingLinks || [];
    }

    /* ---------------- @font-face ---------------- */

    pickFontSrc(src) {
      const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
      let m;
      let fallback = '';
      while ((m = re.exec(String(src || '')))) {
        const u = (m[1] || m[2] || m[3] || '').trim();
        if (!u) continue;
        if (!fallback) fallback = u;
        if (/\.(woff2?|ttf|otf)(?:[?#]|$)/i.test(u)) return u;
      }
      return fallback;
    }

    resolveFontURL(u, baseURL) {
      try { return new URL(u, baseURL || this.baseURL || location.href).href; } catch (e) { return u; }
    }

    registerFontFaces(sheet, baseURL) {
      if (typeof FontFace === 'undefined' || !document.fonts) return;
      const self = this;
      const generation = this.docGen;
      const faces = [];
      (function collect(rules) {
        for (let i = 0; i < rules.length; i++) {
          const rule = rules[i];
          if (!rule) continue;
          if (rule.type === 'font-face') faces.push(rule);
          else if (rule.type === 'media' && rule.rules) collect(rule.rules);
        }
      })(sheet || []);

      faces.forEach(function (rule) {
        const decls = {};
        for (let i = 0; i < rule.declarations.length; i++) {
          decls[rule.declarations[i].property] = rule.declarations[i].value;
        }
        let family = decls['font-family'];
        if (!family) return;
        family = family.trim().replace(/^["']|["']$/g, '');
        const picked = self.pickFontSrc(decls['src']);
        if (!picked) return;
        const abs = self.resolveFontURL(picked, baseURL);
        const weight = (decls['font-weight'] || '400').trim();
        const fstyle = (decls['font-style'] || 'normal').trim();
        const key = family + '|' + weight + '|' + fstyle + '|' + abs;
        if (self._fontKeys.has(key)) return;
        self._fontKeys.add(key);

        const descriptors = { style: fstyle, weight: weight, display: 'swap' };
        const doRegister = function (source) {
          try {
            const face = new FontFace(family, source, descriptors);
            face.load().then(function (loaded) {
              if (self._destroyed || generation !== self.docGen) return;
              document.fonts.add(loaded);
              self.fontVersion = (self.fontVersion || 0) + 1;
              self._fonts.add(family);
              global.Aurora.Paint.clearMeasureCache();
              self.scheduleRefresh();
            }).catch(function (err) {
              self.log('warn', '字体加载失败: ' + family + '（' + ((err && err.message) || 'error') + '）');
            });
          } catch (e) {
            self.log('warn', '字体注册失败: ' + family);
          }
        };

        if (/^data:/i.test(abs)) {
          doRegister('url(' + JSON.stringify(abs) + ')');
          return;
        }
        if (typeof window.__auroraFetchBinary === 'function') {
          window.__auroraFetchBinary(abs).then(function (buf) {
            doRegister(buf);
          }).catch(function () {
            doRegister('url(' + JSON.stringify(abs) + ')');
          });
        } else {
          doRegister('url(' + JSON.stringify(abs) + ')');
        }
      });
    }

    /** 提前并发拉取 <link rel=stylesheet>，结果缓存为 Promise，供后续按文档顺序应用 */
    prefetchStylesheets(html, base) {
      const self = this;
      if (!this._sheetCache) this._sheetCache = new Map();
      const cache = this._sheetCache;
      const re = /<link\b[^>]*>/gi;
      let m;
      while ((m = re.exec(String(html || '')))) {
        const tag = m[0];
        if (!/rel\s*=\s*["']?[^"'>]*stylesheet/i.test(tag)) continue;
        const hm = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
        const raw = hm && (hm[1] || hm[2] || hm[3]);
        if (!raw || /^data:/i.test(raw)) continue;
        let abs;
        try { abs = new URL(raw, base).href; } catch (e) { continue; }
        if (cache.has(abs)) continue;
        cache.set(abs, this.fetchResource(abs, { mode: 'cors', credentials: 'omit' })
          .then(function (res) { return res.ok ? res.text() : ''; })
          .catch(function () { return ''; }));
      }
      // 控制缓存规模，超出后丢弃最早的条目（通常早已应用完毕）
      if (cache.size > 80) {
        let drop = cache.size - 80;
        for (const k of cache.keys()) {
          if (drop-- <= 0) break;
          cache.delete(k);
        }
      }
    }

    async loadExternalSheets(linkEls, timeoutMs) {
      const self = this;
      const generation = this.docGen;
      const viewport = this.viewport;
      const slot = new Array(linkEls.length).fill(null);
      // 并行拉取，结果按文档顺序拼接，保证层叠顺序正确
      // 同一 URL 只拉取一次（站点常重复引入同一份 CSS）
      const seenURL = new Set();
      const jobs = linkEls.map(function (el, i) {
        const abs = self.resolveURL(el.attributes.href);
        const media = String(el.attributes.media || '').trim();
        if (media && !global.Aurora.CSS.matchesMedia(media, viewport)) return Promise.resolve();
        if (seenURL.has(abs)) return Promise.resolve();
        seenURL.add(abs);
        const fetchSheet = function () {
          return self.fetchResource(abs, { mode: 'cors', credentials: 'omit' }).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.text();
          });
        };
        const cached = self._sheetCache && self._sheetCache.get(abs);
        const load = cached ? cached.then(function (text) { return text || fetchSheet(); }) : fetchSheet();
        return load
          .then(function (text) {
            slot[i] = text;
            self.log('info', '已加载外部样式表: ' + abs.split('/').pop());
          })
          .catch(function (err) {
            self.log('warn', '外部样式表加载失败: ' + abs.split('/').pop() + '（' + err.message + '）');
          });
      });
      const pending = jobs.length;
      const waiting = jobs.map(function () { return true; });
      this._pendingSheets = (this._pendingSheets || 0) + pending;
      jobs.forEach(function (job, index) {
        job.then(function () {
          if (generation !== self.docGen || !waiting[index]) return;
          waiting[index] = false;
          self._pendingSheets = Math.max(0, (self._pendingSheets || 1) - 1);
        });
      });

      const applied = new Array(slot.length).fill(false);
      const gen = this._docGen;
      const applyReady = function () {
        if (gen !== self._docGen) return false;
        let added = false;
        for (let i = 0; i < slot.length; i++) {
          if (!slot[i] || applied[i]) continue;
          applied[i] = true;
          try {
            const sheet = self.parseSheet(slot[i]);
            self.sheets.push(sheet);
            self.registerFontFaces(sheet, self.resolveURL(linkEls[i].attributes.href));
            added = true;
          } catch (err) {
            self.log('error', '样式表解析失败: ' + err.message);
          }
        }
        return added;
      };

      // 总体超时兜底：个别样式表卡住时不阻塞首次渲染；迟到的样式表稍后补应用并重绘
      let timer = null;
      const deadline = timeoutMs > 0 ? timeoutMs : 10000;
      const timeout = new Promise(function (resolve) {
        timer = setTimeout(function () { resolve('timeout'); }, deadline);
      });
      const state = await Promise.race([Promise.all(jobs).then(function () { return 'done'; }), timeout]);
      if (timer) clearTimeout(timer);
      applyReady();
      if (state === 'timeout') {
        let stalled = 0;
        for (let i = 0; i < waiting.length; i++) {
          if (!waiting[i]) continue;
          waiting[i] = false;
          stalled++;
        }
        // 总体超时后这些请求不再阻塞 whenIdle；迟到结果仍补应用，且 stalled 数保留在证据中。
        this._pendingSheets = Math.max(0, (this._pendingSheets || 0) - stalled);
        this._stalledSheets = (this._stalledSheets || 0) + stalled;
        this.log('warn', '部分外部样式表加载超时，先渲染已有样式');
        Promise.all(jobs).then(function () {
          if (applyReady()) self.scheduleRefresh();
        });
      }
    }

    resolveURL(href) {
      if (!href) return '';
      try {
        return new URL(href, this.baseURL || location.href).href;
      } catch (e) {
        return href;
      }
    }

    preloadImages() {
      if (!this.doc) return;
      const self = this;
      (function walk(node) {
        if (!node.children) return;
        for (let i = 0; i < node.children.length; i++) {
          const c = node.children[i];
          if (c.nodeType === 1 && c.tagName === 'img') {
            const u = self.imageSourceOf(c);
            if (u) self.getImage(u);
          }
          walk(c);
        }
      })(this.doc);
    }

    getImage(src) {
      if (!src) return null;
      const abs = this.resolveURL(src);
      const cached = this.images.get(abs);
      if (cached) {
        // 解码失败或被新文档中断的 Image 会以 complete && naturalWidth===0 留在缓存里；
        // 直接复用会让该图永久不显示（例如首屏广告图高度一直为 0）。这里允许有限次重试。
        if (!(cached.complete && !cached.naturalWidth) || (cached._auroraRetry || 0) >= 2) return cached;
        this.images.delete(abs);
      }
      const img = new Image();
      img._auroraRetry = cached ? (cached._auroraRetry || 0) + 1 : 0;
      const self = this;
      const generation = this.docGen;
      // 原生绘制按原始地址取图（blob URL 加载后即被释放，且不对原生侧开放）
      img._auroraURL = abs;
      this.images.set(abs, img);
      img.onload = function () {
        if (img._blobUrl) { URL.revokeObjectURL(img._blobUrl); img._blobUrl = null; }
        if (self._destroyed || generation !== self.docGen) return;
        self.scheduleRelayout();
        self.log('info', '图片已加载: ' + abs.split('/').pop() + ' (' + img.naturalWidth + '×' + img.naturalHeight + ')');
      };
      img.onerror = function () {
        if (img._blobUrl) { URL.revokeObjectURL(img._blobUrl); img._blobUrl = null; }
        if (self._destroyed || generation !== self.docGen) return;
        self.log('warn', '图片加载失败: ' + abs);
        self.scheduleRelayout();
      };
      // 部分图床（如 hdslb.com）按 Referer 防盗链，宿主页面直连会带 aurora.local 来源被 403；
      // 外壳代理请求不带该 Referer，改走代理拉取字节后以 blob URL 喂给 Image，失败再回退直连。
      if (/^https?:/i.test(abs) && typeof window.__auroraFetchBinary === 'function') {
        window.__auroraFetchBinary(abs).then(function (buf) {
          const blobUrl = URL.createObjectURL(new Blob([buf]));
          img._blobUrl = blobUrl;
          img.src = blobUrl;
        }).catch(function () {
          img.src = abs;
        });
        return img;
      }
      img.src = abs;
      return img;
    }

    /** 解析 <img> 的真实图片地址：兼容懒加载属性、srcset 与 <picture><source> */
    imageSourceOf(el) {
      if (!el || el.nodeType !== 1 || !el.attributes) return '';
      const a = el.attributes;
      el._imageDensity = 1;
      const usable = function (u) {
        return typeof u === 'string' && u.trim() && !/^about:blank$/i.test(u.trim());
      };
      const lazyKeys = ['data-src', 'data-original', 'data-lazy-src', 'data-actualsrc',
        'data-original-src', 'data-lazyload', 'data-echo', 'data-url'];
      for (let i = 0; i < lazyKeys.length; i++) {
        const v = a[lazyKeys[i]];
        if (usable(v)) return v.trim();
      }
      const self = this;
      const bestFromSrcset = function (set, sizes, includeSrc) {
        if (!set) return '';
        let slot = self.viewport.width;
        const entries = global.Aurora.CSS.splitTopLevel(String(sizes || ''), ',');
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i].trim();
          const match = entry.match(/^(?:(.*)\s+)?([^\s]+)$/);
          if (!match || (match[1] && !global.Aurora.CSS.matchesMedia(match[1], self.viewport))) continue;
          const size = global.Aurora.Style.resolveLength(match[2], {
            viewport: self.viewport, fontSize: 16, rootFontSize: self.doc && self.doc.documentElement &&
              self.doc.documentElement._style ? self.doc.documentElement._style.fontSize : 16
          });
          if (size != null && size > 0) { slot = size; break; }
        }
        const candidates = [];
        // URL 中可以包含逗号（例如 data URL）；描述符后面的逗号才是分隔符。
        let rest = String(set);
        while (rest) {
          rest = rest.replace(/^[\s,]+/, '');
          const urlMatch = /^\S+/.exec(rest);
          if (!urlMatch) break;
          let url = urlMatch[0];
          rest = rest.slice(url.length);
          let descriptor = '';
          if (/,$/.test(url)) url = url.replace(/,+$/, '');
          else {
            const end = rest.indexOf(',');
            descriptor = (end < 0 ? rest : rest.slice(0, end)).trim();
            rest = end < 0 ? '' : rest.slice(end + 1);
          }
          const d = /^(\d+(?:\.\d+)?)(w|x)$/.exec(descriptor);
          if (descriptor && !d) continue;
          const density = d ? (d[2] === 'w' ? Number(d[1]) / slot : Number(d[1])) : 1;
          if (usable(url) && density > 0) candidates.push({ url: url, density: density, width: d && d[2] === 'w' });
        }
        if (!candidates.length) return '';
        if (includeSrc && candidates.every(function (c) { return !c.width && c.density !== 1; }) && usable(a.src)) {
          candidates.push({ url: a.src.trim(), density: 1 });
        }
        candidates.sort(function (x, y) { return x.density - y.density; });
        const target = self.dpr || 1;
        const pick = candidates.find(function (c) { return c.density >= target; }) || candidates[candidates.length - 1];
        el._imageDensity = pick.density;
        return pick.url;
      };
      // <picture> 内的 <source srcset>
      if (el.tagName === 'img' && el.parent && el.parent.tagName === 'picture') {
        const kids = el.parent.children || [];
        for (let i = 0; i < kids.length; i++) {
          if (kids[i].tagName === 'source') {
            const source = kids[i].attributes;
            if (source.media && !global.Aurora.CSS.matchesMedia(source.media, this.viewport)) continue;
            const u = bestFromSrcset(source.srcset, source.sizes || a.sizes, false);
            if (u) return u;
          }
        }
      }
      const fromSet = bestFromSrcset(a.srcset || a['data-srcset'], a.sizes, true);
      if (fromSet) return fromSet;
      if (usable(a.src)) return a.src.trim();
      return '';
    }

    getImageSize(src, element) {
      if (!src) return null;
      const img = this.getImage(src);
      if (img && img.complete && img.naturalWidth) {
        const density = element && element._imageDensity > 0 ? element._imageDensity : 1;
        return { w: img.naturalWidth / density, h: img.naturalHeight / density };
      }
      // 未解码前不猜测比例；HTML 宽高属性由样式层处理，解码后沿用现有合并重排。
      return { w: 0, h: 0 };
    }

    findImageElement(src) {
      if (!this.doc) return null;
      const abs = this.resolveURL(src);
      let found = null;
      (function walk(node) {
        if (found || !node.children) return;
        for (let i = 0; i < node.children.length; i++) {
          const c = node.children[i];
          if (c.nodeType === 1 && c.tagName === 'img' && this.resolveURL(this.imageSourceOf(c)) === abs) {
            found = c;
            return;
          }
          walk.call(this, c);
        }
      }).call(this, this.doc);
      return found;
    }

    /* ---------------- 导航 ---------------- */

    normalizeInput(raw) {
      let input = String(raw || '').trim();
      if (!input) return '';
      if (/^(about|aurora|data|javascript|mailto|tel):/i.test(input)) return input;
      if (/^(https?|file):\/\//i.test(input)) return input;
      // 域名（可带端口 / 路径）、IPv4 / IPv6 字面量、localhost
      const hostLike = /^(\[[0-9a-fA-F:.]+\]|[\w-]+(?:\.[\w-]+)*)(:\d+)?([/?#]\S*)?$/.exec(input);
      if (!hostLike) return input;
      const host = hostLike[1].toLowerCase();
      if (host.indexOf('.') < 0 && host.indexOf(':') < 0 && host !== 'localhost') return input;
      return defaultSchemeForHost(host) + input;
    }

    async navigate(raw, request) {
      const input = this.normalizeInput(raw);
      if (!input || this._destroyed) return;
      const init = request || {};
      if (input === 'about:start' || input === 'aurora://start') return this.loadBuiltIn('start');
      if (input.indexOf('aurora://') === 0) {
        return this.loadBuiltIn(input.slice('aurora://'.length).replace(/\/$/, ''));
      }
      if (!/^https?:\/\//i.test(input)) {
        this.log('warn', '不支持的导航协议');
        return;
      }
      const method = String(init.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'POST') throw new Error('不支持的请求方法');
      const nav = this.beginNavigation();
      this.emitUpdate(true);
      const self = this;
      const load = async function (target) {
        const response = await self.fetchResource(target, {
          method: method, body: method === 'POST' ? init.body : undefined,
          headers: init.headers || {}, mode: 'cors', credentials: 'omit'
        });
        if (nav !== self._navigationGen || self._destroyed) return;
        if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + response.statusText);
        const html = await response.text();
        if (nav !== self._navigationGen || self._destroyed) return;
        await self.load(html, response.url || target, { pushHistory: true,
          navigationGeneration: nav, method: method, body: init.body, headers: init.headers });
      };
      // 输入时没写协议、由内核补成 https 的地址：HTTPS 在网络层直接失败（对方只提供 HTTP）时
      // 回退一次 http://，否则内网域名永远打不开。带上协议的地址不回退。
      const upgraded = method === 'GET' && input !== String(raw || '').trim() && /^https:\/\//i.test(input);
      const startedAt = Date.now();
      try {
        try {
          await load(input);
        } catch (error) {
          const fallback = upgraded && error && error.name === 'TypeError' &&
            Date.now() - startedAt < 8000 && nav === this._navigationGen && !this._destroyed;
          if (!fallback) throw error;
          const plain = 'http://' + input.slice('https://'.length);
          this.log('warn', 'HTTPS 连接失败，改用 HTTP 重试：' + plain);
          await load(plain);
        }
      } catch (error) {
        if (nav !== this._navigationGen || this._destroyed || error.name === 'AbortError') return;
        this._loadError = error.message;
        this.log('error', '页面加载失败: ' + error.message);
        await this.showErrorPage(input, error.message, nav);
      } finally {
        if (nav === this._navigationGen) { this._loading = false; this.emitUpdate(); }
      }
    }

    showPostRestore(url) {
      this._postRestore = true;
      return this.load('<!doctype html><html><head><title>表单页面已安全恢复</title></head><body><h1>表单页面已安全恢复</h1><p>未重新发送 POST 请求；表单正文不会保存到磁盘。</p><a href="' + escapeHTML(url) + '">以 GET 打开原地址</a></body></html>', url,
        { method: 'POST', _sandboxed: true });
    }

    reload() {
      if (this._postRestore) { this.log('warn', '表单正文未持久化，请通过链接重新打开'); return Promise.resolve(false); }
      if (this._requestMethod === 'POST') {
        if (!global.confirm || !global.confirm('重新提交表单？此操作会再次发送 POST 请求。')) return Promise.resolve(false);
      }
      if (/^https?:/i.test(this.url)) return this.navigate(this.url, {
        method: this._requestMethod, body: this._requestBody, headers: this._requestHeaders });
      return this.load(this.source, this.url, { pushHistory: false });
    }

    showErrorPage(url, message, navigationGeneration) {
      const bridge = !!(global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.auroraFetch);
      const hint = bridge
        ? '<p class="tip">可能原因：域名无法解析、网络不可达，或对方服务器拒绝连接。你可以：</p>' +
          '<p class="tip">1. 检查网址拼写与网络连接；<br>2. 使用「粘贴 HTML」功能直接渲染源码；<br>3. 在地址栏打开 <code>aurora://start</code> 查看内置示例。</p>'
        : '<p class="tip">浏览器内核受同源策略限制，跨域站点需要对方允许 CORS。你可以：</p>' +
          '<p class="tip">1. 打开同源页面或本地文件；<br>2. 使用「粘贴 HTML」功能直接渲染源码；<br>3. 在地址栏打开 <code>aurora://start</code> 查看内置示例。</p>';
      // 长网址按中间省略展示，避免撑破卡片；完整地址仍保留在“再试一次”的链接里
      const shownUrl = url.length > 72 ? url.slice(0, 40) + '…' + url.slice(-28) : url;
      // 失败页刻意不用固定尺寸 + flex 居中的大号「!」：内核按自身快照规则排版，
      // 固定高宽里居中大字号字形容易溢出方框。这里改成流式排版（标签 + 标题 + 卡片），
      // 不依赖 flex/绝对定位，任何排版差异下都不会出现图形出框。
      const html = [
        '<!DOCTYPE html><html><head><title>无法访问此页面</title><style>',
        'body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background:#f5f5f7; color:#1d1d1f; margin:0; }',
        '.wrap { max-width: 560px; margin: 96px auto; padding: 0 32px; }',
        '.tag { display:inline-block; padding: 5px 12px; border-radius: 999px; background: rgba(255,59,48,.12); color:#c8271c; font-size: 13px; font-weight:600; }',
        'h1 { font-size: 30px; line-height: 1.25; margin: 16px 0 8px; }',
        'p { font-size: 15px; line-height: 1.7; color:#6e6e73; margin: 8px 0; }',
        '.url { margin: 0 0 4px; color:#3a3a3c; font-size: 14px; }',
        'code { background: rgba(0,0,0,0.06); padding: 2px 6px; border-radius: 5px; font-family: ui-monospace, Menlo, monospace; font-size: 13px; }',
        '.hint { margin-top: 24px; padding: 18px 20px; background:#fff; border-radius: 14px; border-left: 3px solid #ff3b30; }',
        '.reason { color:#1d1d1f; margin: 0 0 10px; }',
        '.tip { margin: 6px 0; }',
        '.actions { margin-top: 24px; }',
        '.btn { display:inline-block; padding: 9px 18px; border-radius: 10px; background:#1d1d1f; color:#fff; font-size: 14px; text-decoration: none; }',
        '</style></head><body><div class="wrap">',
        '<div class="tag">连接失败</div>',
        '<h1>无法访问此页面</h1>',
        '<p class="url">' + escapeHTML(shownUrl) + '</p>',
        '<div class="hint"><p class="reason"><strong>原因：</strong>' + escapeHTML(message || '网络错误') + '</p>',
        hint,
        '</div>',
        '<p class="actions"><a class="btn" href="' + escapeHTML(url) + '">再试一次</a></p>',
        '</div></body></html>'
      ].join('');
      return this.load(html, url, { pushHistory: true, navigationGeneration: navigationGeneration });
    }

    loadBuiltIn(key) {
      const page = global.Aurora.Samples.get(key);
      if (!page) return Promise.resolve();
      return this.load(page.html, key === 'start' ? 'about:start' : 'aurora://' + key, { pushHistory: true });
    }

    /* ---------------- 历史 ---------------- */

    findTag(root, name) {
      if (!root) return null;
      if (root.tagName === name) return root;
      for (const child of root.children || []) {
        const found = this.findTag(child, name);
        if (found) return found;
      }
      return null;
    }

    viewState() {
      const scrollers = [];
      const walk = (node, path) => {
        if (node._scrollX || node._scrollY) scrollers.push({ path: path, x: node._scrollX || 0, y: node._scrollY || 0 });
        (node.children || []).forEach((child, i) => walk(child, path.concat(i)));
      };
      if (this.doc) walk(this.doc, []);
      return { scrollX: this.scrollX, scrollY: this.scrollY, scrollers: scrollers,
        controls: this.doc ? global.Aurora.Forms.snapshot(this.doc) : null };
    }

    captureHistory() {
      const entry = this.history[this.historyIndex];
      if (entry && this.doc && entry.documentGeneration === this.docGen) entry.state = this.viewState();
    }

    restoreViewState(state) {
      if (!state || !this.doc) return;
      if (state.controls) global.Aurora.Forms.restore(this.doc, state.controls);
      for (const saved of state.scrollers || []) {
        let node = this.doc;
        for (const i of saved.path) node = node && (node.children || [])[i];
        if (!node) continue;
        node._scrollX = saved.x; node._scrollY = saved.y;
        if (node._box) { node._box.scrollX = saved.x; node._box.scrollY = saved.y; }
      }
      this.scrollX = Math.max(0, state.scrollX || 0);
      this.scrollY = Math.max(0, state.scrollY || 0);
      if (this.layoutResult) {
        this.scrollX = clamp(this.scrollX, 0, this.maxScrollX());
        this.scrollY = clamp(this.scrollY, 0, this.maxScrollY());
      }
    }

    pushHistory() {
      this.history = this.history.slice(0, this.historyIndex + 1);
      this.history.push({ url: this.url, html: this.source, title: this.title, state: this.viewState(),
        method: this._requestMethod, body: this._requestBody, headers: this._requestHeaders,
        documentGeneration: this.docGen });
      this.historyIndex = this.history.length - 1;
    }

    canGoBack() { return this.historyIndex > 0; }
    canGoForward() { return this.historyIndex >= 0 && this.historyIndex < this.history.length - 1; }

    goBack() {
      if (!this.canGoBack()) return Promise.resolve();
      const nav = this.beginNavigation();
      return this.restoreEntry(this.history[--this.historyIndex], nav);
    }

    goForward() {
      if (!this.canGoForward()) return Promise.resolve();
      const nav = this.beginNavigation();
      return this.restoreEntry(this.history[++this.historyIndex], nav);
    }

    async restoreEntry(entry, nav) {
      await this.load(entry.html, entry.url, { pushHistory: false, _sandboxed: true,
        navigationGeneration: nav, state: entry.state, method: entry.method,
        body: entry.body, headers: entry.headers });
      if (this.history[this.historyIndex] === entry) entry.documentGeneration = this.docGen;
      this.emitUpdate();
    }

    /* ---------------- 样式 / 布局 / 绘制 ---------------- */

    refresh(options) {
      if (!this.doc || this._dormant || !this._active) return;
      const opts = options || {};
      try {
        const t0 = performance.now();
        this.invalidation.cancel(true);
        this.invalidation.bump('style');
        this.cancelProgressivePaint();
        this.styleResult = global.Aurora.Style.computeAll(this.doc, this.sheets, this.viewport, this.state, { kernelStyle: this.useKernelStyle });
        this.timeline.sync(this.doc, this.styleResult, this.sheets);
        if (this.timeline.active) this.scheduleTransitionTick();
        // 样式重算会覆盖 el._style：立刻把进行中/新触发的过渡值写回，再交给布局
        this.syncTransitions();
        const t1 = performance.now();
        this.layoutResult = global.Aurora.Layout.layout(this.doc, this);
        this.invalidation.bump('geometry');
        this.recordLayout();
        // 部分站点用 body{display:none} + 脚本再显示；无脚本时这里兜底强制显示
        // 注意：每次重绘都要重新兜底，否则图片加载触发的重绘会把 body 又藏回去
        if ((this.layoutResult.boxCount || 0) < 3 && this.doc && this.doc.body &&
            this.stats.nodes > 30) {
          const bs = this.doc.body._style;
          if (bs && bs.display === 'none') {
            bs.display = 'block';
            bs.opacity = 1;
            bs.visibility = 'visible';
            bs.overflowX = 'visible';
            bs.overflowY = 'visible';
            this.layoutResult = global.Aurora.Layout.layout(this.doc, this);
            if (!this._revealLogged) {
              this._revealLogged = true;
              this.log('warn', '页面主体被站点样式隐藏（依赖脚本显示），已强制显示');
            }
          }
        }
        const t2 = performance.now();
        if (Number.isFinite(opts.scrollRatio)) {
          const maxScroll = Math.max(0, this.layoutResult.docHeight - this.viewport.height);
          this.scrollY = Math.round(clamp(opts.scrollRatio, 0, 1) * maxScroll);
        }
        this.scrollY = clamp(this.scrollY, 0, this.maxScrollY());
        this.scrollX = clamp(this.scrollX, 0, this.maxScrollX());
        const previousTier = this.perf.tier;
        this.perf.sample({ frameMs: this.stats.paintTotalMs || 0, boxes: this.layoutResult.boxCount });
        if (this.perf.tier !== previousTier) this.setupCanvas();
        this.paintProgressive();
        const t3 = performance.now();
        this.stats.style = t1 - t0;
        this.stats.layout = t2 - t1;
        this.stats.paint = this.stats.paintFirstBandMs || 0;
        this.stats.rules = this.styleResult ? this.styleResult.ruleCount : 0;
        this.stats.boxes = this.layoutResult ? this.layoutResult.boxCount : 0;
        this.docHeight = this.layoutResult ? this.layoutResult.docHeight : 0;
        this.paintOverlay();
        this.updateAddress();
        this.emitUpdate();
      } catch (err) {
        this.log('error', '渲染失败: ' + (err.stack || err.message));
        console.error(err);
      }
    }

    // 选择绘制后端：WASM Display List 与纯 JS 绘制共用整帧/分带契约
    paintFrame(opts) {
      if (this._dormant || !this.layoutResult || !this._active || this._destroyed) return;
      if (this.useKernelPaint) {
        const K = global.AuroraKernel;
        if (K && typeof K.recordDisplayList === 'function') {
          const ops = this._getDisplayListOps(K);
          if (ops && ops.length) {
            global.Aurora.Paint.applyDisplayList(this.ctx, this.layoutResult, this, ops, opts);
            return;
          }
        }
      }
      global.Aurora.Paint.render(this.ctx, this.layoutResult, this, opts);
    }

    paint() {
      if (!this.layoutResult || this._dormant || !this._active || this._destroyed) return;
      this.cancelProgressivePaint();
      this.paintFrame();
      this._paintCount++;
      this.commitFrame();
      this.stats.paintBands = 1;
      this.stats.paintFirstBandMs = 0;
      this.stats.paintTotalMs = 0;
    }

    cancelProgressivePaint() {
      this._paintGen++;
      if (this._paintRAF) {
        cancelAnimationFrame(this._paintRAF);
        this._paintRAF = null;
      }
      if (this._paintTimer != null) {
        clearTimeout(this._paintTimer);
        this._paintTimer = null;
      }
      this._finishPaint();
    }

    _finishPaint() {
      const resolvers = this._paintIdleResolvers;
      this._paintIdleResolvers = [];
      resolvers.forEach(function (resolve) { resolve(); });
    }

    commitFrame() {
      this._frameGeneration++;
      this.invalidation.versions.committed = this._frameGeneration;
      this.invalidation.counters.paintFrames++;
      this.textInput.position();
      if (this._pendingInput != null) {
        this._inputSamples.push(Math.max(0, performance.now() - this._pendingInput));
        if (this._inputSamples.length > 1000) this._inputSamples.shift();
        this._pendingInput = null;
      }
    }

    markInput() { if (this._pendingInput == null) this._pendingInput = performance.now(); }

    async whenIdle(timeout) {
      const deadline = performance.now() + (timeout || 15000);
      while (this._loading || this.invalidation.level || this._paintRAF || this.pendingSheets()) {
        if (this._destroyed) throw new Error('Engine destroyed');
        if (performance.now() > deadline) throw new Error('Engine idle timeout');
        if (this.invalidation.level && this._active && !this._suppressRefresh) this.invalidation.flush();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await this.whenPaintIdle();
    }

    whenPaintIdle() {
      if (!this._paintRAF) return Promise.resolve();
      const self = this;
      return new Promise(function (resolve) { self._paintIdleResolvers.push(resolve); });
    }

    paintProgressive() {
      if (!this.layoutResult || this._dormant || !this._active || this._destroyed) return;
      this.cancelProgressivePaint();
      const self = this;
      const generation = ++this._paintGen;
      const sequence = ++this._paintSeq;
      const start = performance.now();
      const bandHeight = this.perf.quality.bandHeight;
      const totalBands = Math.max(1, Math.ceil(this.viewport.height / bandHeight));
      let band = 0;
      let firstMs = 0;
      this.stats.paintBands = totalBands;
      this.stats.paintTotalMs = 0;
      this.stats.perfTier = this.perf.tier;

      function drawBand() {
        if (self._destroyed || self._dormant || !self._active || generation !== self._paintGen) return;
        const t0 = performance.now();
        const top = band * bandHeight;
        self.paintFrame({
          bandTop: top, bandBottom: Math.min(self.viewport.height, top + bandHeight), isLast: band === totalBands - 1
        });
        self._paintCount++;
        const elapsed = performance.now() - t0;
        if (band === 0) {
          firstMs = elapsed;
          self.stats.paintFirstBandMs = elapsed;
        }
        band++;
        // 首带同步，后续每带独占一帧；避免多个单带都很快时累计成新的长任务。
        if (band < totalBands) {
          // 下一带：优先下一帧；窗口被遮挡/后台时 rAF 可能暂停，用定时器兜底，避免绘制与 whenPaintIdle 永久挂起
          const advance = function () {
            if (self._paintRAF == null && self._paintTimer == null) return;
            if (self._paintRAF != null) { cancelAnimationFrame(self._paintRAF); self._paintRAF = null; }
            if (self._paintTimer != null) { clearTimeout(self._paintTimer); self._paintTimer = null; }
            drawBand();
          };
          self._paintRAF = requestAnimationFrame(advance);
          self._paintTimer = setTimeout(advance, 100);
        } else {
          self._paintRAF = null;
          self.stats.paintTotalMs = performance.now() - start;
          // 全部带绘制完成，这一帧才是屏幕上可见的内容，可用于命中测试
          self._committedLayout = self.layoutResult;
          self.commitFrame();
          self._finishPaint();
        }
      }
      drawBand();
    }

    samplePerformance(repaint) {
      const previousTier = this.perf.tier;
      this.perf.sample({ frameMs: this.stats.paintTotalMs || 0, boxes: this.stats.boxes || 0 });
      this.stats.perfTier = this.perf.tier;
      if (repaint !== false && previousTier !== this.perf.tier && this._active && !this._dormant && !this._destroyed) {
        this.setupCanvas();
        this.paintProgressive();
      }
      return this.perf.tier;
    }

    setActive(active) {
      active = active !== false;
      if (this._active === active) return;
      this._active = active;
      if (!active) {
        this._pausedAt = performance.now();
        this.timeline.pause(this._pausedAt);
        this.textInput.blur();
        this.closeSelect();
        this._pressedElement = null;
        this.state.active = null;
        this._wheelDX = this._wheelDY = 0;
        this.invalidation.cancel(false);
        this.cancelProgressivePaint();
        this.stopCaretBlink();
        if (this._transitionRAF) { cancelAnimationFrame(this._transitionRAF); this._transitionRAF = null; }
        if (this._wheelRAF) { cancelAnimationFrame(this._wheelRAF); this._wheelRAF = null; }
        if (this._wheelTimer != null) { clearTimeout(this._wheelTimer); this._wheelTimer = null; }
      } else {
        this._suppressRefresh = false;
        if (this.focusElement) this.startCaretBlink();
        const resumedAt = performance.now();
        if (this._pausedAt != null) {
          const delta = resumedAt - this._pausedAt;
          this._transitionAnims.forEach(anims => anims.forEach(anim => { anim.start += delta; }));
          this._pausedAt = null;
        }
        this.timeline.resume(resumedAt);
        if (this._transitionAnims.size || this.timeline.active) this.scheduleTransitionTick();
        this.scheduleRefresh();
      }
    }

    // display list 缓存：op 列表按 styleResult/layoutResult 身份缓存。
    // 原生 op 的执行器从 JS 富盒实时取色/取几何（颜色不 baked 进 op），故颜色类过渡
    // 命中缓存仍正确；但 opacity/translate 等会改变 simple/complex 判定的属性在过渡
    // 期间必须重建，因此 _transitionAnims 非空时绕过缓存、每帧重建，保证逐像素正确。
    // 命中场景：静态页、滚动、悬停等不改变样式/布局结构的重绘。
    _getDisplayListOps(K) {
      const transitioning = !!(this._transitionAnims && this._transitionAnims.size) || this.timeline.active;
      if (!transitioning && this._dlCache &&
          this._dlCache.styleResult === this.styleResult &&
          this._dlCache.layoutResult === this.layoutResult && this._dlCache.version === this.invalidation.key()) {
        return this._dlCache.ops;
      }
      const dl = K.recordDisplayList(this.doc, this);
      const ops = dl && dl.ops;
      if (!transitioning && ops && ops.length) {
        this._dlCache = { styleResult: this.styleResult, layoutResult: this.layoutResult, ops: ops, version: this.invalidation.key() };
      } else if (transitioning) {
        this._dlCache = null;   // 过渡期间不保留旧缓存，结束后下帧重建
      }
      return ops;
    }

    scheduleRefresh(reason) {
      this.invalidation.request('style', null, reason || 'style-change');
    }

    recordLayout() {
      const details = this.layoutResult && this.layoutResult.incremental || {};
      this.invalidation.counters.visited += details.visited || 0;
      this.invalidation.counters.reused += details.reused || 0;
      this._layoutMode = this.layoutResult && this.layoutResult.mode || 'full';
      this._layoutFallback = details.reason || null;
    }

    /* ---------------- 过渡动画 ---------------- */

    resetTransitions() {
      this._transitionPresented = new Map();
      this._transitionAnims = new Map();
      this._dlCache = null;   // 文档切换/状态重置，丢弃旧 display list
      if (this._transitionRAF) {
        cancelAnimationFrame(this._transitionRAF);
        this._transitionRAF = null;
      }
    }

    /**
     * 样式重算后调用：对每个带 transition 的元素，比较「上次呈现值」与「新计算值」，
     * 有差异且可插值就建立动画；已有动画则重定向目标（保持当前视觉值连续）。
     * 然后把当前时刻的过渡值写回 el._style，使本次布局/绘制立即生效。
     */
    syncTransitions(now) {
      const els = (this.styleResult && this.styleResult.transitionElements) || [];
      if (!els.length) return;
      const t = now != null ? now : performance.now();
      let started = false;
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const style = el._style;
        if (!style || !style.transitions || !style.transitions.length) continue;
        const prev = this._transitionPresented.get(el);
        let anims = this._transitionAnims.get(el);
        const next = {};
        for (let k = 0; k < style.transitions.length; k++) {
          const tr = style.transitions[k];
          const keys = transitionKeysFor(tr.property);
          if (!keys) continue;
          for (let j = 0; j < keys.length; j++) {
            const key = keys[j];
            const target = transitionGet(style, key);
            if (target == null) continue;
            let anim = anims ? anims.get(key) : null;
            if (anim) {
              anim.to = target;
            } else {
              let from = prev ? prev[key] : undefined;
              // translate 首次出现时以 0px 为起点（transform 从 none 变为具体值）
              if (from === undefined && key.indexOf('translate.') === 0) from = '0px';
              if (from !== undefined && from !== target && transitionInterpolable(from, target)) {
                if (!anims) { anims = new Map(); this._transitionAnims.set(el, anims); }
                anim = {
                  from: from, to: target,
                  start: t + tr.delay, dur: tr.duration, easing: tr.easing
                };
                anims.set(key, anim);
                started = true;
              }
            }
            if (anim) {
              let v = transitionValueAt(anim, t);
              if (t >= anim.start + anim.dur) v = anim.to;
              transitionSet(style, key, v);
              next[key] = v;
            } else {
              next[key] = target;
            }
          }
        }
        this._transitionPresented.set(el, next);
      }
      if (started) this.scheduleTransitionTick();
    }

    scheduleTransitionTick() {
      if (this._transitionRAF || !this._active || this._destroyed) return;
      const self = this;
      const interval = 1000 / this.perf.quality.fps;
      const wait = Math.max(0, interval - (performance.now() - this._lastTransitionTick));
      if (wait) {
        this._transitionRAF = requestAnimationFrame(function () {
          self._transitionRAF = null;
          self.scheduleTransitionTick();
        });
        return;
      }
      this._transitionRAF = requestAnimationFrame(function (ts) {
        self._transitionRAF = null;
        self._lastTransitionTick = ts || performance.now();
        if (self._destroyed || !self._active) return;
        self.tickTransitions(self._lastTransitionTick);
      });
    }

    /** 推进一帧：更新所有进行中的过渡；有布局属性变化就重排，否则只重绘 */
    tickTransitions(now) {
      if (!this._transitionAnims.size && !this.timeline.active) return;
      const t = now != null ? now : performance.now();
      const animation = this.timeline.tick(t);
      let needLayout = false;
      let active = animation.active;
      const finishedEls = [];
      const self = this;
      this._transitionAnims.forEach(function (anims, el) {
        const style = el._style;
        if (!style) { finishedEls.push(el); return; }
        const presented = self._transitionPresented.get(el) || (self._transitionPresented.set(el, {}), {});
        anims.forEach(function (anim, key) {
          const end = anim.start + anim.dur;
          if (TRANSITION_LAYOUT_KEYS[key] && t >= anim.start) needLayout = true;
          if (t >= end) {
            transitionSet(style, key, anim.to);
            presented[key] = anim.to;
            anims.delete(key);
          } else {
            const v = transitionValueAt(anim, t);
            transitionSet(style, key, v);
            presented[key] = v;
            active = true;
            if (TRANSITION_LAYOUT_KEYS[key]) needLayout = true;
          }
        });
        if (!anims.size) finishedEls.push(el);
      });
      for (let i = 0; i < finishedEls.length; i++) this._transitionAnims.delete(finishedEls[i]);
      this.invalidation.bump('paint');
      if (needLayout) this.relayout();
      else this.paint();
      if (active) this.scheduleTransitionTick();
    }

    /** 只重排重绘、不重算样式：图片尺寸到位等场景走这里，省去整页样式计算 */
    relayout(dirtyElements) {
      if (!this.doc || !this.layoutResult || !this._active || this._destroyed) return;
      try {
        const t0 = performance.now();
        this.cancelProgressivePaint();
        this.layoutResult = dirtyElements && dirtyElements.length && global.Aurora.Layout.incremental ?
          global.Aurora.Layout.incremental(this.layoutResult, this.doc, this, dirtyElements) :
          global.Aurora.Layout.layout(this.doc, this);
        this.invalidation.bump('geometry');
        this.recordLayout();
        const t1 = performance.now();
        this.scrollY = clamp(this.scrollY, 0, this.maxScrollY());
        this.scrollX = clamp(this.scrollX, 0, this.maxScrollX());
        this.paint();
        const t2 = performance.now();
        this.stats.layout = t1 - t0;
        this.stats.paint = t2 - t1;
        this.stats.boxes = this.layoutResult.boxCount;
        this.docHeight = this.layoutResult.docHeight;
        this.paintOverlay();
        this.updateAddress();
        this.emitUpdate();
      } catch (err) {
        this.log('error', '重排失败: ' + err.message);
      }
    }

    /** 图片陆续加载时合并成一次重排，避免每张图各触发一轮整页布局 */
    scheduleRelayout(element) {
      this.invalidation.request('layout', element || null, 'resource-or-size');
    }

    paintOverlay() {
      if (this._dormant || !this.octx || !this._active || this._destroyed) return;
      const w = this.viewport.width;
      const h = this.viewport.height;
      this.octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.octx.clearRect(0, 0, w, h);
      if (this.selectedElement && this.selectedElement._box) {
        global.Aurora.Paint.highlightBox(this.octx, this.selectedElement._box, this);
      }
    }

    selectElement(el) {
      this.selectedElement = el;
      this.paintOverlay();
      this.emitUpdate();
    }

    updateAddress() {
      // 由外壳 UI 读取 engine.url / engine.title
    }

    maxScrollX() {
      if (!this.layoutResult) return 0;
      return Math.max(0, Math.max(this.layoutResult.docWidth, this.layoutResult.rootBox.scrollW || 0) - this.viewport.width);
    }

    scrollTo(y, x) {
      this.scrollY = clamp(y, 0, this.maxScrollY());
      if (x != null) this.scrollX = clamp(x, 0, this.maxScrollX());
      this.invalidation.request('paint', null, 'scroll');
      this.captureHistory();
      this.emitUpdate(true);
    }

    scrollIntoView(el) {
      if (!el || !el._box) return;
      const box = el._box, V = global.Aurora.Visual;
      for (let parent = box.parent; parent; parent = parent.parent) {
        const r = V.rect(box, this), offset = V.offset(parent, this);
        const left = parent.contentX + offset.x, top = parent.contentY + offset.y;
        if (/^(auto|scroll|hidden)$/.test(parent.style.overflowY)) {
          const delta = r.y < top ? r.y - top : Math.max(0, r.y + r.h - top - parent.contentH);
          parent.scrollY = clamp(parent.scrollY + delta, 0, Math.max(0, parent.scrollH - parent.contentH));
        }
        if (/^(auto|scroll|hidden)$/.test(parent.style.overflowX)) {
          const delta = r.x < left ? r.x - left : Math.max(0, r.x + r.w - left - parent.contentW);
          parent.scrollX = clamp(parent.scrollX + delta, 0, Math.max(0, parent.scrollW - parent.contentW));
        }
      }
      const r = V.rect(box, this);
      const dy = r.y < 0 ? r.y : Math.max(0, r.y + r.h - this.viewport.height);
      const dx = r.x < 0 ? r.x : Math.max(0, r.x + r.w - this.viewport.width);
      this.scrollTo(this.scrollY + dy, this.scrollX + dx);
    }

    /* ---------------- 交互 ---------------- */

    bindEvents() {
      const canvas = this.canvas;
      canvas.tabIndex = 0;
      canvas.style.outline = 'none';
      const listen = (target, name, fn, options) => {
        target.addEventListener(name, fn, options);
        this._listeners.push([target, name, fn, options]);
      };
      listen(canvas, 'mousemove', e => this.handleMouseMove(e));
      listen(canvas, 'mousedown', e => this.handleMouseDown(e));
      listen(canvas, 'click', e => this.handleClick(e));
      listen(canvas, 'auxclick', e => { if (e.button === 1) this.handleClick(e); });
      listen(canvas, 'wheel', e => { e.preventDefault(); this.markInput(); this.handleWheel(e); }, { passive: false });
      listen(canvas, 'keydown', e => this.handleKeyDown(e));
      listen(canvas, 'blur', () => {
        // 文本编辑器在同一任务中接管焦点，不要把新焦点立即清除。
        setTimeout(() => {
          if (this._destroyed) return;
          if (document.activeElement !== this.textInput.textarea && document.activeElement !== this._selectPopup &&
              !(this._selectPopup && this._selectPopup.contains(document.activeElement))) this.blurFocus();
        }, 0);
      });
      listen(document, 'mouseup', e => {
        this._dragText = null;
        if (e.target !== canvas) this._pressedElement = null;
        if (this.state.active) { this.state.active = null; this.scheduleRefresh('active-release'); }
      });
      listen(document, 'mousemove', e => {
        if (!this._dragText || !e.buttons || !this.focusElement) return;
        const pt = this.eventPoint(e), caret = this.caretIndexFromPoint(this.focusElement, pt.x, pt.y);
        this.textInput.setSelection(this._dragText.anchor, caret);
      });
      listen(window, 'blur', () => { this._pressedElement = null; this.state.active = null; this._dragText = null; this.textInput.blur(); });
      listen(canvas, 'pointercancel', () => { this._pressedElement = null; this.state.active = null; this._dragText = null; });
    }

    eventPoint(e) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: (e.clientX - rect.left) * this.viewport.width / (rect.width || this.viewport.width),
        y: (e.clientY - rect.top) * this.viewport.height / (rect.height || this.viewport.height) };
    }

    hitAt(x, y) {
      if (this._destroyed) return null;
      // 分带绘制期间新盒几何与显示像素不一致：按最近提交帧命中，避免整次点击被丢弃。
      // 首次绘制完成前尚无可见帧，仍返回 null。
      const layout = this._paintRAF ? this._committedLayout : this.layoutResult;
      if (!layout) return null;
      return global.Aurora.Layout.hitTest(layout.rootBox, x, y, this);
    }

    updateHover(el) {
      this._hoverElement = el;
      const hover = new Set();
      for (let node = el; node; node = node.parent) if (node.nodeType === 1) hover.add(node);
      if (!setEquals(hover, this.state.hover)) { this.state.hover = hover; this.scheduleRefresh('hover'); }
      this.updateCursor(el);
    }

    handleMouseMove(e) {
      // 分带绘制期间 hitAt 暂无可用结果；这不是移出元素，不能清空 hover 并触发整页重算。
      if (!this.layoutResult || this._paintRAF || this._destroyed) return;
      const pt = this.eventPoint(e), hit = this.hitAt(pt.x, pt.y);
      this.updateHover(hit ? hit.element : null);
    }

    updateCursor(el) {
      let cursor = 'default';
      for (let node = el; node; node = node.parent) {
        if (node._style && node._style.cursor && node._style.cursor !== 'auto') { cursor = node._style.cursor; break; }
      }
      if (cursor === 'default' && this.closestTag(el, 'a')) cursor = 'pointer';
      this.canvas.style.cursor = cursor;
    }

    closestTag(el, tag) {
      for (let node = el; node; node = node.parent) if (node.tagName === tag) return node;
      return null;
    }

    closestControl(el) {
      for (let node = el; node; node = node.parent) if (/^(input|textarea|select|button)$/.test(node.tagName)) return node;
      return null;
    }

    activationTarget(el) {
      return this.closestControl(el) || this.closestTag(el, 'a') ||
        global.Aurora.Forms.labelControl(this.closestTag(el, 'label'), this.doc) || el;
    }

    handleMouseDown(e) {
      if (e.button > 1 || !this._active) return;
      this.markInput();
      const pt = this.eventPoint(e), hit = this.hitAt(pt.x, pt.y);
      // 窗口激活/合成点击可能没有独立 mousemove；按下时同步 hover，避免迟到移动在编辑测量中再触发整页重算。
      this.updateHover(hit ? hit.element : null);
      this._pressedElement = hit ? this.activationTarget(hit.element) : null;
      if (!hit) return;
      this.state.active = hit.element;
      const control = this.closestControl(hit.element);
      const target = control || this.closestTag(hit.element, 'a');
      if (target && !global.Aurora.Forms.disabled(target)) {
        e.preventDefault();
        this.focusControl(target, pt.x, pt.y);
        if (this.textInput.textarea && /^(input|textarea)$/.test(target.tagName)) this._dragText = { anchor: target._caret || 0 };
      } else {
        this.blurFocus();
        this.canvas.focus({ preventScroll: true });
      }
      this.scheduleRefresh('active');
    }

    handleClick(e) {
      const pt = this.eventPoint(e), hit = this.hitAt(pt.x, pt.y);
      // 分带绘制期间 hitAt 会暂缓命中；同一次点击里按下时已确认过的元素仍然有效，避免吞掉点击
      const fallback = this._pressedElement;
      if ((!hit && !fallback) || e.button > 1) return;
      const target = this.activationTarget(hit ? hit.element : fallback);
      const pressed = this._pressedElement;
      this._pressedElement = null;
      if (e.detail !== 0 && pressed !== target) return;
      e.preventDefault();
      this.markInput();
      this.activateElement(target, e);
    }

    activateElement(el, event) {
      const F = global.Aurora.Forms;
      if (!el || F.disabled(el)) return;
      if (el.tagName === 'a' && el.attributes.href) return this.followLink(el, event);
      this.focusControl(el);
      if (F.activate(el, this.doc)) { this.scheduleRefresh('checked'); return; }
      if (el.tagName === 'select') { this.openSelect(el); return; }
      const type = (el.attributes.type || (el.tagName === 'button' ? 'submit' : 'text')).toLowerCase();
      if (type === 'reset') {
        const form = F.formOwner(el, this.doc);
        if (form) { F.reset(form, this.doc); this.scheduleRefresh('form-reset'); }
      } else if (type === 'submit' || type === 'image') return this.submitForm(el);
    }

    async submitForm(control) {
      const F = global.Aurora.Forms;
      const form = control && control.tagName === 'form' ? control : F.formOwner(control, this.doc);
      if (!form) return false;
      const explicit = control && /^(button|input)$/.test(control.tagName) && /^(submit|image)$/.test(control.attributes.type || (control.tagName === 'button' ? 'submit' : 'text'));
      const submitter = explicit ? control : F.formControls(form, this.doc).find(el =>
        !F.disabled(el) && (el.tagName === 'button' && (!el.attributes.type || el.attributes.type === 'submit') || el.tagName === 'input' && /^(submit|image)$/.test(el.attributes.type)));
      const request = F.buildSubmission(form, submitter, this.doc, this.baseURL);
      if (!request.valid) {
        this.focusControl(request.validation.firstInvalid);
        this.scrollIntoView(request.validation.firstInvalid);
        this.log('warn', '请填写必填字段');
        this.invalidation.request('paint', null, 'validation');
        return false;
      }
      if (!/^https?:\/\//i.test(request.url) || !/^(GET|POST)$/.test(request.method) ||
          request.enctype !== 'application/x-www-form-urlencoded') {
        this.log('warn', '不支持的表单协议、方法或编码'); return false;
      }
      if (request.target && !/^(_self|_top|_parent)$/i.test(request.target)) {
        if (request.method === 'GET') { this.openExternally(request.url, 'newtab'); return true; }
        this.log('warn', 'POST 表单仅支持当前标签'); return false;
      }
      this.notifyFormSubmit(form, request);
      await this.navigate(request.url, request);
      return !this._loadError;
    }

    /** 表单即将提交：交给外壳/密码库读取凭据并决定是否提示保存。 */
    notifyFormSubmit(form, request) {
      if (typeof this.onFormSubmit !== 'function') return;
      try {
        const F = global.Aurora.Forms;
        this.onFormSubmit({
          engine: this,
          form: form,
          controls: F.formControls(form, this.doc),
          request: request
        });
      } catch (e) {
        this.log('warn', '表单提交回调失败：' + (e && e.message || e));
      }
    }

    /** 终态文档布局完成：交给密码库做登录表单识别与自动填充。 */
    notifyDocumentReady() {
      if (typeof this.onDocumentReady !== 'function') return;
      try {
        this.onDocumentReady(this);
      } catch (e) {
        this.log('warn', '文档就绪回调失败：' + (e && e.message || e));
      }
    }

    controlEdited(el) {
      if (!el || this._destroyed || this._dormant || !this._active) return;
      this.markInput();
      this.invalidation.bump('paint');
      // 固定尺寸控件内容变化不会影响布局；原生 textarea 负责选择/撤销/组合。
      this.invalidation.request('paint', el, 'control-edit');
    }

    openSelect(el) {
      this.closeSelect();
      const F = global.Aurora.Forms, options = F.optionElements(el);
      const popup = document.createElement('div');
      popup.tabIndex = -1; popup.setAttribute('role', 'listbox');
      const r = global.Aurora.Visual.rect(el._box, this), canvas = this.canvas.getBoundingClientRect();
      popup.style.cssText = 'position:fixed;z-index:2147483645;background:white;color:black;border:1px solid #777;max-height:240px;overflow:auto;box-shadow:0 3px 12px #888;';
      popup.style.left = canvas.left + r.x + 'px'; popup.style.top = Math.min(canvas.top + r.y + r.h, window.innerHeight - 100) + 'px';
      popup.style.minWidth = Math.max(80, r.w) + 'px';
      options.forEach((option, index) => {
        const button = document.createElement('button'); button.type = 'button'; button.setAttribute('role', 'option');
        button.textContent = F.textValue(option) || this.elementLabel(option);
        button.style.cssText = 'display:block;width:100%;text-align:left;border:0;padding:5px 12px;background:white;color:black;';
        button.disabled = 'disabled' in option.attributes || (option.parent.tagName === 'optgroup' && 'disabled' in option.parent.attributes);
        button.addEventListener('click', event => { event.stopPropagation(); this.selectOption(el, index); this.closeSelect(); this.canvas.focus(); });
        popup.appendChild(button);
      });
      popup.addEventListener('keydown', event => {
        if (event.key === 'Escape') { this.closeSelect(); this.canvas.focus(); event.preventDefault(); }
      });
      document.body.appendChild(popup); this._selectPopup = popup; popup.focus();
      this._selectDismiss = event => { if (!popup.contains(event.target) && event.target !== this.canvas) this.closeSelect(); };
      document.addEventListener('mousedown', this._selectDismiss);
    }

    selectOption(el, index) {
      const options = global.Aurora.Forms.optionElements(el);
      if (!options[index] || 'disabled' in options[index].attributes) return;
      options.forEach((option, i) => { option._selected = i === index; });
      el._selectedIndex = index;
      this.controlEdited(el);
    }

    closeSelect() {
      if (this._selectDismiss) document.removeEventListener('mousedown', this._selectDismiss);
      this._selectDismiss = null;
      if (this._selectPopup) this._selectPopup.remove();
      this._selectPopup = null;
    }

    elementLabel(el) {
      let text = '';
      (function walk(n) {
        if (text) return;
        if (n.nodeType === 3) text += n.data;
        if (n.children) for (let i = 0; i < n.children.length; i++) walk(n.children[i]);
      })(el);
      return text.trim().slice(0, 40) || el.tagName.toLowerCase();
    }

    followLink(link, event) {
      const attrs = link && link.attributes || {};
      const href = link && link.attributes ? attrs.href : link;
      if (!href || /^javascript:/i.test(href)) return;
      const abs = this.resolveURL(href);
      if (/^aurora:\/\//i.test(href)) return this.loadBuiltIn(href.slice('aurora://'.length).replace(/\/$/, ''));
      if (!/^https?:\/\//i.test(abs)) {
        if (/^(mailto|tel):/i.test(abs)) this.openExternally(abs, 'system');
        else this.log('warn', '已阻止不安全的外部协议');
        return;
      }
      if (attrs.download != null || /^_blank$/i.test(attrs.target || '') || event && (event.metaKey || event.ctrlKey || event.button === 1)) {
        return this.openExternally(abs, attrs.download != null ? 'download' : 'newtab');
      }
      const targetURL = new URL(abs), currentURL = new URL(this.url, this.baseURL);
      if ((href.charAt(0) === '#' || targetURL.hash) && targetURL.origin === currentURL.origin && targetURL.pathname === currentURL.pathname && targetURL.search === currentURL.search) {
        this.captureHistory();
        this.url = abs;
        let id = targetURL.hash.slice(1);
        try { id = decodeURIComponent(id); } catch (e) { /* 无效转义按字面查找 */ }
        const target = id && (this.findElementById(id) || this.findElementByName(id));
        if (target) this.scrollIntoView(target); else if (!id) this.scrollTo(0);
        this.pushHistory(); this.emitUpdate(); return;
      }
      return this.navigate(abs);
    }

    openExternally(url, mode) {
      if (global.AuroraShell && typeof global.AuroraShell.openExternal === 'function') global.AuroraShell.openExternal(url, mode || 'newtab');
      else this.log('warn', '当前宿主不支持外部打开');
    }

    findElementById(id) {
      let found = null;
      (function walk(node) {
        if (found || !node.children) return;
        for (let i = 0; i < node.children.length; i++) {
          const c = node.children[i];
          if (c.nodeType === 1) {
            if (c.attributes.id === id) { found = c; return; }
            walk(c);
          }
        }
      })(this.doc);
      return found;
    }

    findElementByName(name) {
      let found = null;
      (function walk(node) {
        if (found || !node.children) return;
        for (let i = 0; i < node.children.length; i++) {
          const c = node.children[i];
          if (c.nodeType === 1) {
            if (c.tagName === 'a' && c.attributes.name === name) { found = c; return; }
            walk(c);
          }
        }
      })(this.doc);
      return found;
    }

    focusControl(el, clickX, clickY) {
      if (!el || global.Aurora.Forms.disabled(el)) return;
      if (this.focusElement && this.focusElement !== el) this.focusElement._focused = false;
      this.focusElement = el; this.state.focus = el; el._focused = true;
      if (/^(input|textarea)$/.test(el.tagName)) {
        const caret = clickX == null ? (el._caret == null ? global.Aurora.Forms.textValue(el).length : el._caret) : this.caretIndexFromPoint(el, clickX, clickY);
        el._caret = caret;
        if (!this.textInput.attach(el, caret)) this.canvas.focus({ preventScroll: true });
        this.startCaretBlink();
      } else { this.textInput.blur(); this.canvas.focus({ preventScroll: true }); this.stopCaretBlink(); }
      this.scheduleRefresh('focus');
    }

    caretIndexFromPoint(el, clickX, clickY) {
      if (!el._box) return 0;
      const box = el._box, ctx = this.measureCtx, o = global.Aurora.Visual.offset(box, this);
      ctx.font = global.Aurora.Layout.fontString(box.style);
      const text = global.Aurora.Forms.textValue(el);
      const lines = el.tagName === 'textarea' ? text.split('\n') : [text];
      const lineHeight = box.style.lineHeight || box.style.fontSize * 1.2;
      const row = clamp(Math.floor(((clickY == null ? box.contentY + o.y : clickY) - box.contentY - o.y + (el._textScrollY || 0)) / lineHeight), 0, lines.length - 1);
      const startX = box.contentX + o.x + 2 - (el._textScrollX || 0);
      let prefix = 0;
      for (let i = 0; i < row; i++) prefix += lines[i].length + 1;
      let best = 0, distance = Infinity, index = 0;
      for (const ch of [''].concat(Array.from(lines[row]))) {
        index += ch.length;
        const d = Math.abs(startX + ctx.measureText(lines[row].slice(0, index)).width - clickX);
        if (d < distance) { distance = d; best = index; }
      }
      return prefix + best;
    }

    startCaretBlink() {
      const self = this;
      this.stopCaretBlink();
      this.caretVisible = true;
      this.caretTimer = setInterval(function () {
        self.caretVisible = !self.caretVisible;
        if (self.focusElement && self.focusElement._box) {
          self.paint();
        }
      }, 550);
    }

    stopCaretBlink() {
      if (this.caretTimer) {
        clearInterval(this.caretTimer);
        this.caretTimer = null;
      }
      this.caretVisible = false;
    }

    blurFocus() {
      this.textInput.blur();
      if (this.focusElement) this.focusElement._focused = false;
      this.focusElement = null; this.state.focus = null;
      this.stopCaretBlink();
      this.scheduleRefresh('blur');
    }

    focusables() {
      return global.Aurora.Forms.focusables(this.doc).filter(el => {
        for (let p = el; p && p.nodeType === 1; p = p.parent) if (p._style && (p._style.display === 'none' || p._style.visibility === 'hidden')) return false;
        return !!el._box;
      });
    }

    moveFocus(delta) {
      const list = this.focusables();
      if (!list.length) return;
      let idx = list.indexOf(this.focusElement);
      if (idx === -1) idx = delta > 0 ? -1 : list.length;
      const next = list[(idx + delta + list.length) % list.length];
      this.focusControl(next); this.scrollIntoView(next);
    }

    handleKeyDown(e) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      this.markInput();
      const el = this.focusElement;
      if (e.key === 'Tab') { e.preventDefault(); this.moveFocus(e.shiftKey ? -1 : 1); return; }
      if (e.key === 'Escape') { this.closeSelect(); this.blurFocus(); return; }
      if (el && el.tagName === 'select' && /^(ArrowDown|ArrowUp|Home|End)$/.test(e.key)) {
        e.preventDefault();
        const options = global.Aurora.Forms.optionElements(el);
        const direction = e.key === 'ArrowUp' ? -1 : 1;
        let index = e.key === 'Home' ? -1 : e.key === 'End' ? options.length : el._selectedIndex;
        const step = e.key === 'End' ? -1 : direction;
        for (index += step; index >= 0 && index < options.length; index += step) {
          if (!('disabled' in options[index].attributes) && !(options[index].parent.tagName === 'optgroup' && 'disabled' in options[index].parent.attributes)) { this.selectOption(el, index); break; }
        }
        return;
      }
      if (el && (e.key === 'Enter' || e.key === ' ') && !this.textInput.textarea) {
        e.preventDefault(); this.activateElement(el, e); return;
      }
      const amount = e.key === 'PageDown' || e.key === ' ' ? this.viewport.height * 0.9 * (e.shiftKey ? -1 : 1) :
        e.key === 'PageUp' ? -this.viewport.height * 0.9 : e.key === 'ArrowDown' ? 40 : e.key === 'ArrowUp' ? -40 : 0;
      if (amount || /^(Home|End|ArrowLeft|ArrowRight)$/.test(e.key)) {
        e.preventDefault();
        if (e.key === 'Home' || e.key === 'End') this.scrollTo(e.key === 'Home' ? 0 : this.maxScrollY());
        else this.applyWheel(null, e.key === 'ArrowLeft' ? -40 : e.key === 'ArrowRight' ? 40 : 0, amount);
      }
    }

    insertText(el, str) {
      if (!el || global.Aurora.Forms.disabled(el) || 'readonly' in el.attributes) return;
      const value = global.Aurora.Forms.textValue(el), start = el._selectionStart == null ? (el._caret || 0) : el._selectionStart;
      const end = el._selectionEnd == null ? start : el._selectionEnd;
      el._value = value.slice(0, start) + str + value.slice(end);
      el._caret = el._selectionStart = el._selectionEnd = start + str.length;
      if (this.textInput.textarea) this.textInput.attach(el, el._caret);
      this.controlEdited(el);
    }

    handleWheel(e) {
      const unitX = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.viewport.width : 1;
      const unitY = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.viewport.height : 1;
      this._wheelDX = (this._wheelDX || 0) + (e.deltaX || 0) * unitX;
      this._wheelDY = (this._wheelDY || 0) + (e.deltaY || 0) * unitY;
      this._wheelEvent = e;
      if (this._wheelRAF != null || this._wheelTimer != null) return;
      const flushWheel = () => {
        if (this._wheelRAF != null) { cancelAnimationFrame(this._wheelRAF); this._wheelRAF = null; }
        if (this._wheelTimer != null) { clearTimeout(this._wheelTimer); this._wheelTimer = null; }
        if (!this._active || this._destroyed) return;
        this.applyWheel(this._wheelEvent, this._wheelDX, this._wheelDY);
        this._wheelDX = this._wheelDY = 0; this._wheelEvent = null;
      };
      this._wheelRAF = requestAnimationFrame(flushWheel);
      // rAF 在窗口遮挡/后台时可能暂停，滚轮合并用短定时器兜底，避免滚动被吞
      this._wheelTimer = setTimeout(flushWheel, 16);
    }

    applyWheel(e, dx, dy) {
      const pt = e ? this.eventPoint(e) : null;
      const hit = pt ? this.hitAt(pt.x, pt.y) : this.focusElement && { box: this.focusElement._box };
      for (let box = hit && hit.box; box; box = box.parent) {
        if (box.anonymous) continue;
        if (/^(auto|scroll)$/.test(box.style.overflowY)) {
          const before = box.scrollY;
          box.scrollY = clamp(before + dy, 0, Math.max(0, box.scrollH - box.contentH));
          dy -= box.scrollY - before;
        }
        if (/^(auto|scroll)$/.test(box.style.overflowX)) {
          const before = box.scrollX;
          box.scrollX = clamp(before + dx, 0, Math.max(0, box.scrollW - box.contentW));
          dx -= box.scrollX - before;
        }
      }
      this.scrollTo(this.scrollY + dy, this.scrollX + dx);
    }

    /* ---------------- 信息 ---------------- */

    getStatus() {
      return {
        url: this.url,
        title: this.title,
        viewport: this.viewport,
        scrollY: this.scrollY,
        docHeight: this.docHeight || 0,
        stats: this.stats,
        canGoBack: this.canGoBack(),
        canGoForward: this.canGoForward()
      };
    }

    /** 仍在加载中的外部样式表数量（自检/截图时用来等待样式稳定） */
    pendingSheets() {
      return this._pendingSheets || 0;
    }

    getStats() {
      return {
        nodes: this.stats.nodes,
        boxes: this.stats.boxes,
        rules: this.stats.rules,
        style: this.stats.style,
        layout: this.stats.layout,
        paint: this.stats.paint,
        parse: this.stats.parse,
        sandbox: this.stats.sandbox,
        load: this.stats.load,
        htmlParse: this.stats.htmlParse,
        sheets: this.stats.sheets,
        docStyles: this.stats.docStyles,
        firstPaint: this.stats.firstPaint || 0,
        paintBands: this.stats.paintBands || 0,
        paintFirstBandMs: this.stats.paintFirstBandMs || 0,
        paintTotalMs: this.stats.paintTotalMs || 0,
        perfTier: this.perf.tier,
        paintCount: this._paintCount,
        trace: (this._progTrace || []).join(' '),
        sandboxMode: this.stats.sandboxMode || '',
        backend: this.backend,
        wasmStatus: this.wasmStatus,
        userscripts: this.stats.userscripts || 0,
        hostType: global.webkit ? 'WKWebView' : 'browser', renderer: 'aurora-canvas',
        customRenderer: true, fallbackUsed: this._fallbackUsed,
        layoutMode: this._layoutMode || 'full', layoutFallback: this._layoutFallback,
        documentGeneration: this.docGen, frameGeneration: this._frameGeneration,
        versions: Object.assign({}, this.invalidation.versions),
        metrics: Object.assign({}, this.invalidation.counters),
        inputSamples: this._inputSamples.slice(), loading: this._loading, loadError: this._loadError || null,
        stalledSheets: this._stalledSheets || 0
      };
    }

    /**
     * 销毁引擎：标签关闭时调用。
     * 停掉过渡动画帧、合并重排定时器、光标闪烁定时器，并移除沙箱 iframe 与 message 监听，
     * 之后所有异步回调都会因为 _destroyed 直接返回，避免继续操作已从 DOM 移除的画布。
     */
    destroy() {
      this._destroyed = true;
      this._navigationGen++;
      this.invalidation.cancel(true);
      this.timeline.reset();
      this.textInput.destroy();
      this.closeSelect();
      this._resourceControllers.forEach(controller => controller.abort());
      this._resourceControllers.clear();
      this._listeners.forEach(entry => entry[0].removeEventListener(entry[1], entry[2], entry[3]));
      this._listeners = [];
      this._suppressRefresh = true;
      this.cancelProgressivePaint();
      if (this._transitionRAF) {
        cancelAnimationFrame(this._transitionRAF);
        this._transitionRAF = null;
      }
      if (this._relayoutTimer) {
        clearTimeout(this._relayoutTimer);
        this._relayoutTimer = null;
      }
      if (this.caretTimer) {
        clearInterval(this.caretTimer);
        this.caretTimer = null;
      }
      if (this._sandboxCleanup) {
        this._sandboxCleanup();
        this._sandboxCleanup = null;
      }
      this._pageScriptReleaseCurrent();
      if (this._sandboxIframe && this._sandboxIframe.parentNode) {
        this._sandboxIframe.parentNode.removeChild(this._sandboxIframe);
      }
      this._sandboxIframe = null;
      if (this._messageListener && typeof window !== 'undefined') {
        window.removeEventListener('message', this._messageListener);
        this._messageListener = null;
      }
      this.doc = null;
      this.layoutResult = null;
      this._committedLayout = null;
      this.styleResult = null;
      this.images = new Map();
    }
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  global.Aurora.Engine = Engine;
})(window);
