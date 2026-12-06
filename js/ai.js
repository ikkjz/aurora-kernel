/*
 * Aurora AI：右侧助手面板、AI 服务商配置、页面理解与界面翻译。
 * 只负责“把用户的请求发给他自己配置的服务商”，不经过 Aurora 服务器。
 */
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AuroraAI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  /* ---------------- 服务商 ---------------- */

  const PROVIDERS = [
    { id: 'deepseek', name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', region: 'cn' },
    { id: 'bigmodel', name: '智谱 BigModel', kind: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', region: 'cn' },
    { id: 'qwen', name: '阿里云百炼', kind: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', region: 'cn' },
    { id: 'minimax', name: 'MiniMax', kind: 'openai', baseUrl: 'https://api.minimax.chat/v1', model: 'abab6.5s-chat', region: 'cn' },
    { id: 'kimi', name: '月之暗面 Kimi', kind: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', region: 'cn' },
    { id: 'zcode', name: 'ZCode', kind: 'openai', baseUrl: '', model: '', region: 'cn', hint: '填写 ZCode 网关地址与模型' },
    { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', region: 'global' },
    { id: 'claude', name: 'Claude', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-haiku-latest', region: 'global' },
    { id: 'gemini', name: 'Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-1.5-flash', region: 'global' }
  ];

  const CHAT_SYSTEM = [
    '你是 Aurora 浏览器内置的 AI 助手。',
    '回答简洁、直接，使用与用户相同的语言。',
    '用户可能附加当前界面的标题、地址和文本；请基于这些内容回答，信息不足时直接说明。',
    '不要编造页面上不存在的按钮或数据。'
  ].join('');

  const TRANSLATE_SYSTEM = '你是专业的界面本地化译者。只输出请求要求的 JSON 数组，不添加解释。';

  const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TITLE: 1, PRE: 1, CODE: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1, OPTION: 1, SVG: 1 };

  let ctx = null;
  let panel = null;
  let panelOpen = false;
  let bar = null;
  let busyChat = false;
  let busyTranslate = false;
  let surfaceLang = null;
  let session = null;
  let chat = [];
  let lastOfferedKey = '';

  /* ---------------- 语言识别 ---------------- */

  function detectLanguage(text) {
    const sample = String(text || '').slice(0, 20000);
    const counts = { han: 0, kana: 0, hangul: 0, arabic: 0, cyrillic: 0, latin: 0 };
    for (const ch of sample) {
      const c = ch.codePointAt(0);
      if (c >= 0x4e00 && c <= 0x9fff) counts.han++;
      else if (c >= 0x3040 && c <= 0x30ff) counts.kana++;
      else if (c >= 0xac00 && c <= 0xd7af) counts.hangul++;
      else if (c >= 0x0600 && c <= 0x06ff) counts.arabic++;
      else if (c >= 0x0400 && c <= 0x04ff) counts.cyrillic++;
      else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) counts.latin++;
    }
    if (counts.kana > 4) return { code: 'ja', label: '日语' };
    if (counts.hangul > 4) return { code: 'ko', label: '韩语' };
    if (counts.arabic > 4) return { code: 'ar', label: '阿拉伯语' };
    if (counts.cyrillic > Math.max(6, counts.latin)) return { code: 'ru', label: '俄语' };
    if (counts.han > counts.latin) return { code: 'zh', label: '中文' };
    if (counts.latin > 8) return { code: 'en', label: '英语' };
    return { code: 'und', label: '未知' };
  }

  /* ---------------- 文本收集 ---------------- */

  function collectTextNodes(rootNode, limit) {
    const nodes = [];
    if (!rootNode) return nodes;
    (function walk(node) {
      if (!node || nodes.length >= limit) return;
      if (node.nodeType === 3) {
        const text = String(node.data || '');
        const trimmed = text.trim();
        if (!trimmed) return;
        if (!/[A-Za-z\u00C0-\u024F\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\uAC00-\uD7AF]/.test(trimmed)) return;
        nodes.push({ node: node, original: text, trimmed: trimmed });
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 9) return;
      const tag = node.tagName ? String(node.tagName).toUpperCase() : '';
      if (SKIP_TAGS[tag]) return;
      if (node.attributes && /(^|\s)no-translate(\s|$)/.test(node.attributes.class || '')) return;
      const children = node.children || [];
      for (let i = 0; i < children.length && nodes.length < limit; i++) walk(children[i]);
    })(rootNode);
    return nodes;
  }

  function collectPlainText(rootNode, limit) {
    let out = '';
    if (!rootNode) return out;
    (function walk(node) {
      if (!node || out.length >= limit) return;
      if (node.nodeType === 3) {
        const text = String(node.data || '').replace(/\s+/g, ' ').trim();
        if (text) out += text + ' ';
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 9) return;
      const tag = node.tagName ? String(node.tagName).toUpperCase() : '';
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      const children = node.children || [];
      for (let i = 0; i < children.length && out.length < limit; i++) walk(children[i]);
    })(rootNode);
    return out.slice(0, limit);
  }

  function padOriginal(original, core) {
    const leading = /^\s*/.exec(original)[0];
    const trailing = /\s*$/.exec(original)[0];
    return leading + core + trailing;
  }

  /* ---------------- 请求 ---------------- */

  function fetchWithTimeout(url, options, timeout) {
    const limit = timeout || 45000;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    const merged = Object.assign({}, options, controller ? { signal: controller.signal } : {});
    const request = fetch(url, merged);
    // 原生桥可能不响应 AbortSignal：用竞速兜底，确保界面不会无限等待
    const guard = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (controller) controller.abort();
        reject(new Error('timeout'));
      }, limit);
    });
    return Promise.race([request, guard]).finally(function () { clearTimeout(timer); });
  }

  /** 原生外壳（iOS）可提供 aiFetch 代理，绕开 file:// 页面的 CORS 限制 */
  function platformFetch(url, options, timeout) {
    const platform = root.AuroraPlatform;
    if (platform && typeof platform.aiFetch === 'function') {
      const request = platform.aiFetch(url, {
        method: options.method || 'GET',
        headers: options.headers || {},
        body: options.body == null ? null : options.body,
        timeout: timeout || 45000
      });
      // 原生桥可能不响应 AbortSignal：在 JS 侧兜底超时，避免界面一直等待
      const limit = timeout || 45000;
      return Promise.race([
        request,
        new Promise(function (_, reject) {
          setTimeout(function () { reject(new Error('timeout')); }, limit);
        })
      ]);
    }
    return fetchWithTimeout(url, options, timeout);
  }

  function settings() { return ctx ? ctx.getSettings() : {}; }
  function saveSettings() { if (ctx) ctx.saveSettings(); }
  function toast(message) { if (ctx && ctx.toast) ctx.toast(message); }

  function customProviders() {
    const list = settings().aiCustom;
    return Array.isArray(list) ? list : [];
  }

  function providers() {
    const builtins = PROVIDERS.map(function (p) {
      const cfg = configFor(p.id);
      return Object.assign({}, p, { configured: !!cfg.apiKey, custom: false });
    });
    const customs = customProviders().map(function (p) {
      const cfg = configFor(p.id);
      return Object.assign({}, p, { configured: !!cfg.apiKey, custom: true });
    });
    return builtins.concat(customs);
  }

  function providerById(id) {
    const all = providers();
    return all.find(function (p) { return p.id === id; }) || all[0];
  }

  function activeProvider() {
    return providerById(settings().aiProvider || 'deepseek');
  }

  function configFor(id) {
    const builtin = PROVIDERS.find(function (p) { return p.id === id; });
    const custom = customProviders().find(function (p) { return p.id === id; });
    const base = builtin || custom || {};
    const stored = (settings().aiConfigs || {})[id] || {};
    return {
      id: id,
      name: base.name || id,
      kind: base.kind || 'openai',
      baseUrl: stored.baseUrl != null ? stored.baseUrl : (base.baseUrl || ''),
      model: stored.model != null ? stored.model : (base.model || ''),
      apiKey: stored.apiKey || ''
    };
  }

  function saveConfig(id, patch) {
    const configs = settings().aiConfigs || {};
    configs[id] = Object.assign({}, configs[id] || {}, patch || {});
    settings().aiConfigs = configs;
    saveSettings();
  }

  function addCustom(input) {
    const data = input || {};
    const name = String(data.name || '').trim();
    if (!name) return '';
    const id = 'custom-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const list = customProviders().slice();
    list.push({
      id: id,
      name: name,
      kind: ['openai', 'anthropic', 'gemini'].indexOf(data.kind) >= 0 ? data.kind : 'openai',
      baseUrl: String(data.baseUrl || '').trim(),
      model: String(data.model || '').trim(),
      region: 'custom'
    });
    settings().aiCustom = list;
    saveSettings();
    saveConfig(id, { apiKey: String(data.apiKey || '') });
    return id;
  }

  function removeCustom(id) {
    settings().aiCustom = customProviders().filter(function (p) { return p.id !== id; });
    const configs = settings().aiConfigs || {};
    delete configs[id];
    settings().aiConfigs = configs;
    if (settings().aiProvider === id) settings().aiProvider = 'deepseek';
    saveSettings();
  }

  function setActive(id) {
    settings().aiProvider = id;
    saveSettings();
  }

  function isConfigured() {
    const cfg = configFor(activeProvider().id);
    return !!(cfg.apiKey && cfg.baseUrl && cfg.model);
  }

  function friendlyError(error) {
    const message = String((error && error.message) || error || '');
    if (message === 'not-configured') return '还没有配置 AI 服务商，请先在设置中填写 API Key。';
    if (/abort|timeout/i.test(message)) return '请求超时，请稍后重试。';
    if (/Failed to fetch|NetworkError|Load failed/i.test(message)) {
      return '请求失败：网络不通，或该服务商不允许浏览器直连（CORS）。';
    }
    if (/^HTTP 401|^HTTP 403/.test(message)) return 'API Key 无效或没有权限（' + message + '）。';
    if (/^HTTP 429/.test(message)) return '请求过于频繁或额度不足（HTTP 429）。';
    if (/^HTTP 404/.test(message)) return '接口地址或模型不存在（HTTP 404）。';
    return message || '请求失败，请稍后重试。';
  }

  function errorText(json, status) {
    if (json) {
      const err = json.error;
      if (typeof err === 'string') return 'HTTP ' + status + ' ' + err;
      if (err && err.message) return 'HTTP ' + status + ' ' + err.message;
      if (json.message) return 'HTTP ' + status + ' ' + json.message;
    }
    return 'HTTP ' + status;
  }

  async function chatRaw(messages, options) {
    const opts = options || {};
    const provider = activeProvider();
    const cfg = configFor(provider.id);
    if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) throw new Error('not-configured');
    const system = opts.system || CHAT_SYSTEM;
    const temperature = opts.temperature == null ? 0.7 : opts.temperature;
    const maxTokens = opts.maxTokens || 1200;
    const kind = provider.kind || 'openai';

    if (kind === 'anthropic') {
      const url = cfg.baseUrl.replace(/\/+$/, '') + '/messages';
      const response = await platformFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: Math.max(64, maxTokens),
          system: system,
          messages: messages.filter(function (m) { return m.role !== 'system'; })
        })
      }, opts.timeout);
      const json = await response.json().catch(function () { return null; });
      if (!response.ok) throw new Error(errorText(json, response.status));
      const parts = (json && json.content) || [];
      return parts.filter(function (p) { return p.type === 'text'; }).map(function (p) { return p.text; }).join('\n');
    }

    if (kind === 'gemini') {
      const url = cfg.baseUrl.replace(/\/+$/, '') + '/models/' + encodeURIComponent(cfg.model) +
        ':generateContent?key=' + encodeURIComponent(cfg.apiKey);
      const contents = messages.filter(function (m) { return m.role !== 'system'; }).map(function (m) {
        return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] };
      });
      const response = await platformFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: contents,
          systemInstruction: { parts: [{ text: system }] },
          generationConfig: { temperature: temperature, maxOutputTokens: maxTokens }
        })
      }, opts.timeout);
      const json = await response.json().catch(function () { return null; });
      if (!response.ok) throw new Error(errorText(json, response.status));
      const candidates = (json && json.candidates) || [];
      const parts = candidates[0] && candidates[0].content && candidates[0].content.parts || [];
      return parts.map(function (p) { return p.text || ''; }).join('');
    }

    let url = cfg.baseUrl.replace(/\/+$/, '');
    if (!/\/chat\/completions$/i.test(url)) url += '/chat/completions';
    const body = {
      model: cfg.model,
      messages: [{ role: 'system', content: system }].concat(messages),
      temperature: temperature,
      max_tokens: maxTokens
    };
    const response = await platformFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(body)
    }, opts.timeout);
    const json = await response.json().catch(function () { return null; });
    if (!response.ok) throw new Error(errorText(json, response.status));
    const message = json && json.choices && json.choices[0] && json.choices[0].message;
    if (!message) throw new Error('服务商返回了空结果');
    return String(message.content == null ? message.reasoning_content || '' : message.content);
  }

  function parseTranslations(text, count) {
    let raw = String(text || '').trim();
    raw = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const start = raw.indexOf('[');
    const end = raw.lastIndexOf(']');
    if (start >= 0 && end > start) raw = raw.slice(start, end + 1);
    try {
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return null;
      const out = list.map(function (item) { return String(item == null ? '' : item); });
      while (out.length < count) out.push('');
      return out;
    } catch (e) {
      return null;
    }
  }

  async function testConnection() {
    try {
      const text = await chatRaw([{ role: 'user', content: '请只回复 OK' }], { maxTokens: 16, temperature: 0 });
      return { ok: true, text: String(text || '').trim() || 'OK' };
    } catch (error) {
      return { ok: false, error: friendlyError(error) };
    }
  }

  /* ---------------- 当前界面 ---------------- */

  function activeSurface() {
    return ctx && ctx.surface ? ctx.surface() : null;
  }

  function surfaceRoot(surface) {
    if (!surface) return null;
    if (surface.kind === 'page') return surface.doc || (surface.engine && surface.engine.doc) || null;
    return surface.root || null;
  }

  function surfaceKey(surface) {
    if (!surface) return '';
    const gen = surface.engine && surface.engine.docGen != null ? surface.engine.docGen : '';
    return surface.kind + '|' + (surface.url || '') + '|' + gen;
  }

  function pageContextText(limit) {
    const surface = activeSurface();
    const root = surfaceRoot(surface);
    if (!surface || !root) return '';
    const text = collectPlainText(root, limit || 3000);
    return '界面标题：' + (surface.title || '') + '\n地址：' + (surface.url || '') + '\n界面文本：\n' + text.slice(0, limit || 3000);
  }

  /* ---------------- 翻译 ---------------- */

  function ensureBar() {
    if (bar && bar.isConnected) return bar;
    const stage = root.document.getElementById('stage');
    if (!stage) return null;
    bar = root.document.createElement('div');
    bar.id = 'translate-bar';
    bar.className = 'translate-bar';
    bar.hidden = true;
    stage.appendChild(bar);
    return bar;
  }

  function renderBar(mode, data) {
    const node = ensureBar();
    if (!node) return;
    node.innerHTML = '';
    const info = data || {};
    const icon = root.document.createElement('span');
    icon.className = 'tb-icon';
    icon.textContent = '译';
    node.appendChild(icon);
    const text = root.document.createElement('span');
    text.className = 'tb-text';
    node.appendChild(text);

    if (mode === 'offer') {
      text.textContent = '检测到' + info.label + '界面，是否翻译成中文？';
      if (isConfigured()) {
        const translate = root.document.createElement('button');
        translate.className = 'tb-btn primary';
        translate.textContent = '翻译成中文';
        translate.addEventListener('click', function () { translatePage('replace'); });
        const bilingual = root.document.createElement('button');
        bilingual.className = 'tb-btn';
        bilingual.textContent = '中英对照';
        bilingual.addEventListener('click', function () { translatePage('bilingual'); });
        node.appendChild(translate);
        node.appendChild(bilingual);
      } else {
        const setup = root.document.createElement('button');
        setup.className = 'tb-btn primary';
        setup.textContent = '配置 AI 翻译';
        setup.addEventListener('click', function () { if (ctx.openSettings) ctx.openSettings('ai'); });
        node.appendChild(setup);
      }
    } else if (mode === 'busy') {
      text.textContent = '正在翻译' + (info.label ? info.label + '界面' : '') + '…';
    } else if (mode === 'done') {
      text.textContent = '已翻译 ' + info.count + ' 处文本' + (info.mode === 'bilingual' ? '（中英对照）' : '');
      const restore = root.document.createElement('button');
      restore.className = 'tb-btn';
      restore.textContent = '还原原文';
      restore.addEventListener('click', function () { restoreTranslation(); });
      node.appendChild(restore);
    } else if (mode === 'error') {
      text.textContent = '翻译失败：' + info.message;
      const retry = root.document.createElement('button');
      retry.className = 'tb-btn';
      retry.textContent = '重试';
      retry.addEventListener('click', function () { translatePage(settings().aiTranslateMode || 'replace'); });
      node.appendChild(retry);
    }

    const close = root.document.createElement('button');
    close.className = 'tb-close';
    close.type = 'button';
    close.title = '关闭';
    close.textContent = '×';
    close.addEventListener('click', hideBar);
    node.appendChild(close);
    node.hidden = false;
  }

  function hideBar() {
    if (bar) bar.hidden = true;
  }

  function maybeOfferTranslation(force) {
    if (!ctx) return;
    if (settings().aiTranslatePrompt === false) { hideBar(); return; }
    const surface = activeSurface();
    const rootNode = surfaceRoot(surface);
    if (!surface || !rootNode) { hideBar(); return; }
    const key = surfaceKey(surface);
    if (session && session.key !== key) {
      // 页面已切换：丢弃旧的翻译节点，避免“还原”作用到已经离开的文档
      session = null;
      updateActionState();
    }
    if (!force && key === lastOfferedKey) {
      if (session && session.key === key) return;
      return;
    }
    const nodes = collectTextNodes(rootNode, 40);
    if (nodes.length < 2) { hideBar(); return; }
    const lang = detectLanguage(nodes.map(function (n) { return n.trimmed; }).join(' ').slice(0, 8000));
    surfaceLang = lang;
    lastOfferedKey = key;
    if (lang.code === 'zh' || lang.code === 'und') { hideBar(); return; }
    if (session && session.key === key) {
      renderBar('done', { count: session.count, mode: session.mode });
      return;
    }
    renderBar('offer', lang);
  }

  async function translateBatch(items, langLabel) {
    const payload = JSON.stringify(items.map(function (item) { return item.trimmed; }));
    const reply = await chatRaw([{
      role: 'user',
      content: '把下面 JSON 数组里的每一条' + langLabel + '界面文本翻译成简体中文。' +
        '保留专有名词、URL、代码和占位符（如 %s、{name}）原样。' +
        '只返回一个与输入等长的 JSON 字符串数组，不要额外说明。\n' + payload
    }], { system: TRANSLATE_SYSTEM, temperature: 0.2, maxTokens: 2048 });
    return parseTranslations(reply, items.length);
  }

  async function translatePage(mode) {
    if (busyTranslate) return;
    if (!isConfigured()) {
      toast('请先在设置中配置 AI 服务商');
      if (ctx.openSettings) ctx.openSettings('ai');
      return;
    }
    const surface = activeSurface();
    const rootNode = surfaceRoot(surface);
    if (!surface || !rootNode) { toast('当前界面没有可翻译的文本'); return; }
    const key = surfaceKey(surface);
    if (session && session.key === key) restoreTranslation(false);
    const nodes = collectTextNodes(rootNode, 120);
    if (!nodes.length) { toast('当前界面没有可翻译的文本'); return; }

    busyTranslate = true;
    const lang = detectLanguage(nodes.map(function (n) { return n.trimmed; }).join(' ').slice(0, 8000));
    renderBar('busy', { label: lang.label });
    try {
      let translated = 0;
      const wanted = mode === 'bilingual' ? 'bilingual' : 'replace';
      const saved = [];
      for (let i = 0; i < nodes.length; i += 20) {
        const batch = nodes.slice(i, i + 20);
        const result = await translateBatch(batch, lang.code === 'en' ? '英语' : lang.label);
        if (!result) throw new Error('invalid-translation');
        batch.forEach(function (item, index) {
          const value = String(result[index] || '').trim();
          if (!value) return;
          const core = wanted === 'bilingual' ? item.trimmed + '（' + value + '）' : value;
          item.node.data = padOriginal(item.original, core);
          saved.push({ node: item.node, original: item.original });
          translated++;
        });
      }
      session = { key: key, surface: surface, nodes: saved, mode: wanted, count: translated };
      if (ctx.refreshSurface) ctx.refreshSurface(surface);
      renderBar('done', { count: translated, mode: wanted });
      toast('已翻译 ' + translated + ' 处文本');
      chat.push({ role: 'assistant', content: '已把当前界面的 ' + translated + ' 处文本翻译成中文' + (wanted === 'bilingual' ? '（中英对照）' : '') + '。' });
      if (panelOpen) renderLog();
      updateActionState();
    } catch (error) {
      renderBar('error', { message: friendlyError(error) });
      toast(friendlyError(error));
    } finally {
      busyTranslate = false;
    }
  }

  function restoreTranslation(notify) {
    if (!session) {
      if (notify !== false) toast('当前没有可还原的翻译');
      return false;
    }
    session.nodes.forEach(function (item) {
      try { item.node.data = item.original; } catch (e) { /* ignore */ }
    });
    if (ctx.refreshSurface) ctx.refreshSurface(session.surface);
    session = null;
    hideBar();
    updateActionState();
    if (notify !== false) toast('已还原原文');
    return true;
  }

  function hasTranslation() { return !!session; }

  function surfaceLanguage() {
    const surface = activeSurface();
    const rootNode = surfaceRoot(surface);
    if (!rootNode) return { code: 'und', label: '未知' };
    const nodes = collectTextNodes(rootNode, 40);
    return detectLanguage(nodes.map(function (n) { return n.trimmed; }).join(' ').slice(0, 8000));
  }

  /* ---------------- 面板 ---------------- */

  function buildPanel() {
    const host = root.document.getElementById('ai-panel');
    if (!host) return null;
    host.innerHTML = '';
    panel = host;

    const head = document.createElement('div');
    head.className = 'ai-head';
    const title = document.createElement('div');
    title.className = 'ai-title';
    const spark = document.createElement('span');
    spark.className = 'ai-spark';
    spark.textContent = '✦';
    title.appendChild(spark);
    title.appendChild(document.createTextNode('Aurora AI'));
    head.appendChild(title);
    const provider = document.createElement('span');
    provider.className = 'ai-provider';
    provider.id = 'ai-provider-chip';
    head.appendChild(provider);
    const gear = document.createElement('button');
    gear.className = 'ai-icon-btn';
    gear.type = 'button';
    gear.title = 'AI 设置';
    gear.textContent = '⚙';
    gear.addEventListener('click', function () { if (ctx.openSettings) ctx.openSettings('ai'); });
    head.appendChild(gear);
    const close = document.createElement('button');
    close.className = 'ai-icon-btn';
    close.type = 'button';
    close.title = '关闭';
    close.textContent = '×';
    close.addEventListener('click', function () { setOpen(false); });
    head.appendChild(close);
    host.appendChild(head);

    const actions = document.createElement('div');
    actions.className = 'ai-actions';
    [
      ['summary', '总结页面'],
      ['understand', '理解界面'],
      ['translate', '翻译页面'],
      ['bilingual', '中英对照'],
      ['restore', '还原原文']
    ].forEach(function (pair) {
      const btn = document.createElement('button');
      btn.className = 'ai-action';
      btn.type = 'button';
      btn.setAttribute('data-action', pair[0]);
      btn.textContent = pair[1];
      btn.addEventListener('click', function () { handleAction(pair[0]); });
      actions.appendChild(btn);
    });
    host.appendChild(actions);

    const log = document.createElement('div');
    log.className = 'ai-log';
    log.id = 'ai-log';
    host.appendChild(log);

    const compose = document.createElement('div');
    compose.className = 'ai-compose';
    const input = document.createElement('textarea');
    input.className = 'ai-input';
    input.placeholder = '问点什么，或让它总结当前页面…';
    input.rows = 2;
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendChat(input.value);
      }
    });
    compose.appendChild(input);
    const tools = document.createElement('div');
    tools.className = 'ai-compose-tools';
    const attach = document.createElement('label');
    attach.className = 'ai-attach';
    const attachInput = document.createElement('input');
    attachInput.type = 'checkbox';
    attachInput.checked = true;
    attach.appendChild(attachInput);
    attach.appendChild(document.createTextNode('附带当前页面'));
    tools.appendChild(attach);
    const send = document.createElement('button');
    send.className = 'ai-send';
    send.type = 'button';
    send.textContent = '发送';
    send.addEventListener('click', function () { sendChat(input.value); });
    tools.appendChild(send);
    compose.appendChild(tools);
    host.appendChild(compose);

    panel._input = input;
    panel._attach = attachInput;
    panel._send = send;
    panel._log = log;
    return host;
  }

  function providerLabel() {
    const provider = activeProvider();
    return provider.name + (isConfigured() ? '' : ' · 未配置');
  }

  function renderLog() {
    if (!panel) return;
    const chip = panel.querySelector('#ai-provider-chip');
    if (chip) chip.textContent = providerLabel();
    const log = panel._log;
    if (!log) return;
    log.innerHTML = '';

    if (!isConfigured()) {
      const setup = document.createElement('div');
      setup.className = 'ai-setup';
      const title = document.createElement('div');
      title.className = 'ai-setup-title';
      title.textContent = '还没有配置 AI 服务商';
      setup.appendChild(title);
      const desc = document.createElement('div');
      desc.className = 'ai-setup-desc';
      desc.textContent = '在设置中选择 DeepSeek、智谱、OpenAI、Claude、Gemini 等，或添加自定义服务商。';
      setup.appendChild(desc);
      const btn = document.createElement('button');
      btn.className = 'ai-setup-btn';
      btn.type = 'button';
      btn.textContent = '去设置 AI';
      btn.addEventListener('click', function () { if (ctx.openSettings) ctx.openSettings('ai'); });
      setup.appendChild(btn);
      log.appendChild(setup);
      return;
    }

    if (!chat.length) {
      const welcome = document.createElement('div');
      welcome.className = 'ai-welcome';
      welcome.textContent = '你好，我是 Aurora AI。可以聊天、总结当前页面、解释界面，或把英文界面翻译成中文。';
      log.appendChild(welcome);
      const suggestions = document.createElement('div');
      suggestions.className = 'ai-suggestions';
      ['这个页面是做什么的？', '帮我总结当前页面', '有哪些可以操作的地方？'].forEach(function (text) {
        const chip = document.createElement('button');
        chip.className = 'ai-suggestion';
        chip.type = 'button';
        chip.textContent = text;
        chip.addEventListener('click', function () { sendChat(text); });
        suggestions.appendChild(chip);
      });
      log.appendChild(suggestions);
      return;
    }

    chat.forEach(function (message) {
      const bubble = document.createElement('div');
      bubble.className = 'ai-msg ' + (message.role === 'user' ? 'user' : 'assistant') +
        (message.error ? ' error' : '');
      bubble.textContent = message.content;
      log.appendChild(bubble);
    });
    if (busyChat) {
      const typing = document.createElement('div');
      typing.className = 'ai-msg assistant typing';
      typing.textContent = '思考中…';
      log.appendChild(typing);
    }
    log.scrollTop = log.scrollHeight;
  }

  function buildMessages(attachContext) {
    const messages = chat.filter(function (m) { return !m.error; }).map(function (m) {
      return { role: m.role === 'user' ? 'user' : 'assistant', content: m.content };
    });
    if (attachContext) {
      const context = pageContextText(3000);
      if (context && messages.length) {
        messages[messages.length - 1].content += '\n\n【当前界面】\n' + context;
      }
    }
    return messages;
  }

  async function sendChat(text) {
    const content = String(text || '').trim();
    if (!content || busyChat) return;
    if (!isConfigured()) {
      toast('请先在设置中配置 AI 服务商');
      if (ctx.openSettings) ctx.openSettings('ai');
      return;
    }
    chat.push({ role: 'user', content: content });
    if (panel && panel._input) panel._input.value = '';
    busyChat = true;
    renderLog();
    const attach = panel && panel._attach ? panel._attach.checked : true;
    try {
      const reply = await chatRaw(buildMessages(attach), { maxTokens: 1400 });
      chat.push({ role: 'assistant', content: String(reply || '').trim() || '（服务商返回了空结果）' });
    } catch (error) {
      chat.push({ role: 'assistant', content: friendlyError(error), error: true });
    } finally {
      busyChat = false;
      renderLog();
      updateActionState();
    }
  }

  function handleAction(action) {
    if (action === 'summary') {
      sendChat('请用简洁的中文总结当前页面：它在做什么、主要内容是什么、有哪些可操作项。');
    } else if (action === 'understand') {
      sendChat('请分析当前界面的结构：每个区域和按钮的用途是什么？我应该先做什么？');
    } else if (action === 'translate') {
      translatePage(settings().aiTranslateMode || 'replace');
    } else if (action === 'bilingual') {
      translatePage('bilingual');
    } else if (action === 'restore') {
      if (!restoreTranslation()) toast('当前没有可还原的翻译');
    }
  }

  function updateActionState() {
    if (!panel) return;
    const restore = panel.querySelector('[data-action="restore"]');
    if (restore) restore.disabled = !session;
  }

  function setOpen(open) {
    if (!panel) buildPanel();
    if (!panel) return;
    panelOpen = !!open;
    panel.classList.toggle('hidden', !panelOpen);
    if (panelOpen) {
      renderLog();
      updateActionState();
      if (panel._input) setTimeout(function () { panel._input.focus(); }, 60);
    }
    if (ctx.onPanelToggle) ctx.onPanelToggle(panelOpen);
  }

  function toggle() { setOpen(!panelOpen); }

  function onSurfaceChange() {
    if (!panel) buildPanel();
    if (panelOpen) renderLog();
    maybeOfferTranslation(false);
  }

  /* ---------------- 初始化 ---------------- */

  function init(api) {
    ctx = api;
    buildPanel();
    if (panel) {
      panel.classList.add('hidden');
      panelOpen = false;
    }
    // 首次进入时如有英文界面，稍后再检测（等待内核完成首帧）
    setTimeout(function () { maybeOfferTranslation(false); }, 600);
  }

  return {
    init: init,
    providers: providers,
    activeProvider: function () { return activeProvider(); },
    configFor: configFor,
    saveConfig: saveConfig,
    setActive: setActive,
    addCustom: addCustom,
    removeCustom: removeCustom,
    isConfigured: isConfigured,
    testConnection: testConnection,
    setOpen: setOpen,
    toggle: toggle,
    isOpen: function () { return panelOpen; },
    translatePage: translatePage,
    restoreTranslation: restoreTranslation,
    hasTranslation: hasTranslation,
    surfaceLanguage: surfaceLanguage,
    onSurfaceChange: onSurfaceChange,
    detectLanguage: detectLanguage,
    parseTranslations: parseTranslations,
    collectTextNodes: collectTextNodes
  };
});