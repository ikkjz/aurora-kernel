using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Aurora.Windows;

public static class Scripts
{
    public const string UpdateDownloadUrl = "https://github.com/ikkjz/aurora-kernel/releases/latest";

    private static string AppVersion
    {
        get
        {
            var assembly = typeof(Scripts).Assembly;
            var informational = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
            var candidate = informational?.Split('+')[0] ?? "";
            var match = Regex.Match(candidate, @"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$");
            if (match.Success) return match.Value;
            var version = assembly.GetName().Version;
            return $"{version?.Major ?? 0}.{version?.Minor ?? 0}.{version?.Build ?? 0}";
        }
    }

    /// <summary>仅注入 Aurora 自有页面：实际版本、固定下载页外部打开桥与密码库持久化。</summary>
    public static string PlatformBridge() =>
        "(function () {if(window.top!==window||location.protocol!=='https:'||location.hostname!=='aurora.local')return;" +
        "window.__AURORA_APP_VERSION__=" + JsonSerializer.Serialize(AppVersion) + ";" +
        "window.AuroraPlatform=window.AuroraPlatform||{};" +
        "var pending={},seq=0;" +
        "window.__auroraOpenExternalResolve=function(id,payload){var resolve=pending[id];if(!resolve)return;delete pending[id];resolve(payload||{ok:false});};" +
        "window.AuroraPlatform.openExternal=function(url){" +
        "return new Promise(function(resolve){" +
        "if(url!==" + JsonSerializer.Serialize(UpdateDownloadUrl) + "){resolve({ok:false,error:'invalid URL'});return;}" +
        "var id='e'+(++seq);pending[id]=resolve;" +
        "try{window.chrome.webview.postMessage({action:'openExternal',id:id,url:String(url)});}" +
        "catch(e){delete pending[id];resolve({ok:false,error:'bridge unavailable'});}" +
        "});};" +
        // 密码库载荷已由外壳用 DPAPI 加密落盘；页面只提供/接收序列化字符串。
        "window.AuroraPlatform.saveVault=function(json){" +
        "try{window.chrome.webview.postMessage({action:'vaultSave',json:String(json)});return true;}" +
        "catch(e){return false;}};" +
        "})();";

    /// <summary>内核页与起始页通用的外壳桥；与 macOS WebViewFactory 的 AuroraShell 对齐。</summary>
    public const string ShellBridge = """
        (function () {
          if (!window.chrome || !window.chrome.webview) { return; }
          var native = window.chrome.webview;
          window.AuroraShell = {
            navigate: function (text) {
              native.postMessage({ action: 'navigate', text: String(text) });
            },
            history: function (cb) {
              window.__auroraHistoryCb = cb;
              native.postMessage({ action: 'history' });
            },
            urlSync: function (url) {
              try { native.postMessage({ action: 'urlSync', url: String(url) }); } catch (e) { }
            },
            historySync: function (state) {
              try { native.postMessage({ action: 'historySync', state: state || {} }); } catch (e) { }
            },
            fallback: function (url) {
              try { native.postMessage({ action: 'fallback', url: String(url) }); } catch (e) { }
            },
            openExternal: function (url, mode) {
              try {
                native.postMessage({ action: 'openExternal', url: String(url), mode: String(mode || 'newtab') });
              } catch (e) { }
            }
          };
        })();
        """;

    public const string KernelMode = "window.__auroraKernelMode = true;";

    public const string FetchBridge = """
        (function () {
          if (!window.chrome || !window.chrome.webview) { return; }
          var native = window.chrome.webview;
          var originalFetch = window.fetch ? window.fetch.bind(window) : null;
          var pending = {};
          var seq = 0;

          window.__auroraNativeFetchResolve = function (id, payload) {
            var task = pending[id];
            if (!task) { return; }
            delete pending[id];
            if (payload && payload.error) { task.reject(new TypeError(payload.error)); return; }
            var status = payload.status || 0;
            task.resolve({
              ok: status >= 200 && status < 300,
              status: status,
              statusText: payload.statusText || '',
              url: payload.url || task.url,
              redirected: !!payload.redirected,
              headers: { get: function () { return null; } },
              text: function () { return Promise.resolve(payload.text || ''); },
              json: function () { return Promise.resolve(JSON.parse(payload.text || 'null')); }
            });
          };

          var fontPending = {};
          var fontSeq = 0;
          function base64ToArrayBuffer(b64) {
            var bin = atob(b64 || '');
            var len = bin.length;
            var bytes = new Uint8Array(len);
            for (var i = 0; i < len; i++) { bytes[i] = bin.charCodeAt(i); }
            return bytes.buffer;
          }

          window.__auroraFontResolve = function (id, payload) {
            var task = fontPending[id];
            if (!task) { return; }
            delete fontPending[id];
            if (payload && payload.error) { task.reject(new Error(payload.error)); return; }
            try { task.resolve(base64ToArrayBuffer(payload.base64)); }
            catch (e) { task.reject(e); }
          };

          window.__auroraFetchBinary = function (url) {
            return new Promise(function (resolve, reject) {
              var id = 'b' + (++fontSeq);
              fontPending[id] = { resolve: resolve, reject: reject };
              native.postMessage({ action: 'font', id: id, url: String(url) });
            });
          };

          window.fetch = function (input, init) {
            var url = typeof input === 'string' ? input : (input && input.url) || '';
            if (!/^https?:/i.test(url)) {
              return originalFetch ? originalFetch(input, init) : Promise.reject(new TypeError('fetch unavailable'));
            }
            if (init && init.signal && init.signal.aborted) {
              return Promise.reject(new DOMException('Aborted', 'AbortError'));
            }
            var method = init && init.method ? String(init.method).toUpperCase() : 'GET';
            var headers = {};
            var raw = init && init.headers;
            if (raw) {
              if (typeof Headers !== 'undefined' && raw instanceof Headers) {
                raw.forEach(function (v, k) { headers[k] = String(v); });
              } else if (Array.isArray(raw)) {
                for (var i = 0; i < raw.length; i++) {
                  if (raw[i] && raw[i].length >= 2) headers[String(raw[i][0])] = String(raw[i][1]);
                }
              } else {
                for (var k2 in raw) {
                  if (Object.prototype.hasOwnProperty.call(raw, k2)) headers[k2] = String(raw[k2]);
                }
              }
            }
            var body = null;
            if (init && init.body != null && method !== 'GET' && method !== 'HEAD') {
              if (typeof init.body === 'string') { body = init.body; }
              else if (typeof URLSearchParams !== 'undefined' && init.body instanceof URLSearchParams) { body = init.body.toString(); }
              else { try { body = String(init.body); } catch (e) { body = null; } }
            }
            return new Promise(function (resolve, reject) {
              var id = 'f' + (++seq);
              pending[id] = { resolve: resolve, reject: reject, url: url };
              native.postMessage({ action: 'fetch', id: id, url: url, method: method, headers: headers, body: body });
            });
          };
        })();
        """;

    public const string SerializeDom = """
        (function () {
          var VOID = { area:1, base:1, br:1, col:1, embed:1, hr:1, img:1, input:1, link:1, meta:1, param:1, source:1, track:1, wbr:1, keygen:1 };
          function escText(s) { return String(s).replace(/[&<>]/g, function (c) { return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c; }); }
          function escAttr(s) { return String(s).replace(/[&<>"]/g, function (c) { return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : c; }); }
          function serializeNode(node, out) {
            if (!node) return;
            if (node.nodeType === 3) { out.push(escText(node.nodeValue)); return; }
            if (node.nodeType !== 1) return;
            var tag = (node.localName || node.tagName || '').toLowerCase();
            if (!tag || tag === 'script' || tag === 'noscript') return;
            var attrs = '';
            var list = node.attributes || [];
            for (var i = 0; i < list.length; i++) {
              var name = list[i].name;
              if (/^(integrity|nonce|onload|onerror)$/i.test(name)) continue;
              attrs += ' ' + name + '="' + escAttr(list[i].value) + '"';
            }
            if (tag === 'style') {
              out.push('<style' + attrs + '>');
              out.push(node.textContent || '');
              out.push('</style>');
              return;
            }
            out.push('<' + tag + attrs + '>');
            var kids = node.childNodes || [];
            for (var k = 0; k < kids.length; k++) serializeNode(kids[k], out);
            if (node.shadowRoot) {
              out.push('<template shadowrootmode="open">');
              var sk = node.shadowRoot.childNodes || [];
              for (var j = 0; j < sk.length; j++) serializeNode(sk[j], out);
              out.push('</template>');
            }
            if (!VOID[tag]) out.push('</' + tag + '>');
          }
          function serialize() {
            var out = ['<!DOCTYPE html>'];
            if (document.documentElement) serializeNode(document.documentElement, out);
            return out.join('');
          }
          window.addEventListener('message', function (e) {
            var d = e.data;
            if (!d || d.type !== 'aurora-serialize-dom') return;
            var html = '';
            try { html = serialize(); } catch (err) { html = ''; }
            parent.postMessage({
              type: 'aurora-dom-result', id: d.id, html: html,
              title: document.title || '', url: location.href
            }, '*');
          }, false);
        })();
        """;

    /// <summary>文档创建前注入外壳当前主题值，js/app.js 启动时读取。</summary>
    public static string ShellTheme(bool dark) =>
        "window.__AURORA_SHELL_THEME__='" + (dark ? "dark" : "light") + "';";

    public static string HideChrome() => """
        (function () {
          var css = '.chrome{display:none !important;} html,body{background:#eef1f3;}';
          function inject() {
            if (document.getElementById('aurora-native-chrome-style')) return;
            var style = document.createElement('style');
            style.id = 'aurora-native-chrome-style';
            style.textContent = css;
            document.head.appendChild(style);
          }
          if (document.head) inject(); else document.addEventListener('DOMContentLoaded', inject);
        })();
        """;
}
