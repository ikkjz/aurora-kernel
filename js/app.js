/* Aurora 内核 · 应用外壳：标签页、地址栏、起始页与各类面板 */
(function (global) {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };

  const STORAGE = {
    get: function (key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
    }
  };

  /* ---------- 主题系统 ----------
     用户偏好：system / light / dark / glass-light / glass-dark / aurora。
     外壳（WPF、macOS）在文档创建前注入 __AURORA_SHELL_THEME__，切换外观时
     调用 AuroraSetTheme；这两者只作为「跟随系统」的解析来源，用户显式选择的
     主题不会被外壳覆盖。 */
  const THEME_KEY = 'aurora3.theme';
  const THEMES = {
    system: '跟随系统',
    light: '浅色',
    dark: '深色',
    'glass-light': '液态玻璃 · 亮',
    'glass-dark': '液态玻璃 · 暗',
    aurora: '极光'
  };
  let themePref = 'system';
  let shellPalette = null;

  function systemPrefersDark() {
    try {
      return !!(global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) { return false; }
  }

  function resolveTheme(pref) {
    if (pref === 'system') return shellPalette || (systemPrefersDark() ? 'dark' : 'light');
    return THEMES[pref] ? pref : 'light';
  }

  function applyTheme(persist) {
    const root = document.documentElement;
    root.dataset.theme = resolveTheme(themePref);
    root.dataset.themePref = themePref;
    if (persist) STORAGE.set(THEME_KEY, themePref);
  }

  function setThemePref(pref, persist) {
    themePref = THEMES[pref] ? pref : 'system';
    applyTheme(persist !== false);
    notifyShellTheme(themePref);
    return themePref;
  }

  /* Windows 外壳：显式主题同步原生标签栏深浅色；系统主题交给外壳自身设置。 */
  function notifyShellTheme(pref) {
    try {
      if (pref && global.chrome && global.chrome.webview && global.chrome.webview.postMessage) {
        global.chrome.webview.postMessage({ action: 'theme', theme: pref });
      }
    } catch (e) { /* 非 Windows 外壳时忽略 */ }
  }

  global.AuroraSetTheme = function (t) {
    shellPalette = t === 'dark' ? 'dark' : (t === 'light' ? 'light' : null);
    if (themePref === 'system') applyTheme(false);
  };
  global.AuroraTheme = {
    get: function () { return themePref; },
    set: function (pref) { return setThemePref(pref, true); },
    options: function () {
      return Object.keys(THEMES).map(function (key) { return { key: key, label: THEMES[key] }; });
    }
  };

  (function initTheme() {
    const stored = STORAGE.get(THEME_KEY, 'system');
    themePref = THEMES[stored] ? stored : 'system';
    const shell = global.__AURORA_SHELL_THEME__;
    if (shell === 'dark' || shell === 'light') shellPalette = shell;
    applyTheme(false);
    if (themePref !== 'system') notifyShellTheme(themePref);
    try {
      const mq = global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)');
      if (mq) {
        const onChange = function () {
          if (themePref === 'system') applyTheme(false);
        };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
      }
    } catch (e) { /* 无 matchMedia 时保持当前主题 */ }
  })();

  const DEFAULT_SETTINGS = {
    searchEngine: 'baidu',
    hiddenIcons: [],
    adblock: false,
    geoMode: 'auto',
    geoCity: null,
    nickname: '',
    customSearch: null,
    bookmarkBarMode: 'auto',
    pageWidth: 0,
    perfTier: '',
    accent: 'aurora',
    reduceMotion: false,
    highContrast: false,
    autoSavePasswords: true,
    memorySaver: false,
    clearSiteDataOnStart: false,
    stripTracking: false,
    downloadAsk: true,
    downloadShowAfter: true,
    downloadDir: '',
    sitePermissions: {},
    aiProvider: 'deepseek',
    aiConfigs: {},
    aiCustom: [],
    aiTranslateMode: 'replace',
    aiTranslateTarget: 'zh-CN',
    aiTranslatePrompt: true,
    restoreTabs: false,
    aiPanel: null
  };

  const SEARCH_ENGINES = {
    baidu: { name: '百度', url: 'https://www.baidu.com/s?wd=' },
    google: { name: '谷歌', url: 'https://www.google.com/search?q=' },
    bing: { name: '微软 Bing', url: 'https://www.bing.com/search?q=' },
    duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
    sogou: { name: '搜狗', url: 'https://www.sogou.com/web?query=' }
  };

  const ICON_ROWS = [
    ['download', '下载', true],
    ['settings', '设置', true],
    ['adblock', '关闭网页广告', false],
    ['ai', 'AI 聊天', false],
    ['star', '收藏网页', false],
    ['toolbox', '工具箱', false],
    ['profile', '我的', true]
  ];

  const DEFAULT_FAVS = [
    { name: 'MDN', url: 'https://developer.mozilla.org' },
    { name: 'GitHub', url: 'https://github.com' },
    { name: '百度', url: 'https://www.baidu.com' },
    { name: '谷歌', url: 'https://www.google.com' },
    { name: '微博', url: 'https://weibo.com' }
  ];

  const DEFAULT_SERVICES = [
    { name: '音乐', url: 'https://music.163.com' },
    { name: '视频', url: 'https://www.bilibili.com' },
    { name: '云盘', url: 'https://pan.baidu.com' },
    { name: '邮件', url: 'https://mail.qq.com' },
    { name: '地图', url: 'https://map.baidu.com' },
    { name: '翻译', url: 'https://fanyi.baidu.com' }
  ];

  // 服务图标：按名称与域名匹配的本地线性图标。远端下发的字符 / 图片图标不再直接使用。
  const SERVICE_ICONS = {
    music: '<path d="M9.4 18V6.4l9-2v11.6"/><circle cx="6.9" cy="18" r="2.5"/><circle cx="15.9" cy="16" r="2.5"/>',
    video: '<rect x="3.5" y="5.8" width="17" height="12.4" rx="3"/><path d="M10.5 9.4v5.2l4.6-2.6z"/>',
    drive: '<path d="M7.2 18.5h9.6a3.7 3.7 0 0 0 .6-7.4 5.5 5.5 0 0 0-10.4-1.2 4.3 4.3 0 0 0 .2 8.6z"/>',
    mail: '<rect x="3.5" y="5.4" width="17" height="13.2" rx="2.6"/><path d="M4.6 7.6 12 13l7.4-5.4"/>',
    map: '<path d="M12 21s6.3-5.5 6.3-10.4a6.3 6.3 0 0 0-12.6 0C5.7 15.5 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.3"/>',
    translate: '<path d="M3.8 6.2h9M8.3 4v2.2M11.6 6.2c-.7 4.5-3.5 7.8-7.2 9.4M6.2 9.8c1.3 2.4 3.4 4.2 5.8 5.2"/><path d="M12.8 20l4.2-9.6L21.2 20M14.4 16.8h5.2"/>',
    note: '<path d="M6.4 4h8.2l4 4v12H6.4z"/><path d="M14.4 4v4h4M9.2 12.4h6.4M9.2 16h6.4"/>',
    calendar: '<rect x="3.8" y="5.4" width="16.4" height="14.6" rx="2.6"/><path d="M3.8 10h16.4M8.4 3.4v3.6M15.6 3.4v3.6"/>',
    shop: '<path d="M4.6 9.4h14.8l-1.1 10.8H5.7z"/><path d="M8.6 9.4V7.4a3.4 3.4 0 0 1 6.8 0v2"/>',
    news: '<rect x="3.8" y="5" width="16.4" height="14.4" rx="2.4"/><path d="M7.2 9h6.2M7.2 12.2h6.2M7.2 15.4h9.4M15.8 9h1"/>',
    chat: '<path d="M5 6.2h14a1.6 1.6 0 0 1 1.6 1.6v7.6a1.6 1.6 0 0 1-1.6 1.6h-7.8l-5.4 3.4v-3.4H5a1.6 1.6 0 0 1-1.6-1.6V7.8A1.6 1.6 0 0 1 5 6.2z"/>',
    game: '<rect x="3.4" y="7.8" width="17.2" height="9.8" rx="4.9"/><path d="M8.2 10.8v3.8M6.3 12.7h3.8"/><circle cx="15.4" cy="11.6" r="1"/><circle cx="17.8" cy="13.8" r="1"/>',
    doc: '<path d="M6.4 4h8.2l4 4v12H6.4z"/><path d="M14.4 4v4h4M9.2 12.4h6.4M9.2 16h4.4"/>',
    site: '<circle cx="12" cy="12" r="8.2"/><path d="M3.8 12h16.4M12 3.8c2.6 2.3 2.6 14.1 0 16.4M12 3.8c-2.6 2.3-2.6 14.1 0 16.4"/>'
  };
  const SERVICE_ICON_RULES = [
    ['music', /音乐|music|spotify|kugou|kuwo|电台/],
    ['video', /视频|影视|哔哩|bilibili|video|youtube|爱奇艺|iqiyi|优酷|youku|anime/i],
    ['drive', /云盘|网盘|drive|disk|storage|alist|^pan\b|\bpan\./],
    ['mail', /邮件|邮箱|mail/],
    ['map', /地图|map/],
    ['translate', /翻译|translate|fanyi|dict/],
    ['note', /笔记|备忘|memo|\bnote/],
    ['calendar', /日历|calendar/],
    ['news', /新闻|资讯|头条|news/],
    ['chat', /微博|社交|社区|论坛|知乎|weibo|tieba|zhihu|chat/],
    ['game', /游戏|game/],
    ['shop', /购物|商城|京东|淘宝|shop|mall|store|taobao/],
    ['doc', /文档|office|\bdoc/]
  ];

  // 每日一句：按日期轮换，点击换下一句
  const DAILY_QUOTES = [
    ['失败是成功之母。', '俗语'],
    ['路漫漫其修远兮，吾将上下而求索。', '屈原'],
    ['千里之行，始于足下。', '老子'],
    ['不积跬步，无以至千里。', '荀子'],
    ['锲而不舍，金石可镂。', '荀子'],
    ['宝剑锋从磨砺出，梅花香自苦寒来。', '《警世贤文》'],
    ['长风破浪会有时，直挂云帆济沧海。', '李白'],
    ['会当凌绝顶，一览众山小。', '杜甫'],
    ['天行健，君子以自强不息。', '《周易》'],
    ['业精于勤，荒于嬉；行成于思，毁于随。', '韩愈'],
    ['纸上得来终觉浅，绝知此事要躬行。', '陆游'],
    ['问渠那得清如许？为有源头活水来。', '朱熹'],
    ['博学之，审问之，慎思之，明辨之，笃行之。', '《礼记·中庸》'],
    ['少壮不努力，老大徒伤悲。', '《长歌行》'],
    ['天才是百分之一的灵感加百分之九十九的汗水。', '爱迪生'],
    ['生活就像骑自行车，想保持平衡就得往前走。', '爱因斯坦'],
    ['种一棵树最好的时间是十年前，其次是现在。', '谚语'],
    ['不要等待机会，而要创造机会。', '谚语'],
    ['每一个不曾起舞的日子，都是对生命的辜负。', '尼采'],
    ['世界以痛吻我，要我报之以歌。', '泰戈尔'],
    ['既然选择了远方，便只顾风雨兼程。', '汪国真'],
    ['凡是过往，皆为序章。', '莎士比亚'],
    ['万事开头难。', '俗语'],
    ['星光不问赶路人，时光不负有心人。', '俗语']
  ];

  const DEFAULT_QUICK = [
    { name: '翻译', glyph: '译', url: 'https://fanyi.baidu.com' },
    { name: '笔记', glyph: '记', url: '' },
    { name: '截图', glyph: '截', url: '' },
    { name: '日历', glyph: '历', url: '' }
  ];

  const DEFAULT_NOTIFICATIONS = [
    { title: '欢迎使用 Aurora', desc: '试试地址栏右侧的工具箱与设置，图标可在设置中隐藏。', time: '刚刚' },
    { title: '内核更新', desc: '已支持 CSS Grid、::before/::after、@font-face 与 Shadow DOM。', time: '今天 09:20' },
    { title: '服务卡片', desc: '卡片链接指向服务，从 fw.iikjz.com 拉取。', time: '昨天' }
  ];

  const AD_CSS = [
    '.ad, .ads, .advert, .advertisement, .advertising, .adsbygoogle',
    '[class*="ad-slot"], [class*="ad-banner"], [class*="ads-"], [class*="banner-ad"]',
    '[id^="ad-"], [id^="ads-"], [id*="-ad-slot"]',
    'iframe[src*="doubleclick"], iframe[src*="googlesyndication"]'
  ].join(',') + ' { display:none !important; }';

  const AVATAR_COLORS = ['#4f6bed', '#0f9d8a', '#e0703a', '#8b5cf6', '#c2410c', '#0b7285', '#b3379c', '#2f855a'];

  const state = {
    engine: null,
    desiredWidth: 0,
    mode: 'home',
    tabs: [],
    activeTabId: null,
    tabSeq: 1,
    settings: DEFAULT_SETTINGS,
    favorites: [],
    shortcuts: [],
    bookmarks: [],
    quicknote: '',
    recents: [],
    notifications: DEFAULT_NOTIFICATIONS.slice(),
    services: DEFAULT_SERVICES.slice(),
    quick: DEFAULT_QUICK.slice(),
    metrics: {},
    quoteOffset: 0,
    docRef: null,
    selectedLine: null,
    logsLen: 0,
    progressTimer: null,
    pop: null,
    modal: null,
    updateService: null,
    updateAvailable: false,
    updateChecking: false,
    chat: [],
    downloads: []
  };

  // 无页面引擎时的占位（起始页标签尚未创建画布）：所有查询方法都安全返回 false
  const EMPTY_ENGINE = {
    url: 'about:start',
    title: '',
    doc: null,
    stats: { style: 0, layout: 0, paint: 0, boxes: 0, nodes: 0, rules: 0 },
    viewport: { width: 0, height: 0 },
    scrollY: 0,
    docHeight: 0,
    logs: [],
    canGoBack: function () { return false; },
    canGoForward: function () { return false; },
    goBack: function () {},
    goForward: function () {},
    refresh: function () {}
  };

  function freshDefaultSettings() {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }

  /* ---------------- 设置应用：主题色 / 无障碍 / 内存 / 网站权限 ---------------- */

  function applyAccent(key, persist) {
    const value = key && key !== 'aurora' ? String(key) : '';
    if (value) document.documentElement.dataset.accent = value;
    else document.documentElement.removeAttribute('data-accent');
    state.settings.accent = value || 'aurora';
    if (persist) STORAGE.set('aurora3.settings', state.settings);
  }

  function applyAccessibility(persist) {
    const root = document.documentElement;
    root.classList.toggle('reduce-motion', !!state.settings.reduceMotion);
    root.classList.toggle('high-contrast', !!state.settings.highContrast);
    if (persist) STORAGE.set('aurora3.settings', state.settings);
  }

  /** 站点缓存：定位、天气与图标缓存；账号、书签与密码库不在其中 */
  function clearSiteCaches() {
    STORAGE.set('aurora3.geo', null);
    STORAGE.set('aurora3.weather', null);
    STORAGE.set('aurora3.iconUrls', {});
  }

  function clearBrowsingData(options) {
    const opts = options || {};
    if (opts.history) {
      state.recents = [];
      STORAGE.set('aurora3.recent', []);
      renderRecent();
    }
    if (opts.icons) STORAGE.set('aurora3.iconUrls', {});
    if (opts.siteData) clearSiteCaches();
  }

  /** 隐私：移除常见跟踪参数（utm_*、fbclid、gclid 等） */
  function stripTrackingParams(text) {
    if (!state.settings.stripTracking || !/^https?:\/\//i.test(text)) return text;
    const pattern = /^(utm_.+|fbclid|gclid|gclsrc|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|_openstat|spm)$/i;
    try {
      const url = new URL(text);
      const keys = [];
      url.searchParams.forEach(function (value, key) { keys.push(key); });
      let changed = false;
      keys.forEach(function (key) {
        if (pattern.test(key)) { url.searchParams.delete(key); changed = true; }
      });
      return changed ? url.href : text;
    } catch (e) { return text; }
  }

  /* 网站权限：访问过的站点自动登记，默认全部“询问”；按站点保存询问/允许/阻止 */
  const SITE_PERMISSIONS = ['geolocation', 'camera', 'microphone', 'notifications'];
  const SITE_PERMISSION_LABELS = { geolocation: '位置', camera: '摄像头', microphone: '麦克风', notifications: '通知' };
  const SITE_PERMISSION_HINTS = {
    geolocation: '用于提供与你所在位置相关的内容。',
    camera: '允许后，此页面可以调用摄像头。请只在你信任这个网站时允许。',
    microphone: '允许后，此页面可以调用麦克风。请只在你信任这个网站时允许。',
    notifications: '允许后，此网站可以向你发送通知。'
  };
  const SITE_PERMISSION_ICONS = {
    geolocation: '<path d="M12 21s6.3-5.5 6.3-10.4a6.3 6.3 0 0 0-12.6 0C5.7 15.5 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.3"/>',
    camera: '<rect x="3.5" y="7" width="17" height="11.6" rx="2.6"/><path d="M8.4 7l1.3-2.4h4.6L15.6 7"/><circle cx="12" cy="12.6" r="3"/>',
    microphone: '<rect x="9.2" y="3.6" width="5.6" height="10.4" rx="2.8"/><path d="M6.4 11.6a5.6 5.6 0 0 0 11.2 0M12 17.2v3.2M9.2 20.4h5.6"/>',
    notifications: '<path d="M6.2 10a5.8 5.8 0 0 1 11.6 0c0 3.9 1.3 5.4 1.9 6H4.3c.6-.6 1.9-2.1 1.9-6z"/><path d="M10.2 18.8a1.9 1.9 0 0 0 3.6 0"/>'
  };

  function normalizeSiteOrigin(value) {
    let text = String(value || '').trim();
    if (!text) return '';
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
    try {
      const url = new URL(text);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      return url.origin;
    } catch (e) { return ''; }
  }

  function getSitePermissions() {
    return state.settings.sitePermissions || {};
  }

  function setSitePermission(origin, permission, value) {
    if (SITE_PERMISSIONS.indexOf(permission) < 0) return;
    if (['ask', 'allow', 'block'].indexOf(value) < 0) return;
    const map = getSitePermissions();
    const key = normalizeSiteOrigin(origin);
    if (!key) return;
    const entry = map[key] || (map[key] = Object.assign(defaultSitePermission(), { visits: 0, time: Date.now() }));
    entry[permission] = value;
    map[key] = entry;
    state.settings.sitePermissions = map;
    STORAGE.set('aurora3.settings', state.settings);
  }

  function defaultSitePermission() {
    return { geolocation: 'ask', camera: 'ask', microphone: 'ask', notifications: 'ask' };
  }

  /** 访问过的网站自动登记一条权限记录（默认全部“询问”），返回规范化后的源 */
  function addSitePermission(origin) {
    const key = normalizeSiteOrigin(origin);
    if (!key) return '';
    const map = getSitePermissions();
    const entry = map[key];
    if (!entry) {
      map[key] = Object.assign(defaultSitePermission(), { visits: 1, time: Date.now() });
    } else {
      entry.visits = (Number(entry.visits) || 0) + 1;
      entry.time = Date.now();
    }
    state.settings.sitePermissions = map;
    // 只保留最近访问的若干站点，避免设置项无限增长
    const keys = Object.keys(map);
    if (keys.length > 300) {
      keys.sort(function (a, b) { return (map[a].time || 0) - (map[b].time || 0); });
      for (let i = 0; i < keys.length - 300; i++) delete map[keys[i]];
    }
    STORAGE.set('aurora3.settings', state.settings);
    return key;
  }

  function removeSitePermission(origin) {
    const key = normalizeSiteOrigin(origin);
    const map = getSitePermissions();
    if (key && map[key]) {
      delete map[key];
      state.settings.sitePermissions = map;
      STORAGE.set('aurora3.settings', state.settings);
    }
  }

  function currentSiteOrigin() {
    if (state.mode !== 'page') return '';
    const url = currentEngine().url;
    return /^https?:/i.test(url) ? normalizeSiteOrigin(url) : '';
  }

  /* 权限申请：页面请求位置 / 摄像头 / 麦克风 / 通知时，在地址栏的锁图标下方弹窗询问。
     已保存为“允许 / 阻止”的站点不再打扰；同一时刻只问一个，其余排队。 */
  let permissionPrompt = null;
  const permissionQueue = [];

  function resolvePermissionPrompt(allow) {
    const current = permissionPrompt;
    if (!current) return;
    permissionPrompt = null;
    clearTimeout(current.timer);
    setSitePermission(current.key, current.kind, allow ? 'allow' : 'block');
    if (current.node.parentNode) current.node.parentNode.removeChild(current.node);
    current.resolve(allow);
    const host = $('stage');
    if (host && !permissionQueue.length) host.classList.remove('permission-asking');
    pumpPermissionQueue();
  }

  function pumpPermissionQueue() {
    if (permissionPrompt || !permissionQueue.length) return;
    const request = permissionQueue.shift();
    const node = el('div', 'perm-prompt');
    node.setAttribute('role', 'alertdialog');
    const icon = el('span', 'pp-icon');
    icon.innerHTML = '<svg viewBox="0 0 24 24">' + (SITE_PERMISSION_ICONS[request.kind] || '') + '</svg>';
    const body = el('div', 'pp-body');
    body.appendChild(el('div', 'pp-title', hostOf(request.key) + ' 想要使用你的' + (SITE_PERMISSION_LABELS[request.kind] || '')));
    body.appendChild(el('div', 'pp-desc', SITE_PERMISSION_HINTS[request.kind] || ''));
    const actions = el('div', 'pp-actions');
    const allow = el('button', 'pp-btn primary', '允许');
    allow.type = 'button';
    allow.addEventListener('click', function () { resolvePermissionPrompt(true); });
    const block = el('button', 'pp-btn', '阻止');
    block.type = 'button';
    block.addEventListener('click', function () { resolvePermissionPrompt(false); });
    actions.appendChild(block);
    actions.appendChild(allow);
    node.appendChild(icon);
    node.appendChild(body);
    node.appendChild(actions);
    const host = $('stage');
    if (host) {
      host.classList.add('permission-asking');
      // 对齐到地址栏锁图标下方，和 Chrome 的权限气泡位置一致
      const lock = $('scheme-badge');
      const anchor = lock ? lock.getBoundingClientRect() : null;
      if (anchor) {
        const left = anchor.left - host.getBoundingClientRect().left;
        node.style.left = Math.max(10, Math.min(left, host.clientWidth - 342)) + 'px';
      }
      host.appendChild(node);
    }
    // 长时间无人处理按“阻止”收尾，避免页面脚本一直挂着等待
    const timer = setTimeout(function () { resolvePermissionPrompt(false); }, 90 * 1000);
    permissionPrompt = { node: node, timer: timer, resolve: request.resolve, key: request.key, kind: request.kind };
  }

  /** 页面请求某项权限：返回 Promise<boolean>，决定会记入该站点的权限设置 */
  function requestSitePermission(kind, origin) {
    const key = normalizeSiteOrigin(origin);
    if (!key || SITE_PERMISSIONS.indexOf(kind) < 0) return Promise.resolve(false);
    const entry = getSitePermissions()[key];
    if (entry) {
      if (entry[kind] === 'block') return Promise.resolve(false);
      if (entry[kind] === 'allow') return Promise.resolve(true);
    }
    return new Promise(function (resolve) {
      permissionQueue.push({ kind: kind, key: key, resolve: resolve });
      pumpPermissionQueue();
    });
  }

  /* 省内存：后台标签进入 dormant（释放画布、图片与布局缓存），切回时恢复 */
  function applyMemorySaver() {
    const active = activeTab();
    state.tabs.forEach(function (tab) {
      const engine = tab.engine;
      if (!engine) return;
      if (state.settings.memorySaver && tab !== active) {
        engine.setDormant(true);
      } else if (engine._dormant) {
        engine.setDormant(false);
        if (tab !== active || state.mode !== 'page') engine.setActive(false);
      }
    });
  }

  function releaseBackgroundMemory() {
    const active = activeTab();
    let released = 0;
    state.tabs.forEach(function (tab) {
      if (tab === active || !tab.engine || tab.engine._dormant) return;
      tab.engine.setDormant(true);
      released++;
    });
    return released;
  }

  function resetSettings() {
    if (global.confirm && !global.confirm('将设置恢复到默认值？书签、历史记录和密码不会被删除。')) return false;
    state.settings = freshDefaultSettings();
    state.settings.hiddenIcons = [];
    state.settings.sitePermissions = {};
    state.settings.aiConfigs = {};
    state.settings.aiCustom = [];
    STORAGE.set('aurora3.settings', state.settings);
    try { global.localStorage.removeItem(THEME_KEY); } catch (e) { /* ignore */ }
    setThemePref('system', true);
    applyAccent('aurora', true);
    applyAccessibility(true);
    state.desiredWidth = 0;
    global.__auroraPerfTier = undefined;
    state.tabs.forEach(function (tab) {
      if (tab.engine && tab.engine.perf) tab.engine.perf.manual = false;
    });
    applyToolVisibility();
    applyMemorySaver();
    renderBookmarks();
    renderRecent();
    updateGreeting();
    applyViewport();
    notifyShellStartup();
    toast('设置已重置');
    return true;
  }

  /* ---------------- 小工具 ---------------- */

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function debounce(fn, delay) {
    let timer = null;
    return function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fn, delay);
    };
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); }
    catch (e) { return String(url || '').replace(/^[a-z]+:\/\//i, '').split('/')[0]; }
  }

  function initialOf(name) {
    const s = String(name == null ? '' : name).trim();
    return s ? s[0].toUpperCase() : '?';
  }

  function colorOf(name) {
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }

  function avatar(name, cls) {
    const node = el('span', 'avatar' + (cls ? ' ' + cls : ''), initialOf(name));
    node.style.background = colorOf(name);
    return node;
  }

  const KNOWN_ICON_URLS = {
    'github.com': 'https://github.githubassets.com/favicons/favicon.svg',
    'www.github.com': 'https://github.githubassets.com/favicons/favicon.svg',
    'developer.mozilla.org': 'https://developer.mozilla.org/favicon.ico',
    'www.baidu.com': 'https://www.baidu.com/favicon.ico',
    'baidu.com': 'https://www.baidu.com/favicon.ico',
    'www.google.com': 'https://www.google.com/favicon.ico',
    'google.com': 'https://www.google.com/favicon.ico',
    'weibo.com': 'https://weibo.com/favicon.ico',
    'www.weibo.com': 'https://weibo.com/favicon.ico'
  };
  const iconFailureMemory = Object.create(null);

  function siteFallback() {
    const node = el('span', 'avatar site fb');
    node.setAttribute('aria-hidden', 'true');
    node.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.5 2.2 2.5 13.8 0 16M12 4c-2.5 2.2-2.5 13.8 0 16"/></svg>';
    return node;
  }

  function iconUrlCache() {
    const cache = STORAGE.get('aurora3.iconUrls', {});
    return cache && typeof cache === 'object' ? cache : {};
  }

  function rememberIcon(host, url) {
    const cache = iconUrlCache();
    cache[host] = { url: url, at: Date.now() };
    STORAGE.set('aurora3.iconUrls', cache);
  }

  function iconLinks(html, pageUrl) {
    const links = [];
    const seen = Object.create(null);
    const pattern = /<link\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(html))) {
      const tag = match[0];
      const rel = (tag.match(/\brel\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
      if (!/icon/i.test(rel)) continue;
      let href = (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1];
      if (!href) continue;
      href = href.replace(/&amp;/g, '&');
      try {
        const absolute = new URL(href, pageUrl).href;
        if (!seen[absolute]) { seen[absolute] = true; links.push(absolute); }
      } catch (e) { /* ignore invalid href */ }
    }
    return links;
  }

  function discoverIcon(pageUrl, host) {
    if (typeof fetch !== 'function') return Promise.resolve('');
    const timeout = new Promise(function (resolve) { setTimeout(function () { resolve(''); }, 6000); });
    const request = fetch(pageUrl, { cache: 'no-store', credentials: 'omit' })
      .then(function (response) { return response && response.ok ? response.text() : ''; })
      .then(function (html) { return iconLinks(String(html || '').slice(0, 240000), pageUrl); })
      .catch(function () { return []; });
    return Promise.race([request, timeout]).then(function (links) {
      if (links && links.length) {
        rememberIcon(host, links[0]);
        return links[0];
      }
      return '';
    });
  }

  function faviconFor(url, name) {
    let parsed;
    try { parsed = new URL(url); } catch (e) { return siteFallback(); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return siteFallback();
    const host = parsed.hostname;
    if (iconFailureMemory[host] && Date.now() - iconFailureMemory[host] < 10 * 60 * 1000) return siteFallback();

    const cached = iconUrlCache()[host];
    const candidates = [];
    if (cached && cached.url && Date.now() - (cached.at || 0) < 7 * 24 * 3600 * 1000) candidates.push(cached.url);
    if (KNOWN_ICON_URLS[host]) candidates.push(KNOWN_ICON_URLS[host]);
    candidates.push(new URL('/favicon.ico', parsed.origin).href);

    const img = el('img', 'favicon');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';

    let settled = false;
    let discovering = false;
    let index = 0;
    let timer = null;

    const fallback = function () {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      iconFailureMemory[host] = Date.now();
      if (img.parentNode) img.parentNode.replaceChild(siteFallback(), img);
    };
    const tryNext = function () {
      if (settled) return;
      if (index < candidates.length) {
        const src = candidates[index++];
        img.src = src;
        return;
      }
      if (discovering) { fallback(); return; }
      discovering = true;
      clearTimeout(timer);
      timer = setTimeout(fallback, 8000);
      discoverIcon(parsed.href, host).then(function (icon) {
        if (settled) return;
        if (!icon) { fallback(); return; }
        candidates.push(icon);
        tryNext();
      });
    };

    img.addEventListener('load', function () {
      if (settled || !img.src) return;
      settled = true;
      clearTimeout(timer);
      rememberIcon(host, img.src);
    });
    img.addEventListener('error', function () {
      if (!settled) tryNext();
    });

    timer = setTimeout(fallback, 8000);
    tryNext();
    return img;
  }

  function removeButton(container) {
    const btn = el('button', 'remove-item', '×');
    btn.type = 'button';
    btn.title = '删除';
    btn.addEventListener('click', function (e) { e.stopPropagation(); container(); });
    return btn;
  }

  function bindStorage() {
    window.addEventListener('storage', function (e) {
      if (e.key === 'aurora3.quicknote') {
        state.quicknote = STORAGE.get('aurora3.quicknote', '');
        const note = $('quicknote');
        if (note && note.value !== state.quicknote) note.value = state.quicknote;
      } else if (e.key === 'aurora3.theme') {
        const next = STORAGE.get('aurora3.theme', 'system');
        themePref = THEMES[next] ? next : 'system';
        applyTheme(false);
      } else if (e.key === 'aurora3.settings') {
        const next = STORAGE.get('aurora3.settings', null);
        if (next && typeof next === 'object') {
          state.settings = Object.assign(freshDefaultSettings(), next);
          if (!state.settings.sitePermissions) state.settings.sitePermissions = {};
          applyAccent(state.settings.accent, false);
          applyAccessibility(false);
        }
      }
    });
  }

  function toast(message) {
    const node = $('toast');
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(node._timer);
    node._timer = setTimeout(function () { node.classList.remove('show'); }, 2200);
  }

  /* ---------------- 自研内核回退提示条（T4/T5） ---------------- */

  var fallbackBannerState = { el: null };
  // 初始不支持集合（M1 保守，OQ1 后续微调）
  var FALLBACK_UNSUPPORTED = /<(video|audio|frameset|canvas)[\s>]/i;

  function ensureFallbackBanner() {
    if (fallbackBannerState.el) return fallbackBannerState.el;
    var host = $('canvas-wrap') || document.body;
    var wrap = el('div', 'fallback-banner');
    wrap.setAttribute('role', 'alert');
    var text = el('span', 'fb-text', '');
    var close = el('button', 'fb-close', '×');
    close.type = 'button';
    close.title = '关闭';
    wrap.appendChild(text);
    wrap.appendChild(close);
    close.addEventListener('click', hideFallbackBanner);
    host.appendChild(wrap);
    fallbackBannerState.el = wrap;
    return wrap;
  }

  function showFallbackBanner(message) {
    var wrap = ensureFallbackBanner();
    var textNode = wrap.querySelector('.fb-text');
    if (textNode) textNode.textContent = message;
    wrap.classList.add('show');
  }

  function hideFallbackBanner() {
    if (fallbackBannerState.el) fallbackBannerState.el.classList.remove('show');
  }

  // 新文档应用后评估是否需要回退提示条：
  //  - 渲染失败（nodes==0 或 body 内无任何元素，仅骨架）→ 失败提示（T5）
  //  - 含 video/audio/frameset/canvas → 能力不完整提示（T4）
  // 仅对自研加载的真实 http(s) 页生效，不阻塞渲染
  function engineBodyIsBlank(engine) {
    if (!engine || !engine.doc) return true;
    var body = null;
    (function find(n) {
      if (body || !n || !n.children) return;
      if (n.nodeType === 1 && n.tagName === 'body') { body = n; return; }
      for (var i = 0; i < n.children.length; i++) find(n.children[i]);
    })(engine.doc);
    if (!body) return true;
    function hasElement(n) {
      if (!n || !n.children) return false;
      for (var i = 0; i < n.children.length; i++) {
        var c = n.children[i];
        if (c.nodeType === 1) return true;
        if (hasElement(c)) return true;
      }
      return false;
    }
    return !hasElement(body);
  }

  function evaluateFallbackBanner(engine) {
    if (!engine || !global.__auroraKernelMode) { hideFallbackBanner(); return; }
    var url = String(engine.url || '');
    if (!/^https?:\/\//i.test(url)) { hideFallbackBanner(); return; }
    // 先剔除 HTML 注释，避免注释里的 <video> 等字面量触发误报（canvas 误报为 M1 保守策略，OQ1 再调）
    var html = String(engine.source || '').replace(/<!--[\s\S]*?-->/g, '');
    var nodes = (engine.stats && engine.stats.nodes) || 0;
    if (nodes === 0 || engineBodyIsBlank(engine)) {
      showFallbackBanner('自研内核未能渲染此页面');
    } else if (FALLBACK_UNSUPPORTED.test(html)) {
      showFallbackBanner('此页面可能无法被自研内核完整渲染');
    } else {
      hideFallbackBanner();
    }
  }

  function fetchJSON(url, timeout) {
    return new Promise(function (resolve, reject) {
      if (typeof fetch !== 'function') { reject(new Error('no fetch')); return; }
      let ctrl = null;
      try { ctrl = new AbortController(); } catch (e) { /* ignore */ }
      const timer = setTimeout(function () {
        if (ctrl) ctrl.abort();
        reject(new Error('timeout'));
      }, timeout || 2500);
      fetch(url, ctrl ? { signal: ctrl.signal, cache: 'no-store' } : { cache: 'no-store' }).then(function (res) {
        if (!res.ok) throw new Error('status ' + res.status);
        return res.json();
      }).then(function (json) {
        clearTimeout(timer);
        resolve(json);
      }, function (err) {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  /* ---------------- 初始化 ---------------- */

  function init() {
    const storedSettings = STORAGE.get('aurora3.settings', {});
    // 深拷贝默认值，避免某个设置对象被原地修改后污染后续重置
    state.settings = Object.assign(freshDefaultSettings(), storedSettings || {});
    if (!Array.isArray(state.settings.hiddenIcons)) state.settings.hiddenIcons = [];
    // 常驻图标不允许被旧状态隐藏，避免设置入口消失。
    state.settings.hiddenIcons = state.settings.hiddenIcons.filter(function (name) {
      return name !== 'download' && name !== 'settings' && name !== 'profile';
    });
    // 手动性能档位：新引擎构造时读取 __auroraPerfTier 并关闭自动降级
    if (state.settings.perfTier && global.Aurora && global.Aurora.Perf && global.Aurora.Perf.tiers[state.settings.perfTier]) {
      global.__auroraPerfTier = state.settings.perfTier;
    }
    state.desiredWidth = Number(state.settings.pageWidth) || 0;
    const savedFavorites = STORAGE.get('aurora3.favs', null);
    state.favorites = Array.isArray(savedFavorites) ? savedFavorites : DEFAULT_FAVS.slice();
    // 收藏是星号按钮的主数据；Windows 快捷方式是起始页投影，书签栏保持独立。
    // 一次性清理：移除旧版默认收藏中的知乎；Windows 快捷方式继续从收藏迁移。
    const cleaned = state.favorites.filter(function (f) { return f.url !== 'https://www.zhihu.com'; });
    if (cleaned.length !== state.favorites.length) {
      state.favorites = cleaned;
      STORAGE.set('aurora3.favs', state.favorites);
    }
    const savedShortcuts = STORAGE.get('aurora3.shortcuts', null);
    state.shortcuts = Array.isArray(savedShortcuts) ? savedShortcuts : (state.favorites.slice());
    const savedBookmarks = STORAGE.get('aurora3.bookmarks', []);
    state.bookmarks = Array.isArray(savedBookmarks) ? savedBookmarks : [];
    state.quicknote = STORAGE.get('aurora3.quicknote', '') || '';
    state.recents = STORAGE.get('aurora3.recent', null) || [];
    if (!state.settings.sitePermissions || typeof state.settings.sitePermissions !== 'object') {
      state.settings.sitePermissions = {};
    }
    if (state.settings.clearSiteDataOnStart) clearSiteCaches();
    applyAccent(state.settings.accent, false);
    applyAccessibility(false);
    bindStorage();
    initSettingsPage();
    initAIPanel();
    // 设备密钥密码库在启动时静默解锁，之后的页面加载即可自动填充
    if (global.AuroraPasswords && global.AuroraPasswords.ensureUnlocked) {
      global.AuroraPasswords.ensureUnlocked().catch(function () { /* 主密码库保持锁定 */ });
    }

    bindTabs();
    bindToolbar();
    bindTools();
    bindHome();
    bindChromeGlass();
    bindDevTools();
    bindPopoverDismiss();
    applyViewport();
    applyStaticIcons();
    window.addEventListener('resize', debounce(applyViewport, 120));

    createTab(true);
    renderHome();
    pullShellHistory();
    applyToolVisibility();
    renderBell();
    loadRemoteBits();
    initWeather();
    initUpdates();
    notifyShellStartup();

    const postRestore = global.__auroraPostRestoreURL || (new URLSearchParams(location.search).get('auroraRestoreMethod') === 'POST' && readInitialExternalURL());
    const externalURL = readInitialExternalURL();
    if (postRestore) {
      const engine = ensureActiveEngine();
      if (engine) { hideHome(); engine.showPostRestore(postRestore); }
    } else if (externalURL) {
      const engine = ensureActiveEngine();
      if (engine) {
        hideHome();
        engine.navigate(externalURL).then(function () {
          const params = new URLSearchParams(location.search);
          engine.scrollTo(Number(params.get('auroraScrollY')) || 0, Number(params.get('auroraScrollX')) || 0);
        });
      }
    } else if (readInitialSettings()) {
      // 这个标签本来就是为设置页打开的，直接在当前页面内渲染
      openSettingsPage(readInitialSettings(), { reuseHome: true, inline: true });
    } else {
      const page = readInitialPage();
      if (page) {
        const engine = ensureActiveEngine();
        if (engine) {
          hideHome();
          engine.loadBuiltIn(page === 'start' ? 'start' : page);
        }
      }
    }

    document.addEventListener('keydown', handleGlobalHotkeys);
    window.addEventListener('error', function (e) {
      showError('运行错误: ' + (e.message || e.error));
    });

    global.AuroraApp = {
      // 始终暴露当前活动标签的引擎；起始页标签会在首次访问时惰性创建画布
      get engine() { return ensureActiveEngine() || EMPTY_ENGINE; },
      navigate: navigate,
      openBuiltIn: function (key) {
        if (key === 'start') { showHome(); return; }
        const engine = ensureActiveEngine();
        if (!engine) return;
        hideHome();
        engine.loadBuiltIn(key);
      }
    };
  }

  function readInitialPage() {
    try {
      const params = new URLSearchParams(location.search);
      const page = params.get('page');
      if (page && global.Aurora.Samples.get(page)) return page;
    } catch (e) { /* ignore */ }
    return '';
  }

  /* 原生外壳深链：Win 用 ?auroraSettings=，macOS 直接加载 aurora://settings… */
  function readInitialSettings() {
    try {
      if (location.protocol === 'aurora:' && (location.hostname || '').toLowerCase() === 'settings') {
        const fromPath = (location.pathname || '').replace(/^\/+|\/+$/g, '');
        const params = new URLSearchParams(location.search);
        return normalizeSettingsSection(params.get('section') || fromPath);
      }
      const params = new URLSearchParams(location.search);
      if (params.has('auroraSettings')) return normalizeSettingsSection(params.get('auroraSettings'));
    } catch (e) { /* ignore */ }
    return '';
  }

  // 自研内核模式：aurora://kernel?url=<真实URL> 时，启动即由自研引擎加载该真实网页
  function readInitialExternalURL() {
    try {
      // URLSearchParams.get 已对 query 值做一次百分号解码；原生侧仅编码一次，
      // 故不再二次 decodeURIComponent，避免含字面 % 的真实 URL 被破坏
      const params = new URLSearchParams(location.search);
      const raw = params.get('url');
      if (raw && /^https?:\/\//i.test(raw)) return raw;
    } catch (e) { /* ignore */ }
    return '';
  }

  // 多处复用的图标（设置齿轮等）在 settings-page.js 里只定义一份，这里按 data-icon 填进内联 svg
  function applyStaticIcons() {
    const page = global.Aurora && global.Aurora.SettingsPage;
    if (!page || !page.iconMarkup) return;
    const nodes = document.querySelectorAll('svg[data-icon]');
    for (let i = 0; i < nodes.length; i++) {
      const markup = page.iconMarkup(nodes[i].getAttribute('data-icon'));
      if (markup) nodes[i].innerHTML = markup;
    }
  }

  /** 把「启动时恢复上次的标签页」同步给原生外壳：启动时只有外壳能决定恢复哪些标签 */
  function notifyShellStartup() {
    const restore = !!state.settings.restoreTabs;
    try {
      if (global.chrome && global.chrome.webview && global.chrome.webview.postMessage) {
        global.chrome.webview.postMessage({ action: 'startup', restore: restore });
      }
      if (global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.auroraStartup) {
        global.webkit.messageHandlers.auroraStartup.postMessage({ restore: restore });
      }
    } catch (e) { /* ignore */ }
  }

  function setRestoreTabs(on) {
    state.settings.restoreTabs = !!on;
    STORAGE.set('aurora3.settings', state.settings);
    notifyShellStartup();
  }

  /* ---------------- 视口 ---------------- */

  function viewportSize() {
    const stage = $('stage');
    // 网页默认铺满内容区；选择固定宽度时才按该宽度居中显示
    const availW = Math.max(320, stage ? stage.clientWidth : 1200);
    const availH = Math.max(320, stage ? stage.clientHeight : 800);
    const width = state.desiredWidth ? Math.min(state.desiredWidth, availW) : availW;
    return { width: width, height: availH };
  }

  function applyViewport() {
    const engine = state.engine;
    if (!engine) return;
    const size = viewportSize();
    engine.setViewport(size.width, size.height);
    updateMetrics();
  }

  /* ---------------- 标签页 ---------------- */

  function createTab(activate) {
    const tab = {
      id: 'tab' + (state.tabSeq++),
      title: '新标签页',
      url: 'about:start',
      engine: null,
      container: null
    };
    state.tabs.push(tab);
    if (activate) {
      state.tabs.forEach(function (item) { if (item.engine) item.engine.setActive(false); });
      state.activeTabId = tab.id;
      // 起始页标签尚未创建引擎，清空活动引擎引用，避免操作上一个标签的画布
      state.engine = null;
      showHome();
    }
    renderTabs();
    return tab;
  }

  function activeTab() {
    for (let i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].id === state.activeTabId) return state.tabs[i];
    }
    return null;
  }

  // 按引擎反查标签页：异步加载完成时用来更新对应标签，而不是误改活动标签
  function tabOfEngine(engine) {
    for (let i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].engine === engine) return state.tabs[i];
    }
    return null;
  }

  /** 用户脚本只能经白名单动作请求外壳能力；URL 与协议在宿主侧重新校验。 */
  function handleUserScriptRequest(action, data, engine) {
    if (!data) return;
    if (action === 'openTab') {
      const url = String(data.url || '');
      if (!/^https?:\/\//i.test(url)) return;
      createTab(true);
      navigate(url);
    } else if (action === 'toast') {
      const text = String(data.text || '').slice(0, 240);
      if (text) toast(text);
    } else if (action === 'notify') {
      const text = String(data.text || '').slice(0, 240);
      const title = String(data.title || '').slice(0, 80);
      if (text) toast((title ? title + '：' : '') + text);
    } else if (action === 'log') {
      const message = String(data.message || '脚本执行失败').slice(0, 500);
      if (engine && typeof engine.log === 'function') engine.log(data.level === 'error' ? 'error' : 'info', '[用户脚本] ' + message);
    }
  }

  /** 为标签惰性创建独立画布与引擎；同一标签重复调用返回同一实例 */
  function ensureEngine(tab) {
    if (!tab) return null;
    if (tab.engine) return tab.engine;
    const wrap = $('canvas-wrap');
    if (!wrap) return null;
    const page = el('div', 'tab-page');
    page.dataset.tab = tab.id;
    page.hidden = true;
    const canvas = document.createElement('canvas');
    const overlay = document.createElement('canvas');
    overlay.className = 'overlay';
    page.appendChild(canvas);
    page.appendChild(overlay);
    wrap.appendChild(page);

    // onLog 需要知道日志属于哪个引擎，用闭包把实例带回去
    const engine = new global.Aurora.Engine(canvas, overlay, {
      onUpdate: function (eng, opts) { handleUpdate(eng, opts); },
      onLog: function (entry) { handleLog(entry, engine); },
      onFormSubmit: function (payload) {
        if (global.AuroraPasswords) global.AuroraPasswords.handleFormSubmit(payload);
      },
      onDocumentReady: function (eng) {
        if (global.AuroraPasswords) global.AuroraPasswords.handleDocumentReady(eng);
      },
      // 页面脚本申请位置 / 摄像头 / 麦克风 / 通知：按站点权限设置放行或弹窗询问
      onPermissionRequest: function (kind, origin) { return requestSitePermission(kind, origin); },
      onUserScriptRequest: function (action, data) { handleUserScriptRequest(action, data, engine); }
    });
    tab.engine = engine;
    tab.container = page;
    const size = viewportSize();
    engine.setViewport(size.width, size.height);
    return engine;
  }

  function ensureActiveEngine() {
    const tab = activeTab();
    if (!tab) return null;
    const engine = ensureEngine(tab);
    if (engine) state.engine = engine;
    return engine;
  }

  function currentEngine() {
    return state.engine || EMPTY_ENGINE;
  }

  // 显示指定标签的画布并隐藏其余标签；起始页不显示任何画布
  function showTabPage(tab) {
    const wrap = $('canvas-wrap');
    if (!wrap) return;
    wrap.hidden = false;
    state.tabs.forEach(function (t) {
      if (t.engine) {
        if (t === tab) {
          if (t.engine._dormant) t.engine.setDormant(false);
          t.engine.setActive(true);
        } else {
          if (state.settings.memorySaver) t.engine.setDormant(true);
          t.engine.setActive(false);
        }
      }
      if (t.container) t.container.hidden = t !== tab;
    });
  }

  function hideAllTabPages() {
    const wrap = $('canvas-wrap');
    if (wrap) wrap.hidden = true;
    state.tabs.forEach(function (t) {
      if (t.engine) {
        if (state.settings.memorySaver) t.engine.setDormant(true);
        t.engine.setActive(false);
      }
      if (t.container) t.container.hidden = true;
    });
  }

  // 关闭标签时销毁对应引擎（停掉 rAF/定时器/消息监听）并移除画布
  function destroyTab(tab) {
    if (tab.engine) {
      tab.engine.destroy();
      tab.engine = null;
    }
    if (tab.container && tab.container.parentNode) {
      tab.container.parentNode.removeChild(tab.container);
    }
    tab.container = null;
  }

  function renderTabs() {
    const wrap = $('tabs');
    if (!wrap) return;
    wrap.innerHTML = '';
    state.tabs.forEach(function (tab) {
      const node = el('div', 'tab' + (tab.id === state.activeTabId ? ' active' : ''));
      node.title = tab.url;
      const title = el('span', 'tab-title', tab.title || '新标签页');
      const close = el('button', 'tab-close', '×');
      close.type = 'button';
      close.title = '关闭标签页';
      close.addEventListener('click', function (e) {
        e.stopPropagation();
        closeTab(tab.id);
      });
      node.appendChild(title);
      node.appendChild(close);
      node.addEventListener('click', function () { activateTab(tab.id); });
      wrap.appendChild(node);
    });
  }

  function activateTab(id) {
    if (id === state.activeTabId) return;
    state.activeTabId = id;
    const tab = activeTab();
    renderTabs();
    if (!tab) return;
    closePopover();
    // 每个标签各自持有引擎、滚动位置与历史栈，切回时直接复用，无需重新导航
    state.engine = tab.engine;
    if (tab.settingsTab) {
      showSettings(tab, tab.settingsHistory ? tab.settingsHistory[tab.settingsIndex] : 'appearance', true);
    } else if (tab.url === 'about:start' || !tab.engine) {
      showHome();
    } else {
      tab.engine.setActive(true);
      hideHome();
      applyViewport();
    }
    refreshTabPanels(tab.engine);
    updateAddress(currentEngine());
    updateNav(currentEngine());
    updateStarState();
    notifyAISurface();
  }

  function closeTab(id) {
    const index = state.tabs.findIndex(function (t) { return t.id === id; });
    if (index < 0) return;
    const tab = state.tabs[index];
    const wasActive = tab.id === state.activeTabId;
    state.tabs.splice(index, 1);
    destroyTab(tab);
    if (!state.tabs.length) {
      state.engine = null;
      createTab(true);
      return;
    }
    if (wasActive) {
      const next = state.tabs[Math.min(index, state.tabs.length - 1)];
      // 清空活动标记后走完整激活流程，恢复下一个标签的画布与面板
      state.activeTabId = null;
      state.engine = null;
      activateTab(next.id);
    } else {
      renderTabs();
    }
  }

  function syncTabMeta(tab, engine) {
    if (!tab || !engine.url || engine.url === 'about:start') return;
    tab.url = engine.url;
    const title = engine.title || hostOf(engine.url) || '新标签页';
    if (tab.title !== title) {
      tab.title = title;
      renderTabs();
    }
  }

  // 切换标签时把共享的开发者工具面板同步为对应引擎的内容
  function refreshTabPanels(engine) {
    state.docRef = engine ? engine.doc : null;
    state.selectedLine = null;
    if (!engine || !engine.doc) {
      $('dom-tree').innerHTML = '<div class="style-empty">暂无文档</div>';
      $('console-list').innerHTML = '';
      state.logsLen = 0;
      $('style-panel').innerHTML = '<div class="style-empty">在 DOM 树中选择一个元素，或在画布中点击元素后再查看。</div>';
      updateMetrics();
      updateInfo(engine || EMPTY_ENGINE);
      return;
    }
    rebuildDomTree(engine);
    $('console-list').innerHTML = '';
    state.logsLen = 0;
    (engine.logs || []).forEach(renderLogLine);
    state.logsLen = (engine.logs || []).length;
    updateStylePanel(engine);
    updateMetrics();
    updateInfo(engine);
  }

  function bindTabs() {
    $('btn-newtab').addEventListener('click', function () {
      createTab(true);
      $('url').focus();
    });
  }

  /* ---------------- 起始页 ---------------- */

  function showHome(syncShell) {
    state.mode = 'home';
    hideSettings();
    $('home').hidden = false;
    hideAllTabPages();
    const tab = activeTab();
    if (tab) {
      tab.url = 'about:start';
      tab.title = '新标签页';
      tab.settingsTab = false;
      tab.settingsHistory = null;
    }
    renderTabs();
    renderHome();
    updateAddress(EMPTY_ENGINE);
    updateNav(EMPTY_ENGINE);
    updateStarState();
    const input = $('url');
    input.value = '';
    document.title = '新标签页 · Aurora 内核';
    // syncShell：内核标签里回到了起始页，需要让外壳把地址栏与标签名也改回起始页
    if (syncShell) syncShellSurface('aurora://start/');
    notifyAISurface();
  }

  function hideHome() {
    state.mode = 'page';
    hideSettings();
    $('home').hidden = true;
    const tab = activeTab();
    if (tab && tab.engine) tab.engine.setActive(true);
    showTabPage(tab);
  }

  /* ---------------- 设置页（aurora://settings） ---------------- */

  const SETTINGS_SECTIONS = ['account', 'appearance', 'search', 'ai', 'plugins', 'passwords', 'privacy', 'permissions',
    'performance', 'downloads', 'bookmarks', 'history', 'homepage', 'toolbar', 'accessibility',
    'advanced', 'about', 'reset'];

  // 设置分类的常用别名：地址栏输入 aurora://settings/password 同样到达密码管理
  const SECTION_ALIASES = {
    password: 'passwords', passwordsmanager: 'passwords', security: 'privacy', safe: 'privacy',
    home: 'homepage', start: 'homepage', newtab: 'homepage', perf: 'performance',
    language: 'accessibility', tool: 'toolbar', tools: 'toolbar', resetsettings: 'reset',
    userscripts: 'plugins', userscript: 'plugins', extensions: 'plugins', extension: 'plugins', tampermonkey: 'plugins'
  };

  function normalizeSettingsSection(value) {
    const key = String(value || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
    if (SETTINGS_SECTIONS.indexOf(key) >= 0) return key;
    return SECTION_ALIASES[key] || 'appearance';
  }

  function settingsUrl(section) {
    return section && section !== 'appearance'
      ? 'aurora://settings/' + section
      : 'aurora://settings';
  }

  /** 原生外壳（Windows / macOS）下，起始页与设置页是独立标签，由外壳负责打开并显示地址 */
  function shellOwnsSurfaces() {
    return !!(global.AuroraShell && typeof global.AuroraShell.navigate === 'function');
  }

  /** 把当前显示的内置页面地址（aurora://start/、aurora://settings/<分类>）同步给外壳的地址栏 */
  function syncShellSurface(url) {
    if (global.AuroraShell && typeof global.AuroraShell.urlSync === 'function') {
      try { global.AuroraShell.urlSync(url); } catch (e) { /* ignore */ }
    }
  }

  /** 解析地址栏输入中的设置页地址；不是设置页时返回 null */
  function parseSettingsTarget(text) {
    const match = /^(?:aurora:\/\/settings|about:settings)(?:\/([\w-]+))?\/?(?:\?(.*))?$/i.exec(String(text || '').trim());
    if (!match) return null;
    let section = match[1] || '';
    if (!section && match[2]) {
      const params = new URLSearchParams(match[2]);
      section = params.get('section') || '';
    }
    return normalizeSettingsSection(section);
  }

  /**
   * 打开设置：复用已有的设置标签；启动深链时可复用空白的首页标签。
   * options.inline 表示本次就在当前页面内渲染（启动深链、纯 Web 外壳）。
   */
  function openSettingsPage(section, options) {
    closePopover();
    const key = normalizeSettingsSection(section);
    // 原生外壳：设置页交给外壳作为独立标签打开，地址栏显示 aurora://settings/<分类>。
    // 如果在当前标签里自行切换到设置页，外壳并不知情——页面已经是设置页，
    // 地址栏和标签名却还停留在上一个网页（例如 B 站）。
    if (shellOwnsSurfaces() && !(options && options.inline)) {
      global.AuroraShell.navigate(settingsUrl(key));
      return;
    }
    const existing = state.tabs.filter(function (tab) { return tab.settingsTab; })[0];
    if (existing && existing.engine == null) {
      if (existing.id !== state.activeTabId) activateTab(existing.id);
      openSettingsSection(key);
      return;
    }
    const active = activeTab();
    if (options && options.reuseHome && active && !active.engine && !active.settingsTab && active.url === 'about:start') {
      active.settingsTab = true;
      active.settingsHistory = ['appearance'];
      active.settingsIndex = 0;
      showSettings(active, key, false);
      return;
    }
    const tab = createTab(true);
    tab.settingsTab = true;
    tab.settingsHistory = ['appearance'];
    tab.settingsIndex = 0;
    showSettings(tab, key, false);
  }

  /** 设置标签页内的分类切换：写入标签级历史，地址栏同步为 aurora://settings/<section> */
  function openSettingsSection(section) {
    const key = normalizeSettingsSection(section);
    const tab = activeTab();
    if (!tab || !tab.settingsTab) { openSettingsPage(key); return; }
    const history = tab.settingsHistory || (tab.settingsHistory = ['appearance']);
    if (history[tab.settingsIndex] !== key) {
      history.splice(tab.settingsIndex + 1);
      history.push(key);
      tab.settingsIndex = history.length - 1;
    }
    showSettings(tab, key, true);
  }

  function showSettings(tab, section, keepHistory) {
    if (!tab) return;
    const key = normalizeSettingsSection(section);
    state.mode = 'settings';
    state.engine = null;
    if (!keepHistory) {
      const history = tab.settingsHistory || (tab.settingsHistory = ['appearance']);
      if (history[tab.settingsIndex] !== key) {
        history.splice(tab.settingsIndex + 1);
        history.push(key);
        tab.settingsIndex = history.length - 1;
      }
    }
    hideAllTabPages();
    $('home').hidden = true;
    const page = $('settings-page');
    if (page) page.hidden = false;
    tab.url = settingsUrl(key);
    tab.title = '设置';
    renderTabs();
    if (global.Aurora.SettingsPage) global.Aurora.SettingsPage.show(page, key);
    updateAddress(EMPTY_ENGINE);
    updateNav(EMPTY_ENGINE);
    updateStarState();
    document.title = '设置 · Aurora 内核';
    // 外壳地址栏跟随当前分类：aurora://settings/passwords、aurora://settings/ai …
    syncShellSurface(tab.url);
    if (key === 'about') refreshAboutStatus(cachedUpdateResult());
    applyViewport();
    notifyAISurface();
  }

  function hideSettings() {
    const page = $('settings-page');
    if (page) page.hidden = true;
    if (global.Aurora.SettingsPage) global.Aurora.SettingsPage.hide();
  }

  function settingsBack() {
    const tab = activeTab();
    if (!tab || !tab.settingsTab || !tab.settingsHistory) return false;
    if (tab.settingsIndex <= 0) return false;
    tab.settingsIndex -= 1;
    showSettings(tab, tab.settingsHistory[tab.settingsIndex], true);
    return true;
  }

  function settingsForward() {
    const tab = activeTab();
    if (!tab || !tab.settingsTab || !tab.settingsHistory) return false;
    if (tab.settingsIndex >= tab.settingsHistory.length - 1) return false;
    tab.settingsIndex += 1;
    showSettings(tab, tab.settingsHistory[tab.settingsIndex], true);
    return true;
  }

  function updateGreeting() {
    const node = $('greeting');
    if (!node) return;
    const hour = new Date().getHours();
    const part = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    const name = String(state.settings.nickname || '').trim() || '用户';
    node.textContent = part + '，' + name;
  }

  function renderHome() {
    updateGreeting();
    renderQuote();
    renderShortcuts();
    renderBookmarks();
    renderRecent();
    renderServices();
    renderQuick();
  }

  // 每日一句：同一天固定同一句（励志 / 名言），点击换下一句
  function renderQuote() {
    const node = $('daily-quote');
    if (!node) return;
    const now = new Date();
    const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
    const quote = DAILY_QUOTES[(day + state.quoteOffset) % DAILY_QUOTES.length];
    node.innerHTML = '';
    node.appendChild(el('span', 'dq-mark', '“'));
    node.appendChild(el('span', 'dq-text', quote[0] + '”'));
    node.appendChild(el('span', 'dq-author', '—— ' + quote[1]));
  }

  // 内网设备（IP 地址、localhost）通常只提供 HTTP：补协议时不要替它们升级成 HTTPS
  function isPlainHttpHost(host) {
    const name = String(host || '').toLowerCase();
    if (name === 'localhost' || name.charAt(0) === '[') return true;
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(name);
  }

  function normalizeShortcutUrl(value) {
    let raw = String(value || '').trim();
    if (!raw) return '';
    if (!/^https?:\/\//i.test(raw)) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return '';
      raw = (isPlainHttpHost(raw.split(/[/?#]/)[0].split(':')[0]) ? 'http://' : 'https://') + raw;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.href;
    } catch (e) { return ''; }
  }

  function removeShortcutAt(index) {
    const shortcut = state.shortcuts[index];
    if (!shortcut) return;
    state.shortcuts.splice(index, 1);
    state.favorites = state.favorites.filter(function (fav) { return fav.url !== shortcut.url; });
    STORAGE.set('aurora3.shortcuts', state.shortcuts);
    STORAGE.set('aurora3.favs', state.favorites);
    renderShortcuts();
    updateStarState();
    toast('已移除「' + (shortcut.name || hostOf(shortcut.url)) + '」');
  }

  function addShortcut(name, url) {
    if (state.shortcuts.length >= 12) { toast('最多添加 12 个快捷方式'); return false; }
    const normalizedUrl = normalizeShortcutUrl(url);
    if (!normalizedUrl) { toast('请输入有效的 http(s) 网址'); return false; }
    if (state.shortcuts.some(function (fav) { return fav.url === normalizedUrl; })) {
      toast('该网址已在快捷方式中');
      return false;
    }
    const existing = state.favorites.find(function (fav) { return fav.url === normalizedUrl; });
    const item = {
      name: String(name || '').trim() || (existing && existing.name) || hostOf(normalizedUrl),
      url: normalizedUrl
    };
    if (!existing) state.favorites.push(item);
    state.shortcuts.push(item);
    STORAGE.set('aurora3.favs', state.favorites);
    STORAGE.set('aurora3.shortcuts', state.shortcuts);
    renderShortcuts();
    updateStarState();
    toast('已添加快捷方式「' + item.name + '」');
    return true;
  }

  function renderShortcuts() {
    const grid = $('shortcut-grid');
    if (!grid) return;
    grid.innerHTML = '';
    state.shortcuts.forEach(function (fav, index) {
      const tile = el('div', 'shortcut-item');
      const btn = el('button', 'shortcut-link');
      btn.type = 'button';
      btn.title = fav.url;
      btn.appendChild(faviconFor(fav.url, fav.name));
      btn.appendChild(el('span', 'lbl', fav.name));
      btn.addEventListener('click', function () { if (fav.url) navigate(fav.url); });
      tile.appendChild(btn);
      tile.appendChild(removeButton(function () { removeShortcutAt(index); }));
      grid.appendChild(tile);
    });
    if (state.shortcuts.length < 12) {
      const add = el('button', 'shortcut-add', '+');
      add.type = 'button';
      add.title = '添加快捷方式';
      add.addEventListener('click', function (e) { e.stopPropagation(); openShortcutForm(add); });
      grid.appendChild(add);
    }
  }

  function openShortcutForm(anchor) {
    togglePopover(anchor, 'shortcut-form', function (pop) {
      pop.appendChild(el('div', 'pop-title', '添加快捷方式'));
      const name = el('input', 'txt');
      name.placeholder = '名称';
      const url = el('input', 'txt');
      url.placeholder = 'example.com 或 https://example.com';
      const save = el('button', 'btn primary', '保存');
      save.type = 'button';
      function doAdd() {
        if (addShortcut(name.value, url.value)) closePopover();
      }
      save.addEventListener('click', doAdd);
      name.addEventListener('keydown', function (e) { if (e.key === 'Enter') doAdd(); });
      url.addEventListener('keydown', function (e) { if (e.key === 'Enter') doAdd(); });
      pop.appendChild(name); pop.appendChild(url); pop.appendChild(save);
      setTimeout(function () { name.focus(); }, 20);
    });
  }

  function renderBookmarks() {
    const bar = $('bookmarkbar');
    if (!bar) return;
    bar.innerHTML = '';
    const mode = state.settings.bookmarkBarMode || 'auto';
    bar.hidden = mode === 'never' || (mode === 'auto' && !state.bookmarks.length);
    state.bookmarks.forEach(function (mark) {
      const item = el('div', 'bookmark');
      const open = el('button', 'bookmark-open');
      open.type = 'button';
      open.title = mark.url;
      open.appendChild(faviconFor(mark.url, mark.name));
      open.appendChild(el('span', null, mark.name || hostOf(mark.url)));
      open.addEventListener('click', function () { navigate(mark.url); });
      item.appendChild(open);
      item.appendChild(removeButton(function () { removeBookmark(mark.url); }));
      bar.appendChild(item);
    });
    if (state.bookmarks.length) {
      const all = el('button', 'bookmark-all', '管理');
      all.type = 'button';
      all.addEventListener('click', function (e) { e.stopPropagation(); openBookmarks(all); });
      bar.appendChild(all);
    } else if (mode === 'always' && !bar.hidden) {
      bar.appendChild(el('span', 'bookmark-empty', '暂无书签 · 按 Ctrl+D 收藏当前页面'));
    }
  }

  function openBookmarks(anchor) {
    togglePopover(anchor, 'bookmarks', function (pop) {
      pop.appendChild(el('div', 'pop-title', '书签管理'));
      if (!state.bookmarks.length) { pop.appendChild(el('div', 'pop-empty', '暂无书签，按 Ctrl+D 收藏当前页。')); return; }
      state.bookmarks.forEach(function (mark) {
        const row = el('div', 'bookmark-row');
        const open = el('button', 'bookmark-open');
        open.type = 'button';
        open.appendChild(faviconFor(mark.url, mark.name));
        open.appendChild(el('span', null, mark.name));
        open.addEventListener('click', function () { navigate(mark.url); });
        row.appendChild(open);
        row.appendChild(removeButton(function () { removeBookmark(mark.url); closePopover(); openBookmarks(anchor); }));
        pop.appendChild(row);
      });
    });
  }

  function removeBookmark(url) {
    state.bookmarks = state.bookmarks.filter(function (b) { return b.url !== url; });
    STORAGE.set('aurora3.bookmarks', state.bookmarks);
    renderBookmarks();
    updateStarState();
  }

  function renderRecent() {
    const row = $('recent-row');
    if (!row) return;
    row.innerHTML = '';
    if (!state.recents.length) {
      row.appendChild(el('div', 'empty', '还没有访问记录。'));
      return;
    }
    // 访问次数榜前六名：两行三列
    state.recents.slice(0, 6).forEach(function (item) {
      const btn = el('button', 'recent-item');
      btn.type = 'button';
      btn.title = item.url + (item.visits > 1 ? ' · 访问 ' + item.visits + ' 次' : '');
      btn.appendChild(faviconFor(item.url, item.title || hostOf(item.url)));
      btn.appendChild(el('span', 'lbl', hostOf(item.url)));
      if (item.visits > 1) btn.appendChild(el('span', 'cnt', item.visits + ' 次'));
      btn.addEventListener('click', function () { navigate(item.url); });
      row.appendChild(btn);
    });
  }

  function serviceIconKey(svc) {
    const text = (String(svc.name || '') + ' ' + hostOf(svc.url || '')).toLowerCase();
    for (let i = 0; i < SERVICE_ICON_RULES.length; i++) {
      if (SERVICE_ICON_RULES[i][1].test(text)) return SERVICE_ICON_RULES[i][0];
    }
    return 'site';
  }

  // Aurora 没有应用商店：服务列表里不保留商店类入口，也不保留 Minecraft 之类的游戏下载页
  function isStoreEntry(svc) {
    return /minecraft|我的世界/i.test(String(svc.url || '') + ' ' + String(svc.name || ''))
      || /商店|应用市场/.test(String(svc.name || '').trim());
  }

  function renderServices() {
    const grid = $('svc-grid');
    if (!grid) return;
    grid.innerHTML = '';
    state.services.filter(function (svc) { return svc.name && !isStoreEntry(svc); }).forEach(function (svc) {
      const key = SERVICE_ICONS[serviceIconKey(svc)] ? serviceIconKey(svc) : 'site';
      const btn = el('button', 'svc ico-' + key);
      btn.type = 'button';
      btn.title = svc.name;
      const icon = el('span', 'svc-ico');
      icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + SERVICE_ICONS[key] + '</svg>';
      btn.appendChild(icon);
      btn.appendChild(el('span', 'svc-lbl', svc.name));
      btn.addEventListener('click', function () {
        if (svc.url) navigate(svc.url);
        else toast('「' + svc.name + '」服务即将上线');
      });
      grid.appendChild(btn);
    });
  }

  function renderQuick() {
    const list = $('quick-list');
    if (list) {
      list.innerHTML = '';
      state.quick.forEach(function (item) {
        const btn = el('button', 'quick-tile');
        btn.type = 'button';
        btn.title = item.name;
        btn.appendChild(el('span', 'qt-ico', item.glyph || initialOf(item.name)));
        btn.appendChild(el('span', 'qt-lbl', item.name));
        btn.addEventListener('click', function () {
          if (item.url) navigate(item.url);
          else toast('「' + item.name + '」快捷入口即将上线');
        });
        list.appendChild(btn);
      });
    }
    const note = $('quicknote');
    if (!note) return;
    if (note.value !== state.quicknote) note.value = state.quicknote;
    const status = $('note-status');
    if (status) status.textContent = '已自动保存';
  }

  /* 外壳（WPF）历史是权威来源：按访问次数取前六名，本地未入库记录补位 */
  function pullShellHistory() {
    if (!global.AuroraShell || !global.AuroraShell.history) return;
    global.AuroraShell.history(function (list) {
      if (!Array.isArray(list) || !list.length) return;
      const shell = list.map(function (s) {
        return { url: s.url, title: s.title || '', visits: s.visits || 1, time: s.time || Date.now() };
      });
      const local = state.recents.filter(function (r) {
        return !shell.some(function (s) { return s.url === r.url; });
      });
      state.recents = shell.concat(local).slice(0, 6);
      renderRecent();
    });
  }

  function bindHome() {
    const note = $('quicknote');
    if (note) {
      note.value = state.quicknote;
      note.addEventListener('input', debounce(function () {
        state.quicknote = note.value;
        STORAGE.set('aurora3.quicknote', state.quicknote);
        const status = $('note-status');
        if (status) status.textContent = '已自动保存';
      }, 400));
    }
    $('home-search').addEventListener('submit', function (e) {
      e.preventDefault();
      const value = $('home-query').value.trim();
      if (!value) { $('home-query').focus(); return; }
      searchWith(value);
    });
    const homeBtn = $('btn-home-settings');
    if (homeBtn) homeBtn.addEventListener('click', function () { openSettings(); });
    const quote = $('daily-quote');
    if (quote) quote.addEventListener('click', function () { state.quoteOffset++; renderQuote(); });
  }

  /* 液态玻璃：起始页滚动时加深外壳模糊与阴影，形成动态折射层次 */
  function bindChromeGlass() {
    const home = $('home');
    if (!home) return;
    let raf = 0;
    home.addEventListener('scroll', function () {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        document.body.classList.toggle('is-scrolled', home.scrollTop > 6);
      });
    }, { passive: true });
  }

  function searchWith(query) {
    const engine = currentSearchEngine();
    const url = engine.url.indexOf('%s') >= 0
      ? engine.url.replace('%s', encodeURIComponent(query))
      : engine.url + encodeURIComponent(query);
    navigate(url);
  }

  function currentSearchEngine() {
    if (state.settings.searchEngine === 'custom') {
      const custom = state.settings.customSearch;
      if (custom && /^https?:\/\//i.test(custom.url || '') && custom.url.indexOf('%s') >= 0) {
        return { name: custom.name || '自定义', url: custom.url };
      }
    }
    return SEARCH_ENGINES[state.settings.searchEngine] || SEARCH_ENGINES.baidu;
  }

  function recordVisit(engine) {
    const url = engine.url;
    if (!url || !/^https?:/i.test(url)) return;
    const title = engine.title || hostOf(url);
    const existing = state.recents.filter(function (item) { return item.url !== url; });
    existing.unshift({ url: url, title: title, time: Date.now() });
    state.recents = existing.slice(0, 8);
    STORAGE.set('aurora3.recent', state.recents);
    renderRecent();
  }

  /* ---------------- 导航 ---------------- */

  function isLikelyUrl(value) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return true;
    if (/^localhost(:\d+)?(\/|$)/i.test(value)) return true;
    if (/^[\w-]+(\.[\w-]+)+([/:?#]|$)/.test(value)) return true;
    return false;
  }

  function navigate(value) {
    const text = String(value || '').trim();
    if (!text) return;
    // 内置设置页：在所有外壳路由之前拦截，保证 Windows/macOS 原生外壳也能打开
    const settingsTarget = parseSettingsTarget(text);
    if (settingsTarget) { openSettingsPage(settingsTarget); return; }
    const target = stripTrackingParams(text);
    // 从设置标签页发起导航时，把它变回普通页面标签
    const tab = activeTab();
    if (tab && tab.settingsTab) {
      tab.settingsTab = false;
      tab.settingsHistory = null;
      tab.settingsIndex = 0;
    }
    // 原生外壳模式：起始页的搜索/收藏交给原生打开真实标签，不再走 canvas 内核
    if (global.AuroraShell && !global.__auroraKernelMode && global.AuroraShell.navigate) {
      global.AuroraShell.navigate(target);
      return;
    }
    if (!isLikelyUrl(target)) {
      searchWith(target);
      return;
    }
    closePopover();
    if (tab) { tab.url = target; tab.title = '加载中…'; renderTabs(); }
    loadIntoEngine(target);
  }

  function loadIntoEngine(url) {
    const input = $('url');
    if (input && document.activeElement !== input) input.value = url;
    // 活动标签按需创建自己的画布与引擎，导航只影响该标签
    const engine = ensureActiveEngine();
    if (!engine) { hideProgress(); return; }
    showProgress();
    hideHome();
    hideFallbackBanner();
    const result = engine.navigate(url);
    if (result && typeof result.then === 'function') {
      result.then(hideProgress, hideProgress);
    } else {
      setTimeout(hideProgress, 600);
    }
  }

  function reload() {
    const engine = currentEngine();
    if (state.mode === 'settings') {
      const tab = activeTab();
      if (tab) showSettings(tab, tab.settingsHistory ? tab.settingsHistory[tab.settingsIndex] : 'appearance', true);
      return;
    }
    if (state.mode === 'home') { renderHome(); return; }
    if (/^https?:/i.test(engine.url)) {
      loadIntoEngine(engine.url);
    } else if (engine.url === 'about:start') {
      showHome(true);
    } else if (engine.url.indexOf('aurora://') === 0) {
      engine.loadBuiltIn(engine.url.slice('aurora://'.length));
    } else {
      engine.load(engine.source, engine.url, { pushHistory: false });
    }
  }

  function goHome() {
    closePopover();
    showHome();
    $('url').blur();
  }

  function bindToolbar() {
    $('address-form').addEventListener('submit', function (e) {
      e.preventDefault();
      const value = $('url').value.trim();
      if (value) navigate(value);
      $('url').blur();
    });

    // 前进/后退始终作用于当前活动标签的引擎，而不是初始化时捕获的实例
    $('btn-back').addEventListener('click', function () {
      if (state.mode === 'settings') { settingsBack(); return; }
      currentEngine().goBack();
    });
    $('btn-forward').addEventListener('click', function () {
      if (state.mode === 'settings') { settingsForward(); return; }
      currentEngine().goForward();
    });
    $('btn-reload').addEventListener('click', reload);
    $('btn-start').addEventListener('click', goHome);
    $('btn-home').addEventListener('click', goHome);

    $('btn-find').addEventListener('click', function () {
      openSearchPanel($('btn-find'));
    });

    // 点击锁图标：查看连接是否安全（HTTPS / HTTP）与当前站点的权限
    const lock = $('scheme-badge');
    if (lock) {
      lock.addEventListener('click', function (e) {
        e.preventDefault();
        openPageInfo(lock);
      });
    }

    $('file-input').addEventListener('change', function () {
      const file = this.files && this.files[0];
      this.value = '';
      if (!file) return;
      const reader = new FileReader();
      showProgress();
      reader.onload = function () {
        const target = ensureActiveEngine();
        if (!target) { hideProgress(); return; }
        hideHome();
        target.load(String(reader.result), 'file://' + file.name).then(hideProgress, hideProgress);
      };
      reader.readAsText(file);
    });
  }

  /* ---------------- 工具图标 ---------------- */

  function bindTools() {
    const tools = $('tool-icons');
    tools.addEventListener('click', function (e) {
      const btn = e.target.closest('.tool');
      if (!btn) return;
      handleTool(btn.getAttribute('data-tool'), btn);
    });

    $('btn-bell').addEventListener('click', function (e) {
      e.stopPropagation();
      openNotifications($('btn-bell'));
    });
  }

  function handleTool(name, btn) {
    switch (name) {
      case 'download': openDownloads(btn); break;
      case 'settings': openSettings(); break;
      case 'adblock': toggleAdblock(); break;
      case 'ai': toggleAIPanel(); break;
      case 'star': toggleFavorite(); break;
      case 'toolbox': openToolbox(btn); break;
      case 'profile': openProfile(btn); break;
    }
  }

  function applyToolVisibility() {
    const hidden = state.settings.hiddenIcons || [];
    const alwaysVisible = { download: 1, settings: 1, profile: 1 };
    const tools = $('tool-icons').querySelectorAll('.tool');
    for (let i = 0; i < tools.length; i++) {
      const name = tools[i].getAttribute('data-tool');
      tools[i].hidden = !alwaysVisible[name] && hidden.indexOf(name) >= 0;
    }
    const adBtn = document.querySelector('.tool[data-tool="adblock"]');
    if (adBtn) adBtn.classList.toggle('on', !!state.settings.adblock);
    updateStarState();
  }

  function updateStarState() {
    const btn = document.querySelector('.tool[data-tool="star"]');
    if (!btn) return;
    const url = state.mode === 'home' ? '' : currentEngine().url;
    const marked = !!url && state.favorites.some(function (f) { return f.url === url; });
    btn.classList.toggle('on', marked);
  }

  function toggleFavorite() {
    const engine = currentEngine();
    if (state.mode === 'home' || !/^https?:|^file:|^aurora:/i.test(engine.url)) {
      toast('当前页面无法收藏');
      return;
    }
    const url = engine.url;
    const index = state.favorites.findIndex(function (f) { return f.url === url; });
    if (index >= 0) {
      state.favorites.splice(index, 1);
      state.shortcuts = state.shortcuts.filter(function (fav) { return fav.url !== url; });
      toast('已取消收藏');
    } else {
      const item = { name: engine.title || hostOf(url), url: url };
      state.favorites.unshift(item);
      if (state.shortcuts.length < 12 && !state.shortcuts.some(function (fav) { return fav.url === url; })) {
        state.shortcuts.unshift(item);
      }
      toast('已收藏到起始页');
    }
    STORAGE.set('aurora3.favs', state.favorites);
    STORAGE.set('aurora3.shortcuts', state.shortcuts);
    renderShortcuts();
    updateStarState();
  }

  function toggleBookmark() {
    const engine = currentEngine();
    if (state.mode === 'home' || !/^https?:|^file:|^aurora:/i.test(engine.url)) {
      toast('当前页面无法收藏');
      return;
    }
    const url = engine.url;
    const index = state.bookmarks.findIndex(function (f) { return f.url === url; });
    if (index >= 0) {
      state.bookmarks.splice(index, 1);
      toast('已移除书签');
    } else {
      state.bookmarks.unshift({ name: engine.title || hostOf(url), url: url, time: Date.now() });
      toast('已添加书签');
    }
    STORAGE.set('aurora3.bookmarks', state.bookmarks);
    renderBookmarks();
    updateStarState();
  }

  function toggleAdblock(next) {
    const target = next === undefined ? !state.settings.adblock : !!next;
    if (!!state.settings.adblock === target) return;
    state.settings.adblock = target;
    STORAGE.set('aurora3.settings', state.settings);
    // 每个标签的引擎各自记录是否已注入拦截样式，切换开关时统一复位
    state.tabs.forEach(function (tab) { if (tab.engine) tab.engine._adblockApplied = false; });
    applyToolVisibility();
    if (state.mode === 'page') currentEngine().refresh();
    toast(state.settings.adblock ? '已开启网页广告拦截' : '已关闭网页广告拦截');
  }

  function applyAdblock(engine) {
    if (!state.settings.adblock || !engine.doc || engine._adblockApplied) return;
    engine._adblockApplied = true;
    try {
      const sheet = global.Aurora.CSS.parse(AD_CSS);
      engine.sheets.push(sheet);
      engine.refresh();
    } catch (e) { /* ignore */ }
  }

  /* ---------------- 关于与更新 ---------------- */

  function appVersionText() {
    const raw = global.__AURORA_APP_VERSION__;
    const parsed = global.AuroraUpdate && global.AuroraUpdate.parseVersion(raw);
    return parsed ? parsed.version : String(raw || '0.0.0');
  }

  function initUpdates() {
    const api = global.AuroraUpdate;
    if (!api || !api.createUpdateService) return;
    try {
      state.updateService = api.createUpdateService({ localVersion: appVersionText() });
    } catch (e) { return; }
    // 启动检查异步执行，不阻塞首页首帧。
    setTimeout(function () {
      state.updateService.check({ manual: false }).then(function (result) {
        state.updateAvailable = !!result.available;
        if (state.modal && state.modal.kind === 'about') refreshAboutStatus(result);
        if (state.mode === 'settings') refreshAboutStatus(result);
        if (result.available && !state.updateService.wasNotified(result.version)) showUpdateDialog(result);
      }, function () { /* 自动检查失败完全静默，并保留上次成功缓存 */ });
    }, 0);
  }

  function cachedUpdateResult() {
    if (!state.updateService) return { available: state.updateAvailable, localVersion: appVersionText() };
    const cached = state.updateService.getCached();
    if (!cached) return { available: state.updateAvailable, localVersion: appVersionText() };
    return {
      available: global.AuroraUpdate.compareVersions(cached.version, appVersionText()) > 0,
      version: cached.version,
      localVersion: appVersionText(),
      checkedAt: cached.checkedAt,
      cached: true
    };
  }

  function updateErrorText(error) {
    const code = error && error.code;
    if (code === 'timeout') return '检查超时，请稍后重试';
    if (code === 'network') return '网络连接失败，请稍后重试';
    if (code === 'http_404') return '未找到最新 Release';
    if (code === 'http_403' || code === 'http_429') return 'GitHub 请求受限，请稍后重试';
    if (code === 'invalid_json' || code === 'invalid_response' || code === 'invalid_version') return '更新信息格式异常';
    return '检查失败，请稍后重试';
  }

  function refreshAboutStatus(result, error, throttled) {
    const statuses = document.querySelectorAll('.about-update-status');
    if (!statuses.length) return;
    let text = '';
    let stateClass = '';
    if (error) {
      text = updateErrorText(error);
      stateClass = 'error';
    } else if (throttled) {
      text = '检查过于频繁，请稍后再试';
      stateClass = 'error';
    } else {
      const current = result || cachedUpdateResult();
      if (current.available) {
        text = '有新版本可用：' + current.version;
        stateClass = 'success';
      } else if (current.ignored) {
        text = '最新 Release 不是稳定版本';
      } else if (current.cached) {
        text = '已是最新版本（最近检查：' + new Date(current.checkedAt).toLocaleString('zh-CN') + '）';
      } else {
        text = '已是最新版本';
      }
      const currentAvailable = !!current.available;
      const actions = document.querySelectorAll('.about-update-action');
      for (let i = 0; i < actions.length; i++) actions[i].hidden = !currentAvailable;
      const buttons = document.querySelectorAll('.about-update-now');
      for (let i = 0; i < buttons.length; i++) {
        if (currentAvailable) buttons[i].textContent = '立即更新';
      }
    }
    for (let i = 0; i < statuses.length; i++) {
      const status = statuses[i];
      status.classList.remove('error', 'success');
      status.textContent = text;
      if (stateClass) status.classList.add(stateClass);
    }
  }

  function checkForUpdates(manual) {
    if (!state.updateService) {
      refreshAboutStatus(null, { code: 'unavailable' });
      return;
    }
    if (state.updateChecking) return;
    state.updateChecking = true;
    const buttons = document.querySelectorAll('.about-check-update');
    for (let i = 0; i < buttons.length; i++) { buttons[i].disabled = true; buttons[i].textContent = '检查中…'; }
    const statuses = document.querySelectorAll('.about-update-status');
    for (let i = 0; i < statuses.length; i++) {
      statuses[i].textContent = '正在检查更新…';
      statuses[i].classList.remove('error', 'success');
    }
    state.updateService.check({ manual: !!manual }).then(function (result) {
      state.updateAvailable = !!result.available;
      refreshAboutStatus(result, null, result.throttled);
    }, function (error) {
      // 只有关于页手动检查展示错误；自动检查不会进入这里。
      refreshAboutStatus(null, error);
    }).finally(function () {
      state.updateChecking = false;
      const current = document.querySelectorAll('.about-check-update');
      for (let i = 0; i < current.length; i++) { current[i].disabled = false; current[i].textContent = '检查更新'; }
    });
  }

  function openDownloadPage() {
    const api = global.AuroraUpdate;
    const url = api ? api.DOWNLOAD_URL : 'https://github.com/ikkjz/aurora-kernel/releases/latest';
    if (!api || !api.isAllowedDownloadUrl(url)) return Promise.resolve({ ok: false, error: 'invalid download URL' });
    if (global.AuroraPlatform && typeof global.AuroraPlatform.openExternal === 'function') {
      return Promise.resolve().then(function () {
        return global.AuroraPlatform.openExternal(url);
      }).then(function (result) {
        return result || { ok: true };
      });
    }
    try {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      link.remove();
      return Promise.resolve({ ok: true });
    } catch (e) {
      return Promise.resolve({ ok: false, error: String(e.message || e) });
    }
  }

  function requestUpdate() {
    openDownloadPage().then(function (result) {
      if (!result || result.ok === false) toast('无法打开下载页面，请稍后重试');
    }, function () { toast('无法打开下载页面，请稍后重试'); });
  }

  function openModal(kind, dialog, initialFocus, onClose) {
    if (state.modal) closeModal(false);
    const previousFocus = document.activeElement;
    const backdrop = el('div', 'modal-backdrop');
    backdrop.hidden = false;
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    state.modal = { kind: kind, node: backdrop, dialog: dialog, previousFocus: previousFocus, onClose: onClose };
    backdrop.addEventListener('mousedown', function (e) {
      if (e.target === backdrop) closeModal();
    });
    (initialFocus || dialog).focus();
  }

  function closeModal(restoreFocus) {
    const modal = state.modal;
    if (!modal) return;
    state.modal = null;
    modal.node.remove();
    if (restoreFocus !== false && modal.previousFocus && modal.previousFocus.isConnected) modal.previousFocus.focus();
    if (modal.onClose) modal.onClose();
  }

  function modalCloseButton(label) {
    const button = el('button', 'modal-close', '×');
    button.type = 'button';
    button.title = label || '关闭';
    button.setAttribute('aria-label', label || '关闭');
    button.addEventListener('click', function () { closeModal(); });
    return button;
  }

  function openAbout() {
    if (state.modal && state.modal.kind === 'about') return;
    const dialog = el('section', 'aurora-modal about-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'about-title');
    dialog.tabIndex = -1;
    const header = el('div', 'modal-head');
    const titleWrap = el('div');
    titleWrap.appendChild(el('h2', 'modal-title', 'Aurora'));
    titleWrap.id = 'about-title';
    titleWrap.appendChild(el('div', 'modal-subtitle', '关于 Aurora'));
    header.appendChild(titleWrap);
    const close = modalCloseButton();
    header.appendChild(close);
    dialog.appendChild(header);

    const body = el('div', 'modal-body');
    const brand = el('div', 'about-brand');
    const logo = el('img');
    logo.src = 'assets/aurora-logo.png';
    logo.alt = 'Aurora';
    brand.appendChild(logo);
    const brandText = el('div');
    brandText.appendChild(el('div', 'about-name', 'Aurora 内核'));
    brandText.appendChild(el('div', 'about-tagline', '自研浏览器引擎'));
    brand.appendChild(brandText);
    body.appendChild(brand);

    const versionRow = el('div', 'about-row');
    versionRow.appendChild(el('span', 'about-label', '当前版本'));
    versionRow.appendChild(el('strong', 'about-value', appVersionText()));
    body.appendChild(versionRow);
    const statusRow = el('div', 'about-row update-status-row');
    statusRow.appendChild(el('span', 'about-label', '更新状态'));
    const status = el('span', 'about-update-status');
    status.id = 'about-update-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    statusRow.appendChild(status);
    body.appendChild(statusRow);

    const action = el('div', 'about-update-action');
    action.id = 'about-update-action';
    action.hidden = true;
    const updateNow = el('button', 'btn primary about-update-now', '立即更新');
    updateNow.type = 'button';
    updateNow.id = 'about-update-now';
    updateNow.addEventListener('click', requestUpdate);
    action.appendChild(updateNow);
    body.appendChild(action);

    const controls = el('div', 'modal-actions');
    const check = el('button', 'btn about-check-update', '检查更新');
    check.type = 'button';
    check.id = 'about-check-update';
    check.addEventListener('click', function () { checkForUpdates(true); });
    controls.appendChild(check);
    const done = el('button', 'btn primary', '完成');
    done.type = 'button';
    done.addEventListener('click', function () { closeModal(); });
    controls.appendChild(done);
    body.appendChild(controls);
    body.appendChild(el('p', 'about-note', '更新信息来自 GitHub 最新稳定 Release。Aurora 不会自动下载或执行安装程序。'));
    dialog.appendChild(body);
    openModal('about', dialog, close);
    refreshAboutStatus();
  }

  function showUpdateDialog(result) {
    if (!result || !result.available) return;
    if (state.updateService) state.updateService.markNotified(result.version);
    const dialog = el('section', 'aurora-modal update-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'update-title');
    dialog.tabIndex = -1;
    const close = modalCloseButton();
    dialog.appendChild(close);
    const badge = el('span', 'update-badge', '更新可用');
    dialog.appendChild(badge);
    const title = el('h2', 'modal-title', 'Aurora 有新版本');
    title.id = 'update-title';
    dialog.appendChild(title);
    dialog.appendChild(el('p', 'update-copy', '当前版本 ' + appVersionText() + '，最新版本 ' + result.version + '。'));
    const primary = el('button', 'btn primary', '立即更新');
    primary.type = 'button';
    primary.addEventListener('click', requestUpdate);
    const later = el('button', 'btn', '稍后再说');
    later.type = 'button';
    later.addEventListener('click', function () { closeModal(); });
    const actions = el('div', 'modal-actions');
    actions.appendChild(primary);
    actions.appendChild(later);
    dialog.appendChild(actions);
    dialog.appendChild(el('p', 'about-note', '点击“立即更新”将在系统默认浏览器中打开下载页面。'));
    openModal('update', dialog, primary);
  }

  /* ---------------- 浮层 ---------------- */

  function closePopover() {
    const pop = $('popover');
    if (!pop) return;
    pop.hidden = true;
    pop.innerHTML = '';
    state.pop = null;
  }

  function showPopover(anchor, kind) {
    const pop = $('popover');
    pop.hidden = false;
    state.pop = { kind: kind, anchor: anchor };
    positionPopover(anchor);
  }

  function positionPopover(anchor) {
    const pop = $('popover');
    if (!pop || pop.hidden) return;
    const rect = anchor.getBoundingClientRect();
    const width = pop.offsetWidth;
    const height = pop.offsetHeight;
    let left = rect.right - width;
    left = Math.min(Math.max(8, left), window.innerWidth - width - 8);
    // 页面信息弹窗与站点权限询问都挂在地址栏锁图标下方：同时出现时错开，避免互相遮挡
    if (state.pop && state.pop.kind === 'page-info') {
      const prompt = document.querySelector('.perm-prompt');
      if (prompt) {
        const shifted = prompt.getBoundingClientRect().right + 8;
        if (shifted + width <= window.innerWidth - 8) left = Math.max(left, shifted);
      }
    }
    let top = rect.bottom + 8;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  function togglePopover(anchor, kind, builder) {
    if (state.pop && state.pop.kind === kind) { closePopover(); return; }
    $('popover').innerHTML = '';
    showPopover(anchor, kind);
    builder($('popover'));
    positionPopover(anchor);
  }

  function bindPopoverDismiss() {
    document.addEventListener('mousedown', function (e) {
      if (!state.pop) return;
      const pop = $('popover');
      if (pop.contains(e.target)) return;
      if (e.target.closest('.tool') || e.target.closest('#btn-bell') || e.target.closest('#btn-find')) return;
      closePopover();
    });
    window.addEventListener('resize', function () {
      if (state.pop) positionPopover(state.pop.anchor);
    });
  }

  /* ---------------- 下载 / 设置 / AI / 我的 / 通知 / 搜索 / 工具箱 ---------------- */

  function openDownloads(anchor) {
    togglePopover(anchor, 'download', function (pop) {
      pop.appendChild(el('div', 'pop-title', '下载'));
      if (!state.downloads.length) {
        pop.appendChild(el('div', 'pop-empty', '暂无下载内容。' + '\n' + '从网页触发的下载会显示在这里。'));
      } else {
        state.downloads.forEach(function (item) {
          pop.appendChild(el('div', 'pop-row', item.name));
        });
      }
    });
  }

  function openSettings(section) {
    openSettingsPage(section || 'appearance');
  }

  /* 设置页需要的全部外壳能力都通过 ctx 注入，设置模块本身不直接读 state */
  function initSettingsPage() {
    if (!global.Aurora || !global.Aurora.SettingsPage) return;
    global.Aurora.SettingsPage.init({
      el: el,
      toast: toast,
      settings: function () { return state.settings; },
      saveSettings: function () { STORAGE.set('aurora3.settings', state.settings); },
      themeGet: function () { return themePref; },
      themeSet: function (key) { setThemePref(key, true); },
      themeOptions: function () { return global.AuroraTheme.options(); },
      updateGreeting: updateGreeting,
      applyBookmarkBar: renderBookmarks,
      applyToolVisibility: applyToolVisibility,
      toggleAdblock: function (next) { toggleAdblock(next); },
      favicon: function (url, name) { return faviconFor(url, name); },
      hostOf: hostOf,
      getBookmarks: function () { return state.bookmarks.slice(); },
      renameBookmark: function (url, name) {
        const mark = state.bookmarks.find(function (item) { return item.url === url; });
        if (!mark) return;
        mark.name = name;
        STORAGE.set('aurora3.bookmarks', state.bookmarks);
        renderBookmarks();
        updateStarState();
      },
      removeBookmark: function (url) { removeBookmark(url); },
      getShortcuts: function () { return state.shortcuts.slice(); },
      removeShortcutAt: function (index) { removeShortcutAt(index); },
      addShortcut: function (name, url) { return addShortcut(name, url); },
      getRecents: function () { return state.recents.slice(); },
      removeRecent: function (url) {
        state.recents = state.recents.filter(function (item) { return item.url !== url; });
        STORAGE.set('aurora3.recent', state.recents);
        renderRecent();
      },
      clearRecents: function () {
        state.recents = [];
        STORAGE.set('aurora3.recent', state.recents);
        renderRecent();
        renderBell();
      },
      getFullHistory: function (cb) { fullHistory(cb); },
      getDownloads: function () { return state.downloads.slice(); },
      clearDownloads: function () { state.downloads = []; },
      fetchJSON: fetchJSON,
      invalidateGeo: function () { STORAGE.set('aurora3.geo', null); },
      refreshWeather: function () { refreshWeather(true); },
      reloadRemoteBits: loadRemoteBits,
      getDesiredWidth: function () { return state.desiredWidth; },
      setDesiredWidth: function (width) {
        state.desiredWidth = Number(width) || 0;
        state.settings.pageWidth = state.desiredWidth;
        STORAGE.set('aurora3.settings', state.settings);
        applyViewport();
      },
      getPerfTier: function () { return state.settings.perfTier || ''; },
      setPerfTier: function (tier) { applyPerfTier(tier); },
      devToolsOn: function () { return !$('devtools').classList.contains('hidden'); },
      toggleDevTools: function (on) { toggleDevTools(on); },
      getToolbarIcons: function () {
        return ICON_ROWS.map(function (row) {
          return {
            name: row[0],
            label: row[1],
            locked: row[2],
            visible: state.settings.hiddenIcons.indexOf(row[0]) < 0,
            desc: row[2] ? '常驻图标，不可隐藏' : '在地址栏右侧显示'
          };
        });
      },
      setToolbarIcon: function (name, visible) {
        const hidden = state.settings.hiddenIcons;
        const index = hidden.indexOf(name);
        if (visible && index >= 0) hidden.splice(index, 1);
        else if (!visible && index < 0) hidden.push(name);
        STORAGE.set('aurora3.settings', state.settings);
        applyToolVisibility();
      },
      appVersionText: appVersionText,
      cachedUpdateResult: cachedUpdateResult,
      checkForUpdates: function (manual) { checkForUpdates(manual); },
      requestUpdate: requestUpdate,
      openAbout: openAbout,
      openExternal: function (url) {
        openExternalUrl(url).then(function (result) {
          if (!result || result.ok === false) toast('无法打开链接');
        }, function () { toast('无法打开链接'); });
      },
      navigate: navigate,
      openSection: openSettingsSection,
      rerenderSettings: function () {
        const tab = activeTab();
        if (state.mode === 'settings' && tab) {
          showSettings(tab, global.Aurora.SettingsPage.section(), true);
        }
      },
      kernelMode: function () { return !!global.__auroraKernelMode; },
      vault: function () { return global.AuroraPasswords; },
      accentGet: function () { return state.settings.accent || 'aurora'; },
      accentSet: function (key) { applyAccent(key, true); },
      reduceMotion: function () { return !!state.settings.reduceMotion; },
      setReduceMotion: function (on) {
        state.settings.reduceMotion = !!on;
        applyAccessibility(true);
      },
      highContrast: function () { return !!state.settings.highContrast; },
      setHighContrast: function (on) {
        state.settings.highContrast = !!on;
        applyAccessibility(true);
      },
      autoSavePasswords: function () { return state.settings.autoSavePasswords !== false; },
      setAutoSavePasswords: function (on) {
        state.settings.autoSavePasswords = !!on;
        STORAGE.set('aurora3.settings', state.settings);
      },
      memorySaver: function () { return !!state.settings.memorySaver; },
      setMemorySaver: function (on) {
        state.settings.memorySaver = !!on;
        STORAGE.set('aurora3.settings', state.settings);
        applyMemorySaver();
      },
      releaseBackgroundMemory: releaseBackgroundMemory,
      getSitePermissions: getSitePermissions,
      setSitePermission: setSitePermission,
      addSitePermission: addSitePermission,
      removeSitePermission: removeSitePermission,
      currentSiteOrigin: currentSiteOrigin,
      clearBrowsingData: clearBrowsingData,
      clearSiteDataOnStart: function () { return !!state.settings.clearSiteDataOnStart; },
      setClearSiteDataOnStart: function (on) {
        state.settings.clearSiteDataOnStart = !!on;
        STORAGE.set('aurora3.settings', state.settings);
      },
      stripTracking: function () { return !!state.settings.stripTracking; },
      setStripTracking: function (on) {
        state.settings.stripTracking = !!on;
        STORAGE.set('aurora3.settings', state.settings);
      },
      getDownloadPrefs: function () {
        return {
          ask: state.settings.downloadAsk !== false,
          showAfter: state.settings.downloadShowAfter !== false,
          dir: state.settings.downloadDir || ''
        };
      },
      setDownloadPref: function (key, value) {
        if (key === 'downloadAsk' || key === 'downloadShowAfter') {
          state.settings[key] = !!value;
        } else if (key === 'downloadDir') {
          state.settings.downloadDir = String(value || '').trim();
        } else {
          return;
        }
        STORAGE.set('aurora3.settings', state.settings);
      },
      resetSettings: resetSettings,
      aiProviders: function () { return global.AuroraAI ? global.AuroraAI.providers() : []; },
      aiActiveProvider: function () { return global.AuroraAI ? global.AuroraAI.activeProvider().id : ''; },
      aiSetActive: function (id) { if (global.AuroraAI) global.AuroraAI.setActive(id); },
      aiConfig: function (id) { return global.AuroraAI ? global.AuroraAI.configFor(id) : {}; },
      aiSaveConfig: function (id, patch) { if (global.AuroraAI) global.AuroraAI.saveConfig(id, patch); },
      aiTest: function (id) {
        return global.AuroraAI ? global.AuroraAI.testConnection(id)
          : Promise.resolve({ ok: false, error: 'AI 模块未加载' });
      },
      aiAddCustom: function (data) { return global.AuroraAI ? global.AuroraAI.addCustom(data) : ''; },
      aiUpdateCustom: function (id, patch) { return global.AuroraAI ? global.AuroraAI.updateCustom(id, patch) : false; },
      aiRemoveCustom: function (id) { if (global.AuroraAI) global.AuroraAI.removeCustom(id); },
      aiApiKinds: function () { return global.AuroraAI ? global.AuroraAI.apiKinds() : []; },
      aiProviderMark: function (id) { return global.AuroraAI ? global.AuroraAI.providerMark({ id: id }) : null; },
      restoreTabs: function () { return !!state.settings.restoreTabs; },
      setRestoreTabs: setRestoreTabs,
      sitePermissionLabels: SITE_PERMISSION_LABELS,
      sitePermissions: SITE_PERMISSIONS.slice(),
      aiOpenPanel: function () { toggleAIPanel(true); },
      aiTranslateMode: function () { return state.settings.aiTranslateMode || 'replace'; },
      aiSetTranslateMode: function (mode) {
        state.settings.aiTranslateMode = mode === 'bilingual' ? 'bilingual' : 'replace';
        STORAGE.set('aurora3.settings', state.settings);
      },
      aiTranslateTarget: function () { return state.settings.aiTranslateTarget || 'zh-CN'; },
      aiSetTranslateTarget: function (code) {
        if (global.AuroraAI && global.AuroraAI.translationTarget(code).code !== code) return;
        state.settings.aiTranslateTarget = code || 'zh-CN';
        STORAGE.set('aurora3.settings', state.settings);
        notifyAISurface();
      },
      aiTranslateTargets: function () { return global.AuroraAI ? global.AuroraAI.translationTargets() : [['zh-CN', '简体中文']]; },
      aiTranslatePrompt: function () { return state.settings.aiTranslatePrompt !== false; },
      aiSetTranslatePrompt: function (on) {
        state.settings.aiTranslatePrompt = !!on;
        STORAGE.set('aurora3.settings', state.settings);
        notifyAISurface();
      },
      aiTranslateNow: function (mode) {
        if (global.AuroraAI) global.AuroraAI.translatePage(mode || state.settings.aiTranslateMode || 'replace');
      },
      aiRestoreTranslation: function () { if (global.AuroraAI) global.AuroraAI.restoreTranslation(); },
      aiHasTranslation: function () { return !!(global.AuroraAI && global.AuroraAI.hasTranslation()); },
      aiSurfaceLanguage: function () {
        return global.AuroraAI ? global.AuroraAI.surfaceLanguage() : { code: 'und', label: '未知' };
      },
      userscriptList: function () { return global.AuroraUserScripts ? global.AuroraUserScripts.list() : []; },
      userscriptInstall: function (source) {
        if (!global.AuroraUserScripts) throw new Error('userscript-unavailable');
        return global.AuroraUserScripts.install(source);
      },
      userscriptRemove: function (id) {
        if (global.AuroraUserScripts) global.AuroraUserScripts.remove(id);
      },
      userscriptSetEnabled: function (id, enabled) {
        if (global.AuroraUserScripts) global.AuroraUserScripts.update(id, { enabled: !!enabled });
      },
      userscriptExample: function () { return global.AuroraUserScripts ? global.AuroraUserScripts.exampleSource() : ''; },
      userscriptActiveCount: function () { return state.engine && state.engine.stats ? (state.engine.stats.userscripts || 0) : 0; }
    });
  }

  /** AI 面板与页面上下文：AI 模块通过 ctx 读取当前界面，不直接依赖外壳状态 */
  function initAIPanel() {
    if (!global.AuroraAI) return;
    global.AuroraAI.init({
      getSettings: function () { return state.settings; },
      saveSettings: function () { STORAGE.set('aurora3.settings', state.settings); },
      toast: toast,
      openSettings: function (section) { openSettings(section || 'ai'); },
      openPanel: function () { toggleAIPanel(true); },
      onPanelToggle: function (open) {
        document.body.classList.toggle('ai-panel-open', !!open);
      },
      surface: currentSurface,
      refreshSurface: refreshSurface
    });
  }

  function currentSurface() {
    if (state.mode === 'page' && state.engine && state.engine.doc) {
      return {
        kind: 'page',
        doc: state.engine.doc,
        engine: state.engine,
        title: state.engine.title || '',
        url: state.engine.url || ''
      };
    }
    if (state.mode === 'settings') {
      const tab = activeTab();
      return {
        kind: 'settings',
        root: $('settings-page'),
        title: '设置',
        url: tab ? tab.url : 'aurora://settings'
      };
    }
    return { kind: 'home', root: $('home'), title: '起始页', url: 'about:start' };
  }

  function refreshSurface(surface) {
    if (surface && surface.engine && surface.engine.refresh) surface.engine.refresh();
  }

  function notifyAISurface() {
    if (global.AuroraAI) global.AuroraAI.onSurfaceChange();
  }

  function toggleAIPanel(force) {
    const panel = $('ai-panel');
    if (!panel || !global.AuroraAI) return;
    const show = force === undefined ? panel.classList.contains('hidden') : !!force;
    closePopover();
    // 面板是浮窗，不改变页面视口，无需重新排版
    global.AuroraAI.setOpen(show);
  }

  /** 更新档位：立即作用到已打开的引擎，新引擎在构造时读取全局档位 */
  function applyPerfTier(tier) {
    const valid = tier && global.Aurora && global.Aurora.Perf && global.Aurora.Perf.tiers[tier] ? tier : '';
    state.settings.perfTier = valid;
    global.__auroraPerfTier = valid || undefined;
    STORAGE.set('aurora3.settings', state.settings);
    state.tabs.forEach(function (tab) {
      const engine = tab.engine;
      if (!engine || !engine.perf) return;
      if (valid) {
        engine.perf.tier = valid;
        engine.perf.manual = true;
      } else {
        engine.perf.manual = false;
      }
      if (engine.refresh) engine.refresh();
    });
  }

  /** 历史记录：外壳历史为只读的权威来源，本地记录可删除 */
  function fullHistory(cb) {
    const local = (state.recents || []).map(function (item) {
      return { url: item.url, title: item.title || '', visits: item.visits || 1, time: item.time || 0, shell: false };
    });
    if (!global.AuroraShell || typeof global.AuroraShell.history !== 'function') {
      cb(local.sort(function (a, b) { return (b.time || 0) - (a.time || 0); }));
      return;
    }
    try {
      global.AuroraShell.history(function (list) {
        const shell = (Array.isArray(list) ? list : []).map(function (item) {
          return { url: item.url, title: item.title || '', visits: item.visits || 1, time: item.time || 0, shell: true };
        });
        const extra = local.filter(function (item) {
          return !shell.some(function (s) { return s.url === item.url; });
        });
        cb(shell.concat(extra).sort(function (a, b) { return (b.time || 0) - (a.time || 0); }));
      });
    } catch (e) {
      cb(local.sort(function (a, b) { return (b.time || 0) - (a.time || 0); }));
    }
  }

  function openExternalUrl(url) {
    if (!/^https?:\/\//i.test(url)) return Promise.resolve({ ok: false, error: 'invalid url' });
    if (global.AuroraPlatform && typeof global.AuroraPlatform.openExternal === 'function') {
      return Promise.resolve().then(function () {
        return global.AuroraPlatform.openExternal(url);
      }).then(function (result) { return result || { ok: true }; });
    }
    try {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      link.remove();
      return Promise.resolve({ ok: true });
    } catch (e) {
      return Promise.resolve({ ok: false, error: String(e.message || e) });
    }
  }

  function openProfile(anchor) {
    togglePopover(anchor, 'profile', function (pop) {
      const head = el('div', 'pop-row');
      head.appendChild(avatar('用户'));
      const info = el('div');
      info.style.flex = '1';
      info.appendChild(el('div', 'k', '用户'));
      info.appendChild(el('div', 'sub', '本地配置文件'));
      head.appendChild(info);
      pop.appendChild(head);
      pop.appendChild(el('div', 'pop-sep'));

      const items = [
        ['账户设置', function () { closePopover(); openSettings('account'); }],
        ['历史记录', function () { closePopover(); openSettings('history'); }],
        ['书签', function () { closePopover(); openSettings('bookmarks'); }],
        ['密码', function () { closePopover(); openSettings('passwords'); }],
        ['设置', function () { closePopover(); openSettings('appearance'); }],
        ['关于 Aurora', function () { closePopover(); openSettings('about'); }]
      ];
      items.forEach(function (item) {
        const btn = el('button', 'pop-item', item[0]);
        btn.type = 'button';
        btn.addEventListener('click', item[1]);
        pop.appendChild(btn);
      });
    });
  }

  function fillNotifications(pop) {
    pop.innerHTML = '';
    pop.appendChild(el('div', 'pop-title', '通知 · 来自 fw.iikjz.com'));
    state.notifications.forEach(function (item) {
      const row = el('div', 'notif');
      row.appendChild(el('span', 'ico', '!'));
      const body = el('div');
      body.appendChild(el('div', 't', item.title || '通知'));
      body.appendChild(el('div', 'd', item.desc || ''));
      body.appendChild(el('div', 'd', item.time || ''));
      row.appendChild(body);
      pop.appendChild(row);
    });
  }

  function openNotifications(anchor) {
    togglePopover(anchor, 'notifications', function (pop) {
      fillNotifications(pop);
      const dot = $('bell-dot');
      if (dot) dot.classList.add('hidden');
      fetchJSON('https://fw.iikjz.com/notifications.json', 1800).then(function (list) {
        if (Array.isArray(list) && list.length) {
          state.notifications = list.map(normalizeNotification);
          const open = $('popover');
          if (!open.hidden && state.pop && state.pop.kind === 'notifications') fillNotifications(open);
        }
      }, function () { /* 保持默认通知 */ });
    });
  }

  function normalizeNotification(item) {
    return {
      title: item.title || item.name || '通知',
      desc: item.desc || item.body || item.content || '',
      time: item.time || item.date || ''
    };
  }

  function openSearchPanel(anchor) {
    togglePopover(anchor, 'search', function (pop) {
      pop.appendChild(el('div', 'pop-title', '搜索网页'));
      const input = el('input', 'txt');
      input.placeholder = '输入关键词并回车';
      input.style.width = '100%';
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          const value = input.value.trim();
          if (value) searchWith(value);
        }
      });
      pop.appendChild(input);
      const hint = el('div', 'sub', '使用 ' + currentSearchEngine().name + ' 搜索');
      hint.style.marginTop = '8px';
      pop.appendChild(hint);
      setTimeout(function () { input.focus(); }, 30);
    });
  }

  function openToolbox(anchor) {
    togglePopover(anchor, 'toolbox', function (pop) {
      pop.appendChild(el('div', 'pop-title', '工具箱'));

      const wRow = el('div', 'pop-row');
      wRow.appendChild(el('span', 'k', '页面宽度'));
      const widthSel = el('select', 'sel');
      const widthOptions = [[0, '铺满内容区'], [1200, '1200 px'], [1024, '1024 px'], [768, '768 px'], [430, '430 px']];
      widthOptions.forEach(function (item) {
        const opt = el('option', null, item[1]);
        opt.value = String(item[0]);
        if (state.desiredWidth === item[0]) opt.selected = true;
        widthSel.appendChild(opt);
      });
      widthSel.addEventListener('change', function () {
        state.desiredWidth = parseInt(this.value, 10) || 0;
        state.settings.pageWidth = state.desiredWidth;
        STORAGE.set('aurora3.settings', state.settings);
        applyViewport();
      });
      wRow.appendChild(widthSel);
      pop.appendChild(wRow);

      const sRow = el('div', 'pop-row');
      sRow.appendChild(el('span', 'k', '内置页面'));
      const sampleSel = el('select', 'sel');
      const placeholder = el('option', null, '选择页面…');
      placeholder.value = '';
      sampleSel.appendChild(placeholder);
      global.Aurora.Samples.list().forEach(function (item) {
        const opt = el('option', null, item.title.replace(' · Aurora 内核', ''));
        opt.value = item.key;
        sampleSel.appendChild(opt);
      });
      sampleSel.addEventListener('change', function () {
        const key = this.value;
        this.value = '';
        if (!key) return;
        closePopover();
        if (key === 'start') { showHome(); return; }
        const engine = ensureActiveEngine();
        if (!engine) return;
        hideHome();
        engine.loadBuiltIn(key);
      });
      sRow.appendChild(sampleSel);
      pop.appendChild(sRow);

      const actions = el('div', 'pop-actions');
      const paste = el('button', 'btn', '粘贴 HTML');
      paste.type = 'button';
      paste.addEventListener('click', function () {
        const html = window.prompt('粘贴要渲染的 HTML 源码：',
          '<!DOCTYPE html><html><head><title>测试页</title><style>body{font-family:-apple-system,"PingFang SC",sans-serif;padding:40px}h1{color:#2f6fed}</style></head><body><h1>Hello, Aurora!</h1><p>这是一段由自研内核渲染的 HTML。</p></body></html>');
        if (html != null) {
          closePopover();
          const engine = ensureActiveEngine();
          if (!engine) return;
          hideHome();
          showProgress();
          engine.load(html, 'about:blank').then(hideProgress, hideProgress);
        }
      });
      const file = el('button', 'btn', '打开文件');
      file.type = 'button';
      file.addEventListener('click', function () { $('file-input').click(); });
      actions.appendChild(paste);
      actions.appendChild(file);
      pop.appendChild(actions);

      pop.appendChild(el('div', 'pop-sep'));

      const dtRow = el('div', 'pop-row');
      dtRow.appendChild(el('span', 'k', '开发者工具'));
      const dtSwitch = el('button', 'switch' + ($('devtools').classList.contains('hidden') ? '' : ' on'));
      dtSwitch.type = 'button';
      dtSwitch.addEventListener('click', function () {
        toggleDevTools();
        dtSwitch.classList.toggle('on', !$('devtools').classList.contains('hidden'));
      });
      dtRow.appendChild(dtSwitch);
      pop.appendChild(dtRow);

      const mRow = el('div', 'pop-row');
      mRow.appendChild(el('span', 'k', '引擎信息'));
      const metrics = el('span', 'sub', metricsText());
      metrics.id = 'tb-metrics';
      mRow.appendChild(metrics);
      pop.appendChild(mRow);
    });
  }

  function metricsText() {
    const m = state.metrics;
    if (!m.viewport) return '—';
    return m.viewport + ' · ' + m.boxes + ' 盒 · ' + m.style + '/' + m.layout + '/' + m.paint + ' ms';
  }

  /* ---------------- 引擎更新 ---------------- */

  function updateAddress(engine) {
    const input = $('url');
    if (!input) return;
    const lock = $('scheme-badge');
    lock.classList.remove('insecure', 'internal');
    lock.setAttribute('aria-label', '查看连接信息与网站权限');
    if (state.mode === 'settings') {
      const tab = activeTab();
      if (document.activeElement !== input) input.value = tab ? tab.url : 'aurora://settings';
      lock.title = '内置页面';
      return;
    }
    const isHome = state.mode === 'home' || engine.url === 'about:start';
    if (document.activeElement !== input) {
      input.value = isHome ? '' : engine.url;
    }
    // 图标只跟随真实协议：http:// 站点（包括路由器等内网地址）绝不显示为安全连接
    if (/^https:/i.test(engine.url)) lock.title = '连接是安全的（HTTPS）· 点击查看网站权限';
    else if (/^http:/i.test(engine.url)) { lock.classList.add('insecure'); lock.title = '连接不安全（HTTP，未加密）· 点击查看网站权限'; }
    else { lock.classList.add('internal'); lock.title = 'Aurora 内置页面'; }
  }

  function pageInfo() {
    const url = state.mode === 'page' ? String(currentEngine().url || '') : '';
    if (/^https:/i.test(url)) {
      return { url: url, secure: true, title: '连接是安全的',
        desc: '此页面通过 HTTPS 加密传输，你与网站之间往来的内容不易被窃取或篡改。' };
    }
    if (/^http:/i.test(url)) {
      return { url: url, secure: false, title: '连接不安全',
        desc: '此页面使用 HTTP，传输内容没有加密。请不要在此页面输入密码等敏感信息。' };
    }
    return { url: '', secure: null, title: 'Aurora 内置页面', desc: '起始页与设置页保存在本机，不经过网络。' };
  }

  /** 地址栏锁图标弹窗：连接状态 + 当前站点的权限（询问 / 允许 / 阻止） */
  function openPageInfo(anchor) {
    togglePopover(anchor, 'page-info', function (pop) {
      const info = pageInfo();
      const key = info.url ? normalizeSiteOrigin(info.url) : '';
      pop.appendChild(el('div', 'pop-title', key ? hostOf(key) : 'Aurora'));
      const stateLine = el('div', 'pi-state' + (info.secure == null ? '' : info.secure ? ' secure' : ' insecure'));
      stateLine.appendChild(el('span', 'pi-dot'));
      stateLine.appendChild(el('span', null, info.title));
      pop.appendChild(stateLine);
      pop.appendChild(el('div', 'pi-desc', info.desc));
      if (!key) return;
      pop.appendChild(el('div', 'pop-sep'));
      const entry = getSitePermissions()[key];
      SITE_PERMISSIONS.forEach(function (permission) {
        const value = (entry && entry[permission]) || 'ask';
        const row = el('div', 'pop-row');
        row.appendChild(el('span', 'k', SITE_PERMISSION_LABELS[permission]));
        const chip = el('button', 'pi-perm state-' + value,
          value === 'ask' ? '每次询问' : value === 'allow' ? '已允许' : '已阻止');
        chip.type = 'button';
        chip.title = '点击切换：询问 / 允许 / 阻止';
        chip.addEventListener('click', function () {
          const order = ['ask', 'allow', 'block'];
          setSitePermission(key, permission, order[(order.indexOf(value) + 1) % order.length]);
          closePopover();
          openPageInfo(anchor);
        });
        row.appendChild(chip);
        pop.appendChild(row);
      });
      const all = el('button', 'btn pi-more', '所有网站的权限');
      all.type = 'button';
      all.addEventListener('click', function () {
        closePopover();
        openSettingsPage('permissions');
      });
      pop.appendChild(all);
    });
  }

  function updateNav(engine) {
    const back = $('btn-back');
    const forward = $('btn-forward');
    if (!back || !forward) return;
    if (state.mode === 'settings') {
      const tab = activeTab();
      back.disabled = !tab || !tab.settingsHistory || tab.settingsIndex <= 0;
      forward.disabled = !tab || !tab.settingsHistory || tab.settingsIndex >= tab.settingsHistory.length - 1;
      return;
    }
    back.disabled = state.mode === 'home' || !engine.canGoBack();
    forward.disabled = state.mode === 'home' || !engine.canGoForward();
  }

  function updateMetrics(engine) {
    const target = engine || state.engine;
    if (!target) return;
    const stats = target.stats || { style: 0, layout: 0, paint: 0, boxes: 0, nodes: 0 };
    state.metrics = {
      viewport: target.viewport.width + '×' + target.viewport.height,
      style: stats.style.toFixed(1),
      layout: stats.layout.toFixed(1),
      paint: stats.paint.toFixed(1),
      boxes: stats.boxes,
      nodes: stats.nodes
    };
    const node = $('tb-metrics');
    if (node) node.textContent = metricsText();
  }

  function handleUpdate(engine, opts) {
    // light：渐进首屏的静态预渲染，只更新地址栏等轻量 UI，
    // 耗时的 DOM 树 / 样式面板留给脚本沙箱结果回来后的完整更新
    const light = !!(opts && opts.light);
    if (!light) applyAdblock(engine);
    const active = engine === state.engine;

    // 后台标签异步加载完成时，只更新它自己的标题与历史记录；
    // 地址栏、开发者工具等共享 UI 要等切回该标签时再刷新
    if (!active) {
      syncTabMeta(tabOfEngine(engine), engine);
      if (!light) recordVisit(engine);
      return;
    }

    if (state.mode === 'home') {
      // 直接调用 engine.navigate（自检或外部脚本）不经过地址栏流程，
      // 用「是否是新文档」决定要不要退出起始页：
      // 新文档才切换；回到起始页后旧文档迟到的图片/样式回调则直接忽略，
      // 避免又把用户拉回上一个页面
      if (!light && engine.doc && state.docRef !== engine.doc) {
        hideHome();
      } else {
        return;
      }
    }

    syncTabMeta(tabOfEngine(engine), engine);
    if (!light) recordVisit(engine);

    updateAddress(engine);
    updateNav(engine);
    updateMetrics(engine);
    updateStarState();

    if (engine.url === 'about:start') {
      // 内核标签回到了 about:start（内置页里的「Aurora 内核」链接等）。原生外壳下起始页是
      // 独立标签：交给外壳打开，地址栏与标签名才会跟着回到起始页，而不是停在之前的网站。
      if (global.__auroraKernelMode && shellOwnsSurfaces()) {
        showHome(true);
        global.AuroraShell.navigate('aurora://start/');
        return;
      }
      showHome(true);
    }

    if (!light && state.docRef !== engine.doc) {
      state.docRef = engine.doc;
      state.selectedLine = null;
      rebuildDomTree(engine);
      $('console-list').innerHTML = '';
      state.logsLen = 0;
      (engine.logs || []).forEach(renderLogLine);
      updateStylePanel(engine);
      evaluateFallbackBanner(engine);
      // 访问过的网站自动登记权限记录（默认“询问”），可在锁图标与设置里查看、修改
      if (/^https?:/i.test(engine.url)) addSitePermission(engine.url);
      notifyAISurface();
    }

    updateInfo(engine);
    if (!light) updateStylePanel(engine);
    document.title = (engine.title || 'Aurora') + ' · Aurora 内核';

    // 自研加载真实网页完成：把真实 URL 同步给原生外壳（地址栏显示 + 回退目标）
    if (!light && /^https?:\/\//i.test(engine.url) && global.AuroraShell && typeof global.AuroraShell.urlSync === 'function') {
      global.AuroraShell.urlSync(engine.url);
    }
  }

  function showProgress() {
    $('progress').classList.add('loading');
    if (state.progressTimer) clearTimeout(state.progressTimer);
    state.progressTimer = setTimeout(hideProgress, 8000);
  }

  function hideProgress() {
    $('progress').classList.remove('loading');
    if (state.progressTimer) {
      clearTimeout(state.progressTimer);
      state.progressTimer = null;
    }
  }

  /* ---------------- 热键 ---------------- */

  function handleGlobalHotkeys(e) {
    if (state.modal) {
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
      if (e.key === 'Tab') {
        const focusable = state.modal.dialog.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])');
        if (!focusable.length) { e.preventDefault(); state.modal.dialog.focus(); return; }
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === state.modal.dialog)) {
          e.preventDefault(); last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault(); first.focus();
        }
      }
      return;
    }
    if (e.key === 'Escape') {
      if (state.pop) { closePopover(); return; }
      if (document.activeElement === $('url')) $('url').blur();
    }
    const meta = e.metaKey || e.ctrlKey;
    if (!meta) return;
    const key = e.key.toLowerCase();
    if (key === 'l') {
      e.preventDefault();
      $('url').focus();
      $('url').select();
    } else if (key === 'd') {
      e.preventDefault();
      toggleBookmark();
    } else if (key === 'r') {
      e.preventDefault();
      reload();
    } else if (key === 'i' && e.shiftKey) {
      e.preventDefault();
      toggleDevTools();
    } else if (key === 't') {
      e.preventDefault();
      createTab(true);
    } else if (key === ',') {
      e.preventDefault();
      openSettings('appearance');
    } else if (key === 'w') {
      e.preventDefault();
      if (state.activeTabId) closeTab(state.activeTabId);
    } else if (e.key === '[') {
      e.preventDefault();
      if (state.mode === 'settings') settingsBack();
      else currentEngine().goBack();
    } else if (e.key === ']') {
      e.preventDefault();
      if (state.mode === 'settings') settingsForward();
      else currentEngine().goForward();
    }
  }

  /* ---------------- 控制台 ---------------- */

  function handleLog(entry, engine) {
    // 后台标签的日志先留在各自引擎的 logs 里，切回该标签时再回放到控制台
    if (engine && engine !== state.engine) return;
    if (state.logsLen === 0) $('console-list').innerHTML = '';
    renderLogLine(entry);
    state.logsLen++;
    updateInfo(engine || currentEngine());
  }

  function renderLogLine(entry) {
    const list = $('console-list');
    if (!list) return;
    const line = el('div', 'console-line' + (entry.level === 'warn' ? ' warn' : entry.level === 'error' ? ' error' : ''));
    line.appendChild(el('span', 't', entry.time.toLocaleTimeString('zh-CN', { hour12: false })));
    line.appendChild(el('span', 'm', entry.message));
    list.appendChild(line);
    while (list.children.length > 200) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
  }

  /* ---------------- 引擎信息 ---------------- */

  function updateInfo(engine) {
    const stats = engine.stats || { nodes: 0, boxes: 0, rules: 0, style: 0, layout: 0, paint: 0 };
    const cards = [
      ['DOM 节点', stats.nodes, ''],
      ['布局盒', stats.boxes, ''],
      ['样式规则', stats.rules, ''],
      ['样式计算', (stats.style || 0).toFixed(1), 'ms'],
      ['布局', (stats.layout || 0).toFixed(1), 'ms'],
      ['绘制', (stats.paint || 0).toFixed(1), 'ms'],
      ['绘制带', stats.paintBands || 1, ''],
      ['首带', (stats.paintFirstBandMs || 0).toFixed(1), 'ms'],
      ['分步总耗时', (stats.paintTotalMs || 0).toFixed(1), 'ms'],
      ['性能档位', engine.perf ? engine.perf.tier : 'balanced', ''],
      ['文档高度', Math.round(engine.docHeight || 0), 'px'],
      ['滚动位置', Math.round(engine.scrollY || 0), 'px']
    ];
    let html = '<div class="info-grid">';
    cards.forEach(function (c) {
      html += '<div class="info-card"><div class="label">' + c[0] + '</div><div class="value">' +
        c[1] + '<small>' + c[2] + '</small></div></div>';
    });
    html += '</div>';
    html += '<div class="info-note">' +
      '内核流水线：HTML 解析 → 选择器匹配 / 层叠 → 盒树布局 → Canvas 绘制。' +
      '站点脚本先在隐藏沙箱中执行，再把稳定后的 DOM 交给内核；' +
      '已支持 <code>CSS Grid（含 grid-template-areas）</code>、<code>::before / ::after</code>、' +
      '<code>@font-face</code>、声明式 <code>Shadow DOM</code> 与 <code>srcset</code> 图片。' +
      '在左侧画布中悬停、点击链接、滚轮滚动、聚焦输入框均可交互。' +
      '</div>';
    $('info-panel').innerHTML = html;
  }

  /* ---------------- DOM 树 ---------------- */

  function rebuildDomTree(engine) {
    const container = $('dom-tree');
    container.innerHTML = '';
    if (!engine.doc) {
      container.innerHTML = '<div class="style-empty">暂无文档</div>';
      return;
    }
    const root = engine.doc.documentElement;
    if (!root) return;
    container.appendChild(createDomNode(root, 0));
  }

  function createDomNode(node, depth) {
    const wrapper = el('div', 'dom-node');
    const line = el('div', 'dom-line');
    wrapper.appendChild(line);

    const caret = el('span', 'dom-caret');

    if (node.nodeType === 1) {
      const hasChildren = node.children && node.children.length > 0;
      caret.textContent = hasChildren ? '▾' : '•';
      if (!hasChildren) caret.classList.add('empty');
      line.appendChild(caret);

      const open = el('span');
      open.innerHTML = '&lt;<span class="tag-name">' + node.tagName.toLowerCase() + '</span>';
      line.appendChild(open);

      const attrs = node.attributes || {};
      const keys = Object.keys(attrs).slice(0, 4);
      keys.forEach(function (k) {
        line.appendChild(el('span', 'attr-name', ' ' + k));
        if (attrs[k] !== '') line.appendChild(el('span', 'attr-val', '="' + truncate(attrs[k], 42) + '"'));
      });
      if (Object.keys(attrs).length > 4) line.appendChild(el('span', 'attr-name', ' …'));
      const close = el('span');
      close.innerHTML = '&gt;';
      line.appendChild(close);

      if (hasChildren) {
        const children = el('div', 'dom-children');
        if (depth >= 4) children.classList.add('collapsed');
        for (let i = 0; i < node.children.length; i++) {
          const child = node.children[i];
          if (child.nodeType === 8) continue;
          children.appendChild(createDomNode(child, depth + 1));
        }
        wrapper.appendChild(children);

        caret.addEventListener('click', function (e) {
          e.stopPropagation();
          const collapsed = children.classList.toggle('collapsed');
          caret.textContent = collapsed ? '▸' : '▾';
        });
      }

      line.addEventListener('click', function () { selectInTree(node, line); });
    } else if (node.nodeType === 3) {
      caret.classList.add('empty');
      line.appendChild(caret);
      line.appendChild(el('span', 'dom-text', truncate(String(node.data || '').trim(), 70) || ' '));
      line.addEventListener('click', function () { selectInTree(node.parent, line); });
    } else {
      return wrapper;
    }

    return wrapper;
  }

  function truncate(str, len) {
    const s = String(str).replace(/\s+/g, ' ').trim();
    return s.length > len ? s.slice(0, len) + '…' : s;
  }

  function selectInTree(node, line) {
    if (!node || node.nodeType !== 1) return;
    const engine = state.engine;
    engine.selectElement(node);
    const previous = document.querySelector('.dom-line.selected');
    if (previous) previous.classList.remove('selected');
    if (line) line.classList.add('selected');
    state.selectedLine = line;
    updateStylePanel(engine);
  }

  /* ---------------- 样式面板 ---------------- */

  function updateStylePanel(engine) {
    const panel = $('style-panel');
    const node = engine.selectedElement;
    if (!node || !node._style) {
      panel.innerHTML = '<div class="style-empty">在 DOM 树中选择一个元素，或在画布中点击元素后再查看。</div>';
      return;
    }
    const style = node._style;
    const box = node._box;

    let html = '';
    html += '<div class="style-section"><h4>所选元素</h4>';
    html += '<div class="style-row"><span class="k">tag</span><span class="v">' + node.tagName.toLowerCase() + '</span></div>';
    if (node.attributes.id) html += '<div class="style-row"><span class="k">id</span><span class="v">' + node.attributes.id + '</span></div>';
    if (node.classes.length) html += '<div class="style-row"><span class="k">class</span><span class="v">' + node.classes.join(' ') + '</span></div>';
    html += '</div>';

    if (box) {
      const b = box.border;
      const p = box.padding;
      const m = box.margin;
      html += '<div class="style-section"><h4>盒模型</h4><div class="boxmodel">';
      html += 'margin: <b>' + fmt(m.top) + '</b> <b>' + fmt(m.right) + '</b> <b>' + fmt(m.bottom) + '</b> <b>' + fmt(m.left) + '</b><br>';
      html += 'border: <b>' + fmt(b.top) + '</b> <b>' + fmt(b.right) + '</b> <b>' + fmt(b.bottom) + '</b> <b>' + fmt(b.left) + '</b><br>';
      html += 'padding: <b>' + fmt(p.top) + '</b> <b>' + fmt(p.right) + '</b> <b>' + fmt(p.bottom) + '</b> <b>' + fmt(p.left) + '</b><br>';
      html += 'content: <b>' + Math.round(box.contentW) + ' × ' + Math.round(box.contentH) + '</b>';
      html += '</div></div>';
    }

    const props = [
      ['display', style.display],
      ['position', style.position],
      ['width', style.width || 'auto'],
      ['height', style.height || 'auto'],
      ['color', style.color],
      ['background', style.backgroundColor],
      ['font-size', style.fontSize + 'px'],
      ['font-weight', String(style.fontWeight)],
      ['line-height', style.lineHeight + 'px'],
      ['text-align', style.textAlign],
      ['flex-direction', style.flexDirection],
      ['justify-content', style.justifyContent],
      ['align-items', style.alignItems],
      ['flex-grow', String(style.flexGrow)],
      ['overflow', style.overflowX + ' / ' + style.overflowY],
      ['border-radius', style.borderRadius.tl],
      ['margin', [style.margin.top, style.margin.right, style.margin.bottom, style.margin.left].join(' ')],
      ['padding', [style.padding.top, style.padding.right, style.padding.bottom, style.padding.left].join(' ')]
    ];

    html += '<div class="style-section"><h4>计算样式</h4>';
    props.forEach(function (p) {
      html += '<div class="style-row"><span class="k">' + p[0] + '</span><span class="v">' + escapeHTML(String(p[1])) + '</span></div>';
    });
    html += '</div>';

    panel.innerHTML = html;
  }

  function fmt(n) { return Math.round(n * 10) / 10; }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- 开发者工具 ---------------- */

  function bindDevTools() {
    const tabs = document.querySelectorAll('.dt-tab');
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        tabs.forEach(function (t) { t.classList.remove('active'); });
        tab.classList.add('active');
        document.querySelectorAll('.dt-pane').forEach(function (pane) {
          pane.classList.toggle('active', pane.getAttribute('data-pane') === tab.getAttribute('data-tab'));
        });
      });
    });
    $('dt-close').addEventListener('click', function () { toggleDevTools(false); });
  }

  function toggleDevTools(force) {
    const panel = $('devtools');
    const shouldShow = force == null ? panel.classList.contains('hidden') : force;
    panel.classList.toggle('hidden', !shouldShow);
    setTimeout(applyViewport, 280);
  }

  /* ---------------- 通知标记 ---------------- */

  function renderBell() {
    const dot = $('bell-dot');
    if (dot) dot.classList.toggle('hidden', !state.notifications.length);
  }

  /* ---------------- 远端内容（失败则用默认） ---------------- */

  function loadRemoteBits() {
    fetchJSON('https://fw.iikjz.com/notifications.json', 2200).then(function (list) {
      if (Array.isArray(list) && list.length) {
        state.notifications = list.map(normalizeNotification);
        renderBell();
      }
    }, function () { /* 使用默认通知 */ });

    fetchJSON('https://fw.iikjz.com/services.json', 2200).then(function (list) {
      if (!Array.isArray(list) || !list.length) return;
      // 图标一律用本地图标（按名称 / 域名匹配），远端下发的字符图标不再使用
      state.services = list.map(function (item) {
        return { name: item.name || '服务', url: item.url || '' };
      });
      renderServices();
    }, function () { /* 使用默认服务 */ });

    fetchJSON('https://fw.iikjz.com/widgets.json', 2200).then(function (list) {
      if (!Array.isArray(list) || !list.length) return;
      state.quick = list.map(function (item) {
        return { name: item.name || '入口', glyph: item.glyph || item.icon || initialOf(item.name), url: item.url || '' };
      });
      renderQuick();
    }, function () { /* 使用默认快捷入口 */ });
  }

  /* ---------------- 首页天气（真实数据） ---------------- */

  // WMO 天气代码 → 中文描述（Open-Meteo 使用 WMO 4677 编码）
  const WEATHER_CODES = {
    0: '晴', 1: '晴间多云', 2: '多云', 3: '阴',
    45: '雾', 48: '雾凇',
    51: '小毛雨', 53: '毛雨', 55: '大毛雨', 56: '冻毛雨', 57: '冻毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '强阵雨', 82: '暴雨', 85: '阵雪', 86: '强阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷雨伴冰雹'
  };

  function weatherLabel(code) {
    return Object.prototype.hasOwnProperty.call(WEATHER_CODES, code) ? WEATHER_CODES[code] : '未知';
  }

  function renderWeather(data) {
    const box = $('weather');
    if (!box || !data || data.temp == null) return;
    const b = box.querySelector('b');
    const span = box.querySelector('span');
    if (b) b.textContent = Math.round(data.temp) + '°';
    if (span) {
      const label = weatherLabel(data.code);
      span.textContent = data.city ? label + ' · ' + data.city : label;
    }
    box.title = '实时天气' + (data.humidity != null ? ' · 湿度 ' + Math.round(data.humidity) + '%' : '') +
      (data.time ? ' · 更新于 ' + new Date(data.time).toLocaleTimeString() : '');
  }

  function renderWeatherHint(text) {
    const box = $('weather');
    if (!box) return;
    const span = box.querySelector('span');
    if (span) span.textContent = text;
  }

  /** 天气：先用本地缓存立刻显示，再异步换成实时数据 */
  function initWeather() {
    const box = $('weather');
    if (box) box.addEventListener('click', function () { box.classList.remove('failed'); refreshWeather(true); });
    const cached = STORAGE.get('aurora3.weather', null);
    if (cached && cached.temp != null) {
      renderWeather(cached);
      if (Date.now() - (cached.time || 0) < 30 * 60 * 1000) return;
    }
    refreshWeather();
    setInterval(function () { refreshWeather(); }, 30 * 60 * 1000);
  }

  function refreshWeather(force) {
    const box = $('weather');
    if (box) { box.classList.remove('failed'); renderWeatherHint('获取中…'); }
    return locateWeatherCity(force).then(function (loc) {
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat +
        '&longitude=' + loc.lon +
        '&current=temperature_2m,relative_humidity_2m,weather_code&timezone=auto';
      const cityName = localizeCityName(loc.city);
      return Promise.all([fetchJSON(url, 6000), cityName]).then(function (out) {
        const res = out[0];
        const city = out[1] || loc.city;
        const cur = res && res.current;
        if (!cur || cur.temperature_2m == null) throw new Error('weather payload');
        const data = {
          temp: cur.temperature_2m,
          code: cur.weather_code,
          humidity: cur.relative_humidity_2m,
          city: city,
          time: Date.now()
        };
        STORAGE.set('aurora3.weather', data);
        renderWeather(data);
        if (loc.source === 'fallback' && box) {
          box.classList.add('failed');
          renderWeatherHint('定位失败，点击重试');
        }
        if (box) box.title = 'IP 大致位置 · ' + loc.source + ' · 点击刷新';
      });
    }).catch(function () {
      const cached = STORAGE.get('aurora3.weather', null);
      if (cached && cached.temp != null) renderWeather(cached);
      if (box) { box.classList.add('failed'); renderWeatherHint('获取失败，点击重试'); }
    });
  }

  /** 把英文城市名换成中文（Open-Meteo 地名库支持 language=zh），失败则原样返回 */
  function localizeCityName(name) {
    if (!name || /[\u4e00-\u9fa5]/.test(name)) return Promise.resolve(name);
    return fetchJSON('https://geocoding-api.open-meteo.com/v1/search?name=' +
      encodeURIComponent(name) + '&language=zh&count=1', 4000).then(function (j) {
      const first = j && j.results && j.results[0];
      if (!first || !first.name) return name;
      // "石家庄市" → "石家庄"，保留两字以上的地名
      return first.name.length > 2 ? first.name.replace(/市$/, '') : first.name;
    }, function () { return name; });
  }

  /** 定位：自定义城市 > GPS（自动模式）> 多源 IP > 北京；缓存随定位模式失效。 */
  function locateWeatherCity(force) {
    const mode = state.settings.geoMode || 'auto';
    if (mode === 'city' && state.settings.geoCity && validCoords(state.settings.geoCity.lat, state.settings.geoCity.lon)) {
      const city = state.settings.geoCity;
      return Promise.resolve({ lat: city.lat, lon: city.lon, city: city.name || '', source: 'city', mode: mode, time: Date.now() });
    }
    const cached = STORAGE.get('aurora3.geo', null);
    const cacheTTL = cached && cached.source === 'fallback' ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    if (!force && cached && cached.mode === mode && validCoords(cached.lat, cached.lon) && cached.time
        && Date.now() - cached.time < cacheTTL) return Promise.resolve(cached);
    const sources = [
      ['ipapi.co', 'https://ipapi.co/json/', function (j) {
        return { lat: j.latitude, lon: j.longitude, city: j.city || j.region || '', region: j.region || '' };
      }],
      ['ipwho.is', 'https://ipwho.is/', function (j) {
        if (!j || j.success === false) throw new Error('ipwho');
        return { lat: j.latitude, lon: j.longitude, city: j.city || j.region || '', region: j.region || '' };
      }],
      ['ipinfo.io', 'https://ipinfo.io/json', function (j) {
        const parts = String((j && j.loc) || '').split(',');
        return { lat: Number(parts[0]), lon: Number(parts[1]), city: j.city || j.region || '', region: j.region || '' };
      }]
    ];
    if (typeof window.__auroraNativeFetchResolve === 'function') {
      sources.push(['ip.useragentinfo.com', 'https://ip.useragentinfo.com/json', function (j) {
        return { city: j.city || j.province || j.region || '', region: j.province || '' };
      }]);
      sources.push(['pconline', 'https://whois.pconline.com.cn/ipJson.jsp?json=true', function (j) {
        return { lat: Number(j.lat), lon: Number(j.lng), city: j.city || j.pro || j.addr || '', region: j.pro || '' };
      }]);
    }
    const deadline = Date.now() + 8000;
    let ipChain = Promise.reject(new Error('no source'));
    sources.forEach(function (source) {
      ipChain = ipChain.catch(function () {
        const remaining = deadline - Date.now();
        if (remaining < 150) throw new Error('location budget');
        return fetchJSON(source[1], Math.min(3500, remaining)).then(function (j) {
          if (!j || j.error) throw new Error(source[0]);
          const loc = source[2](j);
          const geoBudget = deadline - Date.now();
          if (!validCoords(loc.lat, loc.lon) && geoBudget < 150) throw new Error('location budget');
          const withCoords = validCoords(loc.lat, loc.lon) ? Promise.resolve(loc)
            : (loc.city ? geocodeCity(loc.city, Math.min(3500, geoBudget)) : Promise.reject(new Error('no coordinates')));
          return withCoords.then(function (resolved) {
            return Object.assign({}, resolved, { source: source[0], time: Date.now() });
          });
        });
      });
    });
    const chain = mode === 'ip' ? ipChain : locateByGps().then(reverseCityName).catch(function () { return ipChain; });
    return chain.then(function (loc) {
      loc.mode = mode;
      loc.time = Date.now();
      if (!loc.source) loc.source = 'gps';
      STORAGE.set('aurora3.geo', loc);
      return loc;
    }, function () {
      // 定位失败不永久缓存北京；同模式的旧定位在 24 小时内仍可使用。
      if (cached && cached.mode === mode && validCoords(cached.lat, cached.lon)
          && Date.now() - (cached.time || 0) < 24 * 3600 * 1000)
        return Object.assign({}, cached, { source: 'fallback' });
      const fallback = { lat: 39.9042, lon: 116.4074, city: '北京', region: '', source: 'fallback', mode: mode, time: Date.now() };
      STORAGE.set('aurora3.geo', fallback);
      return fallback;
    });
  }

  function locateByGps() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) { reject(new Error('no geolocation')); return; }
      navigator.geolocation.getCurrentPosition(function (pos) {
        resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude, city: '' });
      }, function () { reject(new Error('geolocation denied')); },
        { timeout: 5000, maximumAge: 10 * 60 * 1000 });
    });
  }

  /** GPS 坐标不带地名：免费反查中文城市名，失败则留空。 */
  function reverseCityName(loc) {
    return fetchJSON('https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' +
      loc.lat + '&longitude=' + loc.lon + '&localityLanguage=zh', 4000).then(function (j) {
      const name = j && (j.city || j.locality || j.principalSubdivision);
      return { lat: loc.lat, lon: loc.lon, city: name || '' };
    }, function () { return loc; });
  }

  function validCoords(lat, lon) {
    return typeof lat === 'number' && Number.isFinite(lat) && typeof lon === 'number' && Number.isFinite(lon)
      && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  function geocodeCity(city, timeout) {
    return fetchJSON('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) +
      '&language=zh&count=1', timeout || 3500).then(function (j) {
      const first = j && j.results && j.results[0];
      if (!first || !validCoords(first.latitude, first.longitude)) throw new Error('geocode');
      return { lat: first.latitude, lon: first.longitude, city: first.name || city };
    });
  }

  /* ---------------- 错误提示 ---------------- */

  function showError(message) {
    const overlay = $('error-overlay');
    overlay.textContent = message;
    overlay.classList.add('show');
    setTimeout(function () { overlay.classList.remove('show'); }, 6000);
  }

  /* ---------------- 对外 UI 适配（密码库等模块复用） ---------------- */

  global.AuroraUI = {
    openModal: openModal,
    closeModal: closeModal,
    el: el,
    toast: toast,
    autoSavePasswords: function () { return state.settings.autoSavePasswords !== false; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
