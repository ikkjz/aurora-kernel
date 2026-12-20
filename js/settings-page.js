/*
 * Aurora 内置设置页（aurora://settings）
 * 结构对齐 Chrome 设置：左侧分类导航 + 右侧内容卡片 + 顶部设置搜索。
 * 页面本身是浏览器界面的一部分：打开时占用标签页，地址栏显示 aurora://settings。
 * 这里不直接持有外壳状态，所有读写都通过 app.js 注入的 ctx 完成。
 */
(function (global) {
  'use strict';

  const el = function (tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  const ICONS = {
    appearance: '<circle cx="12" cy="12" r="8.4"/><circle cx="8.6" cy="9.6" r="1.2"/><circle cx="15.4" cy="9.6" r="1.2"/><circle cx="9.6" cy="15.2" r="1.2"/><circle cx="14.4" cy="15.2" r="1.2"/>',
    search: '<circle cx="11" cy="11" r="6.4"/><path d="M16 16l4.2 4.2"/>',
    passwords: '<circle cx="8" cy="16" r="3.6"/><path d="M10.7 13.3 20.5 3.5"/><path d="M16.4 7.6l2.6 2.6"/><path d="M13.8 10.2l2.6 2.6"/>',
    privacy: '<path d="M12 3.2l7 2.8v5.4c0 4.4-3 7.8-7 9.4-4-1.6-7-5-7-9.4V6z"/><path d="M12 8.6v3.4M12 14.8h.01"/>',
    bookmarks: '<path d="M12 4.6l2.3 4.7 5.2.7-3.8 3.6.9 5.1-4.6-2.5-4.6 2.5.9-5.1L4.5 10l5.2-.7z"/>',
    history: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.4V12l3 1.8"/>',
    downloads: '<path d="M12 4v10"/><path d="M8 10.5l4 4 4-4"/><path d="M5 18.5h14"/>',
    homepage: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z"/>',
    toolbar: '<rect x="4.4" y="4.4" width="6" height="6" rx="1.4"/><rect x="13.6" y="4.4" width="6" height="6" rx="1.4"/><rect x="4.4" y="13.6" width="6" height="6" rx="1.4"/><rect x="13.6" y="13.6" width="6" height="6" rx="1.4"/>',
    advanced: '<path d="M4 7h8M16.5 7H20M4 17h4M12.5 17H20"/><circle cx="14.2" cy="7" r="2.2"/><circle cx="10.2" cy="17" r="2.2"/>',
    about: '<circle cx="12" cy="12" r="8.2"/><path d="M12 11v5M12 7.8h.01"/>',
    account: '<circle cx="12" cy="9" r="3.2"/><path d="M5.6 19.4c.8-3 3.3-4.6 6.4-4.6s5.6 1.6 6.4 4.6"/>',
    permissions: '<path d="M12 3.2l7 2.8v5.4c0 4.4-3 7.8-7 9.4-4-1.6-7-5-7-9.4V6z"/><path d="M9.2 12.2l2 2 3.6-3.8"/>',
    performance: '<path d="M4.5 17a8 8 0 1 1 15 0"/><path d="M12 13l3.4-3.4"/><circle cx="12" cy="13" r="1.3"/>',
    accessibility: '<circle cx="12" cy="5.6" r="1.9"/><path d="M5.5 9.4h13"/><path d="M12 9.4v4.2M12 13.6l-2.4 5M12 13.6l2.4 5"/>',
    reset: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5V9H9"/>',
    ai: '<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8z"/><path d="M18.6 15.2l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
    userscripts: '<path d="M8.5 7.5 4.5 12l4 4.5M15.5 7.5l4 4.5-4 4.5M14 5.5l-4 13"/>',
    settings: '<path d="M10.29 2.76A9.4 9.4 0 0 1 13.71 2.76L13.66 5.2A7 7 0 0 1 15.64 6.02L17.32 4.25A9.4 9.4 0 0 1 19.75 6.68L17.98 8.36A7 7 0 0 1 18.8 10.34L21.24 10.29A9.4 9.4 0 0 1 21.24 13.71L18.8 13.66A7 7 0 0 1 17.98 15.64L19.75 17.32A9.4 9.4 0 0 1 17.32 19.75L15.64 17.98A7 7 0 0 1 13.66 18.8L13.71 21.24A9.4 9.4 0 0 1 10.29 21.24L10.34 18.8A7 7 0 0 1 8.36 17.98L6.68 19.75A9.4 9.4 0 0 1 4.25 17.32L6.02 15.64A7 7 0 0 1 5.2 13.66L2.76 13.71A9.4 9.4 0 0 1 2.76 10.29L5.2 10.34A7 7 0 0 1 6.02 8.36L4.25 6.68A9.4 9.4 0 0 1 6.68 4.25L8.36 6.02A7 7 0 0 1 10.34 5.2Z"/><circle cx="12" cy="12" r="3.1"/>'
  };

  /* 雾化玻璃配色：名字对应玻璃后的环境光与强调色 */
  const ACCENTS = [
    { key: 'aurora', label: '极光蓝', colors: ['#5b8cff', '#8a5cff'] },
    { key: 'matcha', label: '清新抹茶', colors: ['#a7e8bf', '#3f8f63'] },
    { key: 'forest', label: '呼吸森林', colors: ['#4ade80', '#14532d'] },
    { key: 'deepsea', label: '深海蓝', colors: ['#60a5fa', '#1e3a8a'] },
    { key: 'mist', label: '晨雾紫', colors: ['#c4b5fd', '#6d5bd0'] },
    { key: 'sakura', label: '樱花粉', colors: ['#fbcfe8', '#e85d9e'] },
    { key: 'amber', label: '琥珀橙', colors: ['#fde68a', '#f97316'] }
  ];

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name] || ICONS.about;
    return svg;
  }

  /** 图标的内联 SVG 字符串：工具栏、起始页等设置页之外的地方共用同一套图形 */
  function iconMarkup(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || ICONS.about) + '</svg>';
  }

  const PASSWORD_KEYS = ['密码', '密码库', '密码管理', '主密码', '账号', '自动填充', 'password', 'vault', 'passkey', '登录'];

  let ctx = null;
  let container = null;
  let current = 'appearance';
  let searchQuery = '';
  let renderSeq = 0;
  const cleanups = [];

  /* ---------------- 通用控件 ---------------- */

  function card(inner, title) {
    const box = el('section', 'sp-card');
    if (title) box.appendChild(el('h2', 'sp-card-title', title));
    inner.appendChild(box);
    return box;
  }

  function row(label, desc, control) {
    const line = el('div', 'sp-row');
    const info = el('div', 'sp-row-info');
    info.appendChild(el('div', 'sp-row-label', label));
    if (desc) info.appendChild(el('div', 'sp-row-desc', desc));
    line.appendChild(info);
    if (control) {
      const wrap = el('div', 'sp-row-control');
      wrap.appendChild(control);
      line.appendChild(wrap);
    }
    line.dataset.search = (label + ' ' + (desc || '')).toLowerCase();
    return line;
  }

  function dataRow(cls) {
    const line = el('div', 'sp-data-row' + (cls ? ' ' + cls : ''));
    line.dataset.search = '';
    return line;
  }

  function button(label, cls, handler) {
    const node = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
    node.type = 'button';
    if (handler) node.addEventListener('click', handler);
    return node;
  }

  function textInput(value, placeholder, type) {
    const input = el('input', 'txt');
    input.type = type || 'text';
    input.value = value == null ? '' : value;
    if (placeholder) input.placeholder = placeholder;
    return input;
  }

  function select(options, value, handler) {
    const node = el('select', 'sel');
    options.forEach(function (pair) {
      const opt = el('option', null, pair[1]);
      opt.value = pair[0];
      if (String(value) === String(pair[0])) opt.selected = true;
      node.appendChild(opt);
    });
    if (handler) node.addEventListener('change', function () { handler(node.value); });
    return node;
  }

  function toggle(on, handler) {
    const sw = el('button', 'switch' + (on ? ' on' : ''));
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
    sw.addEventListener('click', function () {
      const next = !sw.classList.contains('on');
      sw.classList.toggle('on', next);
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      handler(next);
    });
    return sw;
  }

  function note(inner, text) {
    inner.appendChild(el('p', 'sp-note', text));
  }

  function empty(inner, text) {
    inner.appendChild(el('div', 'sp-empty', text));
  }

  function settings() { return ctx.settings(); }
  function save() { ctx.saveSettings(); }

  /* ---------------- 各分区 ---------------- */

  function buildAccount(inner) {
    const hero = el('section', 'sp-card sp-account-hero');
    const avatar = el('div', 'sp-account-avatar', 'A');
    hero.appendChild(avatar);
    const info = el('div', 'sp-account-info');
    info.appendChild(el('div', 'sp-account-title', '本地账户'));
    info.appendChild(el('div', 'sp-account-sub', '尚未登录。账户同步、密码跨设备与设置云同步将在后续版本接入。'));
    hero.appendChild(info);
    const login = button('登录（即将上线）', 'primary', function () {
      ctx.toast('账户功能即将上线');
    });
    login.disabled = true;
    hero.appendChild(login);
    inner.appendChild(hero);

    const features = card(inner, '将随账户提供');
    [
      ['密码同步', '在设备之间安全同步密码库'],
      ['书签同步', '收藏、快捷方式与起始页'],
      ['设置同步', '主题、外观、性能与隐私偏好'],
      ['设备管理', '查看已登录设备并远程退出']
    ].forEach(function (item) {
      features.appendChild(row(item[0], item[1], el('span', 'sp-badge', '即将上线')));
    });
    note(inner, '账户功能尚未开放；当前所有数据只保存在本机。');
  }

  function buildAppearance(inner) {
    const theme = card(inner, '主题');
    theme.appendChild(row('界面主题', '浅色、深色、液态玻璃与极光，共六种外观', null));
    const grid = el('div', 'sp-theme-grid theme-grid');
    ctx.themeOptions().forEach(function (opt) {
      const item = el('button', 'theme-card' + (ctx.themeGet() === opt.key ? ' active' : ''));
      item.type = 'button';
      item.setAttribute('data-theme-key', opt.key);
      item.appendChild(el('span', 'theme-preview theme-preview-' + opt.key));
      item.appendChild(el('span', 'theme-card-label', opt.label));
      item.addEventListener('click', function () {
        ctx.themeSet(opt.key);
        const cards = grid.querySelectorAll('.theme-card');
        for (let i = 0; i < cards.length; i++) {
          cards[i].classList.toggle('active', cards[i].getAttribute('data-theme-key') === opt.key);
        }
        ctx.toast('主题已切换为 ' + opt.label);
      });
      grid.appendChild(item);
    });
    theme.appendChild(grid);

    const color = card(inner, '玻璃色彩');
    color.appendChild(row('主题色', '影响强调色、按钮、进度环与玻璃后的环境光', null));
    const palette = el('div', 'sp-accent-grid');
    ACCENTS.forEach(function (accent) {
      const item = el('button', 'sp-accent-item' + (ctx.accentGet() === accent.key ? ' active' : ''));
      item.type = 'button';
      item.setAttribute('data-accent-key', accent.key);
      const swatch = el('span', 'sp-accent-swatch');
      swatch.style.background = 'linear-gradient(135deg, ' + accent.colors[0] + ', ' + accent.colors[1] + ')';
      item.appendChild(swatch);
      item.appendChild(el('span', 'sp-accent-label', accent.label));
      item.addEventListener('click', function () {
        ctx.accentSet(accent.key);
        const items = palette.querySelectorAll('.sp-accent-item');
        for (let i = 0; i < items.length; i++) {
          items[i].classList.toggle('active', items[i].getAttribute('data-accent-key') === accent.key);
        }
        ctx.toast('玻璃色彩已切换为 ' + accent.label);
      });
      palette.appendChild(item);
    });
    color.appendChild(palette);

    const greet = card(inner, '起始页');
    const name = textInput(settings().nickname || '', '留空时显示「用户」');
    name.addEventListener('input', function () {
      settings().nickname = name.value.trim();
      save();
      ctx.updateGreeting();
    });
    greet.appendChild(row('你的称呼', '用于起始页的问候语，例如「早上好，小林」', name));
    greet.dataset.search = '称呼 昵称 问候语 名字 nickname';
  }

  function currentEngine() {
    const custom = settings().customSearch;
    if (settings().searchEngine === 'custom' && custom && custom.url) {
      return { name: custom.name || '自定义', url: custom.url };
    }
    return null;
  }

  function buildSearch(inner) {
    const box = card(inner, '搜索引擎');
    const engines = [
      ['baidu', '百度'],
      ['google', '谷歌'],
      ['bing', '微软 Bing'],
      ['duckduckgo', 'DuckDuckGo'],
      ['sogou', '搜狗'],
      ['custom', '自定义']
    ];
    const sel = select(engines, settings().searchEngine, function (value) {
      settings().searchEngine = value;
      if (value === 'custom' && !settings().customSearch) {
        settings().customSearch = { name: '自定义', url: 'https://www.baidu.com/s?wd=%s' };
      }
      save();
      ctx.toast('搜索引擎已切换为 ' + (value === 'custom' ? '自定义' : sel.options[sel.selectedIndex].textContent));
      ctx.rerenderSettings();
    });
    box.appendChild(row('默认搜索引擎', '地址栏输入非网址内容和起始页搜索时使用', sel));

    if (settings().searchEngine === 'custom') {
      const custom = settings().customSearch || { name: '', url: '' };
      const name = textInput(custom.name, '搜索引擎名称');
      const url = textInput(custom.url, 'https://example.com/search?q=%s');
      const apply = button('保存', 'primary', function () {
        const value = url.value.trim();
        if (!/^https?:\/\//i.test(value) || value.indexOf('%s') < 0) {
          ctx.toast('URL 模板需以 http(s):// 开头并包含 %s');
          return;
        }
        settings().customSearch = { name: name.value.trim() || '自定义', url: value };
        save();
        ctx.toast('自定义搜索引擎已保存');
        ctx.rerenderSettings();
      });
      box.appendChild(row('名称', '显示在搜索提示中', name));
      box.appendChild(row('URL 模板', '用 %s 表示关键词位置', url));
      box.appendChild(row('应用', '保存后立即生效', apply));
    }
  }

  // 设置页里当前选中的服务商（不一定是正在使用的那个），重新渲染时保持选中
  let aiSelected = null;
  const AI_ADD = '__add__';

  function buildAI(inner) {
    const list = ctx.aiProviders();
    const activeId = ctx.aiActiveProvider();
    if (!list.some(function (p) { return p.id === aiSelected; })) aiSelected = null;
    if (!aiSelected) {
      aiSelected = list.some(function (p) { return p.id === activeId; }) ? activeId : (list[0] ? list[0].id : AI_ADD);
    }
    const kinds = ctx.aiApiKinds();
    const defaultKind = kinds.length ? kinds[0][0] : 'openai';

    const providerCard = card(inner, '服务商');
    providerCard.appendChild(row('AI 服务商', '在左侧列表中选择服务商，右侧填写 API Key 与模型；自定义服务商与内置服务商在同一个列表里管理', null));
    const layout = el('div', 'sp-ai-layout');
    const side = el('div', 'sp-ai-side');
    const pane = el('div', 'sp-ai-pane');
    layout.appendChild(side);
    layout.appendChild(pane);
    // 设置搜索只展示设置行：服务商列表与配置表单不进入搜索结果
    const host = dataRow('sp-ai-host');
    host.appendChild(layout);
    providerCard.appendChild(host);

    function choose(id) {
      aiSelected = id;
      renderSide();
      renderPane();
    }

    function kindLabel(kind) {
      const pair = kinds.find(function (k) { return k[0] === kind; });
      return pair ? pair[1] : 'OpenAI 兼容（Chat Completions）';
    }

    function mark(text, style) {
      const badge = el('span', 'sp-ai-mark');
      badge.textContent = text;
      if (style) badge.style.background = 'linear-gradient(135deg, ' + style.from + ', ' + style.to + ')';
      return badge;
    }

    function item(p) {
      const style = ctx.aiProviderMark(p.id) || {};
      const node = el('button', 'sp-ai-item' + (p.id === aiSelected ? ' active' : ''));
      node.type = 'button';
      node.setAttribute('role', 'option');
      node.setAttribute('aria-selected', p.id === aiSelected ? 'true' : 'false');
      node.appendChild(mark(style.text || 'AI', style));
      const info = el('span', 'sp-ai-item-info');
      info.appendChild(el('span', 'sp-ai-item-name', p.name));
      info.appendChild(el('span', 'sp-ai-item-sub', p.custom ? kindLabel(p.kind) :
        (p.region === 'global' ? '海外服务商' : '国产服务商')));
      node.appendChild(info);
      if (p.id === activeId) node.appendChild(el('span', 'sp-ai-item-state current', '使用中'));
      else if (p.configured) node.appendChild(el('span', 'sp-ai-item-state', '已配置'));
      node.addEventListener('click', function () { if (aiSelected !== p.id) choose(p.id); });
      return node;
    }

    function renderSide() {
      side.innerHTML = '';
      const builtin = list.filter(function (p) { return !p.custom; });
      const customs = list.filter(function (p) { return p.custom; });
      side.appendChild(el('div', 'sp-ai-group', '内置服务商'));
      builtin.forEach(function (p) { side.appendChild(item(p)); });
      side.appendChild(el('div', 'sp-ai-group', '自定义服务商'));
      customs.forEach(function (p) { side.appendChild(item(p)); });
      const add = el('button', 'sp-ai-item sp-ai-add' + (aiSelected === AI_ADD ? ' active' : ''));
      add.type = 'button';
      add.appendChild(mark('＋'));
      const info = el('span', 'sp-ai-item-info');
      info.appendChild(el('span', 'sp-ai-item-name', '添加自定义服务商'));
      info.appendChild(el('span', 'sp-ai-item-sub', '中转网关、私有部署或兼容接口'));
      add.appendChild(info);
      add.addEventListener('click', function () { if (aiSelected !== AI_ADD) choose(AI_ADD); });
      side.appendChild(add);
    }

    function keyField(value) {
      const key = textInput(value, '粘贴 API Key', 'password');
      const wrap = el('div', 'sp-row-control');
      wrap.appendChild(key);
      const eye = el('button', 'sp-link-btn', '显示');
      eye.type = 'button';
      eye.addEventListener('click', function () {
        const visible = key.type === 'text';
        key.type = visible ? 'password' : 'text';
        eye.textContent = visible ? '显示' : '隐藏';
      });
      wrap.appendChild(eye);
      return { key: key, wrap: wrap };
    }

    function addPane() {
      const box = card(pane, '添加自定义服务商');
      const name = textInput('', '例如 My Gateway');
      const kind = select(kinds, defaultKind, null);
      const base = textInput('', 'https://example.com/v1');
      const model = textInput('', '模型 ID');
      const key = textInput('', 'API Key', 'password');
      box.appendChild(row('名称', '显示在服务商列表中', name));
      box.appendChild(row('API 格式', '大多数中转服务使用 OpenAI 兼容（Chat Completions）格式', kind));
      box.appendChild(row('Base URL', '接口根地址，Aurora 会拼接对应路径；只接受 http(s) 地址', base));
      box.appendChild(row('模型', '服务商提供的模型 ID，也可以添加后再填', model));
      box.appendChild(row('API Key', '只保存在本机设置中', key));
      box.appendChild(row('添加', '添加后出现在左侧列表中，可随时设为当前服务商', button('添加', 'primary', function () {
        if (!name.value.trim()) { ctx.toast('请填写名称'); return; }
        if (!base.value.trim()) { ctx.toast('请填写 Base URL'); return; }
        const id = ctx.aiAddCustom({
          name: name.value.trim(),
          kind: kind.value,
          baseUrl: base.value.trim(),
          model: model.value.trim(),
          apiKey: key.value.trim()
        });
        if (!id) { ctx.toast('Base URL 需为 http(s) 地址，且不能带账号密码'); return; }
        aiSelected = id;
        ctx.toast('已添加自定义服务商');
        ctx.rerenderSettings();
      })));
    }

    function configPane(p) {
      const cfg = ctx.aiConfig(p.id);
      const box = card(pane, p.name);
      const secret = keyField(cfg.apiKey);
      box.appendChild(row('API Key', '只保存在本机设置中，请求直接发送给所选服务商', secret.wrap));
      const base = textInput(cfg.baseUrl, p.hint || 'https://api.example.com/v1');
      box.appendChild(row('Base URL', p.kind === 'anthropic' ? 'Claude 使用 Messages 接口，填到 /v1' :
        p.kind === 'gemini' ? 'Gemini 填到 /v1beta' :
        p.kind === 'openai-responses' ? 'OpenAI Responses 接口，填到 /v1' :
        'OpenAI 兼容接口，通常填到 /v1', base));
      const model = textInput(cfg.model, '模型 ID，例如 deepseek-chat');
      box.appendChild(row('模型', '填写服务商提供的模型 ID', model));
      const name = textInput(p.name, '显示名称');
      const kind = select(kinds, p.kind, null);
      if (p.custom) {
        box.appendChild(row('名称', '显示在服务商列表中的名称', name));
        box.appendChild(row('API 格式', '决定请求体与响应的解析方式', kind));
      }

      const status = el('span', 'sp-status');
      status.textContent = p.id === activeId ? '当前使用' : p.configured ? '已配置，未启用' : '待配置 API Key';
      if (p.id === activeId || p.configured) status.classList.add('success');
      box.appendChild(row('状态', p.region === 'global' ? '海外服务商，可能需要可用的网络环境' :
        p.region === 'custom' ? '自定义服务商' : '国产服务商', status));

      const persist = function () {
        const baseUrl = base.value.trim();
        if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
          ctx.toast('Base URL 需以 http:// 或 https:// 开头');
          return false;
        }
        if (p.custom && !ctx.aiUpdateCustom(p.id, {
          name: name.value, kind: kind.value, baseUrl: baseUrl, model: model.value.trim()
        })) {
          ctx.toast('Base URL 需为 http(s) 地址，且不能带账号密码');
          return false;
        }
        ctx.aiSaveConfig(p.id, { apiKey: secret.key.value.trim(), baseUrl: baseUrl, model: model.value.trim() });
        return true;
      };

      const actions = el('div', 'sp-row-control');
      actions.appendChild(button('保存', 'primary', function () {
        if (!persist()) return;
        ctx.toast('AI 配置已保存');
        ctx.rerenderSettings();
      }));
      actions.appendChild(button('测试连接', null, function () {
        if (!persist()) return;
        status.textContent = '测试中…';
        status.classList.remove('success', 'error');
        ctx.aiTest(p.id).then(function (result) {
          status.textContent = result.ok ? '连接成功' : (result.error || '连接失败');
          status.classList.toggle('success', !!result.ok);
          status.classList.toggle('error', !result.ok);
          ctx.toast(result.ok ? 'AI 连接成功' : (result.error || '连接失败'));
        });
      }));
      box.appendChild(row('连接', '保存后发送一条最小请求，验证这一项的密钥与地址', actions));

      if (p.id !== activeId) {
        box.appendChild(row('设为当前服务商', 'AI 助手与界面翻译都使用当前服务商', button('设为当前', 'primary', function () {
          if (!persist()) return;
          ctx.aiSetActive(p.id);
          ctx.toast('已切换为 ' + p.name);
          ctx.rerenderSettings();
        })));
      }
      if (p.custom) {
        box.appendChild(row('移除服务商', '删除后其 API Key 一并清除', button('移除', 'danger', function () {
          ctx.aiRemoveCustom(p.id);
          aiSelected = null;
          ctx.toast('已移除 ' + p.name);
          ctx.rerenderSettings();
        })));
      }
    }

    function renderPane() {
      pane.innerHTML = '';
      if (aiSelected === AI_ADD) { addPane(); return; }
      const target = list.find(function (x) { return x.id === aiSelected; });
      if (target) configPane(target);
    }

    renderSide();
    renderPane();

    const translateCard = card(inner, '界面翻译');
    translateCard.appendChild(row('目标语言', 'AI 识别页面语言后，把它翻译成所选语言', select(
      ctx.aiTranslateTargets(), ctx.aiTranslateTarget(), function (value) { ctx.aiSetTranslateTarget(value); })));
    translateCard.appendChild(row('默认翻译方式', '翻译条与「翻译页面」使用的方式', select([
      ['replace', '翻译成目标语言（替换原文）'],
      ['bilingual', '双语对照']
    ], ctx.aiTranslateMode(), function (value) { ctx.aiSetTranslateMode(value); })));
    translateCard.appendChild(row('非目标语言提示', '检测到英语、日语、韩语等非目标语言界面时，在顶部提示翻译', toggle(ctx.aiTranslatePrompt(), function (on) {
      ctx.aiSetTranslatePrompt(on);
    })));
    const lang = ctx.aiSurfaceLanguage();
    const targetCode = String(ctx.aiTranslateTarget() || 'zh-CN').split('-')[0];
    const sameLanguage = lang.code !== 'und' && lang.code === targetCode;
    translateCard.appendChild(row('当前界面语言', '自动识别界面主要语言', el('span', 'sp-muted',
      lang.label + (sameLanguage ? ' · 已是目标语言' : lang.code === 'und' ? '' : ' · 可翻译'))));
    const transWrap = el('div', 'sp-row-control');
    transWrap.appendChild(button('立即翻译', null, function () { ctx.aiTranslateNow(ctx.aiTranslateMode()); }));
    transWrap.appendChild(button('还原', null, function () { ctx.aiRestoreTranslation(); }));
    translateCard.appendChild(row('翻译当前界面', '由当前配置的 AI 服务商完成翻译', transWrap));

    const openPanel = card(inner);
    openPanel.appendChild(row('AI 助手面板', '浮窗助手：可以拖到窗口左侧或右侧、调整大小，提供聊天、页面理解与翻译', button('打开', null, function () {
      ctx.aiOpenPanel();
    })));
    note(inner, 'API Key 只保存在本机设置中；若服务商不允许浏览器直连（CORS），请使用支持跨域的中转网关。');
  }

  function buildPasswords(inner) {
    const host = el('section', 'sp-card sp-pw-card');
    inner.appendChild(host);

    const vault = ctx.vault();
    if (vault) {
      const panel = el('div', 'sp-pw-host');
      host.appendChild(panel);
      const cleanup = vault.buildPanel(panel, { defaultOrigin: '' });
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    } else {
      empty(host, '密码模块未加载');
    }

    const behavior = card(inner, '自动填充与保存');
    behavior.appendChild(row('自动保存登录信息', '检测到登录表单提交时自动记录；关闭后改为弹窗确认', toggle(ctx.autoSavePasswords(), function (on) {
      ctx.setAutoSavePasswords(on);
      ctx.toast(on ? '已开启自动保存登录信息' : '已关闭自动保存，提交后将询问是否保存');
    })));
    behavior.appendChild(row('自动填充', '登录页匹配到已保存账号时，自动填入用户名和密码', el('span', 'sp-muted', '已开启')));
    behavior.appendChild(row('识别规则', '单个密码框 + 用户名/手机号/邮箱字段视为登录表单', el('span', 'sp-muted', '内置')));

    const info = card(inner, '关于密码库');
    const device = vault && vault.vault.isDeviceVault && vault.vault.isDeviceVault();
    const hasVault = vault && vault.vault.hasVault && vault.vault.hasVault();
    info.appendChild(row('加密方式', !hasVault
      ? '默认自动生成设备密钥 + AES-GCM-256；也可以改用主密码保护'
      : device
        ? '本机自动生成设备密钥，AES-GCM-256 加密；Windows 外壳再用 DPAPI 保护'
        : 'PBKDF2-SHA256 派生密钥 + AES-GCM 本地加密', null));
    info.appendChild(row('自动锁定', '5 分钟无操作后自动锁定；锁定后需再次解锁才能填充', null));
    if (vault && vault.vault.isUnlocked()) {
      info.appendChild(row('立即锁定', '锁定后需要重新解锁，登录信息不会离开本机', button('锁定', null, function () {
        vault.vault.lock();
        ctx.toast('密码库已锁定');
      })));
    }
    note(inner, '登录信息只在提交登录表单后记录：内核页面的登录表单会被识别，Windows WebView2 真实网页的原生注入仍在开发中。');
  }

  function buildPrivacy(inner) {
    const web = card(inner, '广告与跟踪');
    web.appendChild(row('网页广告拦截', '隐藏常见广告位与追踪框架', toggle(!!settings().adblock, function (on) {
      ctx.toggleAdblock(on);
      ctx.toast(on ? '已开启网页广告拦截' : '已关闭网页广告拦截');
    })));
    web.appendChild(row('移除链接中的跟踪参数', '导航时移除 utm_*、fbclid、gclid 等参数', toggle(ctx.stripTracking(), function (on) {
      ctx.setStripTracking(on);
      ctx.toast(on ? '已开启跟踪参数移除' : '已关闭跟踪参数移除');
    })));

    const cookies = card(inner, 'Cookie 与站点数据');
    cookies.appendChild(row('第三方 Cookie', '自研内核的资源请求默认不携带 Cookie', el('span', 'sp-muted', '已阻止')));
    cookies.appendChild(row('每次启动时清除站点数据', '启动时清除定位、天气与网站图标缓存', toggle(ctx.clearSiteDataOnStart(), function (on) {
      ctx.setClearSiteDataOnStart(on);
      ctx.toast(on ? '每次启动时将清除站点数据' : '已关闭启动清理');
    })));

    const clear = card(inner, '清除浏览数据');
    const picks = { history: true, icons: false, siteData: true };
    [
      ['history', '浏览记录', '起始页最近访问与访问次数'],
      ['siteData', '站点数据', '定位、天气与图标缓存'],
      ['icons', '网站图标缓存', '站点 favicon 与图标地址']
    ].forEach(function (item) {
      picks[item[0]] = item[0] !== 'icons';
      clear.appendChild(row(item[1], item[2], toggle(picks[item[0]], function (on) {
        picks[item[0]] = on;
      })));
    });
    clear.appendChild(row('清除所选数据', '不会删除书签、历史记录中的外壳数据与密码', button('清除', 'danger', function () {
      if (!picks.history && !picks.icons && !picks.siteData) {
        ctx.toast('请选择要清除的数据');
        return;
      }
      ctx.clearBrowsingData(picks);
      ctx.toast('已清除所选浏览数据');
    })));

    const vaultCard = card(inner, '密码库');
    vaultCard.appendChild(row('密码库', '加密保存在本机，可随时锁定', button('管理', null, function () {
      ctx.openSection('passwords');
    })));
    note(inner, '书签、密码、设置与浏览记录只保存在这台设备上，不会上传到服务器。');
  }

  const PERMISSION_ROWS = [
    ['geolocation', '位置'],
    ['camera', '摄像头'],
    ['microphone', '麦克风'],
    ['notifications', '通知']
  ];
  const PERMISSION_STATES = { ask: '询问', allow: '允许', block: '阻止' };

  function buildPermissions(inner) {
    const box = card(inner, '网站权限');
    box.appendChild(row('管理网站权限', '访问过的网站会自动出现在下方，默认全部为「询问」；点击状态可改为 允许 / 阻止', null));
    const list = el('div', 'sp-list sp-perm-list');
    box.appendChild(list);

    function render() {
      list.innerHTML = '';
      const map = ctx.getSitePermissions();
      // 最近访问的排在前面
      const origins = Object.keys(map).sort(function (a, b) {
        return (map[b].time || 0) - (map[a].time || 0);
      });
      if (!origins.length) {
        empty(list, '还没有访问记录。打开网站后会自动出现在这里。');
        return;
      }
      origins.forEach(function (origin) {
        const entry = map[origin] || {};
        const visits = Number(entry.visits) || 0;
        const line = dataRow('sp-item-row sp-perm-row');
        const info = el('div', 'sp-item-info');
        info.appendChild(el('div', 'sp-item-name', ctx.hostOf(origin)));
        info.appendChild(el('div', 'sp-item-sub', origin + (visits > 1 ? ' · 访问 ' + visits + ' 次' : '')));
        line.appendChild(info);
        const chips = el('div', 'sp-perm-chips');
        PERMISSION_ROWS.forEach(function (pair) {
          const state = entry[pair[0]] || 'ask';
          const chip = el('button', 'sp-perm-chip state-' + state);
          chip.type = 'button';
          chip.title = pair[1] + '：' + PERMISSION_STATES[state];
          chip.appendChild(el('span', 'sp-perm-name', pair[1]));
          chip.appendChild(el('span', 'sp-perm-state', PERMISSION_STATES[state]));
          chip.addEventListener('click', function () {
            const order = ['ask', 'allow', 'block'];
            const next = order[(order.indexOf(state) + 1) % order.length];
            ctx.setSitePermission(origin, pair[0], next);
            render();
          });
          chips.appendChild(chip);
        });
        line.appendChild(chips);
        const remove = el('button', 'sp-link-btn danger', '移除');
        remove.type = 'button';
        remove.addEventListener('click', function () {
          ctx.removeSitePermission(origin);
          render();
          ctx.toast('已移除 ' + origin);
        });
        line.appendChild(remove);
        list.appendChild(line);
      });
    }
    render();
    note(inner, '页面申请位置、摄像头、麦克风或通知时，会先在地址栏锁图标附近弹出询问。点击锁图标可以查看当前连接是安全的 HTTPS 还是不加密的 HTTP，并快速修改这个网站的权限。');
  }

  function buildPerformance(inner) {
    const memory = card(inner, '内存');
    memory.appendChild(row('省内存模式', '后台标签页释放画布、图片与布局缓存，切回时自动恢复', toggle(ctx.memorySaver(), function (on) {
      ctx.setMemorySaver(on);
      ctx.toast(on ? '已开启省内存模式' : '已关闭省内存模式');
    })));
    memory.appendChild(row('立即释放后台内存', '不需要切换设置，马上让后台标签进入低占用状态', button('释放', null, function () {
      const count = ctx.releaseBackgroundMemory();
      ctx.toast(count ? '已释放 ' + count + ' 个后台标签' : '没有需要释放的后台标签');
    })));

    const speed = card(inner, '速度');
    const tier = ctx.getPerfTier();
    speed.appendChild(row('性能档位', '省内存优先降低画质与帧率；均衡会按帧耗时自动调整；速度优先保持高画质', select([
      ['', '均衡（自动调整）'],
      ['low', '省内存'],
      ['high', '速度优先']
    ], tier === 'balanced' ? '' : tier, function (value) {
      ctx.setPerfTier(value);
      ctx.toast(value === 'low' ? '性能档位：省内存' : value === 'high' ? '性能档位：速度优先' : '性能档位：均衡（自动调整）');
    })));
    note(inner, '性能档位只影响绘制质量与帧预算，不影响布局和命中测试。');
  }

  function buildAccessibility(inner) {
    const display = card(inner, '显示与动效');
    display.appendChild(row('减少动画', '关闭界面过渡与动画，降低眩晕感', toggle(ctx.reduceMotion(), function (on) {
      ctx.setReduceMotion(on);
      ctx.toast(on ? '已减少界面动画' : '已恢复界面动画');
    })));
    display.appendChild(row('增强对比度', '加深正文与边框颜色，提高可读性', toggle(ctx.highContrast(), function (on) {
      ctx.setHighContrast(on);
      ctx.toast(on ? '已开启增强对比度' : '已关闭增强对比度');
    })));

    const language = card(inner, '语言');
    const wrap = el('div', 'sp-row-control');
    wrap.appendChild(el('span', 'sp-badge', '即将上线'));
    const translate = toggle(false, function () {});
    translate.disabled = true;
    wrap.appendChild(translate);
    language.appendChild(row('英文页面翻译提示', '检测到英文页面时在顶部提示翻译（翻译服务尚未接入）', wrap));
    note(inner, '无障碍选项会立即应用到当前界面，并保存在本机。');
  }

  function buildDownloads(inner) {
    const box = card(inner, '最近下载');
    const list = el('div', 'sp-list');
    box.appendChild(list);
    const downloads = ctx.getDownloads();
    if (!downloads.length) {
      empty(list, '暂无下载内容。从网页触发的下载会显示在这里。');
    } else {
      downloads.forEach(function (item) {
        const line = dataRow('sp-item-row');
        const info = el('div', 'sp-item-info');
        info.appendChild(el('div', 'sp-item-name', item.name || item.url || '未命名下载'));
        if (item.url) info.appendChild(el('div', 'sp-item-sub', item.url));
        line.appendChild(info);
        list.appendChild(line);
      });
    }

    const prefs = ctx.getDownloadPrefs();
    const location = card(inner, '位置');
    const dir = textInput(prefs.dir, '留空使用系统默认下载目录');
    location.appendChild(row('下载位置', 'Windows 外壳按该路径保存；Web 外壳由浏览器管理下载', dir));
    location.appendChild(row('保存路径', '输入目录后点击保存；留空恢复默认', button('保存', null, function () {
      ctx.setDownloadPref('downloadDir', dir.value);
      ctx.toast(dir.value.trim() ? '下载位置已保存' : '下载位置已恢复默认');
    })));

    const behavior = card(inner, '下载行为');
    behavior.appendChild(row('下载前询问保存位置', '每个文件下载前选择保存路径', toggle(prefs.ask, function (on) {
      ctx.setDownloadPref('downloadAsk', on);
    })));
    behavior.appendChild(row('下载完成后显示下载内容', '下载结束时打开下载列表', toggle(prefs.showAfter, function (on) {
      ctx.setDownloadPref('downloadShowAfter', on);
    })));

    const actions = card(inner);
    actions.appendChild(row('清空下载记录', '只清除列表，不删除已下载的文件', button('清空', null, function () {
      if (!ctx.getDownloads().length) { ctx.toast('下载记录已经是空的'); return; }
      ctx.clearDownloads();
      ctx.toast('已清空下载记录');
      ctx.rerenderSettings();
    })));
    note(inner, '下载由原生外壳管理；下载位置与询问偏好在原生下载器接入后按此执行。');
  }

  function buildReset(inner) {
    const box = card(inner, '重置设置');
    box.appendChild(row('将设置恢复到默认值', '主题、外观、性能、网站权限与下载偏好会恢复默认；书签、历史记录和密码不会被删除', button('重置设置', 'danger', function () {
      if (ctx.resetSettings()) ctx.rerenderSettings();
    })));
    note(inner, '重置后仍可随时重新调整设置。');
  }

  function buildBookmarks(inner) {
    const box = card(inner, '书签栏');
    box.appendChild(row('显示方式', '自动模式在存在书签时显示书签栏', select([
      ['auto', '自动（有书签时显示）'],
      ['always', '始终显示'],
      ['never', '从不显示']
    ], settings().bookmarkBarMode || 'auto', function (value) {
      settings().bookmarkBarMode = value;
      save();
      ctx.applyBookmarkBar();
    })));

    const listCard = card(inner, '已保存的书签');
    const list = el('div', 'sp-list');
    listCard.appendChild(list);
    const bookmarks = ctx.getBookmarks();
    const count = el('span', 'sp-card-count', bookmarks.length + ' 个');
    listCard.querySelector('.sp-card-title').appendChild(count);

    function renderList() {
      list.innerHTML = '';
      const items = ctx.getBookmarks();
      if (!items.length) {
        empty(list, '还没有书签。按 Ctrl+D 收藏当前页面。');
        return;
      }
      items.forEach(function (mark) {
        const line = dataRow('sp-item-row');
        line.appendChild(ctx.favicon(mark.url, mark.name));
        const info = el('div', 'sp-item-info');
        const name = el('div', 'sp-item-name', mark.name || ctx.hostOf(mark.url));
        info.appendChild(name);
        info.appendChild(el('div', 'sp-item-sub', ctx.hostOf(mark.url)));
        line.appendChild(info);
        const actions = el('div', 'sp-item-actions');

        const open = el('button', 'sp-link-btn', '打开');
        open.type = 'button';
        open.addEventListener('click', function () { ctx.navigate(mark.url); });
        actions.appendChild(open);

        const rename = el('button', 'sp-link-btn', '重命名');
        rename.type = 'button';
        rename.addEventListener('click', function () {
          const input = textInput(mark.name || '', '书签名称');
          input.className = 'txt sp-inline-input';
          name.replaceWith(input);
          input.focus();
          input.select();
          const commit = function (cancel) {
            if (!input.isConnected) return;
            if (!cancel && input.value.trim()) {
              ctx.renameBookmark(mark.url, input.value.trim());
              ctx.toast('书签已重命名');
            }
            renderList();
          };
          input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); commit(false); }
            if (e.key === 'Escape') { e.preventDefault(); commit(true); }
          });
          input.addEventListener('blur', function () { commit(false); });
        });
        actions.appendChild(rename);

        const remove = el('button', 'sp-link-btn danger', '删除');
        remove.type = 'button';
        remove.addEventListener('click', function () {
          ctx.removeBookmark(mark.url);
          ctx.toast('已删除书签');
          renderList();
        });
        actions.appendChild(remove);

        line.appendChild(actions);
        list.appendChild(line);
      });
    }
    renderList();
  }

  const HISTORY_GROUPS = [
    { key: 'today', label: '今天' },
    { key: 'yesterday', label: '昨天' },
    { key: 'week', label: '本周' },
    { key: 'earlier', label: '更早' }
  ];

  function historyGroup(time) {
    const date = new Date(Number(time) || 0);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const t = date.getTime();
    if (t >= startOfToday) return 'today';
    if (t >= startOfToday - 86400000) return 'yesterday';
    if (t >= startOfToday - 6 * 86400000) return 'week';
    return 'earlier';
  }

  function timeText(time) {
    const date = new Date(Number(time) || 0);
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  function buildHistory(inner) {
    const seq = ++renderSeq;
    const box = card(inner, '浏览记录');
    const toolbar = el('div', 'sp-toolbar');
    const query = textInput('', '搜索历史记录');
    query.type = 'search';
    query.className = 'txt sp-toolbar-search';
    const clear = button('清除本地记录', 'danger', function () {
      ctx.clearRecents();
      ctx.toast('已清除本地浏览记录');
      refresh();
    });
    toolbar.appendChild(query);
    toolbar.appendChild(clear);
    box.appendChild(toolbar);

    const list = el('div', 'sp-list');
    box.appendChild(list);

    let all = [];
    let loading = true;

    function render() {
      list.innerHTML = '';
      const q = query.value.trim().toLowerCase();
      const items = all.filter(function (item) {
        if (!q) return true;
        return ((item.title || '') + ' ' + item.url + ' ' + ctx.hostOf(item.url)).toLowerCase().indexOf(q) >= 0;
      });
      if (!items.length) {
        empty(list, q ? '没有匹配的历史记录' : (loading ? '正在读取历史记录…' : '还没有浏览记录。'));
        return;
      }
      HISTORY_GROUPS.forEach(function (group) {
        const groupItems = items.filter(function (item) { return historyGroup(item.time) === group.key; });
        if (!groupItems.length) return;
        list.appendChild(el('div', 'sp-list-group', group.label));
        groupItems.forEach(function (item) {
          const line = dataRow('sp-item-row');
          line.appendChild(ctx.favicon(item.url, item.title));
          const info = el('div', 'sp-item-info');
          info.appendChild(el('div', 'sp-item-name', item.title || ctx.hostOf(item.url)));
          const sub = el('div', 'sp-item-sub', ctx.hostOf(item.url));
          if (item.time) sub.appendChild(el('span', 'sp-item-time', timeText(item.time)));
          if (item.visits > 1) sub.appendChild(el('span', 'sp-item-time', '访问 ' + item.visits + ' 次'));
          if (item.shell) sub.appendChild(el('span', 'sp-badge', '外壳记录'));
          info.appendChild(sub);
          line.appendChild(info);

          const actions = el('div', 'sp-item-actions');
          const open = el('button', 'sp-link-btn', '打开');
          open.type = 'button';
          open.addEventListener('click', function () { ctx.navigate(item.url); });
          actions.appendChild(open);
          if (!item.shell) {
            const remove = el('button', 'sp-link-btn danger', '删除');
            remove.type = 'button';
            remove.addEventListener('click', function () {
              ctx.removeRecent(item.url);
              all = all.filter(function (entry) { return entry.url !== item.url; });
              render();
              ctx.toast('已删除这条记录');
            });
            actions.appendChild(remove);
          }
          line.appendChild(actions);
          list.appendChild(line);
        });
      });
    }

    function refresh() {
      ctx.getFullHistory(function (items) {
        if (seq !== renderSeq || !list.isConnected) return;
        all = items || [];
        loading = false;
        render();
      });
      // 外壳历史异步到达前的本地占位
      if (loading) {
        all = ctx.getRecents();
        render();
      }
    }

    query.addEventListener('input', function () { render(); });
    refresh();
  }

  function buildHomepage(inner) {
    const startup = card(inner, '启动');
    startup.appendChild(row('启动时恢复上次的标签页', '关闭时每次启动都打开起始页；开启后恢复上次关闭时打开的标签页', toggle(!!ctx.restoreTabs(), function (on) {
      ctx.setRestoreTabs(on);
      ctx.toast(on ? '启动时将恢复上次的标签页' : '启动时将打开起始页');
    })));

    const shortcuts = card(inner, '快捷方式');
    const title = shortcuts.querySelector('.sp-card-title');
    const list = ctx.getShortcuts();
    title.appendChild(el('span', 'sp-card-count', list.length + ' / 12'));

    const addName = textInput('', '名称，例如 GitHub');
    const addUrl = textInput('', 'example.com');
    const addBtn = button('添加', 'primary', function () {
      if (ctx.addShortcut(addName.value, addUrl.value)) {
        addName.value = '';
        addUrl.value = '';
        ctx.rerenderSettings();
      }
    });
    addName.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addBtn.click(); } });
    addUrl.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addBtn.click(); } });

    list.forEach(function (item, index) {
      const line = dataRow('sp-item-row');
      line.appendChild(ctx.favicon(item.url, item.name));
      const info = el('div', 'sp-item-info');
      info.appendChild(el('div', 'sp-item-name', item.name || ctx.hostOf(item.url)));
      info.appendChild(el('div', 'sp-item-sub', ctx.hostOf(item.url)));
      line.appendChild(info);
      const actions = el('div', 'sp-item-actions');
      const remove = el('button', 'sp-link-btn danger', '移除');
      remove.type = 'button';
      remove.addEventListener('click', function () {
        ctx.removeShortcutAt(index);
        ctx.rerenderSettings();
      });
      actions.appendChild(remove);
      line.appendChild(actions);
      shortcuts.appendChild(line);
    });
    if (!list.length) empty(shortcuts, '还没有快捷方式，在下方添加第一个。');

    const addRow = dataRow('sp-add-row');
    addRow.appendChild(addName);
    addRow.appendChild(addUrl);
    addRow.appendChild(addBtn);
    shortcuts.appendChild(addRow);

    const weather = card(inner, '天气');
    weather.appendChild(row('定位方式', '起始页天气卡片使用的位置来源', select([
      ['auto', '自动（GPS 优先）'],
      ['ip', 'IP 定位'],
      ['city', '自定义城市']
    ], settings().geoMode || 'auto', function (value) {
      settings().geoMode = value;
      save();
      ctx.invalidateGeo();
      ctx.refreshWeather();
      ctx.rerenderSettings();
    })));
    if (settings().geoMode === 'city') {
      const city = textInput(settings().geoCity ? settings().geoCity.name : '', '城市名，如 杭州');
      const apply = button('应用', null, function () {
        const name = city.value.trim();
        if (!name) { ctx.toast('请输入城市名'); return; }
        ctx.fetchJSON('https://geocoding-api.open-meteo.com/v1/search?name=' +
          encodeURIComponent(name) + '&language=zh&count=1', 5000).then(function (json) {
          const first = json && json.results && json.results[0];
          if (!first) { ctx.toast('未找到城市：' + name); return; }
          settings().geoCity = { name: first.name, lat: first.latitude, lon: first.longitude };
          save();
          ctx.invalidateGeo();
          ctx.refreshWeather();
          ctx.toast('天气城市已设为 ' + first.name);
          ctx.rerenderSettings();
        }, function () { ctx.toast('城市查询失败，请检查网络'); });
      });
      weather.appendChild(row('城市', '使用固定城市，不请求设备定位', city));
      weather.appendChild(row('应用城市', '', apply));
    }

    const services = card(inner, '服务卡片');
    services.appendChild(row('数据来源', '服务与快捷入口从 fw.iikjz.com 拉取，失败时使用内置列表', button('刷新', null, function () {
      ctx.reloadRemoteBits();
      ctx.toast('正在刷新服务列表');
    })));
  }

  function buildToolbar(inner) {
    const box = card(inner, '地址栏图标');
    ctx.getToolbarIcons().forEach(function (item) {
      if (item.locked) {
        box.appendChild(row(item.label, '常驻图标，不可隐藏', el('span', 'sp-muted', '常驻')));
        return;
      }
      box.appendChild(row(item.label, item.desc || '', toggle(item.visible, function (on) {
        ctx.setToolbarIcon(item.name, on);
      })));
    });
    note(inner, '隐藏的图标仍可通过快捷键和「我的」菜单使用；下载、设置与我的三个入口始终保留。');
  }

  function buildAdvanced(inner) {
    const page = card(inner, '页面');
    page.appendChild(row('默认页面宽度', '新页面按该宽度居中显示，适应响应式调试', select([
      [0, '铺满内容区'],
      [1200, '1200 px'],
      [1024, '1024 px'],
      [768, '768 px'],
      [430, '430 px']
    ], ctx.getDesiredWidth(), function (value) {
      ctx.setDesiredWidth(parseInt(value, 10) || 0);
      ctx.toast(value === '0' ? '页面宽度：铺满内容区' : '页面宽度：' + value + ' px');
    })));

    const dev = card(inner, '开发者');
    dev.appendChild(row('开发者工具', 'DOM、样式、控制台与引擎指标面板', toggle(ctx.devToolsOn(), function (on) {
      ctx.toggleDevTools(on);
    })));

    const demo = card(inner, '内核演示');
    demo.appendChild(row('Markdown 渲染', '查看内核解析 Markdown 源码后的排版效果', button('打开', null, function () {
      ctx.navigate('aurora://typeset');
    })));
    demo.appendChild(row('运行模式', '当前页面由 Web 外壳还是自研内核渲染', el('span', 'sp-muted', ctx.kernelMode() ? '自研内核' : 'Web 外壳')));
    note(inner, '性能相关选项已移至「性能」分类。');
  }

  function buildAbout(inner) {
    const brand = el('section', 'sp-card sp-about-brand');
    const logo = el('img');
    logo.src = 'assets/aurora-logo.png';
    logo.alt = 'Aurora';
    brand.appendChild(logo);
    const brandText = el('div');
    brandText.appendChild(el('div', 'sp-about-name', 'Aurora 内核'));
    brandText.appendChild(el('div', 'sp-about-tagline', '自研浏览器引擎 · 让渲染的每一步都可阅读、可测量、可验证'));
    brandText.appendChild(el('div', 'sp-about-version', ctx.appVersionText()));
    brand.appendChild(brandText);
    inner.appendChild(brand);

    const update = card(inner, '更新');
    update.appendChild(row('当前版本', '版本号来自构建时注入的应用版本', el('code', 'sp-code', ctx.appVersionText())));
    const status = el('span', 'about-update-status sp-status');
    const check = button('检查更新', 'about-check-update', function () { ctx.checkForUpdates(true); });
    const statusWrap = el('div', 'sp-row-control');
    statusWrap.appendChild(status);
    statusWrap.appendChild(check);
    const statusRow = row('更新状态', '更新信息来自 GitHub 最新稳定 Release', null);
    statusRow.appendChild(statusWrap);
    update.appendChild(statusRow);

    const cached = ctx.cachedUpdateResult();
    if (cached && cached.available) {
      status.textContent = '有新版本可用：' + cached.version;
      status.classList.add('success');
    } else if (cached && cached.checkedAt) {
      status.textContent = '已是最新版本（最近检查：' + new Date(cached.checkedAt).toLocaleString('zh-CN') + '）';
    } else {
      status.textContent = '尚未检查';
    }

    const actionRow = row('安装更新', '在系统默认浏览器中打开下载页面', button('立即更新', 'primary about-update-now', function () {
      ctx.requestUpdate();
    }));
    actionRow.classList.add('about-update-action');
    update.appendChild(actionRow);
    if (!cached || !cached.available) actionRow.hidden = true;

    const links = card(inner, '链接');
    [
      ['GitHub 仓库', '源码、Release 与贡献指南', 'https://github.com/ikkjz/aurora-kernel'],
      ['问题反馈', '报告缺陷或提出功能建议', 'https://github.com/ikkjz/aurora-kernel/issues/new/choose'],
      ['安全策略', '漏洞披露与安全说明', 'https://github.com/ikkjz/aurora-kernel/security/policy'],
      ['版本详情', '查看版本信息与检查更新', '']
    ].forEach(function (item) {
      const btn = button('打开', null, function () {
        if (item[2]) ctx.openExternal(item[2]);
        else ctx.openAbout();
      });
      links.appendChild(row(item[0], item[1], btn));
    });

    note(inner, 'Aurora 不会自动下载或执行安装程序；「立即更新」只会在系统浏览器中打开下载页。');
  }

  /* ---------------- 分区注册 ---------------- */

  function pluginErrorText(error) {
    const code = String(error && error.message || error || '');
    if (code === 'missing-header') return '缺少 ==UserScript== 元数据头';
    if (code === 'missing-name') return '脚本缺少 @name';
    if (code === 'missing-match') return '脚本至少需要一个 @match 或 @include';
    if (code === 'source-too-large') return '脚本超过 300 KB 上限';
    return code || '安装失败';
  }

  function buildPlugins(inner) {
    const scripts = ctx.userscriptList();
    const summary = card(inner, '用户脚本');
    summary.appendChild(row('运行范围', '自研内核打开的 HTTP(S) 页面；匹配规则命中时自动执行', el('span', 'sp-muted',
      ctx.userscriptActiveCount() ? '当前页面 ' + ctx.userscriptActiveCount() + ' 个' : '已就绪')));
    summary.appendChild(row('兼容性', 'Tampermonkey 风格元数据头与常用 GM API，另有 browser.storage / tabs 子集',
      el('span', 'sp-badge', '用户脚本 MVP')));

    const installCard = card(inner, '安装 / 更新');
    const wrap = el('div', 'sp-userscript-install');
    const area = el('textarea', 'txt sp-userscript-source');
    area.rows = 13;
    area.spellcheck = false;
    area.placeholder = '粘贴包含 ==UserScript== 元数据头的用户脚本，例如 // @match https://example.com/*';
    wrap.appendChild(area);
    const actions = el('div', 'sp-userscript-actions');
    const status = el('div', 'sp-status');
    actions.appendChild(button('安装 / 更新', 'primary', function () {
      try {
        const record = ctx.userscriptInstall(area.value);
        status.className = 'sp-status success';
        status.textContent = '已安装 ' + record.name + ' ' + record.version;
        ctx.toast('用户脚本已安装，刷新目标页面后生效');
        ctx.openSection('plugins');
      } catch (error) {
        status.className = 'sp-status error';
        status.textContent = pluginErrorText(error);
      }
    }));
    actions.appendChild(button('填入示例', null, function () { area.value = ctx.userscriptExample(); }));
    actions.appendChild(button('清空', null, function () { area.value = ''; area.focus(); }));
    wrap.appendChild(actions);
    wrap.appendChild(status);
    installCard.appendChild(wrap);

    const listCard = card(inner, '已安装脚本（' + scripts.length + '）');
    if (!scripts.length) empty(listCard, '还没有用户脚本。可以从示例开始，或粘贴一个油猴脚本安装。');
    scripts.forEach(function (script) {
      const controls = el('div', 'sp-userscript-row-actions');
      controls.appendChild(toggle(script.enabled, function (on) {
        ctx.userscriptSetEnabled(script.id, on);
        ctx.toast((on ? '已启用 ' : '已停用 ') + script.name + '，刷新页面后生效');
        ctx.openSection('plugins');
      }));
      controls.appendChild(button('编辑', null, function () {
        area.value = script.source;
        area.focus();
        area.scrollIntoView({ block: 'nearest' });
      }));
      controls.appendChild(button('删除', 'danger', function () {
        ctx.userscriptRemove(script.id);
        ctx.toast('已删除 ' + script.name);
        ctx.openSection('plugins');
      }));
      const matchers = (script.matches || []).concat(script.includes || []).slice(0, 3).join(' · ');
      const desc = (script.version ? 'v' + script.version + ' · ' : '') +
        (script.description ? script.description + ' · ' : '') + matchers;
      listCard.appendChild(row(script.name, desc, controls));
    });

    note(inner, '用户脚本只在自研内核页面运行，刷新或重新打开目标页面后生效；暂不支持 @require、@resource 与原生 WebView 页面。脚本与页面共享脚本环境，可读取页面内容和本地脚本存储，请只安装来源可信的脚本。');
  }

  const SECTIONS = [
    { key: 'account', label: '账户', desc: '登录 Aurora 账户，在设备之间同步数据', icon: 'account', keys: ['账户', '登录', '同步', '账号', '设备'], build: buildAccount },
    { key: 'appearance', label: '外观', desc: '主题、玻璃色彩、起始页问候语与整体视觉风格', icon: 'appearance', keys: ['主题', '外观', '深色', '浅色', '液态玻璃', '极光', '颜色', '抹茶', '森林', '深海', '樱花', '琥珀', '问候语'], build: buildAppearance },
    { key: 'search', label: '搜索引擎', desc: '地址栏与起始页搜索使用的引擎', icon: 'search', keys: ['搜索', '引擎', '百度', '谷歌', 'bing', 'duckduckgo', '搜狗', '自定义'], build: buildSearch },
    { key: 'ai', label: 'AI', desc: 'AI 服务商、侧栏助手与界面翻译', icon: 'ai', keys: ['ai', '助手', '模型', 'deepseek', 'minimax', '智谱', 'bigmodel', 'qwen', '阿里云', 'zcode', 'openai', 'claude', 'gemini', '翻译', '密钥', 'api'], build: buildAI },
    { key: 'plugins', label: '用户脚本', desc: '安装 Tampermonkey 风格脚本，通过 GM 与浏览器 API 扩展自研内核页面', icon: 'userscripts', keys: ['插件', '用户脚本', '油猴', 'tampermonkey', 'greasemonkey', 'userscript', 'gm', '扩展', 'api'], build: buildPlugins },
    { key: 'passwords', label: '密码管理', desc: '本地加密保存账号，自动识别登录表单并填充', icon: 'passwords', keys: PASSWORD_KEYS, build: buildPasswords },
    { key: 'privacy', label: '隐私与安全', desc: '广告拦截、Cookie、清除浏览数据与跟踪保护', icon: 'privacy', keys: ['隐私', '安全', '广告', '拦截', 'cookie', '清除', '记录', '跟踪', '本地数据'], build: buildPrivacy },
    { key: 'permissions', label: '网站权限', desc: '按站点控制位置、摄像头、麦克风与通知', icon: 'permissions', keys: ['权限', '网站', '摄像头', '麦克风', '位置', '通知', '授权'], build: buildPermissions },
    { key: 'performance', label: '性能', desc: '省内存模式、性能档位与后台内存释放', icon: 'performance', keys: ['性能', '内存', '省内存', '速度', '画质', '省资源', '均衡'], build: buildPerformance },
    { key: 'downloads', label: '下载内容', desc: '下载记录、保存位置与下载行为', icon: 'downloads', keys: ['下载', '文件', '保存位置', '目录'], build: buildDownloads },
    { key: 'bookmarks', label: '书签', desc: '书签栏显示方式与已保存的页面', icon: 'bookmarks', keys: ['书签', '收藏', '书签栏'], build: buildBookmarks },
    { key: 'history', label: '历史记录', desc: '按时间查看、搜索和清理浏览记录', icon: 'history', keys: ['历史', '记录', '浏览记录'], build: buildHistory },
    { key: 'homepage', label: '起始页', desc: '快捷方式、天气定位、服务卡片与启动行为', icon: 'homepage', keys: ['起始页', '快捷方式', '天气', '城市', '服务', '启动', '恢复', '标签页'], build: buildHomepage },
    { key: 'toolbar', label: '地址栏图标', desc: '自定义地址栏右侧显示的按钮', icon: 'toolbar', keys: ['图标', '地址栏', '工具栏', '按钮'], build: buildToolbar },
    { key: 'accessibility', label: '无障碍', desc: '减少动画、增强对比度与语言提示', icon: 'accessibility', keys: ['无障碍', '动画', '对比度', '翻译', '语言', '可读性'], build: buildAccessibility },
    { key: 'advanced', label: '高级', desc: '页面宽度、开发者工具与内核演示', icon: 'advanced', keys: ['高级', '页面宽度', '开发者工具', '内核'], build: buildAdvanced },
    { key: 'about', label: '关于 Aurora', desc: '版本、更新与反馈渠道', icon: 'about', keys: ['关于', '版本', '更新', 'github', '反馈'], build: buildAbout },
    { key: 'reset', label: '重置设置', desc: '将设置恢复到默认值，不影响书签、历史与密码', icon: 'reset', keys: ['重置', '恢复默认', '清理设置'], build: buildReset }
  ];

  const SECTION_MAP = {};
  SECTIONS.forEach(function (section) { SECTION_MAP[section.key] = section; });

  /* ---------------- 页面骨架 ---------------- */

  function navItem(section) {
    const item = el('button', 'sp-nav-item');
    item.type = 'button';
    item.setAttribute('data-section', section.key);
    item.title = section.label;
    item.appendChild(icon(section.icon));
    item.appendChild(el('span', 'sp-nav-label', section.label));
    if (section.key === current) item.classList.add('active');
    item.addEventListener('click', function () {
      const input = container && container.querySelector('.sp-search-input');
      if (input) input.value = '';
      searchQuery = '';
      ctx.openSection(section.key);
    });
    return item;
  }

  function updateNavActive(key) {
    if (!container) return;
    const items = container.querySelectorAll('.sp-nav-item');
    for (let i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', items[i].getAttribute('data-section') === key);
    }
  }

  function buildShell() {
    const shell = el('div', 'sp-shell');

    const sidebar = el('aside', 'sp-sidebar');
    const brand = el('div', 'sp-brand');
    brand.appendChild(icon('settings'));
    brand.appendChild(el('span', 'sp-brand-title', '设置'));
    sidebar.appendChild(brand);

    const searchWrap = el('label', 'sp-search');
    searchWrap.appendChild(icon('search'));
    const search = el('input', 'sp-search-input');
    search.type = 'search';
    search.placeholder = '搜索设置';
    search.setAttribute('aria-label', '搜索设置');
    searchWrap.appendChild(search);
    sidebar.appendChild(searchWrap);

    const nav = el('nav', 'sp-nav');
    nav.setAttribute('aria-label', '设置分类');
    SECTIONS.forEach(function (section) { nav.appendChild(navItem(section)); });
    sidebar.appendChild(nav);

    const sideFoot = el('div', 'sp-sidefoot');
    sideFoot.appendChild(el('span', 'sp-sidefoot-version', 'Aurora ' + ctx.appVersionText()));
    sideFoot.appendChild(el('span', 'sp-sidefoot-note', '设置保存在本机'));
    sidebar.appendChild(sideFoot);

    const content = el('main', 'sp-content');
    const inner = el('div', 'sp-inner');
    content.appendChild(inner);
    content.scrollTop = 0;

    shell.appendChild(sidebar);
    shell.appendChild(content);

    search.addEventListener('input', debounce(function () {
      searchQuery = search.value.trim();
      if (searchQuery) renderSearch(searchQuery);
      else renderSection(current);
    }, 150));

    return { shell: shell, content: content, inner: inner, search: search };
  }

  let view = null;

  function debounce(fn, delay) {
    let timer = null;
    return function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fn, delay);
    };
  }

  function clearCleanups() {
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { fn(); } catch (e) { /* ignore */ }
    }
  }

  function renderSection(key) {
    const section = SECTION_MAP[key] || SECTION_MAP.appearance;
    current = section.key;
    renderSeq++;
    clearCleanups();
    updateNavActive(section.key);
    view.inner.innerHTML = '';
    view.content.scrollTop = 0;
    view.inner.appendChild(el('h1', 'sp-title', section.label));
    view.inner.appendChild(el('p', 'sp-desc', section.desc));
    section.build(view.inner);
  }

  function matchSection(section, query) {
    const haystack = (section.label + ' ' + section.desc + ' ' + section.keys.join(' ')).toLowerCase();
    return haystack.indexOf(query) >= 0;
  }

  function renderSearch(query) {
    const q = query.toLowerCase();
    renderSeq++;
    clearCleanups();
    view.inner.innerHTML = '';
    view.content.scrollTop = 0;

    const head = el('div', 'sp-search-head');
    head.appendChild(el('h1', 'sp-title', '搜索结果'));
    head.appendChild(el('p', 'sp-desc', '与「' + query + '」相关的设置'));
    view.inner.appendChild(head);

    let hits = 0;
    const hitKeys = [];
    const results = el('div', 'sp-results');
    view.inner.appendChild(results);

    SECTIONS.forEach(function (section) {
      const labelHit = matchSection(section, q);
      if (section.key === 'passwords' && !labelHit) return;

      // 密码面板按整块展示；其他分区构建后按行过滤
      if (section.key === 'passwords') {
        hits++;
        hitKeys.push(section.key);
        results.appendChild(searchBlock(section, buildBody(section)));
        return;
      }

      const body = buildBody(section);
      const rows = Array.prototype.slice.call(body.querySelectorAll('.sp-row'));
      let kept = 0;
      rows.forEach(function (line) {
        if (labelHit || (line.dataset.search || '').indexOf(q) >= 0) kept++;
        else line.remove();
      });
      // 设置搜索只匹配设置项；用户数据行不参与结果
      Array.prototype.slice.call(body.querySelectorAll('.sp-data-row')).forEach(function (line) { line.remove(); });
      if (!labelHit && !kept) return;
      // 搜索只展示设置行：用户数据卡片、隐藏行与没有命中行的卡片都不参与结果
      Array.prototype.slice.call(body.querySelectorAll('.sp-card')).forEach(function (box) {
        if (!box.querySelector('.sp-row:not([hidden])')) box.remove();
      });
      if (!labelHit && !body.querySelector('.sp-row:not([hidden])')) return;
      hits++;
      hitKeys.push(section.key);
      results.appendChild(searchBlock(section, body));
    });

    const items = view.shell.querySelectorAll('.sp-nav-item');
    for (let i = 0; i < items.length; i++) {
      items[i].classList.remove('active');
      items[i].classList.toggle('has-hit', hitKeys.indexOf(items[i].getAttribute('data-section')) >= 0);
    }

    if (!hits) {
      const box = el('div', 'sp-search-empty');
      box.appendChild(el('div', 'sp-search-empty-title', '没有找到相关设置'));
      box.appendChild(el('div', 'sp-search-empty-desc', '试试「主题」「密码」「下载」或「书签」等关键词。'));
      results.appendChild(box);
    }
  }

  function searchBlock(section, body) {
    const block = el('section', 'sp-search-block');
    const title = el('button', 'sp-search-section', section.label);
    title.type = 'button';
    title.addEventListener('click', function () { ctx.openSection(section.key); });
    block.appendChild(title);
    block.appendChild(body);
    return block;
  }

  function buildBody(section) {
    const holder = el('div', 'sp-body');
    section.build(holder);
    return holder;
  }

  /* ---------------- 对外接口 ---------------- */

  function init(api) {
    ctx = api;
  }

  function show(host, section) {
    if (!ctx || !host) return;
    // 重新挂载前先解除上一轮面板（密码库监听等）的订阅
    renderSeq++;
    clearCleanups();
    container = host;
    host.innerHTML = '';
    host.scrollTop = 0;
    const built = buildShell();
    view = built;
    host.appendChild(built.shell);
    if (section && SECTION_MAP[section]) {
      renderSection(section);
    } else {
      renderSection(current);
    }
  }

  function hide() {
    renderSeq++;
    clearCleanups();
  }

  function currentSection() { return current; }

  global.Aurora = global.Aurora || {};
  global.Aurora.SettingsPage = {
    init: init,
    show: show,
    hide: hide,
    section: currentSection,
    iconMarkup: iconMarkup,
    sections: SECTIONS.map(function (s) { return { key: s.key, label: s.label }; })
  };
})(window);
