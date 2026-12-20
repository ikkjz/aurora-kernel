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

  // 接口格式：自定义服务商从中选择，也可以修改内置服务商使用的格式
  const API_KINDS = [
    ['openai', 'OpenAI 兼容（Chat Completions）'],
    ['openai-responses', 'OpenAI Responses'],
    ['anthropic', 'Anthropic Messages'],
    ['gemini', 'Gemini GenerateContent']
  ];

  // 服务商图标：品牌主色的字母标记，不使用各家商标图形
  const PROVIDER_MARKS = {
    deepseek: { text: 'D', from: '#4D6BFE', to: '#8FB0FF' },
    bigmodel: { text: '智', from: '#3B5BDB', to: '#7F97F3' },
    qwen: { text: '千', from: '#FF7A1A', to: '#FFB36B' },
    minimax: { text: 'M', from: '#E0334C', to: '#FF7D8E' },
    kimi: { text: 'K', from: '#15161B', to: '#43454F' },
    zcode: { text: 'Z', from: '#5B46C8', to: '#9D8CF2' },
    openai: { text: 'O', from: '#10A37F', to: '#5FD3B4' },
    claude: { text: 'C', from: '#C9663F', to: '#EBA283' },
    gemini: { text: 'G', from: '#3B7DF8', to: '#9B72CB' }
  };
  const CUSTOM_MARK = { text: '＋', from: '#7C8594', to: '#A9B1BD' };

  function providerMark(provider) {
    return PROVIDER_MARKS[provider && provider.id] || CUSTOM_MARK;
  }

  // 自定义服务商的接口地址只接受 http(s)，避免把 API Key 发往其他协议
  function validBaseUrl(value) {
    try {
      const url = new URL(String(value || '').trim());
      return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.href : '';
    } catch (e) { return ''; }
  }

  const CHAT_SYSTEM = [
    '你是 Aurora 浏览器内置的 AI 助手。',
    '回答简洁、直接，使用与用户相同的语言。',
    '用户可能附加当前界面的标题、地址和文本；请基于这些内容回答，信息不足时直接说明。',
    '不要编造页面上不存在的按钮或数据。'
  ].join('');

  const TRANSLATE_SYSTEM = '你是专业的界面本地化译者。只输出请求要求的 JSON 数组，不添加解释。';
  const TRANSLATE_TARGETS = [
    ['zh-CN', '简体中文'], ['zh-TW', '繁體中文'], ['en', '英语'], ['ja', '日语'], ['ko', '韩语']
  ];
  const TRANSLATE_TARGET_SHORT = { 'zh-CN': '中文', 'zh-TW': '繁體中文', en: '英语', ja: '日语', ko: '韩语' };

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

  const LANGUAGE_LABELS = {
    zh: '中文', en: '英语', ja: '日语', ko: '韩语', ar: '阿拉伯语', ru: '俄语',
    fr: '法语', de: '德语', es: '西班牙语', pt: '葡萄牙语', it: '意大利语',
    nl: '荷兰语', vi: '越南语', th: '泰语', hi: '印地语', he: '希伯来语', el: '希腊语'
  };
  const HAN_CHAR = /[\u4e00-\u9fff]/;
  const LATIN_CHAR = /[A-Za-z]/;
  const LATIN_STOPWORDS = {
    en: 'the and of to in is for on with this that you are from by your have not or we will can at as an be it'.split(' '),
    fr: 'le la les des du de et est pour dans une un que qui sur avec pas vous nous ce cette sont au aux votre ou'.split(' '),
    de: 'der die das und ist zu den von mit ein eine nicht auf für sie wir ich es sich bei auch werden dem des im ihre ihren'.split(' '),
    es: 'el la los las de que y en un una para por con no es del se su al como más pero sus le ya o este esta son tu'.split(' '),
    pt: 'o a os as de que e do da em um uma para com não por mais dos das ao se na no como mas seu sua você esta são'.split(' '),
    it: 'il lo la gli le di che e in un una per con non del della da al come più ma sono questo questa si nel tuo tua'.split(' '),
    nl: 'de het een en van in is dat op te voor met niet zijn aan er maar om ook als bij uit dan nog wel deze dit'.split(' '),
    vi: 'và của là có cho các trong không được với một này để những khi từ theo đã về bạn của hoặc trang'.split(' ')
  };
  const LATIN_STOPWORD_SETS = Object.keys(LATIN_STOPWORDS).reduce(function (out, code) {
    out[code] = new Set(LATIN_STOPWORDS[code]);
    return out;
  }, {});

  function language(code) {
    return { code: code, label: LANGUAGE_LABELS[code] || '未知' };
  }

  function translationTarget(code) {
    const key = TRANSLATE_TARGETS.some(function (pair) { return pair[0] === code; }) ? code : 'zh-CN';
    const pair = TRANSLATE_TARGETS.find(function (item) { return item[0] === key; });
    return { code: key, label: pair[1], short: TRANSLATE_TARGET_SHORT[key] };
  }

  function sameLanguage(sourceCode, targetCode) {
    const source = String(sourceCode || '').toLowerCase().split('-')[0];
    const target = String(targetCode || '').toLowerCase();
    // 简体中文与繁體中文使用同一书写系统码，但互译有意义；其余语言按基础语言码判断。
    if (target === 'zh-tw') return false;
    return !!source && source === target.split('-')[0];
  }

  /** 统计各书写系统的字母数；标点、数字与空白不计入。 */
  function countScripts(text, counts) {
    const out = counts || { han: 0, kana: 0, hangul: 0, arabic: 0, cyrillic: 0, latin: 0, thai: 0, devanagari: 0, hebrew: 0, greek: 0 };
    for (const ch of text) {
      const c = ch.codePointAt(0);
      if (c >= 0x4e00 && c <= 0x9fff) out.han++;
      else if (c >= 0x3040 && c <= 0x30ff) out.kana++;
      else if (c >= 0xac00 && c <= 0xd7af) out.hangul++;
      else if (c >= 0x0600 && c <= 0x06ff) out.arabic++;
      else if (c >= 0x0400 && c <= 0x04ff) out.cyrillic++;
      else if (c >= 0x0e00 && c <= 0x0e7f) out.thai++;
      else if (c >= 0x0900 && c <= 0x097f) out.devanagari++;
      else if (c >= 0x0590 && c <= 0x05ff) out.hebrew++;
      else if (c >= 0x0370 && c <= 0x03ff) out.greek++;
      else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) out.latin++;
    }
    return out;
  }

  /**
   * 拉丁字母只能说明使用了这套字母，不能直接断言是英语。
   * 用常见功能词做轻量打分；信号不足时回退英语，避免把品牌名、代码和短标题误判。
   */
  function detectLatinLanguage(sample) {
    const words = String(sample || '').toLowerCase().match(/[a-zà-öø-ÿ]+/g);
    if (!words || words.length < 4) return 'en';
    const scores = {};
    for (let i = 0; i < words.length; i++) {
      for (const code in LATIN_STOPWORD_SETS) {
        if (LATIN_STOPWORD_SETS[code].has(words[i])) scores[code] = (scores[code] || 0) + 1;
      }
    }
    let best = 'en';
    let bestScore = 0;
    let second = 0;
    for (const code in scores) {
      if (scores[code] > bestScore) {
        second = bestScore;
        best = code;
        bestScore = scores[code];
      } else if (scores[code] > second) second = scores[code];
    }
    if (bestScore < 2 || bestScore < second * 1.25) return 'en';
    return best;
  }

  /**
   * 由字母统计判定界面语言。中文站里品牌名、英文标题、代码片段的拉丁字母很常见，
   * 按「汉字数 > 拉丁字母数」硬比会把 B 站这类站点判成英语；而英文页面的汉字基本
   * 只出现在「中文」语言切换入口里。所以汉字占到两成即视为中文，节点数投票做补充。
   */
  function classifyLanguage(counts, hanNodes, latinOnlyNodes, useVote, latinLanguage) {
    const cjk = counts.han + counts.kana;
    // 日文汉字与假名混排：假名占「汉字 + 假名」的一成即为日语；中文页面借用的零星「の」到不了这个比例
    if (counts.kana >= 6 && counts.kana / Math.max(1, cjk) >= 0.1) return language('ja');
    if (counts.hangul >= 6 && counts.hangul >= 0.1 * (counts.hangul + counts.latin)) return language('ko');
    if (counts.arabic >= 6 && counts.arabic >= 0.25 * (counts.arabic + counts.latin)) return language('ar');
    if (counts.cyrillic >= 6 && counts.cyrillic >= counts.latin) return language('ru');
    if (counts.thai >= 6) return language('th');
    if (counts.devanagari >= 6) return language('hi');
    if (counts.hebrew >= 6) return language('he');
    if (counts.greek >= 6) return language('el');
    const hanShare = counts.han / Math.max(1, counts.han + counts.latin);
    const byChars = counts.han > 0 && hanShare >= 0.2;
    const byNodes = useVote && hanNodes > 0 && hanNodes >= 0.25 * (hanNodes + latinOnlyNodes);
    if (byChars || byNodes) return language('zh');
    if (counts.latin > 8) return language(latinLanguage || 'en');
    return language('und');
  }

  /** 按文档顺序的可见文本节点判定语言；节点足够多时启用节点投票。 */
  function detectLanguageFromNodes(nodes) {
    const counts = { han: 0, kana: 0, hangul: 0, arabic: 0, cyrillic: 0, latin: 0, thai: 0, devanagari: 0, hebrew: 0, greek: 0 };
    let hanNodes = 0;
    let latinOnlyNodes = 0;
    const latinSample = [];
    for (let i = 0; i < nodes.length; i++) {
      const text = nodes[i];
      countScripts(text, counts);
      if (latinSample.length < 80) latinSample.push(text);
      if (HAN_CHAR.test(text)) hanNodes++;
      else if (LATIN_CHAR.test(text)) latinOnlyNodes++;
    }
    return classifyLanguage(counts, hanNodes, latinOnlyNodes, nodes.length >= 6,
      detectLatinLanguage(latinSample.join(' ').slice(0, 12000)));
  }

  function detectLanguage(text) {
    return detectLanguageFromNodes([String(text || '').slice(0, 20000)]);
  }

  /**
   * 识别用的样本必须是「全部可见文本」。翻译候选（collectTextNodes）只收含拉丁字母的
   * 节点，拿它来识别，样本里一个汉字都没有，中文站必然被判成英语。
   */
  function collectVisibleText(rootNode, limit) {
    const out = [];
    if (!rootNode) return out;
    let size = 0;
    (function walk(node) {
      if (!node || out.length >= limit || size >= 20000) return;
      if (node.nodeType === 3) {
        const text = String(node.data || '').trim();
        if (!text) return;
        out.push(text);
        size += text.length;
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 9) return;
      const tag = node.tagName ? String(node.tagName).toUpperCase() : '';
      if (SKIP_TAGS[tag]) return;
      // 隐藏子树里常放多语言切换面板，不参与识别
      const style = node._style;
      if ((style && (style.display === 'none' || style.visibility === 'hidden')) || node.hidden) return;
      const children = node.children || [];
      for (let i = 0; i < children.length && out.length < limit; i++) walk(children[i]);
    })(rootNode);
    return out;
  }

  /** <html lang> 只在文本识别不出结果时兜底：不少中文站点的模板默认写 lang="en"。 */
  function documentLanguage(rootNode) {
    let root = null;
    if (rootNode.nodeType === 9) root = rootNode.documentElement;
    else if (rootNode.tagName && String(rootNode.tagName).toLowerCase() === 'html') root = rootNode;
    else if (rootNode.ownerDocument) root = rootNode.ownerDocument.documentElement;
    const attrs = root && root.attributes;
    const raw = String((attrs && (attrs.lang || attrs['xml:lang'])) || '').trim().toLowerCase();
    const base = raw.split(/[-_]/)[0];
    return LANGUAGE_LABELS[base] ? base : '';
  }

  function detectSurfaceLanguage(surface) {
    const rootNode = surfaceRoot(surface);
    if (!surface || !rootNode) return language('und');
    const result = detectLanguageFromNodes(collectVisibleText(rootNode, 600));
    if (result.code === 'und') {
      const hint = documentLanguage(rootNode);
      if (hint) return language(hint);
    }
    return result;
  }

  /* ---------------- 文本收集 ---------------- */

  function collectTextNodes(rootNode, limit, options) {
    const nodes = [];
    if (!rootNode) return nodes;
    const includeAll = !!(options && options.all);
    const letters = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
    (function walk(node) {
      if (!node || nodes.length >= limit) return;
      if (node.nodeType === 3) {
        const text = String(node.data || '');
        const trimmed = text.trim();
        if (!trimmed) return;
        if (!letters.test(trimmed)) return;
        if (!includeAll && HAN_CHAR.test(trimmed) && !/[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\uAC00-\uD7AF]/.test(trimmed)) return;
        nodes.push({ node: node, original: text, trimmed: trimmed });
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 9) return;
      const tag = node.tagName ? String(node.tagName).toUpperCase() : '';
      if (SKIP_TAGS[tag]) return;
      const style = node._style;
      if ((style && (style.display === 'none' || style.visibility === 'hidden')) || node.hidden) return;
      if (node.attributes) {
        if (/(^|\s)(no-translate|notranslate)(\s|$)/i.test(node.attributes.class || '')) return;
        if (String(node.attributes.translate || '').toLowerCase() === 'no') return;
      }
      const children = node.children || [];
      for (let i = 0; i < children.length && nodes.length < limit; i++) walk(children[i]);
    })(rootNode);
    return nodes;
  }

  /** 按条数和字符数共同分批，避免一次性把超长页面或长段落塞进单次请求。 */
  function chunkTextItems(items, maxItems, maxChars) {
    const itemLimit = Math.max(1, maxItems || 20);
    const charLimit = Math.max(256, maxChars || 3000);
    const out = [];
    let batch = [];
    let chars = 0;
    for (let i = 0; i < items.length; i++) {
      const text = String(items[i] && items[i].trimmed != null ? items[i].trimmed : items[i] || '');
      const cost = text.length + 1;
      if (batch.length && (batch.length >= itemLimit || chars + cost > charLimit)) {
        out.push(batch);
        batch = [];
        chars = 0;
      }
      batch.push(items[i]);
      chars += cost;
    }
    if (batch.length) out.push(batch);
    return out;
  }

  /** 只保留最近一段对话并限制总字符数，避免长会话无限增长最终超出模型上下文。 */
  function trimConversation(messages, maxMessages, maxChars) {
    const messageLimit = Math.max(1, maxMessages || 20);
    const charLimit = Math.max(1000, maxChars || 24000);
    const out = [];
    let chars = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (!message || (message.role !== 'user' && message.role !== 'assistant')) continue;
      const content = String(message.content || '');
      if (out.length && (out.length >= messageLimit || chars + content.length > charLimit)) break;
      out.unshift({ role: message.role, content: content });
      chars += content.length;
      if (out.length >= messageLimit) break;
    }
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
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
    const baseUrl = validBaseUrl(data.baseUrl);
    if (!name || !baseUrl) return '';
    const id = 'custom-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const list = customProviders().slice();
    list.push({
      id: id,
      name: name,
      kind: API_KINDS.some(function (k) { return k[0] === data.kind; }) ? data.kind : 'openai',
      baseUrl: baseUrl.replace(/\/+$/, ''),
      model: String(data.model || '').trim(),
      region: 'custom'
    });
    settings().aiCustom = list;
    saveSettings();
    saveConfig(id, { apiKey: String(data.apiKey || '') });
    return id;
  }

  /** 修改自定义服务商的名称、接口格式与默认地址/模型。 */
  function updateCustom(id, patch) {
    const data = patch || {};
    const list = customProviders();
    const target = list.find(function (p) { return p.id === id; });
    if (!target) return false;
    const name = String(data.name || '').trim();
    if (name) target.name = name;
    if (API_KINDS.some(function (k) { return k[0] === data.kind; }) && data.kind) target.kind = data.kind;
    if (data.baseUrl != null) {
      const baseUrl = validBaseUrl(data.baseUrl);
      if (data.baseUrl && !baseUrl) return false;
      target.baseUrl = baseUrl.replace(/\/+$/, '');
    }
    if (data.model != null) target.model = String(data.model).trim();
    settings().aiCustom = list.slice();
    saveSettings();
    return true;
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
    if (message === 'invalid-translation') return '服务商返回的译文格式不正确，请重试。';
    if (message === 'empty-translation') return '服务商没有返回可用的译文。';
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
    // 设置页的「测试连接」可以指定服务商；其余调用都用当前使用的那个
    const provider = opts.provider || activeProvider();
    const cfg = opts.config || configFor(provider.id);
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

    if (kind === 'openai-responses') {
      let url = cfg.baseUrl.replace(/\/+$/, '');
      if (!/\/responses$/i.test(url)) url += '/responses';
      // 系统提示走 instructions；input 里只放用户与助手消息
      const input = messages.filter(function (m) { return m.role !== 'system'; })
        .map(function (m) { return { role: m.role, content: m.content }; });
      const response = await platformFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
        body: JSON.stringify({
          model: cfg.model,
          instructions: system,
          input: input,
          max_output_tokens: Math.max(16, maxTokens),
          temperature: temperature
        })
      }, opts.timeout);
      const json = await response.json().catch(function () { return null; });
      if (!response.ok) throw new Error(errorText(json, response.status));
      let text = '';
      ((json && json.output) || []).forEach(function (item) {
        ((item && item.content) || []).forEach(function (part) {
          if (part && typeof part.text === 'string') text += part.text;
        });
      });
      return text;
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

  async function testConnection(id) {
    const provider = id ? providers().find(function (p) { return p.id === id; }) : null;
    try {
      const text = await chatRaw([{ role: 'user', content: '请只回复 OK' }], {
        maxTokens: 16, temperature: 0, provider: provider || undefined
      });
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
    const target = translationTarget(settings().aiTranslateTarget);

    if (mode === 'offer') {
      text.textContent = '检测到' + info.label + '界面，是否翻译成' + target.label + '？';
      if (isConfigured()) {
        const translate = root.document.createElement('button');
        translate.className = 'tb-btn primary';
        translate.textContent = '翻译成' + target.short;
        translate.addEventListener('click', function () { translatePage('replace'); });
        const bilingual = root.document.createElement('button');
        bilingual.className = 'tb-btn';
        bilingual.textContent = '双语对照';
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
      text.textContent = '正在翻译' + (info.label ? info.label + '界面' : '') +
        (info.total ? ' ' + info.done + '/' + info.total : '') + '…';
    } else if (mode === 'done') {
      text.textContent = '已翻译 ' + info.count + ' 处文本' + (info.mode === 'bilingual' ? '（双语对照）' : '');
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
    // 内置的起始页与设置页本身就是中文界面，不做识别
    if (surface.kind !== 'page') { hideBar(); return; }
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
    // 样本取整页可见文本；只看页头几十个节点的话，品牌名与英文导航会把中文站带偏
    const lang = detectLanguageFromNodes(collectVisibleText(rootNode, 600));
    surfaceLang = lang;
    lastOfferedKey = key;
    const target = translationTarget(settings().aiTranslateTarget);
    if (sameLanguage(lang.code, target.code) || lang.code === 'und') { hideBar(); return; }
    if (session && session.key === key) {
      renderBar('done', { count: session.count, mode: session.mode });
      return;
    }
    renderBar('offer', lang);
  }

  async function translateBatch(items, langLabel, target) {
    const payload = JSON.stringify(items.map(function (item) { return item.trimmed; }));
    const prompt = '把下面 JSON 数组里的每一条' + langLabel + '界面文本翻译成' + target.label + '。' +
      '保留专有名词、URL、代码和占位符（如 %s、{name}）原样。' +
      '只返回一个与输入等长的 JSON 字符串数组，不要额外说明。\n' + payload;
    let reply = await chatRaw([{
      role: 'user',
      content: prompt
    }], { system: TRANSLATE_SYSTEM, temperature: 0.2, maxTokens: 2048 });
    let parsed = parseTranslations(reply, items.length);
    if (!parsed) {
      reply = await chatRaw([{ role: 'user', content: prompt }],
        { system: TRANSLATE_SYSTEM, temperature: 0, maxTokens: 2048 });
      parsed = parseTranslations(reply, items.length);
    }
    if (!parsed) throw new Error('invalid-translation');
    return parsed;
  }

  async function translatePage(mode) {
    if (busyTranslate) return false;
    if (!isConfigured()) {
      toast('请先在设置中配置 AI 服务商');
      if (ctx.openSettings) ctx.openSettings('ai');
      return false;
    }
    const surface = activeSurface();
    const rootNode = surfaceRoot(surface);
    if (!surface || !rootNode) { toast('当前界面没有可翻译的文本'); return false; }
    const key = surfaceKey(surface);
    if (session && session.key === key) restoreTranslation(false);
    const target = translationTarget(settings().aiTranslateTarget);
    const lang = detectLanguageFromNodes(collectVisibleText(rootNode, 600));
    if (sameLanguage(lang.code, target.code)) {
      toast('当前界面已经是' + target.label + '，无需翻译');
      hideBar();
      return false;
    }
    const nodes = collectTextNodes(rootNode, 600, { all: target.code !== 'zh-CN' });
    if (!nodes.length) { toast('当前界面没有可翻译的文本'); return false; }

    // 重复文本合并为一次模型请求，再一次性应用到所有节点，节省额度并提高覆盖率。
    const groups = [];
    const byText = new Map();
    nodes.forEach(function (item) {
      let group = byText.get(item.trimmed);
      if (!group) {
        group = { trimmed: item.trimmed, nodes: [] };
        byText.set(item.trimmed, group);
        groups.push(group);
      }
      group.nodes.push(item);
    });
    const batches = chunkTextItems(groups, 20, 3000);

    busyTranslate = true;
    const wanted = mode === 'bilingual' ? 'bilingual' : 'replace';
    // 先建立会话并在每个节点写入时登记原文：中途失败仍可还原，不会留下半页翻译。
    session = { key: key, surface: surface, nodes: [], mode: wanted, count: 0 };
    renderBar('busy', { label: lang.label, done: 0, total: groups.length });
    try {
      let translated = 0;
      let handled = 0;
      for (let b = 0; b < batches.length; b++) {
        const batch = batches[b];
        const result = await translateBatch(batch, lang.label, target);
        batch.forEach(function (group, index) {
          const value = String(result[index] || '').trim();
          if (!value) return;
          group.nodes.forEach(function (item) {
            const core = wanted === 'bilingual' ? item.trimmed + '（' + value + '）' : value;
            item.node.data = padOriginal(item.original, core);
            session.nodes.push({ node: item.node, original: item.original });
            translated++;
          });
        });
        handled += batch.length;
        session.count = translated;
        if (b + 1 < batches.length) {
          renderBar('busy', { label: lang.label, done: handled, total: groups.length });
        }
      }
      if (translated === 0) throw new Error('empty-translation');
      if (ctx.refreshSurface) ctx.refreshSurface(surface);
      renderBar('done', { count: translated, mode: wanted });
      toast('已翻译 ' + translated + ' 处文本');
      chat.push({ role: 'assistant', content: '已把当前界面的 ' + translated + ' 处文本翻译成' + target.label + (wanted === 'bilingual' ? '（双语对照）' : '') + '。' });
      if (panelOpen) renderLog();
      updateActionState();
      return true;
    } catch (error) {
      if (session && !session.nodes.length) session = null;
      if (session && session.nodes.length && ctx.refreshSurface) ctx.refreshSurface(surface);
      updateActionState();
      renderBar('error', { message: friendlyError(error) });
      toast(friendlyError(error));
      return false;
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
    return detectSurfaceLanguage(activeSurface());
  }

  /* ---------------- 面板 ---------------- */

  // 面板是浮在内容区上的独立小窗：可拖动、可缩放，停靠在左侧或右侧；
  // 不再挤压页面宽度，所以打开/关闭都不会触发页面重新排版。
  const PANEL_MIN = { width: 280, height: 300 };
  const PANEL_MARGIN = 12;
  const PANEL_SIZES = [
    { key: 'compact', label: '小窗', width: 300, ratio: 0.5 },
    { key: 'default', label: '标准', width: 372, ratio: 0.74 },
    { key: 'large', label: '大窗', width: 520, ratio: 0.92 }
  ];
  const view = { side: 'right', width: 372, height: 0, top: PANEL_MARGIN, size: 'default' };

  function sizePreset(key) {
    return PANEL_SIZES.find(function (s) { return s.key === key; }) || PANEL_SIZES[1];
  }

  function loadView() {
    const saved = settings().aiPanel;
    const ok = !!saved && typeof saved === 'object';
    const preset = sizePreset(ok ? saved.size : '');
    view.side = ok && saved.side === 'left' ? 'left' : 'right';
    view.size = preset.key;
    view.width = ok && saved.width >= PANEL_MIN.width ? saved.width : preset.width;
    // 高度为 0 表示跟随预设比例，随窗口高度变化
    view.height = ok && saved.height >= PANEL_MIN.height ? saved.height : 0;
    view.top = ok && saved.top >= 0 ? saved.top : PANEL_MARGIN;
  }

  function saveView() {
    settings().aiPanel = { side: view.side, width: view.width, height: view.height, top: view.top, size: view.size };
    saveSettings();
  }

  function panelBounds() {
    const host = panel && panel.offsetParent;
    const rect = host ? host.getBoundingClientRect() : null;
    return {
      width: Math.max(PANEL_MIN.width + PANEL_MARGIN * 2, rect ? rect.width : 1200),
      height: Math.max(PANEL_MIN.height + PANEL_MARGIN * 2, rect ? rect.height : 800)
    };
  }

  function applyView() {
    if (!panel) return;
    const bounds = panelBounds();
    const width = Math.max(PANEL_MIN.width, Math.min(view.width, bounds.width - PANEL_MARGIN * 2));
    const wanted = view.height || Math.round(bounds.height * sizePreset(view.size).ratio);
    const height = Math.max(PANEL_MIN.height, Math.min(wanted, bounds.height - PANEL_MARGIN * 2));
    const top = Math.max(PANEL_MARGIN, Math.min(view.top, bounds.height - PANEL_MARGIN - height));
    panel.classList.toggle('dock-left', view.side === 'left');
    panel.classList.toggle('dock-right', view.side !== 'left');
    panel.style.width = width + 'px';
    panel.style.height = height + 'px';
    panel.style.top = top + 'px';
    panel.style.left = view.side === 'left' ? PANEL_MARGIN + 'px' : '';
    panel.style.right = view.side === 'left' ? '' : PANEL_MARGIN + 'px';
    const size = panel.querySelector('[data-ai-action="size"]');
    if (size) size.title = '窗口大小：' + (sizePreset(view.size).key === view.size ? sizePreset(view.size).label : '自定义') + '（点击切换）';
  }

  function cycleSize() {
    const keys = PANEL_SIZES.map(function (s) { return s.key; });
    const next = PANEL_SIZES[(keys.indexOf(view.size) + 1) % keys.length];
    view.size = next.key;
    view.width = next.width;
    view.height = 0;
    applyView();
    saveView();
  }

  function toggleSide() {
    view.side = view.side === 'left' ? 'right' : 'left';
    applyView();
    saveView();
  }

  /** 拖动标题栏移动面板；松手后按中心位置停靠到离得近的一侧。 */
  function startDrag(event) {
    if (event.button !== 0 || event.target.closest('button')) return;
    const bounds = panelBounds();
    const rect = panel.getBoundingClientRect();
    const originX = event.clientX;
    const originY = event.clientY;
    const startX = rect.left - ((panel.offsetParent && panel.offsetParent.getBoundingClientRect().left) || 0);
    const startY = rect.top - ((panel.offsetParent && panel.offsetParent.getBoundingClientRect().top) || 0);
    let last = null;
    try { panel.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
    panel.classList.add('dragging');
    document.body.classList.add('ai-panel-moving');
    const onMove = function (e) {
      const x = startX + (e.clientX - originX);
      const y = startY + (e.clientY - originY);
      // 至少留出一角在内容区内，避免面板被拖丢
      last = {
        x: Math.max(72 - rect.width, Math.min(x, bounds.width - 72)),
        y: Math.max(PANEL_MARGIN, Math.min(y, bounds.height - 48))
      };
      panel.style.left = last.x + 'px';
      panel.style.right = 'auto';
      panel.style.top = last.y + 'px';
    };
    const onUp = function () {
      panel.removeEventListener('pointermove', onMove);
      panel.removeEventListener('pointerup', onUp);
      panel.removeEventListener('pointercancel', onUp);
      try { panel.releasePointerCapture(event.pointerId); } catch (e) { /* ignore */ }
      panel.classList.remove('dragging');
      document.body.classList.remove('ai-panel-moving');
      if (last) {
        view.side = last.x + rect.width / 2 < bounds.width / 2 ? 'left' : 'right';
        view.top = last.y;
        saveView();
      }
      applyView();
    };
    panel.addEventListener('pointermove', onMove);
    panel.addEventListener('pointerup', onUp);
    panel.addEventListener('pointercancel', onUp);
  }

  /** 拖动内侧下角缩放：停靠右侧时向左下拉放大，停靠左侧时向右下拉放大。 */
  function startResize(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const rect = panel.getBoundingClientRect();
    const originX = event.clientX;
    const originY = event.clientY;
    try { handle.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
    document.body.classList.add('ai-panel-moving');
    const onMove = function (e) {
      const grow = (e.clientX - originX) * (view.side === 'left' ? 1 : -1);
      view.width = Math.max(PANEL_MIN.width, rect.width + grow);
      view.height = Math.max(PANEL_MIN.height, rect.height + (e.clientY - originY));
      view.size = 'custom';
      applyView();
    };
    const onUp = function () {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      try { handle.releasePointerCapture(event.pointerId); } catch (e) { /* ignore */ }
      document.body.classList.remove('ai-panel-moving');
      saveView();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  function svgIcon(markup) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = markup;
    return svg;
  }

  function iconButton(action, title, markup, handler) {
    const btn = document.createElement('button');
    btn.className = 'ai-icon-btn';
    btn.type = 'button';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.setAttribute('data-ai-action', action);
    btn.appendChild(svgIcon(markup));
    btn.addEventListener('click', handler);
    return btn;
  }

  function gearMarkup() {
    const page = root.Aurora && root.Aurora.SettingsPage;
    return page && page.iconMarkup ? page.iconMarkup('settings') : '<circle cx="12" cy="12" r="3.1"/>';
  }

  function buildPanel() {
    const host = root.document.getElementById('ai-panel');
    if (!host) return null;
    host.innerHTML = '';
    panel = host;

    const head = document.createElement('div');
    head.className = 'ai-head';
    const grip = document.createElement('span');
    grip.className = 'ai-grip';
    grip.setAttribute('aria-hidden', 'true');
    head.appendChild(grip);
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
    const headTools = document.createElement('div');
    headTools.className = 'ai-head-tools';
    const dock = iconButton('dock', '移到另一侧',
      '<path d="M7 8h13M17 5l3 3-3 3"/><path d="M17 16H4M7 13l-3 3 3 3"/>', toggleSide);
    headTools.appendChild(dock);
    headTools.appendChild(iconButton('size', '窗口大小（点击切换）',
      '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>', cycleSize));
    headTools.appendChild(iconButton('settings', 'AI 设置', gearMarkup(), function () {
      if (ctx.openSettings) ctx.openSettings('ai');
    }));
    headTools.appendChild(iconButton('clear', '清空对话',
      '<path d="M5 7h14M9 7V4h6v3M7 7l1 12h8l1-12M10 11v5M14 11v5"/>', clearChat));
    headTools.appendChild(iconButton('close', '关闭', '<path d="M6 6l12 12M18 6L6 18"/>', function () { setOpen(false); }));
    head.appendChild(headTools);
    head.addEventListener('pointerdown', startDrag);
    head.addEventListener('dragstart', function (event) { event.preventDefault(); });
    head.title = '拖动移动，松手后停靠到左侧或右侧';
    host.appendChild(head);

    const actions = document.createElement('div');
    actions.className = 'ai-actions';
    [
      ['summary', '总结页面'],
      ['understand', '理解界面'],
      ['translate', '翻译页面'],
      ['bilingual', '双语对照'],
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

    const resize = document.createElement('div');
    resize.className = 'ai-resize';
    resize.title = '拖动调整大小';
    resize.addEventListener('pointerdown', startResize);
    host.appendChild(resize);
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
    const messages = trimConversation(chat.filter(function (m) { return !m.error; }).map(function (m) {
      return { role: m.role === 'user' ? 'user' : 'assistant', content: m.content };
    }), 24, 24000);
    if (attachContext) {
      const context = pageContextText(3000);
      if (context && messages.length) {
        messages[messages.length - 1].content += '\n\n【当前界面】\n' + context;
      }
    }
    return messages;
  }

  function clearChat() {
    if (busyChat) { toast('正在回复，暂时不能清空对话'); return false; }
    chat = [];
    renderLog();
    return true;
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
      applyView();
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
    loadView();
    buildPanel();
    if (panel) {
      panel.classList.add('hidden');
      panelOpen = false;
    }
    // 窗口尺寸变化后把面板收回内容区内
    root.addEventListener('resize', function () { if (panelOpen) applyView(); });
    // 首次进入时如有英文界面，稍后再检测（等待内核完成首帧）
    setTimeout(function () { maybeOfferTranslation(false); }, 600);
  }

  return {
    init: init,
    providers: providers,
    activeProvider: function () { return activeProvider(); },
    providerMark: providerMark,
    apiKinds: function () { return API_KINDS.map(function (k) { return k.slice(); }); },
    validBaseUrl: validBaseUrl,
    configFor: configFor,
    saveConfig: saveConfig,
    setActive: setActive,
    addCustom: addCustom,
    updateCustom: updateCustom,
    removeCustom: removeCustom,
    isConfigured: isConfigured,
    testConnection: testConnection,
    setOpen: setOpen,
    toggle: toggle,
    isOpen: function () { return panelOpen; },
    clearChat: clearChat,
    translatePage: translatePage,
    restoreTranslation: restoreTranslation,
    hasTranslation: hasTranslation,
    targetLanguage: function () { return translationTarget(settings().aiTranslateTarget); },
    translationTarget: translationTarget,
    translationTargets: function () { return TRANSLATE_TARGETS.map(function (pair) { return pair.slice(); }); },
    surfaceLanguage: surfaceLanguage,
    onSurfaceChange: onSurfaceChange,
    detectLanguage: detectLanguage,
    detectLatinLanguage: detectLatinLanguage,
    sameLanguage: sameLanguage,
    detectLanguageFromNodes: detectLanguageFromNodes,
    collectVisibleText: collectVisibleText,
    parseTranslations: parseTranslations,
    collectTextNodes: collectTextNodes,
    chunkTextItems: chunkTextItems,
    trimConversation: trimConversation
  };
});
