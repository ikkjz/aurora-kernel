import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('..', import.meta.url);
const downloadURL = 'https://github.com/ikkjz/aurora-kernel/releases/latest';
const marketingVersion = '2.0.0-beta.1+build.9';
const read = path => readFileSync(new URL(path, root), 'utf8');

function tripleQuoteBody(source, startText) {
  const start = source.indexOf(startText);
  assert.notEqual(start, -1, 'missing ' + startText);
  const open = source.indexOf('"""', start);
  const end = source.indexOf('"""', open + 3);
  assert.ok(open >= 0 && end > open, 'unterminated Swift multiline string');
  return source.slice(open + 3, end).replace(/^\n/, '').replace(/\n\s*$/, '');
}

function windowsPlatformBridge() {
  const source = read('winapp/Scripts.cs');
  let method = source.slice(source.indexOf('public static string PlatformBridge()'), source.indexOf('public const string ShellBridge'))
    .replaceAll('JsonSerializer.Serialize(AppVersion)', '+ "__APPVERSION__" +')
    .replaceAll('JsonSerializer.Serialize(UpdateDownloadUrl)', '+ "__DOWNLOADURL__" +');
  let script = '';
  let quoted = false;
  for (let index = 0; index < method.length; index++) {
    if (method[index] === '"') quoted = !quoted;
    else if (quoted) script += method[index];
  }
  return script
    .replaceAll('__APPVERSION__', JSON.stringify(marketingVersion))
    .replaceAll('__DOWNLOADURL__', JSON.stringify(downloadURL));
}

function macPlatformBridge() {
  return tripleQuoteBody(read('macapp/WebViewFactory.swift'), 'static func platformBridge')
    .split('\\(AuroraKernelBridge.jsString(version))').join(marketingVersion)
    .split('\\(AuroraKernelBridge.updateDownloadURL)').join(downloadURL);
}

function iosPlatformBridge() {
  return tripleQuoteBody(read('iosapp/WebKitConfig.swift'), 'static let platformBridge')
    .split('\\(IOSScripts.appVersion)').join(marketingVersion)
    .split('\\(IOSScripts.updateDownloadURL)').join(downloadURL);
}

function browserContext(platform, location, iframe = false) {
  const messages = [];
  const window = {};
  window.top = iframe ? {} : window;
  if (platform === 'windows') {
    window.chrome = { webview: { postMessage: message => messages.push(message) } };
  } else {
    window.webkit = { messageHandlers: { auroraPlatform: { postMessage: message => messages.push(message) } } };
  }
  const context = { window, location, Promise };
  vm.runInNewContext(platform === 'windows' ? windowsPlatformBridge() : platform === 'macos' ? macPlatformBridge() : iosPlatformBridge(), context);
  return { window, messages };
}

async function assertFixedExternalBridge(platform, location) {
  const trusted = browserContext(platform, location);
  assert.equal(trusted.window.__AURORA_APP_VERSION__, marketingVersion);
  assert.equal(typeof trusted.window.AuroraPlatform?.openExternal, 'function');
  trusted.window.AuroraPlatform.openExternal(downloadURL);
  assert.equal(trusted.messages.length, 1);
  assert.equal(trusted.messages[0].url, downloadURL);

  const rejected = await trusted.window.AuroraPlatform.openExternal('https://evil.example/installer');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'invalid URL');
  assert.equal(trusted.messages.length, 1);

  const remoteLocation = { protocol: 'https:', hostname: 'evil.example' };
  assert.equal(browserContext(platform, remoteLocation).window.AuroraPlatform, undefined);
  assert.equal(browserContext(platform, location, true).window.AuroraPlatform, undefined);
}

test('Windows bridge VM accepts only the trusted Aurora main frame and fixed download URL', async () => {
  await assertFixedExternalBridge('windows', { protocol: 'https:', hostname: 'aurora.local' });
});

test('macOS bridge VM accepts only aurora start/kernel main frames and the fixed download URL', async () => {
  for (const hostname of ['start', 'kernel']) {
    await assertFixedExternalBridge('macos', { protocol: 'aurora:', hostname });
  }
});

test('iOS bridge VM accepts only file main frames and the fixed download URL', async () => {
  await assertFixedExternalBridge('ios', { protocol: 'file:', hostname: '' });
});

test('Windows native dispatcher centralizes main-frame source and action allowlist checks', () => {
  const source = read('winapp/BrowserTab.cs');
  assert.match(source, /Kind != AuroraPageKind\.Web/);
  assert.match(source, /Uri\.TryCreate\(e\.Source[\s\S]*?Uri\.TryCreate\(core\.Source/);
  assert.match(source, /source == topLevel/);
  assert.match(source, /source\.Scheme == Uri\.UriSchemeHttps/);
  assert.match(source, /source\.Host\.Equals\("aurora\.local"/);
  assert.match(source, /if \(!IsTrustedAuroraMessage\(core, e\)\) return;/);
  assert.match(source, /action is not \("navigate" or "fetch" or "font" or "history" or "openExternal" or "theme"[\s\S]*?"urlSync" or "historySync" or "fallback" or "vaultSave" or "startup"\)/);
  // JSON 解析可以发生在信任校验之前（崩溃页分支需要先读 action）；但任何动作分发都必须在守卫之后。
  const guardAt = source.indexOf('if (!IsTrustedAuroraMessage(core, e)) return;');
  const dispatchAt = source.indexOf('if (action == "navigate"');
  assert.ok(guardAt >= 0 && dispatchAt > guardAt);
});

test('macOS native handlers share the trusted main-frame guard, including shell navigation', () => {
  const factory = read('macapp/WebViewFactory.swift');
  const controller = read('macapp/BrowserWindowController.swift');
  assert.match(factory, /static func trusted\(_ message: WKScriptMessage, in webView: WKWebView\?\)[\s\S]*?message\.frameInfo\.isMainFrame/);
  assert.match(factory, /url\.scheme\?\.lowercased\(\) == "aurora"/);
  assert.match(factory, /if host == "settings" \{ return true \}/);
  assert.match(factory, /return \["start", "kernel"\]\.contains\(host\)/);
  assert.match(factory, /guard Self\.trusted\(message, in: webView\)/);
  assert.match(controller, /message\.name == "auroraShell", let sender = message\.webView,[\s\S]*?AuroraKernelBridge\.trusted\(message, in: sender\)/);
  // 启动恢复开关：注册了独立通道，且处理器同样走可信主框架校验
  assert.match(factory, /name: "auroraStartup"/);
  assert.match(controller, /message\.name == "auroraStartup"[\s\S]*?AuroraKernelBridge\.trusted\(message, in: message\.webView\)/);
});

test('iOS native handlers require a local main frame and reject adjacent web directories', () => {
  const config = read('iosapp/WebKitConfig.swift');
  const controller = read('iosapp/BrowserViewController.swift');
  assert.match(config, /func isTrustedLocalStartFrame[\s\S]*?message\.frameInfo\.isMainFrame && LocalStartPage\.isLocal/);
  assert.match(config, /url\.isFileURL == true/);
  assert.match(config, /return path == dirPath \|\| path\.hasPrefix\(prefix\)/);
  assert.match(controller, /message\.name == "auroraShell", isTrustedLocalStartFrame\(message\)/);
  assert.match(controller, /message\.name == "auroraPlatform", isTrustedLocalStartFrame\(message\)/);
  assert.match(controller, /url == IOSScripts\.updateDownloadURL/);
  assert.doesNotMatch(config, /IOScripts/);

  const isLocalPath = (path, dirPath) => {
    const prefix = dirPath.endsWith('/') ? dirPath : dirPath + '/';
    return path === dirPath || path.startsWith(prefix);
  };
  const dir = '/var/containers/Bundle/Application/Example/Aurora.app/web';
  assert.equal(isLocalPath(dir, dir), true);
  assert.equal(isLocalPath(dir + '/index.html', dir), true);
  assert.equal(isLocalPath(dir + '/js/app.js', dir), true);
  assert.equal(isLocalPath(dir + '-evil/index.html', dir), false);
  assert.equal(isLocalPath('/var/containers/Bundle/Application/Example/Aurora.app/web2/index.html', dir), false);
});
