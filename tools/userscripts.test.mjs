import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const module = await import('../js/userscripts.js');
const U = module.default || globalThis.AuroraUserScripts;

class MemoryStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(index) { return Array.from(this.map.keys())[index] ?? null; }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(String(key), String(value)); }
  removeItem(key) { this.map.delete(String(key)); }
  clear() { this.map.clear(); }
}

function header(lines) {
  return ['// ==UserScript==', ...lines.map((line) => '// ' + line), '// ==/UserScript==', 'window.installed = true;'].join('\n');
}

beforeEach(() => { U.configureStorage(new MemoryStorage()); });

test('parses Tampermonkey metadata and rejects unusable headers', () => {
  const source = header([
    '@name Example helper', '@namespace aurora-tests', '@version 2.3.4', '@description Demo',
    '@match https://example.com/*', '@include https://*.example.org/path/*', '@exclude https://example.com/private/*',
    '@exclude-match https://example.com/admin/*', '@grant GM_setValue', '@grant GM_getValue', '@run-at document-start'
  ]);
  const meta = U.parseMetadata(source);
  assert.equal(meta.name, 'Example helper');
  assert.equal(meta.namespace, 'aurora-tests');
  assert.equal(meta.version, '2.3.4');
  assert.deepEqual(meta.matches, ['https://example.com/*']);
  assert.deepEqual(meta.includes, ['https://*.example.org/path/*']);
  assert.equal(meta.runAt, 'document-start');
  assert.equal(meta.grants.length, 2);
  assert.throws(() => U.parseMetadata('window.x = 1'), /missing-header/);
  assert.throws(() => U.parseMetadata(header(['@namespace only', '@match https://example.com/*'])), /missing-name/);
  assert.throws(() => U.parseMetadata(header(['@name No match'])), /missing-match/);
});

test('matches @match / @include / @exclude rules against real URLs', () => {
  assert.equal(U.matchPattern('*://*/*', 'https://example.com/a?x=1'), true);
  assert.equal(U.matchPattern('*://*/*', 'http://localhost:8000/'), true);
  assert.equal(U.matchPattern('https://*.example.com/*', 'https://a.example.com/path'), true);
  assert.equal(U.matchPattern('https://*.example.com/*', 'https://badexample.com/path'), false);
  assert.equal(U.matchPattern('https://example.com/*', 'http://example.com/'), false);
  assert.equal(U.matchPattern('<all_urls>', 'https://example.com/'), true);
  assert.equal(U.includeMatches('https://example.org/*/settings*', 'https://example.org/a/b/settings?x=1'), true);
  assert.equal(U.includeMatches('/^https:\\/\\/docs\\.example\\/.+/', 'https://docs.example/guide'), true);
  assert.equal(U.includeMatches('/^https:\\/\\/docs\\.example\\/.+/', 'https://other.example/guide'), false);
  const script = { matches: ['https://example.com/*'], includes: [], excludes: ['https://example.com/private/*'], excludeMatches: ['https://example.com/admin/*'] };
  assert.equal(U.matchesURL(script, 'https://example.com/page'), true);
  assert.equal(U.matchesURL(script, 'https://example.com/private/1'), false);
  assert.equal(U.matchesURL(script, 'https://example.com/admin/x'), false);
  assert.equal(U.matchesURL(script, 'ftp://example.com/x'), false);
});

test('installs, updates, toggles, filters and removes scripts', () => {
  const source = header(['@name Demo', '@namespace demo', '@version 1.0', '@match https://example.com/*', '@run-at document-idle']);
  const first = U.install(source);
  assert.equal(first.enabled, true);
  assert.equal(first.id, U.scriptId(U.parseMetadata(source)));
  assert.equal(U.list().length, 1);
  assert.equal(U.matchScripts(U.list(), 'https://example.com/page').length, 1);
  assert.equal(U.matchScripts(U.list(), 'https://other.example/page').length, 0);

  const disabled = U.update(first.id, { enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(U.matchScripts(U.list(), 'https://example.com/page').length, 0);

  const updated = U.install(header(['@name Demo', '@namespace demo', '@version 1.1', '@match https://example.com/*']));
  assert.equal(updated.version, '1.1');
  assert.equal(updated.enabled, false);
  assert.equal(U.list().length, 1);

  const withStorage = new MemoryStorage();
  withStorage.setItem('aurora3.userscript.values.' + first.id + '.runs', '3');
  withStorage.setItem('unrelated', 'x');
  U.configureStorage(withStorage);
  const second = U.install(source);
  assert.equal(U.remove(second.id), true);
  assert.equal(withStorage.getItem('aurora3.userscript.values.' + second.id + '.runs'), null);
  assert.equal(withStorage.getItem('unrelated'), 'x');
});

test('injects userscripts into start/end phases with escaped script text', () => {
  const source = header(['@name Inline code', '@namespace demo', '@version 1.0', '@match https://example.com/*', '@run-at document-start'])
    .replace('window.installed = true;', 'window.installed = 1; const hostile = "</script><img onerror=alert(1)>";');
  const record = U.install(source);
  const start = U.injectionSource([record], 'https://example.com/page', { title: 'Test', tabId: 3 }, 'start');
  const end = U.injectionSource([record], 'https://example.com/page', { title: 'Test', tabId: 3 }, 'end');
  assert.ok(start.length > 1000);
  assert.equal(end, '');
  assert.ok(!start.includes('</script><img'));
  assert.doesNotThrow(() => new Function(start + '\n'));
  const tags = U.injectionTags([record], 'https://example.com/page', { title: 'Test', tabId: 3 }, 'start');
  assert.equal((tags.match(/<\/script>/g) || []).length, 1);
  assert.ok(tags.includes('data-aurora-userscript="start"'));
});

test('GM APIs and browser storage shim run inside a page-like VM', async () => {
  const source = header([
    '@name Runtime probe', '@namespace demo', '@version 1.0', '@match https://example.com/*', '@run-at document-idle'
  ]).replace('window.installed = true;', [
    "GM_setValue('counter', Number(GM_getValue('counter', 0)) + 1);",
    "window.__gmCounter = GM_getValue('counter', 0);",
    "GM_addStyle('body{color:red}');",
    "GM_notification('hello from probe');",
    "AuroraBrowser.storage.local.set({ a: 1 }).then(function () { window.__storageReady = AuroraBrowser.storage.local.get('a'); });"
  ].join('\n'));
  const record = U.install(source);
  const storage = new MemoryStorage();
  const messages = [];
  const appended = [];
  const doc = {
    createElement(tag) { return { tagName: tag, textContent: '', style: {} }; },
    head: { appendChild(node) { appended.push(node); } },
    body: { appendChild(node) { appended.push(node); } }
  };
  const sandbox = {
    console,
    setTimeout,
    URL,
    document: doc,
    parent: { localStorage: storage, postMessage(message) { messages.push(message); } },
    navigator: { clipboard: { writeText() {} } }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(U.injectionSource([record], 'https://example.com/page', { title: 'Example' }, 'end'), sandbox);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sandbox.__gmCounter, 1);
  assert.equal(appended[0].textContent, 'body{color:red}');
  assert.equal(messages.some((message) => message.action === 'notify' && message.text === 'hello from probe'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(await sandbox.__storageReady)), { a: 1 });
  assert.equal(storage.getItem('aurora3.userscript.values.' + record.id + '.counter'), '1');
});
