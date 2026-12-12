/*
 * Aurora 密码库：本地加密存储、主密码解锁、自动填充与保存提示。
 * 只处理 http(s) 源；主密码和明文密码不会离开本机。
 */
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AuroraPasswords = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const STORAGE_KEY = 'aurora3.vault';
  const ITERATIONS = 210000;
  const AUTO_LOCK_MS = 5 * 60 * 1000;
  const MIN_MASTER_LENGTH = 8;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  /* Windows 外壳会在文档创建前注入 DPAPI 解密后的载荷；写入时同步回存外壳，
     localStorage 仅作为非 Windows 环境与迁移期的回退。 */
  function savePayload(payload) {
    root.__AURORA_VAULT_PAYLOAD__ = payload;
    try {
      if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) { /* 配额或隐私模式受限时仅依赖外壳存储 */ }
    try {
      if (root.AuroraPlatform && typeof root.AuroraPlatform.saveVault === 'function') {
        root.AuroraPlatform.saveVault(JSON.stringify(payload));
      }
    } catch (e) { /* 非 Windows 外壳时忽略 */ }
  }

  /* ---------------- 编码与加密 ---------------- */

  function toBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return root.btoa(binary);
  }

  function fromBase64(text) {
    const binary = root.atob(String(text || ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function randomBytes(length) {
    const bytes = new Uint8Array(length);
    if (!root.crypto || !root.crypto.getRandomValues) throw new Error('crypto-unavailable');
    root.crypto.getRandomValues(bytes);
    return bytes;
  }

  function subtleCrypto() {
    const subtle = root.crypto && root.crypto.subtle;
    if (!subtle) throw new Error('crypto-unavailable');
    return subtle;
  }

  async function deriveKey(master, salt, iterations) {
    const subtle = subtleCrypto();
    const base = await subtle.importKey('raw', encoder.encode(master), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: iterations || ITERATIONS, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptJson(key, value) {
    const iv = randomBytes(12);
    const data = encoder.encode(JSON.stringify(value));
    const encrypted = await subtleCrypto().encrypt({ name: 'AES-GCM', iv: iv }, key, data);
    return { iv: toBase64(iv), data: toBase64(new Uint8Array(encrypted)) };
  }

  async function decryptJson(key, payload) {
    const plain = await subtleCrypto().decrypt(
      { name: 'AES-GCM', iv: fromBase64(payload.iv) },
      key,
      fromBase64(payload.data)
    );
    return JSON.parse(decoder.decode(plain));
  }

  /* ---------------- 数据规则 ---------------- */

  function normalizeOrigin(url) {
    try {
      const parsed = new URL(String(url || ''));
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.origin;
    } catch (e) {
      return '';
    }
  }

  function originLabel(origin) {
    try { return new URL(origin).host || origin; } catch (e) { return origin || ''; }
  }

  function normalizeEntry(input) {
    const origin = normalizeOrigin(input && input.origin);
    if (!origin) throw new Error('invalid-origin');
    const username = String(input.username == null ? '' : input.username);
    const password = String(input.password == null ? '' : input.password);
    if (!password) throw new Error('empty-password');
    return {
      id: input.id ? String(input.id) : randomId(),
      name: String(input.name || '').trim() || originLabel(origin),
      origin: origin,
      username: username,
      password: password,
      note: String(input.note || ''),
      updatedAt: Date.now()
    };
  }

  function randomId() {
    const bytes = randomBytes(12);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
    return out;
  }

  function generatePassword(length) {
    const size = Math.max(12, Math.min(64, Number(length) || 20));
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';
    const bytes = randomBytes(size);
    let out = '';
    for (let i = 0; i < size; i++) out += alphabet[bytes[i] % alphabet.length];
    return out;
  }

  /* ---------------- 密码库 ---------------- */

  class Vault {
    constructor() {
      this.key = null;
      this.entries = [];
      this.lockTimer = null;
      this.listeners = [];
    }

    get payload() {
      try {
        const injected = root.__AURORA_VAULT_PAYLOAD__;
        if (injected) return typeof injected === 'string' ? JSON.parse(injected) : injected;
        const raw = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (e) { return null; }
    }

    hasVault() { return !!this.payload; }
    isUnlocked() { return !!this.key; }

    /** 设备密钥模式：密钥由本机自动生成并随载荷一起加密保存，无需牢记主密码。 */
    isDeviceVault() {
      const payload = this.payload;
      return !!payload && payload.mode === 'device' && !!payload.key;
    }

    onChange(listener) { if (this.listeners.indexOf(listener) < 0) this.listeners.push(listener); }
    offChange(listener) { const i = this.listeners.indexOf(listener); if (i >= 0) this.listeners.splice(i, 1); }
    emit() { this.listeners.slice().forEach(function (listener) { try { listener(); } catch (e) { /* ignore */ } }); }

    touch() {
      clearTimeout(this.lockTimer);
      const self = this;
      this.lockTimer = setTimeout(function () { self.lock(); }, AUTO_LOCK_MS);
      // Node 单测中不要让自动锁定定时器阻止进程退出。
      if (this.lockTimer && typeof this.lockTimer.unref === 'function') this.lockTimer.unref();
    }

    lock() {
      if (!this.key) return;
      this.key = null;
      this.entries = [];
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
      this.emit();
    }

    async create(master) {
      if (this.hasVault()) throw new Error('vault-exists');
      if (String(master || '').length < MIN_MASTER_LENGTH) throw new Error('weak-master');
      const salt = randomBytes(16);
      const key = await deriveKey(master, salt, ITERATIONS);
      const encrypted = await encryptJson(key, { entries: [] });
      const payload = {
        version: 1,
        kdf: 'PBKDF2-SHA256',
        iterations: ITERATIONS,
        salt: toBase64(salt),
        iv: encrypted.iv,
        data: encrypted.data,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      savePayload(payload);
      this.key = key;
      this.entries = [];
      this.touch();
      this.emit();
    }

    async unlock(master) {
      const payload = this.payload;
      if (!payload) throw new Error('vault-missing');
      const key = await deriveKey(master, fromBase64(payload.salt), payload.iterations || ITERATIONS);
      let decrypted;
      try {
        decrypted = await decryptJson(key, payload);
      } catch (e) {
        throw new Error('invalid-master');
      }
      this.key = key;
      this.entries = Array.isArray(decrypted.entries) ? decrypted.entries : [];
      this.touch();
      this.emit();
    }

    /**
     * 创建设备密钥密码库：随机生成 256 位密钥，条目用 AES-GCM 加密，
     * 密钥随载荷保存（Windows 外壳会再用 DPAPI 包一层）。
     */
    async createDevice() {
      if (this.hasVault()) throw new Error('vault-exists');
      const raw = randomBytes(32);
      const key = await subtleCrypto().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      const encrypted = await encryptJson(key, { entries: [] });
      const payload = {
        version: 2,
        mode: 'device',
        algorithm: 'AES-GCM-256',
        key: toBase64(raw),
        iv: encrypted.iv,
        data: encrypted.data,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      savePayload(payload);
      this.key = key;
      this.entries = [];
      this.touch();
      this.emit();
    }

    /** 用本机保存的密钥解锁设备密码库；主密码库仍走 unlock(master)。 */
    async unlockDevice() {
      const payload = this.payload;
      if (!payload || payload.mode !== 'device' || !payload.key) throw new Error('vault-missing');
      let key;
      try {
        key = await subtleCrypto().importKey('raw', fromBase64(payload.key), 'AES-GCM', false, ['encrypt', 'decrypt']);
      } catch (e) {
        throw new Error('device-key-invalid');
      }
      let decrypted;
      try {
        decrypted = await decryptJson(key, payload);
      } catch (e) {
        throw new Error('device-key-invalid');
      }
      this.key = key;
      this.entries = Array.isArray(decrypted.entries) ? decrypted.entries : [];
      this.touch();
      this.emit();
    }

    /** 启动时静默解锁设备密码库；主密码库仍需要用户输入。 */
    async ensureUnlocked() {
      if (this.isUnlocked()) return true;
      if (!this.isDeviceVault()) return false;
      try {
        await this.unlockDevice();
        return true;
      } catch (e) {
        return false;
      }
    }

    async persist() {
      if (!this.key) throw new Error('vault-locked');
      const payload = this.payload;
      if (!payload) throw new Error('vault-missing');
      const encrypted = await encryptJson(this.key, { entries: this.entries });
      payload.iv = encrypted.iv;
      payload.data = encrypted.data;
      payload.updatedAt = Date.now();
      savePayload(payload);
      this.touch();
      this.emit();
    }

    list() {
      return this.entries.slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    }

    entriesFor(origin) {
      return this.entries.filter(function (entry) { return entry.origin === origin; });
    }

    find(origin, username) {
      const wanted = String(username == null ? '' : username);
      return this.entries.find(function (entry) {
        return entry.origin === origin && entry.username === wanted;
      }) || null;
    }

    async add(input) {
      const entry = normalizeEntry(input);
      this.entries.push(entry);
      await this.persist();
      return entry;
    }

    async update(id, input) {
      const index = this.entries.findIndex(function (entry) { return entry.id === id; });
      if (index < 0) throw new Error('entry-missing');
      const entry = normalizeEntry(Object.assign({}, this.entries[index], input, { id: id }));
      this.entries[index] = entry;
      await this.persist();
      return entry;
    }

    async remove(id) {
      const index = this.entries.findIndex(function (entry) { return entry.id === id; });
      if (index < 0) return;
      this.entries.splice(index, 1);
      await this.persist();
    }
  }

  const vault = new Vault();

  /* ---------------- 表单扫描与自动填充 ---------------- */

  function formsApi() {
    return root.Aurora && root.Aurora.Forms;
  }

  function typeOf(el) {
    return String((el && el.attributes && el.attributes.type) || 'text').toLowerCase();
  }

  function isPasswordField(el) {
    if (!el || el.tagName !== 'input' || typeOf(el) !== 'password') return false;
    const autocomplete = String((el.attributes && el.attributes.autocomplete) || '').toLowerCase();
    return autocomplete !== 'new-password';
  }

  function isUsernameField(el) {
    if (!el || el.tagName !== 'input') return false;
    const type = typeOf(el);
    return type === 'text' || type === 'email' || type === 'tel' || type === '' || type === 'search';
  }

  function walk(rootNode, visit) {
    if (!rootNode) return;
    if (rootNode.nodeType === 1) visit(rootNode);
    const children = rootNode.children || [];
    for (let i = 0; i < children.length; i++) {
      if (children[i] && (children[i].nodeType === 1 || children[i].nodeType === 9)) walk(children[i], visit);
    }
  }

  function loginForms(doc) {
    const F = formsApi();
    if (!F || !doc) return [];
    const seen = [];
    const forms = [];
    walk(doc, function (el) {
      if (!isPasswordField(el)) return;
      const form = F.formOwner(el, doc) || el;
      if (seen.indexOf(form) >= 0) return;
      seen.push(form);
      const controls = form === el ? [el] : F.formControls(form, doc);
      const passwords = controls.filter(isPasswordField);
      // 只识别登录表单：多个密码框通常是注册/改密表单，不自动填充也不提示保存。
      if (passwords.length !== 1) return;
      forms.push({ form: form, controls: controls, password: passwords[0] });
    });
    return forms;
  }

  function usernameFor(controls, passwordControl) {
    let fallback = null;
    for (let i = 0; i < controls.length; i++) {
      const control = controls[i];
      if (control === passwordControl) break;
      if (!isUsernameField(control)) continue;
      if (!fallback) fallback = control;
      const name = String((control.attributes && (control.attributes.name || control.attributes.id || control.attributes.autocomplete)) || '');
      if (/user|email|login|account|phone|mobile|mail|tel/i.test(name)) return control;
    }
    return fallback;
  }

  function fillForm(engine, info, entry) {
    const F = formsApi();
    if (!F || !info) return;
    const username = usernameFor(info.controls, info.password);
    if (username && entry.username) F.setTextValue(username, entry.username);
    F.setTextValue(info.password, entry.password);
    [username, info.password].forEach(function (control) {
      if (control && typeof engine.controlEdited === 'function') engine.controlEdited(control);
    });
    if (typeof engine.scheduleRefresh === 'function') engine.scheduleRefresh('password-autofill');
    if (engine.invalidation) engine.invalidation.request('paint', null, 'password-autofill');
  }

  function removeAutofillBar() {
    const existing = root.document && root.document.getElementById('pw-autofill');
    if (existing) existing.remove();
  }

  function showAutofillBar(entries, info, engine) {
    removeAutofillBar();
    const doc = root.document;
    if (!doc) return;
    const bar = doc.createElement('div');
    bar.id = 'pw-autofill';
    bar.className = 'pw-autofill';
    const label = doc.createElement('span');
    label.className = 'pw-autofill-label';
    label.textContent = '已保存 ' + entries.length + ' 个账号';
    bar.appendChild(label);
    entries.slice(0, 5).forEach(function (entry) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'pw-autofill-item';
      button.textContent = entry.username || entry.name || originLabel(entry.origin);
      button.addEventListener('click', function () {
        fillForm(engine, info, entry);
        removeAutofillBar();
        toast('已填充 ' + (entry.username || entry.name));
      });
      bar.appendChild(button);
    });
    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'pw-autofill-close';
    close.textContent = '×';
    close.title = '关闭';
    close.addEventListener('click', removeAutofillBar);
    bar.appendChild(close);
    doc.body.appendChild(bar);
    setTimeout(removeAutofillBar, 15000);
  }

  function handleDocumentReady(engine) {
    removeAutofillBar();
    if (!engine || !engine.doc || !vault.isUnlocked()) return;
    if (engine._active === false) return;
    const origin = normalizeOrigin(engine.url);
    if (!origin) return;
    const entries = vault.entriesFor(origin);
    if (!entries.length) return;
    const forms = loginForms(engine.doc);
    if (!forms.length) return;
    if (entries.length === 1) {
      fillForm(engine, forms[0], entries[0]);
      toast('已自动填充 ' + (entries[0].username || entries[0].name));
    } else {
      showAutofillBar(entries, forms[0], engine);
    }
  }

  function handleFormSubmit(payload) {
    if (!vault.isUnlocked() || !payload) return;
    const F = formsApi();
    if (!F) return;
    const engine = payload.engine;
    const origin = normalizeOrigin((engine && engine.url) || (payload.request && payload.request.url));
    if (!origin) return;
    const controls = payload.controls || [];
    const passwords = controls.filter(function (control) { return isPasswordField(control) && F.textValue(control); });
    if (passwords.length !== 1) return;
    const password = F.textValue(passwords[0]);
    if (!password) return;
    const usernameControl = usernameFor(controls, passwords[0]);
    const username = usernameControl ? F.textValue(usernameControl) : '';
    const existing = vault.find(origin, username);
    if (existing && existing.password === password) return;
    // 自动保存：登录提交后静默写入密码库；关闭后仍弹出确认框。
    if (!autoSaveEnabled()) {
      setTimeout(function () { showSavePrompt(origin, username, password, existing); }, 0);
      return;
    }
    const saved = existing
      ? vault.update(existing.id, { password: password, username: username })
      : vault.add({ origin: origin, username: username, password: password, name: originLabel(origin) });
    saved.then(function () {
      toast((existing ? '已更新「' : '已保存「') + originLabel(origin) + '」的登录信息');
    }, function () { /* 静默失败：仍可在设置页手动添加 */ });
  }

  function autoSaveEnabled() {
    const api = root.AuroraUI;
    if (api && typeof api.autoSavePasswords === 'function') return !!api.autoSavePasswords();
    return true;
  }

  /* ---------------- 界面 ---------------- */

  function ui() { return root.AuroraUI || null; }
  function make(tag, cls, text) {
    const node = root.document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function toast(message) { const api = ui(); if (api && api.toast) api.toast(message); }
  function closeModal() { const api = ui(); if (api && api.closeModal) api.closeModal(); }

  function field(label, input) {
    const wrap = make('label', 'pw-field');
    wrap.appendChild(make('span', 'pw-field-label', label));
    wrap.appendChild(input);
    return wrap;
  }

  function passwordInput(placeholder) {
    const input = make('input', 'txt');
    input.type = 'password';
    input.placeholder = placeholder || '';
    input.autocomplete = 'off';
    return input;
  }

  function copyText(text) {
    const value = String(text == null ? '' : text);
    if (!value) return;
    const done = function () { toast('已复制'); };
    try {
      if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
        root.navigator.clipboard.writeText(value).then(done, function () { fallbackCopy(value, done); });
        return;
      }
    } catch (e) { /* fall through */ }
    fallbackCopy(value, done);
  }

  function fallbackCopy(value, done) {
    try {
      const textarea = make('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      root.document.body.appendChild(textarea);
      textarea.select();
      root.document.execCommand('copy');
      textarea.remove();
      done();
    } catch (e) { toast('复制失败'); }
  }

  let managerState = { query: '', selectedId: null, editing: null };

  /**
   * 把密码库界面挂到任意容器：设置页与独立弹窗共用同一套视图。
   * 返回 dispose()，调用方在容器销毁前移除 vault 变更监听。
   */
  function buildPanel(host, options) {
    const opts = options || {};
    managerState = {
      query: '',
      selectedId: managerState.selectedId,
      editing: null,
      createMode: 'device',
      defaultOrigin: normalizeOrigin(opts.defaultOrigin) || ''
    };
    const render = function () {
      host.innerHTML = '';
      renderPanel(host, render);
    };
    vault.onChange(render);
    render();
    return function dispose() { vault.offChange(render); };
  }

  function renderPanel(host, rerender) {
    if (!vault.hasVault()) {
      host.appendChild(authView('create', rerender));
      return;
    }
    if (!vault.isUnlocked()) {
      host.appendChild(authView('unlock', rerender));
      return;
    }
    host.appendChild(managerView(rerender));
  }

  function openManager(defaultOrigin) {
    const api = ui();
    if (!api) return;
    const dialog = make('section', 'aurora-modal password-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = -1;

    const header = make('div', 'modal-head pw-head');
    const titleWrap = make('div');
    titleWrap.appendChild(make('h2', 'modal-title', '密码'));
    titleWrap.appendChild(make('div', 'modal-subtitle', '本地加密保存 · 主密码不会上传'));
    header.appendChild(titleWrap);
    const close = make('button', 'modal-close', '×');
    close.type = 'button';
    close.title = '关闭';
    close.addEventListener('click', closeModal);
    header.appendChild(close);
    dialog.appendChild(header);

    const host = make('div', 'pw-panel-host');
    dialog.appendChild(host);
    const dispose = buildPanel(host, { defaultOrigin: defaultOrigin });
    api.openModal('passwords', dialog, dialog, dispose);
  }

  function authView(mode, rerender) {
    const wrap = make('div', 'pw-auth');
    const device = vault.isDeviceVault();
    const deviceCreate = mode === 'create' && managerState.createMode !== 'master';

    if (deviceCreate) {
      wrap.appendChild(make('h3', 'pw-auth-title', '创建密码库'));
      wrap.appendChild(make('p', 'pw-auth-note',
        'Aurora 会在本机自动生成一把密钥，用它加密保存登录信息；密钥与密文一起保存在本地，Windows 外壳会再用 DPAPI 保护。无需牢记主密码。'));
      const error = make('div', 'pw-error');
      const submit = make('button', 'btn primary', '创建密码库');
      submit.type = 'button';
      wrap.appendChild(error);
      wrap.appendChild(submit);
      const alt = make('button', 'pw-auth-alt', '改用主密码保护');
      alt.type = 'button';
      alt.addEventListener('click', function () {
        managerState.createMode = 'master';
        rerender();
      });
      wrap.appendChild(alt);
      submit.addEventListener('click', async function () {
        error.textContent = '';
        submit.disabled = true;
        try {
          await vault.createDevice();
          rerender();
        } catch (e) {
          error.textContent = e && e.message === 'crypto-unavailable' ? '当前环境不支持加密存储' : '操作失败，请重试';
        } finally {
          submit.disabled = false;
        }
      });
      return wrap;
    }

    if (mode === 'unlock' && device) {
      wrap.appendChild(make('h3', 'pw-auth-title', '密码库已锁定'));
      wrap.appendChild(make('p', 'pw-auth-note',
        '使用保存在本机的密钥解锁。解锁后即可查看、填充和保存密码；5 分钟无操作会自动锁定。'));
      const error = make('div', 'pw-error');
      const submit = make('button', 'btn primary', '解锁');
      submit.type = 'button';
      wrap.appendChild(error);
      wrap.appendChild(submit);
      submit.addEventListener('click', async function () {
        error.textContent = '';
        submit.disabled = true;
        try {
          await vault.unlockDevice();
          rerender();
        } catch (e) {
          error.textContent = e && e.message === 'device-key-invalid' ? '本地密钥已失效，无法解密密码库' : '解锁失败，请重试';
        } finally {
          submit.disabled = false;
        }
      });
      return wrap;
    }

    const title = mode === 'create' ? '创建密码库' : '解锁密码库';
    wrap.appendChild(make('h3', 'pw-auth-title', title));
    wrap.appendChild(make('p', 'pw-auth-note',
      mode === 'create'
        ? '设置一个主密码。密码库使用 AES-GCM 加密保存在本地；忘记主密码将无法恢复。'
        : '输入主密码后即可查看、填充和保存密码。5 分钟无操作会自动锁定。'));
    const master = passwordInput(mode === 'create' ? '主密码（至少 8 位）' : '主密码');
    wrap.appendChild(field('主密码', master));
    let confirm = null;
    if (mode === 'create') {
      confirm = passwordInput('再次输入主密码');
      wrap.appendChild(field('确认主密码', confirm));
    }
    const error = make('div', 'pw-error');
    const submit = make('button', 'btn primary', mode === 'create' ? '创建密码库' : '解锁');
    submit.type = 'button';
    wrap.appendChild(error);
    wrap.appendChild(submit);
    if (mode === 'create') {
      const alt = make('button', 'pw-auth-alt', '改用设备密钥（推荐）');
      alt.type = 'button';
      alt.addEventListener('click', function () {
        managerState.createMode = 'device';
        rerender();
      });
      wrap.appendChild(alt);
    }
    const run = async function () {
      error.textContent = '';
      submit.disabled = true;
      try {
        if (mode === 'create') {
          if (master.value.length < MIN_MASTER_LENGTH) throw new Error('主密码至少需要 8 位');
          if (master.value !== confirm.value) throw new Error('两次输入的主密码不一致');
          await vault.create(master.value);
        } else {
          await vault.unlock(master.value);
        }
        rerender();
      } catch (e) {
        const code = e && e.message;
        error.textContent = code === 'invalid-master' ? '主密码不正确'
          : code === 'crypto-unavailable' ? '当前环境不支持加密存储'
          : code === 'weak-master' ? '主密码至少需要 8 位'
          : code === 'vault-exists' ? '密码库已存在'
          : '操作失败，请重试';
      } finally {
        submit.disabled = false;
      }
    };
    submit.addEventListener('click', run);
    master.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    if (confirm) confirm.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    setTimeout(function () { master.focus(); }, 30);
    return wrap;
  }

  function managerView(rerender) {
    const wrap = make('div', 'pw-manager');
    const toolbar = make('div', 'pw-toolbar');
    const search = make('input', 'txt pw-search');
    search.type = 'search';
    search.placeholder = '搜索网站、用户名或备注';
    search.value = managerState.query;
    toolbar.appendChild(search);
    const add = make('button', 'btn primary pw-add', '添加');
    add.type = 'button';
    toolbar.appendChild(add);
    const lock = make('button', 'btn pw-lock', '锁定');
    lock.type = 'button';
    lock.title = '立即锁定密码库';
    lock.addEventListener('click', function () { vault.lock(); });
    toolbar.appendChild(lock);
    wrap.appendChild(toolbar);

    const layout = make('div', 'pw-layout');
    const list = make('div', 'pw-list');
    const detail = make('div', 'pw-detail');
    layout.appendChild(list);
    layout.appendChild(detail);
    wrap.appendChild(layout);

    const selected = function () {
      return vault.list().find(function (entry) { return entry.id === managerState.selectedId; }) || null;
    };

    function renderList() {
      list.innerHTML = '';
      const query = managerState.query.trim().toLowerCase();
      const entries = vault.list().filter(function (entry) {
        if (!query) return true;
        return (entry.name + ' ' + entry.origin + ' ' + entry.username + ' ' + entry.note).toLowerCase().indexOf(query) >= 0;
      });
      if (!entries.length) {
        list.appendChild(make('div', 'pw-empty', vault.list().length ? '没有匹配的密码' : '密码库还是空的，点击“添加”创建第一条。'));
        return;
      }
      entries.forEach(function (entry) {
        const item = make('button', 'pw-item' + (entry.id === managerState.selectedId ? ' active' : ''));
        item.type = 'button';
        const badge = make('span', 'pw-badge', (entry.name || originLabel(entry.origin)).slice(0, 1).toUpperCase());
        const text = make('span', 'pw-item-text');
        text.appendChild(make('span', 'pw-item-name', entry.name || originLabel(entry.origin)));
        text.appendChild(make('span', 'pw-item-user', entry.username || originLabel(entry.origin)));
        item.appendChild(badge);
        item.appendChild(text);
        item.addEventListener('click', function () {
          managerState.selectedId = entry.id;
          managerState.editing = null;
          renderList();
          renderDetail();
        });
        list.appendChild(item);
      });
    }

    function actionButton(label, handler, cls) {
      const button = make('button', 'btn' + (cls ? ' ' + cls : ''), label);
      button.type = 'button';
      button.addEventListener('click', handler);
      return button;
    }

    function renderDetail() {
      detail.innerHTML = '';
      if (managerState.editing !== null) {
        detail.appendChild(editView(managerState.editing, rerender));
        return;
      }
      const entry = selected();
      if (!entry) {
        detail.appendChild(make('div', 'pw-empty pw-detail-empty', '选择左侧条目查看详情，或添加新的密码。'));
        return;
      }
      const head = make('div', 'pw-detail-head');
      head.appendChild(make('div', 'pw-detail-name', entry.name || originLabel(entry.origin)));
      head.appendChild(make('a', 'pw-detail-origin', originLabel(entry.origin)));
      head.lastChild.href = entry.origin;
      head.lastChild.target = '_blank';
      head.lastChild.rel = 'noopener noreferrer';
      detail.appendChild(head);

      const rows = make('div', 'pw-rows');
      const userRow = make('div', 'pw-row');
      userRow.appendChild(make('span', 'pw-row-label', '用户名'));
      userRow.appendChild(make('code', 'pw-row-value', entry.username || '—'));
      userRow.appendChild(actionButton('复制', function () { copyText(entry.username); }));
      rows.appendChild(userRow);

      const passRow = make('div', 'pw-row');
      passRow.appendChild(make('span', 'pw-row-label', '密码'));
      const passValue = make('code', 'pw-row-value pw-secret', '••••••••••••');
      passRow.appendChild(passValue);
      let visible = false;
      const eye = actionButton('显示', function () {
        visible = !visible;
        passValue.textContent = visible ? entry.password : '••••••••••••';
        eye.textContent = visible ? '隐藏' : '显示';
      });
      passRow.appendChild(eye);
      passRow.appendChild(actionButton('复制', function () { copyText(entry.password); }));
      rows.appendChild(passRow);

      if (entry.note) {
        const noteRow = make('div', 'pw-row');
        noteRow.appendChild(make('span', 'pw-row-label', '备注'));
        noteRow.appendChild(make('code', 'pw-row-value', entry.note));
        rows.appendChild(noteRow);
      }
      detail.appendChild(rows);

      const actions = make('div', 'pw-actions');
      actions.appendChild(actionButton('编辑', function () {
        managerState.editing = Object.assign({}, entry);
        renderDetail();
      }, 'primary'));
      actions.appendChild(actionButton('删除', async function () {
        if (!root.confirm('删除 ' + (entry.name || originLabel(entry.origin)) + ' 的密码？')) return;
        await vault.remove(entry.id);
        managerState.selectedId = null;
        rerender();
      }, 'danger'));
      detail.appendChild(actions);
    }

    function editView(entry, rerenderAll) {
      const form = make('form', 'pw-edit');
      const name = make('input', 'txt');
      name.value = entry.name || '';
      name.placeholder = '例如 GitHub';
      const origin = make('input', 'txt');
      origin.value = entry.origin || managerState.defaultOrigin || '';
      origin.placeholder = 'https://example.com';
      const username = make('input', 'txt');
      username.value = entry.username || '';
      username.placeholder = '用户名或邮箱';
      const password = passwordInput('密码');
      password.value = entry.password || '';
      const note = make('textarea', 'txt pw-note');
      note.value = entry.note || '';
      note.placeholder = '可选备注';
      form.appendChild(field('名称', name));
      form.appendChild(field('网站', origin));
      form.appendChild(field('用户名', username));
      const passField = field('密码', password);
      const generate = make('button', 'btn pw-generate', '生成');
      generate.type = 'button';
      generate.addEventListener('click', function () {
        password.value = generatePassword(20);
        password.type = 'text';
        show.type = 'button';
      });
      passField.appendChild(generate);
      const show = make('button', 'btn pw-generate', '显示');
      show.type = 'button';
      show.addEventListener('click', function () {
        const visible = password.type === 'text';
        password.type = visible ? 'password' : 'text';
        show.textContent = visible ? '显示' : '隐藏';
      });
      passField.appendChild(show);
      form.appendChild(passField);
      form.appendChild(field('备注', note));
      const error = make('div', 'pw-error');
      form.appendChild(error);
      const actions = make('div', 'pw-actions');
      const save = make('button', 'btn primary', '保存');
      save.type = 'submit';
      const cancel = actionButton('取消', function () {
        managerState.editing = null;
        renderDetail();
      });
      actions.appendChild(save);
      actions.appendChild(cancel);
      form.appendChild(actions);
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        error.textContent = '';
        save.disabled = true;
        try {
          const payload = {
            name: name.value,
            origin: origin.value,
            username: username.value,
            password: password.value,
            note: note.value
          };
          const saved = entry.id ? await vault.update(entry.id, payload) : await vault.add(payload);
          managerState.editing = null;
          managerState.selectedId = saved.id;
          rerenderAll();
        } catch (err) {
          const code = err && err.message;
          error.textContent = code === 'invalid-origin' ? '请输入 http(s) 网站地址'
            : code === 'empty-password' ? '密码不能为空'
            : '保存失败，请重试';
        } finally {
          save.disabled = false;
        }
      });
      setTimeout(function () { name.focus(); }, 20);
      return form;
    }

    search.addEventListener('input', function () {
      managerState.query = search.value;
      renderList();
    });
    add.addEventListener('click', function () {
      managerState.editing = { origin: managerState.defaultOrigin || '', name: '', username: '', password: '', note: '' };
      managerState.selectedId = null;
      renderList();
      renderDetail();
    });

    if (!managerState.selectedId) {
      const first = vault.list()[0];
      if (first) managerState.selectedId = first.id;
    }
    renderList();
    renderDetail();
    return wrap;
  }

  function showSavePrompt(origin, username, password, existing) {
    const api = ui();
    if (!api) return;
    const dialog = make('section', 'aurora-modal password-prompt');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = -1;
    const header = make('div', 'modal-head');
    const titleWrap = make('div');
    titleWrap.appendChild(make('h2', 'modal-title', existing ? '更新密码？' : '保存密码？'));
    titleWrap.appendChild(make('div', 'modal-subtitle', originLabel(origin)));
    header.appendChild(titleWrap);
    dialog.appendChild(header);

    const body = make('div', 'pw-prompt-body');
    const row = make('div', 'pw-prompt-row');
    row.appendChild(make('span', 'pw-row-label', '用户名'));
    row.appendChild(make('code', 'pw-row-value', username || '（空）'));
    body.appendChild(row);
    const passRow = make('div', 'pw-prompt-row');
    passRow.appendChild(make('span', 'pw-row-label', '密码'));
    passRow.appendChild(make('code', 'pw-row-value', '••••••••••••'));
    body.appendChild(passRow);
    body.appendChild(make('p', 'pw-prompt-note', existing ? '该网站已保存过账号，是否用新密码更新？' : '保存后可在此网站自动填充。'));
    dialog.appendChild(body);

    const actions = make('div', 'pw-actions');
    const save = make('button', 'btn primary', existing ? '更新' : '保存');
    save.type = 'button';
    const skip = make('button', 'btn', '暂不');
    skip.type = 'button';
    actions.appendChild(save);
    actions.appendChild(skip);
    dialog.appendChild(actions);
    save.addEventListener('click', async function () {
      save.disabled = true;
      try {
        if (existing) await vault.update(existing.id, { password: password, username: username });
        else await vault.add({ origin: origin, username: username, password: password, name: originLabel(origin) });
        closeModal();
        toast(existing ? '密码已更新' : '密码已保存');
      } catch (e) {
        save.disabled = false;
        toast('保存失败，请重试');
      }
    });
    skip.addEventListener('click', closeModal);
    api.openModal('password-save', dialog, save, null);
  }

  return {
    vault: vault,
    normalizeOrigin: normalizeOrigin,
    normalizeEntry: normalizeEntry,
    generatePassword: generatePassword,
    openManager: openManager,
    buildPanel: buildPanel,
    ensureUnlocked: function () { return vault.ensureUnlocked(); },
    handleDocumentReady: handleDocumentReady,
    handleFormSubmit: handleFormSubmit,
    MIN_MASTER_LENGTH: MIN_MASTER_LENGTH
  };
});