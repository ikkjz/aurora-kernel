import Foundation
import WebKit

/// 调试日志：仅在 AURORA_DEBUG=1 时输出，避免正常运行时污染标准输出
func auroraDebugLog(_ text: String) {
    guard ProcessInfo.processInfo.environment["AURORA_DEBUG"] == "1" else { return }
    print(text)
    fflush(stdout)
}

/// 页面类型：起始页、自研内核演示页、真实网页
enum AuroraPageKind {
    case start
    case kernel
    case web
}

/// 弱引用消息处理器，避免 WKUserContentController 强持有窗口控制器造成循环引用
final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    private weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
        super.init()
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

/// 自研内核页的原生网络桥：fetch 与二进制字体资源
final class AuroraKernelBridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?

    // 自定义 UA：保留真实 WebKit 内核标识，产品标识为 Aurora（不再对外报 Safari）。
    // WKWebView 的 customUserAgent 与原生 fetch 请求头都用这一份，保证两端一致。
    static let userAgent =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Aurora/1.0"

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        switch message.name {
        case "auroraFetch":
            handleFetch(message)
        case "auroraFont":
            handleBinary(message)
        default:
            break
        }
    }

    /// 覆盖内核页 fetch：http(s) 请求交给原生 URLSession，绕开 CORS
    private func handleFetch(_ message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let id = body["id"] as? String,
              let urlText = body["url"] as? String,
              let url = URL(string: urlText) else { return }

        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                         forHTTPHeaderField: "Accept")
        request.setValue("zh-CN,zh;q=0.9,en;q=0.8", forHTTPHeaderField: "Accept-Language")

        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            guard let self = self else { return }
            var payload: [String: Any] = [:]
            if let error = error {
                payload["error"] = error.localizedDescription
            } else {
                let http = response as? HTTPURLResponse
                var finalURL = response?.url?.absoluteString ?? urlText
                if var comps = URLComponents(string: finalURL),
                   (comps.scheme == "https" && comps.port == 443) || (comps.scheme == "http" && comps.port == 80) {
                    comps.port = nil
                    finalURL = comps.string ?? finalURL
                }
                payload["status"] = http?.statusCode ?? 200
                payload["url"] = finalURL
                payload["redirected"] = finalURL != urlText
                payload["text"] = self.decode(data ?? Data())
            }
            DispatchQueue.main.async {
                guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
                      let json = String(data: jsonData, encoding: .utf8) else { return }
                let js = "window.__auroraNativeFetchResolve(\(Self.jsString(id)), \(json));"
                self.webView?.evaluateJavaScript(js, completionHandler: nil)
            }
        }.resume()
    }

    /// 字体等二进制资源：返回 base64，供 FontFace(ArrayBuffer) 使用
    private func handleBinary(_ message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let id = body["id"] as? String,
              let urlText = body["url"] as? String,
              let url = URL(string: urlText) else { return }

        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("*/*", forHTTPHeaderField: "Accept")

        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            guard let self = self else { return }
            var payload: [String: Any] = [:]
            if let error = error {
                payload["error"] = error.localizedDescription
            } else {
                let http = response as? HTTPURLResponse
                payload["status"] = http?.statusCode ?? 200
                payload["base64"] = (data ?? Data()).base64EncodedString()
            }
            DispatchQueue.main.async {
                guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
                      let json = String(data: jsonData, encoding: .utf8) else { return }
                let js = "window.__auroraFontResolve(\(Self.jsString(id)), \(json));"
                self.webView?.evaluateJavaScript(js, completionHandler: nil)
            }
        }.resume()
    }

    private func decode(_ data: Data) -> String {
        if let text = String(data: data, encoding: .utf8) { return text }
        let gb = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(
            CFStringEncoding(CFStringEncodings.GB_18030_2000.rawValue)))
        if let text = String(data: data, encoding: gb) { return text }
        return String(data: data, encoding: .isoLatin1) ?? ""
    }

    static func jsString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8),
              json.count >= 2 else { return "\"\"" }
        return String(json.dropFirst().dropLast())
    }
}

/// 统一的 WKWebView 配置工厂：远程页面零注入，只有 aurora:// 页面才挂桥与脚本
enum WebViewFactory {
    static let processPool = WKProcessPool()
    static let userAgent = AuroraKernelBridge.userAgent

    /// 应用包内的 web 资源目录（起始页与内核页共用）
    static var webDirectory: URL {
        if let res = Bundle.main.resourceURL {
            return res.appendingPathComponent("web")
        }
        return URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("web")
    }

    static var isSelfTest: Bool {
        ProcessInfo.processInfo.environment["AURORA_SELFTEST"] == "1"
    }

    static func kind(for url: URL?) -> AuroraPageKind {
        guard let url = url, url.scheme?.lowercased() == "aurora" else { return .web }
        return url.host?.lowercased() == "kernel" ? .kernel : .start
    }

    /// 返回配置与需要绑定的内核桥（远程页面为 nil）
    static func make(kind: AuroraPageKind,
                     shellHandler: WKScriptMessageHandler?) -> (WKWebViewConfiguration, AuroraKernelBridge?) {
        let config = WKWebViewConfiguration()
        config.processPool = processPool
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        // 任何标签都应能打开 aurora://（起始页 / 内核演示）
        config.setURLSchemeHandler(AuroraSchemeHandler(webDir: webDirectory), forURLScheme: "aurora")

        switch kind {
        case .web:
            return (config, nil)

        case .start, .kernel:
            // 内核页需要本地文件跨域与原生网络桥
            config.setValue(true, forKey: "allowUniversalAccessFromFileURLs")
            config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")

            let bridge = AuroraKernelBridge()
            config.userContentController.add(bridge, name: "auroraFetch")
            config.userContentController.add(bridge, name: "auroraFont")
            config.userContentController.addUserScript(
                WKUserScript(source: Scripts.fetchBridge, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )

            if kind == .kernel {
                config.userContentController.addUserScript(
                    WKUserScript(source: Scripts.kernelMode, injectionTime: .atDocumentStart, forMainFrameOnly: true)
                )
                config.userContentController.addUserScript(
                    WKUserScript(source: Scripts.serializeDom, injectionTime: .atDocumentEnd, forMainFrameOnly: false)
                )
                config.preferences.setValue(true, forKey: "developerExtrasEnabled")
            } else if let shellHandler = shellHandler {
                config.userContentController.add(WeakScriptHandler(shellHandler), name: "auroraShell")
                config.userContentController.addUserScript(
                    WKUserScript(source: Scripts.shellBridge, injectionTime: .atDocumentStart, forMainFrameOnly: true)
                )
            }

            config.userContentController.addUserScript(
                WKUserScript(source: Scripts.hideChrome(hideDevtools: isSelfTest, kernel: kind == .kernel),
                             injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
            return (config, bridge)
        }
    }
}

/// 注入脚本集合
enum Scripts {
    /// 覆盖页面的 fetch：http(s) 请求交给原生 URLSession，绕开 WebView 的 CORS 限制
    static let fetchBridge = """
    (function () {
      if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.auroraFetch) { return; }
      var native = window.webkit.messageHandlers.auroraFetch;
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

      var fontNative = window.webkit.messageHandlers.auroraFont;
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
        if (!fontNative) { return Promise.reject(new Error('binary bridge unavailable')); }
        return new Promise(function (resolve, reject) {
          var id = 'b' + (++fontSeq);
          fontPending[id] = { resolve: resolve, reject: reject };
          fontNative.postMessage({ id: id, url: url });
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
        return new Promise(function (resolve, reject) {
          var id = 'f' + (++seq);
          pending[id] = { resolve: resolve, reject: reject, url: url };
          native.postMessage({ id: id, url: url });
        });
      };
    })();
    """

    /// 注入到所有 frame：把脚本执行后的 DOM（含 Shadow DOM）序列化回父页面
    static let serializeDom = #"""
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
        try {
          parent.postMessage({
            type: 'aurora-dom-result', id: d.id, html: html,
            title: document.title || '', url: location.href
          }, '*');
        } catch (err2) { /* ignore */ }
      }, false);
    })();
    """#

    /// 起始页的导航桥：收藏/搜索点击交给原生打开真实标签
    static let shellBridge = """
    (function () {
      window.AuroraShell = {
        navigate: function (text) {
          try {
            window.webkit.messageHandlers.auroraShell.postMessage({ action: 'navigate', text: String(text) });
          } catch (e) { /* ignore */ }
        }
      };
    })();
    """

    /// 内核页标记：让 app.js 的 navigate 保持在内核内渲染
    static let kernelMode = "window.__auroraKernelMode = true;"

    /// 隐藏网页自带 chrome（保留原生外壳），可选隐藏开发者面板
    static func hideChrome(hideDevtools: Bool, kernel: Bool) -> String {
        var css = ".chrome{display:none !important;} html,body{background:#eef1f3;}"
        if hideDevtools {
            css += " .devtools{display:none !important;}"
        }
        return """
        (function () {
          var css = '\(css)';
          function inject() {
            var style = document.createElement('style');
            style.textContent = css;
            document.head.appendChild(style);
          }
          if (document.head) { inject(); } else { document.addEventListener('DOMContentLoaded', inject); }
        })();
        """
    }
}
