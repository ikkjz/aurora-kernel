/*
 * Aurora 用户脚本：Tampermonkey 风格脚本的解析、匹配、持久化与沙箱注入。
 * 仅负责纯逻辑与生成注入代码；网络/标签页等宿主操作通过 postMessage 交回外壳。
 */
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AuroraUserScripts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const STORAGE_KEY = 'aurora3.userscripts';
  const VALUE_PREFIX = 'aurora3.userscript.values.';
  const MAX_SOURCE_LENGTH = 300000;
  const RUN_AT = {
    'document-start': 'document-start', start: 'document-start',
    'document-end': 'document-end', end: 'document-end',
    'document-idle': 'document-idle', idle: 'document-idle'
  };
  const EXAMPLE_SOURCE = [
    '// ==UserScript==',
    '// @name         Aurora 示例：页面标记',
    '// @namespace    aurora-demo',
    '// @version      1.0.0',
    '// @description  在 example.com 页面右下角显示可点击的标记',
    '// @match        https://example.com/*',
    '// @grant        GM_addStyle',
    '// @grant        GM_getValue',
    '// @grant        GM_setValue',
    '// @run-at       document-idle',
    '// ==/UserScript==',
    '',
    "GM_addStyle('.aurora-demo-badge{position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 12px;border:1px solid #8aa4ff;border-radius:8px;background:#eef3ff;color:#1d3f91;font:13px sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.18)}');",
    "const badge = document.createElement('button');",
    "badge.className = 'aurora-demo-badge';",
    "const runs = Number(GM_getValue('runs', 0)) + 1;",
    "GM_setValue('runs', runs);",
    "badge.textContent = 'Aurora 用户脚本已运行 ' + runs + ' 次';",
    "badge.addEventListener('click', () => badge.remove());",
    "document.body.appendChild(badge);"
  ].join('\n');

  let memoryValue = null;
  let storageOverride = null;

  /** 测试或嵌入宿主可注入一个 Storage 兼容对象；浏览器中默认使用 localStorage。 */
  function configureStorage(storage) {
    storageOverride = storage || null;
  }

  function storageGet(key) {
    try {
      const store = storageOverride || root.localStorage;
      if (store) return store.getItem(key);
    } catch (e) { /* 隐私模式或嵌入宿主禁用存储时使用内存回退 */ }
    return key === STORAGE_KEY ? memoryValue : null;
  }

  function storageSet(key, value) {
    try {
      const store = storageOverride || root.localStorage;
      if (store) { store.setItem(key, value); return; }
    } catch (e) { /* 回退到内存 */ }
    if (key === STORAGE_KEY) memoryValue = value;
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  function allScripts() {
    const raw = storageGet(STORAGE_KEY);
    if (!raw) return [];
    try {
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list.filter(function (item) {
        return item && typeof item.id === 'string' && typeof item.source === 'string';
      }) : [];
    } catch (e) { return []; }
  }

  function saveAll(list) { storageSet(STORAGE_KEY, JSON.stringify(list)); }

  function hashString(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return ('00000000' + (hash >>> 0).toString(16)).slice(-8);
  }

  function normalizeRunAt(value) {
    return RUN_AT[String(value || '').trim().toLowerCase()] || 'document-idle';
  }

  /** 解析 // ==UserScript== 元数据块。名称和至少一个匹配规则是安装前提。 */
  function parseMetadata(source) {
    const text = String(source == null ? '' : source).replace(/^\uFEFF/, '');
    if (text.length > MAX_SOURCE_LENGTH) throw new Error('source-too-large');
    const start = text.indexOf('==UserScript==');
    const end = text.indexOf('==/UserScript==', start + 15);
    if (start < 0 || end < 0) throw new Error('missing-header');
    const header = text.slice(start, end + '==/UserScript=='.length);
    const body = text.slice(start + '==UserScript=='.length, end);
    const meta = {
      name: '', namespace: '', version: '1.0', description: '', author: '',
      matches: [], includes: [], excludes: [], excludeMatches: [], grants: [],
      runAt: 'document-idle', header: header
    };
    const lines = body.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i].trim();
      line = line.replace(/^\/\/+\s?/, '').replace(/^\/\*+\s?/, '').replace(/^\*+\s?/, '').replace(/\s*\*\/$/, '').trim();
      if (line.charAt(0) !== '@') continue;
      const m = line.match(/^@([^\s]+)(?:\s+(.*))?$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const value = String(m[2] || '').trim();
      if (key === 'name') meta.name = value;
      else if (key === 'namespace') meta.namespace = value;
      else if (key === 'version') meta.version = value;
      else if (key === 'description') meta.description = value;
      else if (key === 'author') meta.author = value;
      else if (key === 'run-at') meta.runAt = normalizeRunAt(value);
      else if (key === 'match') { if (value) meta.matches.push(value); }
      else if (key === 'include') { if (value) meta.includes.push(value); }
      else if (key === 'exclude') { if (value) meta.excludes.push(value); }
      else if (key === 'exclude-match') { if (value) meta.excludeMatches.push(value); }
      else if (key === 'grant') { if (value) meta.grants.push(value); }
    }
    if (!meta.name) throw new Error('missing-name');
    if (!meta.matches.length && !meta.includes.length) throw new Error('missing-match');
    meta.name = meta.name.slice(0, 160);
    meta.namespace = meta.namespace.slice(0, 160);
    meta.version = meta.version.slice(0, 64);
    meta.description = meta.description.slice(0, 500);
    meta.author = meta.author.slice(0, 160);
    return meta;
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function globRegex(pattern) {
    let source = '';
    for (const ch of String(pattern)) {
      if (ch === '*') source += '.*';
      else if (ch === '?') source += '.';
      else source += escapeRegExp(ch);
    }
    return new RegExp('^' + source + '$');
  }

  function includeMatches(pattern, url) {
    const raw = String(pattern || '').trim();
    if (!raw) return false;
    if (raw === '<all_urls>') return /^https?:\/\//i.test(url);
    if (raw.length > 2 && raw.charAt(0) === '/' && raw.lastIndexOf('/') > 0) {
      const last = raw.lastIndexOf('/');
      try { return new RegExp(raw.slice(1, last), raw.slice(last + 1)).test(url); }
      catch (e) { return false; }
    }
    try { return globRegex(raw).test(url); }
    catch (e) { return false; }
  }

  /** Chrome/Tampermonkey 的 @match 规则：scheme://host/path，支持 *、*.host 和 * 路径。 */
  function matchPattern(pattern, url) {
    const raw = String(pattern || '').trim();
    if (!raw) return false;
    let parsed;
    try { parsed = new URL(url); } catch (e) { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (raw === '<all_urls>') return true;
    const m = raw.match(/^(\*|https?):\/\/([^/]+)(\/.*)$/);
    if (!m) return false;
    if (m[1] !== '*' && m[1] + ':' !== parsed.protocol) return false;
    const hostPattern = m[2];
    const hostname = parsed.hostname.toLowerCase();
    let hostOk = false;
    if (hostPattern === '*') hostOk = true;
    else if (hostPattern.toLowerCase().indexOf('*.') === 0) {
      const suffix = hostPattern.slice(2).toLowerCase();
      hostOk = hostname === suffix || hostname.endsWith('.' + suffix);
    } else {
      hostOk = hostname === hostPattern.toLowerCase() ||
        hostPattern.toLowerCase() === parsed.host.toLowerCase();
    }
    if (!hostOk) return false;
    try {
      const path = parsed.pathname + parsed.search;
      return globRegex(m[3]).test(path) || globRegex(m[3]).test(parsed.pathname);
    } catch (e) { return false; }
  }

  function matchesURL(script, url) {
    if (!script) return false;
    let parsed;
    try { parsed = new URL(url); } catch (e) { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const matches = script.matches || [];
    const includes = script.includes || [];
    let included = false;
    for (let i = 0; i < matches.length; i++) if (matchPattern(matches[i], url)) { included = true; break; }
    if (!included) for (let i = 0; i < includes.length; i++) if (includeMatches(includes[i], url)) { included = true; break; }
    if (!included) return false;
    const excludes = script.excludes || [];
    for (let i = 0; i < excludes.length; i++) if (includeMatches(excludes[i], url)) return false;
    const excludeMatches = script.excludeMatches || [];
    for (let i = 0; i < excludeMatches.length; i++) if (matchPattern(excludeMatches[i], url)) return false;
    return true;
  }

  function scriptId(meta) {
    return 'us-' + hashString((meta.namespace || '') + '\n' + (meta.name || ''));
  }

  function install(source, options) {
    const text = String(source == null ? '' : source).replace(/^\uFEFF/, '');
    const meta = parseMetadata(text);
    const id = scriptId(meta);
    const list = allScripts();
    const existingIndex = list.findIndex(function (item) { return item.id === id; });
    const existing = existingIndex >= 0 ? list[existingIndex] : null;
    const now = Date.now();
    const record = {
      id: id, name: meta.name, namespace: meta.namespace, version: meta.version,
      description: meta.description, author: meta.author,
      matches: meta.matches.slice(), includes: meta.includes.slice(), excludes: meta.excludes.slice(),
      excludeMatches: meta.excludeMatches.slice(), grants: meta.grants.slice(), runAt: meta.runAt,
      header: meta.header, source: text,
      enabled: options && options.enabled != null ? !!options.enabled : (existing ? existing.enabled : true),
      installedAt: existing ? existing.installedAt : now, updatedAt: now
    };
    if (existingIndex >= 0) list[existingIndex] = record;
    else list.push(record);
    saveAll(list);
    return clone(record);
  }

  function list() { return clone(allScripts()); }

  function update(id, patch) {
    const scripts = allScripts();
    const index = scripts.findIndex(function (item) { return item.id === id; });
    if (index < 0) return null;
    const data = patch || {};
    if (data.enabled != null) scripts[index].enabled = !!data.enabled;
    scripts[index].updatedAt = Date.now();
    saveAll(scripts);
    return clone(scripts[index]);
  }

  function remove(id) {
    const scripts = allScripts();
    const next = scripts.filter(function (item) { return item.id !== id; });
    if (next.length === scripts.length) return false;
    saveAll(next);
    try {
      const store = storageOverride || root.localStorage;
      if (store) {
        const prefix = VALUE_PREFIX + id + '.';
        for (let i = store.length - 1; i >= 0; i--) {
          const key = store.key(i);
          if (key && key.indexOf(prefix) === 0) store.removeItem(key);
        }
      }
    } catch (e) { /* ignore */ }
    return true;
  }

  function matchScripts(scripts, url) {
    return (scripts || []).filter(function (script) { return script && script.enabled !== false && matchesURL(script, url); });
  }

  function scriptsForPhase(scripts, phase) {
    return (scripts || []).filter(function (script) {
      return phase === 'start' ? script.runAt === 'document-start' : script.runAt !== 'document-start';
    });
  }

  function safeJSON(value) {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  }

  /**
   * 页面里执行的引导器。函数会被 toString 后嵌入沙箱，不能引用本模块闭包里的变量。
   * 它给每个脚本独立的函数作用域，并提供同步 GM_*、Promise 版 GM.* 与浏览器扩展风格 API。
   */
  function pageRuntime(scripts, page) {
    const win = window;
    const doc = document;
    const prefix = 'aurora3.userscript.values.';
    let hostStorage = null;
    try { hostStorage = win.parent.localStorage; } catch (e) { /* cross-origin：退回页面存储 */ }
    if (!hostStorage) {
      try { hostStorage = win.localStorage; } catch (e) { /* iframe 存储不可用时使用内存回退 */ }
    }
    if (!hostStorage) {
      const memory = Object.create(null);
      hostStorage = {
        getItem: function (key) { return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null; },
        setItem: function (key, value) { memory[key] = String(value); },
        removeItem: function (key) { delete memory[key]; },
        key: function (index) { return Object.keys(memory)[index] || null; },
        get length() { return Object.keys(memory).length; }
      };
    }
    const store = hostStorage;

    function post(action, payload) {
      try {
        win.parent.postMessage(Object.assign({ __auroraUserscript: 1, action: action }, payload || {}), '*');
      } catch (e) { /* ignore */ }
    }

    function readValue(id, key, fallback) {
      try {
        const raw = store.getItem(prefix + id + '.' + String(key));
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    }
    function writeValue(id, key, value) {
      try { store.setItem(prefix + id + '.' + String(key), JSON.stringify(value)); } catch (e) { /* ignore */ }
    }
    function removeValue(id, key) { try { store.removeItem(prefix + id + '.' + String(key)); } catch (e) { /* ignore */ } }
    function listValues(id) {
      const keys = [];
      try {
        const head = prefix + id + '.';
        for (let i = 0; i < store.length; i++) {
          const key = store.key(i);
          if (key && key.indexOf(head) === 0) keys.push(key.slice(head.length));
        }
      } catch (e) { /* ignore */ }
      return keys;
    }

    function addStyle(css) {
      const style = doc.createElement('style');
      style.textContent = String(css == null ? '' : css);
      (doc.head || doc.documentElement || doc).appendChild(style);
      return style;
    }

    function openInTab(url) {
      const target = String(url || '');
      if (!/^https?:\/\//i.test(target)) throw new Error('GM_openInTab 只接受 http(s) URL');
      post('openTab', { url: target });
    }

    function notify(details) {
      const data = typeof details === 'string' ? { text: details } : (details || {});
      post('notify', { title: String(data.title || page.title || 'Aurora 用户脚本'), text: String(data.text || '') });
    }

    function setClipboard(text) {
      const value = String(text == null ? '' : text);
      try {
        if (win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
          win.navigator.clipboard.writeText(value);
          return;
        }
      } catch (e) { /* fallback */ }
      try {
        const area = doc.createElement('textarea');
        area.value = value;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        doc.body.appendChild(area);
        area.select();
        doc.execCommand('copy');
        area.remove();
      } catch (e) { /* ignore */ }
    }

    function xmlhttpRequest(details) {
      details = details || {};
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const headers = {};
      if (details.headers && typeof details.headers === 'object') {
        Object.keys(details.headers).forEach(function (name) { headers[name] = details.headers[name]; });
      }
      const method = String(details.method || 'GET').toUpperCase();
      const request = win.fetch(String(details.url || ''), {
        method: method,
        headers: headers,
        body: details.data == null ? undefined : String(details.data),
        signal: controller ? controller.signal : undefined
      }).then(function (response) {
        return response.text().then(function (body) {
          let parsed = body;
          if (details.responseType === 'json') {
            try { parsed = JSON.parse(body); } catch (e) { parsed = null; }
          }
          const headerText = [];
          try { response.headers.forEach(function (value, name) { headerText.push(name + ': ' + value); }); } catch (e) { /* ignore */ }
          const result = {
            status: response.status, statusText: response.statusText || '', responseText: body,
            response: parsed, responseHeaders: headerText.join('\r\n'), finalUrl: response.url || details.url,
            readyState: 4
          };
          try { if (typeof details.onreadystatechange === 'function') details.onreadystatechange(result); } catch (e) { /* ignore */ }
          try { if (typeof details.onload === 'function') details.onload(result); } catch (e) { /* ignore */ }
          return result;
        });
      }).catch(function (error) {
        try { if (typeof details.onerror === 'function') details.onerror({ status: 0, error: String(error) }); } catch (e) { /* ignore */ }
        throw error;
      });
      request.abort = function () { try { if (controller) controller.abort(); } catch (e) { /* ignore */ } };
      return request;
    }

    function makeInfo(script) {
      return {
        scriptHandler: 'Aurora 用户脚本', version: '0.1.0',
        script: {
          id: script.id, name: script.name, namespace: script.namespace, version: script.version,
          description: script.description, author: script.author, matches: script.matches || [],
          includes: script.includes || [], excludes: script.excludes || [], grants: script.grants || [],
          runAt: script.runAt
        },
        scriptMetaStr: script.header || ''
      };
    }

    function makeStorage(script) {
      function get(keys, callback) {
        const out = {};
        try {
          if (keys == null) {
            listValues(script.id).forEach(function (key) { out[key] = readValue(script.id, key, undefined); });
          } else if (typeof keys === 'string') {
            const value = readValue(script.id, keys, undefined);
            if (value !== undefined) out[keys] = value;
          } else if (Array.isArray(keys)) {
            keys.forEach(function (key) {
              const value = readValue(script.id, key, undefined);
              if (value !== undefined) out[key] = value;
            });
          } else if (typeof keys === 'object') {
            Object.keys(keys).forEach(function (key) { out[key] = readValue(script.id, key, keys[key]); });
          }
        } catch (e) { /* ignore */ }
        const promise = Promise.resolve(out);
        if (typeof callback === 'function') promise.then(callback);
        return promise;
      }
      function set(items, callback) {
        try { Object.keys(items || {}).forEach(function (key) { writeValue(script.id, key, items[key]); }); } catch (e) { /* ignore */ }
        const promise = Promise.resolve();
        if (typeof callback === 'function') promise.then(callback);
        return promise;
      }
      function removeKeys(keys, callback) {
        const list = Array.isArray(keys) ? keys : [keys];
        list.forEach(function (key) { removeValue(script.id, key); });
        const promise = Promise.resolve();
        if (typeof callback === 'function') promise.then(callback);
        return promise;
      }
      function clear(callback) {
        listValues(script.id).forEach(function (key) { removeValue(script.id, key); });
        const promise = Promise.resolve();
        if (typeof callback === 'function') promise.then(callback);
        return promise;
      }
      return { get: get, set: set, remove: removeKeys, clear: clear };
    }

    function makeBrowserApi(script) {
      const tabInfo = { id: page.tabId || 1, url: page.url || '', title: page.title || '', active: true, currentWindow: true };
      const api = {
        storage: { local: makeStorage(script) },
        tabs: {
          query: function (query) {
            let ok = true;
            if (query) {
              if (query.active != null && !!query.active !== tabInfo.active) ok = false;
              if (query.title && tabInfo.title.indexOf(String(query.title)) < 0) ok = false;
            }
            return Promise.resolve(ok ? [Object.assign({}, tabInfo)] : []);
          },
          create: function (options) {
            const url = String((options && options.url) || '');
            if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error('tabs.create 只接受 http(s) URL'));
            post('openTab', { url: url });
            return Promise.resolve({ url: url, active: true });
          }
        },
        runtime: {
          id: 'aurora-userscript-' + script.id,
          getManifest: function () { return { name: 'Aurora 用户脚本', version: '0.1.0', manifest_version: 3 }; },
          getURL: function (path) { try { return new URL(String(path || ''), page.url).href; } catch (e) { return String(path || ''); } }
        },
        notifications: {
          create: function (id, options) { notify(options); return Promise.resolve(String(id || ('aurora-userscript-' + script.id))); }
        },
        ui: { notify: function (text) { post('toast', { text: String(text || '') }); } }
      };
      return api;
    }

    for (let i = 0; i < scripts.length; i++) {
      const script = scripts[i];
      const info = makeInfo(script);
      const browser = makeBrowserApi(script);
      const GM = {
        info: info,
        getValue: function (key, fallback) { return Promise.resolve(readValue(script.id, key, fallback)); },
        setValue: function (key, value) { writeValue(script.id, key, value); return Promise.resolve(); },
        deleteValue: function (key) { removeValue(script.id, key); return Promise.resolve(); },
        listValues: function () { return Promise.resolve(listValues(script.id)); },
        addStyle: addStyle,
        xmlHttpRequest: xmlhttpRequest,
        notification: notify,
        setClipboard: setClipboard,
        openInTab: openInTab
      };
      const args = [
        'GM', 'GM_info', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues',
        'GM_addStyle', 'GM_xmlhttpRequest', 'GM_notification', 'GM_setClipboard', 'GM_openInTab',
        'GM_log', 'unsafeWindow', 'AuroraBrowser', 'browser', 'chrome'
      ];
      const values = [
        GM, info,
        function (key, fallback) { return readValue(script.id, key, fallback); },
        function (key, value) { writeValue(script.id, key, value); },
        function (key) { removeValue(script.id, key); },
        function () { return listValues(script.id); },
        addStyle, xmlhttpRequest, notify, setClipboard, openInTab,
        function () { try { win.console.log.apply(win.console, arguments); } catch (e) { /* ignore */ } },
        win, browser, browser, browser
      ];
      try {
        const fn = new Function(args.join(','), script.code + '\n//# sourceURL=aurora-userscript-' + script.id + '.user.js');
        const returned = fn.apply(win, values);
        if (returned && typeof returned.then === 'function') {
          returned.catch(function (error) {
            try { win.console.error('[Aurora 用户脚本] ' + script.name, error); } catch (e) { /* ignore */ }
            post('log', { level: 'error', script: script.name, message: String(error && error.message || error) });
          });
        }
      } catch (error) {
        try { win.console.error('[Aurora 用户脚本] ' + script.name, error); } catch (e) { /* ignore */ }
        post('log', { level: 'error', script: script.name, message: String(error && error.message || error) });
      }
    }
  }

  /** 生成单个阶段里要放进 <script> 标签的代码；正文经过 JSON 转义，不能闭合外层标签。 */
  function injectionSource(scripts, url, page, phase) {
    const picked = scriptsForPhase(scripts, phase).map(function (script) {
      return {
        id: script.id, name: script.name, namespace: script.namespace || '', version: script.version || '',
        description: script.description || '', author: script.author || '', matches: script.matches || [],
        includes: script.includes || [], excludes: script.excludes || [], grants: script.grants || [],
        runAt: script.runAt || 'document-idle', header: script.header || '', code: script.source || ''
      };
    });
    if (!picked.length) return '';
    const info = Object.assign({ url: String(url || ''), title: '', tabId: 1 }, page || {});
    return '(' + pageRuntime.toString() + ')(' + safeJSON(picked) + ',' + safeJSON(info) + ');';
  }

  function injectionTags(scripts, url, page, phase) {
    const code = injectionSource(scripts, url, page, phase);
    if (!code) return '';
    return '<script data-aurora-userscript="' + (phase === 'start' ? 'start' : 'end') + '">' + code + '</scr' + 'ipt>';
  }

  return {
    configureStorage: configureStorage,
    parseMetadata: parseMetadata,
    matchPattern: matchPattern,
    includeMatches: includeMatches,
    matchesURL: matchesURL,
    scriptId: scriptId,
    matchScripts: matchScripts,
    install: install,
    list: list,
    update: update,
    remove: remove,
    exampleSource: function () { return EXAMPLE_SOURCE; },
    injectionSource: injectionSource,
    injectionTags: injectionTags
  };
});
