import AppKit
import Foundation
import WebKit

/// 调试日志：仅在 AURORA_DEBUG=1 时输出，避免正常运行时污染标准输出
func auroraDebugLog(_ text: String) {
    guard ProcessInfo.processInfo.environment["AURORA_DEBUG"] == "1" else { return }
    print(text)
    fflush(stdout)
}

/// 页面类型：起始页、自研内核页。
/// 远程网页不再有 WebKit 渲染后端——所有 http(s) 一律包装成自研内核页。
enum AuroraPageKind {
    case start
    case kernel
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
    weak var webView: WKWebView? {
        didSet { pageScript.webView = webView }
    }

    static let updateDownloadURL = "https://github.com/ikkjz/aurora-kernel/releases/latest"

    static var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    }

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
        case "auroraPageScript":
            handlePageScript(message)
        case "auroraPlatform":
            handleExternal(message)
        default:
            break
        }
    }

    private let loader = ResourceLoader()
    private var documentToken: String?
    private var documentEpoch = 0
    /// M3：每宿主一个页面脚本运行时管理器，按文档 ID 持有 QuickJS context
    let pageScript = PageScriptRuntimeManager()

    func documentWillChange() {
        documentEpoch += 1
        documentToken = nil
        loader.cancelAll()
    }

    func invalidate() {
        documentWillChange()
        loader.invalidate()
        pageScript.releaseAll()
    }

    /// Both origin and actual main document must be our bundled host, never a remote/subframe caller.
    static func trusted(_ message: WKScriptMessage, in webView: WKWebView?) -> Bool {
        guard let webView = webView, message.webView === webView, message.frameInfo.isMainFrame,
              let frameURL = message.frameInfo.request.url, let currentURL = webView.url,
              trustedHostURL(frameURL), trustedHostURL(currentURL),
              frameURL.host?.lowercased() == currentURL.host?.lowercased() else { return false }
        let origin = message.frameInfo.securityOrigin
        return origin.protocol.lowercased() == "aurora"
            && origin.host.lowercased() == frameURL.host?.lowercased()
    }

    static func trustedHostURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "aurora",
              url.user == nil, url.password == nil, url.port == nil else { return false }
        let host = url.host?.lowercased() ?? ""
        if host == "settings" { return true }
        return ["start", "kernel"].contains(host)
            && ["", "/", "/index.html"].contains(url.path)
    }

    private func handleFetch(_ message: WKScriptMessage) { handleResource(message, binary: false) }
    private func handleBinary(_ message: WKScriptMessage) { handleResource(message, binary: true) }

    private func handleResource(_ message: WKScriptMessage, binary: Bool) {
        guard Self.trusted(message, in: webView), let body = message.body as? [String: Any],
              let document = body["document"] as? String, !document.isEmpty, document.utf8.count <= 128 else { return }
        if documentToken == nil { documentToken = document }
        guard documentToken == document else { return }
        if body["action"] as? String == "cancelAll" { loader.cancelAll(); return }
        guard let id = body["id"] as? String, !id.isEmpty, id.utf8.count <= 128 else { return }
        let token = (binary ? "font:" : "fetch:") + document + ":" + id
        if body["action"] as? String == "cancel" { loader.cancel(token: token); return }
        let epoch = documentEpoch
        let generation = body["generation"] as? NSNumber
        let complete: (Result<ResourceLoader.Reply, Error>) -> Void = { [weak self] result in
            guard let self = self, self.documentEpoch == epoch, self.documentToken == document else { return }
            var payload: [String: Any] = ["document": document]
            if let generation = generation { payload["generation"] = generation }
            switch result {
            case .failure(let error):
                payload["error"] = error.localizedDescription
                payload["errorName"] = (error as NSError).code == NSURLErrorCancelled ? "AbortError" : "TypeError"
            case .success(let reply):
                let http = reply.response
                var components = http.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
                if (components?.scheme == "https" && components?.port == 443)
                    || (components?.scheme == "http" && components?.port == 80) { components?.port = nil }
                let finalURL = components?.string ?? http.url?.absoluteString ?? ""
                var headers: [String: String] = [:]
                for (key, value) in http.allHeaderFields {
                    let name = String(describing: key).lowercased()
                    if name != "set-cookie" && name != "set-cookie2" { headers[name] = String(describing: value) }
                }
                payload.merge(["status": http.statusCode,
                               "statusText": HTTPURLResponse.localizedString(forStatusCode: http.statusCode),
                               "headers": headers, "url": finalURL, "finalURL": finalURL,
                               "redirected": reply.redirected, "base64": reply.data.base64EncodedString()]) { _, new in new }
            }
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else { return }
            let resolve = binary ? "__auroraFontResolve" : "__auroraNativeFetchResolve"
            self.webView?.evaluateJavaScript("window.\(resolve)&&window.\(resolve)(\(Self.jsString(id)),\(json));", completionHandler: nil)
        }
        do {
            guard let urlText = body["url"] as? String, let url = URL(string: urlText) else {
                throw ResourceLoader.error("Invalid request URL")
            }
            guard body["headers"] == nil || body["headers"] is [String: String],
                  body["body"] == nil || body["body"] is NSNull || body["body"] is String else {
                throw ResourceLoader.error("Headers must be strings; body must be UTF-8 text")
            }
            let method = (body["method"] as? String ?? "GET").uppercased()
            guard !binary || (method == "GET" && (body["body"] == nil || body["body"] is NSNull)) else {
                throw ResourceLoader.error("Font requests must be GET")
            }
            let request = try ResourceLoader.request(url: url, method: method,
                headers: body["headers"] as? [String: String] ?? [:], body: body["body"] as? String)
            loader.load(token: token, request: request, completion: complete)
        } catch { complete(.failure(error)) }
    }

    /// 固定下载页交给系统默认浏览器；其他 URL 直接拒绝。
    private func handleExternal(_ message: WKScriptMessage) {
        guard Self.trusted(message, in: webView),
              let body = message.body as? [String: Any],
              let id = body["id"] as? String,
              let url = body["url"] as? String else { return }
        guard url == Self.updateDownloadURL, let target = URL(string: Self.updateDownloadURL) else {
            resolveExternal(id: id, payload: ["ok": false, "error": "invalid URL"])
            return
        }
        let opened = NSWorkspace.shared.open(target)
        resolveExternal(id: id, payload: ["ok": opened])
    }

    private func resolveExternal(id: String, payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__auroraOpenExternalResolve && __auroraOpenExternalResolve(\(Self.jsString(id)), \(json));",
                                    completionHandler: nil)
    }

    static func jsString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8),
              json.count >= 2 else { return "\"\"" }
        return String(json.dropFirst().dropLast())
    }

    // MARK: - M3 页面脚本运行时桥（auroraPageScript）

    /// 处理来自内核页的页面脚本运行时请求：create/release/eval/diagnostics。
    /// create/release 为即发即弃；eval/diagnostics 通过 window.__auroraPageScriptReply 回传结果。
    private func handlePageScript(_ message: WKScriptMessage) {
        guard Self.trusted(message, in: webView), let body = message.body as? [String: Any] else { return }
        let action = body["action"] as? String ?? ""
        let docId = body["docId"] as? String ?? ""
        switch action {
        case "create":
            let url = body["url"] as? String ?? ""
            let heap = body["heapMB"] as? Int
            pageScript.create(docId: docId, url: url, heapMB: heap)
        case "release":
            pageScript.release(docId: docId)
        case "releaseAll":
            pageScript.releaseAll()
        case "eval":
            let source = body["source"] as? String ?? ""
            let budget = (body["budgetMs"] as? NSNumber)?.uint64Value
            let replyId = body["id"] as? String
            // 走后台队列：脚本可同步访问 DOM（经 DomBridge 信号量往返），不阻塞主线程
            pageScript.evalAsync(docId: docId, source: source, budgetMs: budget) { [weak self] result in
                guard let self = self else { return }
                let payload: [String: Any]
                if let result = result {
                    payload = result.diagnosticsPayload
                } else {
                    payload = ["ok": false, "error": "no runtime for docId", "kind": "unavailable"]
                }
                self.replyPageScript(replyId, payload: payload)
            }
        case "diagnostics":
            replyPageScript(body["id"] as? String, payload: pageScript.diagnostics)
        default:
            break
        }
    }

    private func replyPageScript(_ id: String?, payload: [String: Any]) {
        guard let webView = webView,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let idStr = id ?? ""
        webView.evaluateJavaScript(
            "window.__auroraPageScriptReply&&window.__auroraPageScriptReply(\(Self.jsString(idStr)),\(json));",
            completionHandler: nil)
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
            || ProcessInfo.processInfo.environment["AURORA_M2_TEST"] == "1"
    }

    /// M5 自检独立入口，不复用 SelfTest.swift（该文件由 M4 并行维护）
    static var isM5Test: Bool {
        ProcessInfo.processInfo.environment["AURORA_M5_TEST"] == "1"
    }

    static func kind(for url: URL?) -> AuroraPageKind {
        guard let url = url, url.scheme?.lowercased() == "aurora" else { return .kernel }
        return url.host?.lowercased() == "kernel" ? .kernel : .start
    }

    /// 把真实 http(s) 地址包装为自研内核页地址；非 http(s) 返回 nil。
    /// 编码复用 auroraKernelQueryEncoded，保证带查询串/片段的地址不被截断。
    static func kernelURL(for url: URL) -> URL? {
        let scheme = url.scheme?.lowercased() ?? ""
        guard scheme == "http" || scheme == "https" else { return nil }
        let encoded = url.absoluteString.auroraKernelQueryEncoded()
        return URL(string: "aurora://kernel?url=\(encoded)")
    }

    /// 返回配置与需要绑定的内核桥（所有页面都挂内核桥）
    /// isolation/tabID 决定宿主进程边界：shared 复用单一进程池，perTab 每标签独立池。
    static func make(kind: AuroraPageKind,
                     shellHandler: WKScriptMessageHandler?,
                     paintHandler: WKScriptMessageHandlerWithReply? = nil,
                     isolation: ProcessIsolationMode = .configured,
                     tabID: UUID? = nil) -> (WKWebViewConfiguration, AuroraKernelBridge?) {
        let config = WKWebViewConfiguration()
        config.processPool = ProcessIsolation.pool(for: tabID, mode: isolation)
        // 宿主页面不让 WebKit 自己播放媒体：隐藏沙箱里的 autoplay 不应出声；原生媒体层负责播放
        config.mediaTypesRequiringUserActionForPlayback = .all
        // 隔离模式不共享 cookie/缓存，避免跨标签数据串号；共享模式保持既有行为
        config.websiteDataStore = ProcessIsolation.dataStore(for: isolation)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        // 任何标签都应能打开 aurora://（起始页 / 内核演示）
        config.setURLSchemeHandler(AuroraSchemeHandler(webDir: webDirectory), forURLScheme: "aurora")

        switch kind {
        case .start, .kernel:
            // 内核页需要本地文件跨域与原生网络桥
            config.setValue(true, forKey: "allowUniversalAccessFromFileURLs")
            config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")

            let bridge = AuroraKernelBridge()
            config.userContentController.add(bridge, name: "auroraFetch")
            config.userContentController.add(bridge, name: "auroraFont")
            config.userContentController.add(bridge, name: "auroraPlatform")
            config.userContentController.addUserScript(
                WKUserScript(source: Scripts.platformBridge(version: AuroraKernelBridge.appVersion),
                             injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
            config.userContentController.addUserScript(
                WKUserScript(source: Scripts.fetchBridge, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )

            if kind == .kernel {
                config.userContentController.addUserScript(
                    WKUserScript(source: Scripts.kernelMode, injectionTime: .atDocumentStart, forMainFrameOnly: true)
                )
                // M3：页面脚本改由原生 QuickJS 托管（默认关，不影响 M2 渲染路径）
                config.userContentController.add(bridge, name: "auroraPageScript")
                if ProcessInfo.processInfo.environment["AURORA_NATIVE_PAGE_SCRIPT"] == "1" {
                    config.userContentController.addUserScript(WKUserScript(
                        source: "window.__auroraNativePageScript=true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
                if isSelfTest && ProcessInfo.processInfo.environment["AURORA_DISABLE_WASM"] == "1" {
                    config.userContentController.addUserScript(WKUserScript(
                        source: "window.__AURORA_DISABLE_WASM__=true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
                config.userContentController.addUserScript(
                    WKUserScript(source: Scripts.serializeDom, injectionTime: .atDocumentEnd, forMainFrameOnly: false)
                )
                config.preferences.setValue(true, forKey: "developerExtrasEnabled")
                if let paintHandler = paintHandler, NativePaintSettings.enabled {
                    config.userContentController.addScriptMessageHandler(WeakReplyHandler(paintHandler),
                                                                         contentWorld: .page, name: "auroraPaint")
                    config.userContentController.addUserScript(
                        WKUserScript(source: NativePaintSettings.pageFlagScript, injectionTime: .atDocumentStart, forMainFrameOnly: true)
                    )
                }
            }
            // 起始页与自研内核页都注入 auroraShell 桥：
            // 起始页用于把搜索/收藏交给原生导航；内核页用于 urlSync（同步真实 URL）与 fallback（回退 WebKit）
            if let shellHandler = shellHandler {
                config.userContentController.add(WeakScriptHandler(shellHandler), name: "auroraShell")
                // 「启动时恢复上次的标签页」开关：页面只上报意愿，持久化与启动决策都在外壳。
                config.userContentController.add(WeakScriptHandler(shellHandler), name: "auroraStartup")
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
    /// 仅 Aurora 自有页面注入实际版本和固定下载页外部打开桥。
    static func platformBridge(version: String) -> String {
        """
        (function () {
          if (window.top !== window || location.protocol !== 'aurora:' ||
              (location.hostname !== 'start' && location.hostname !== 'kernel' && location.hostname !== 'settings')) return;
          window.__AURORA_APP_VERSION__ = "\(AuroraKernelBridge.jsString(version))";
          var pending = {}, seq = 0;
          window.__auroraOpenExternalResolve = function (id, payload) {
            var resolve = pending[id];
            if (!resolve) return;
            delete pending[id];
            resolve(payload || { ok: false });
          };
          window.AuroraPlatform = window.AuroraPlatform || {};
          window.AuroraPlatform.openExternal = function (url) {
            return new Promise(function (resolve) {
              if (url !== "\(AuroraKernelBridge.updateDownloadURL)") {
                resolve({ ok: false, error: 'invalid URL' });
                return;
              }
              var id = 'e' + (++seq);
              pending[id] = resolve;
              try {
                window.webkit.messageHandlers.auroraPlatform.postMessage({ id: id, url: String(url) });
              } catch (e) {
                delete pending[id];
                resolve({ ok: false, error: 'bridge unavailable' });
              }
            });
          };
        })();
        """
    }

    /// 覆盖页面的 fetch：http(s) 请求交给原生 URLSession，绕开 WebView 的 CORS 限制
    static let fetchBridge = #"""
    (function () {
      if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.auroraFetch) return;
      // WKUserScripts are attached to a configuration, not an origin. Do nothing after remote navigation.
      if (location.protocol !== 'aurora:' || !/^(start|kernel|settings)$/.test(location.hostname)) return;
      var native = window.webkit.messageHandlers.auroraFetch;
      var fontNative = window.webkit.messageHandlers.auroraFont;
      var originalFetch = window.fetch.bind(window);
      var documentID = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      var pending = Object.create(null), fonts = Object.create(null), seq = 0;
      function abortError() { return new DOMException('Request aborted', 'AbortError'); }
      function bytes(b64) {
        var bin = atob(b64 || ''), data = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
        return data;
      }
      function settle(map, id, payload, binary) {
        var task = map[id];
        if (!task || !payload || payload.document !== documentID) return;
        if (task.generation != null && payload.generation !== task.generation) return;
        delete map[id]; task.cleanup();
        if (payload.error) {
          task.reject(payload.errorName === 'AbortError' ? abortError() : new TypeError(payload.error)); return;
        }
        try {
          if (binary) {
            if (payload.status < 200 || payload.status >= 300) throw new TypeError('Font HTTP ' + payload.status);
            task.resolve(bytes(payload.base64).buffer); return;
          }
          // Response supplies Headers, bodyUsed, clone, text/json/blob/arrayBuffer, and one-shot consumption.
          var noBody = [204, 205, 304].indexOf(payload.status) >= 0;
          var response = new Response(noBody ? null : bytes(payload.base64), {
            status: payload.status, statusText: payload.statusText || '', headers: payload.headers || {}
          });
          function decorate(r) {
            Object.defineProperties(r, {
              url: { value: payload.finalURL || payload.url || task.url },
              redirected: { value: !!payload.redirected }, type: { value: 'basic' }
            });
            var clone = r.clone.bind(r);
            r.clone = function () { return decorate(clone()); };
            // Preserve M1's text fallback for legacy GB18030 sites while retaining one-shot byte bodies.
            r.text = function () { return r.arrayBuffer().then(function (buffer) {
              try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
              catch (_) { return new TextDecoder('gb18030').decode(buffer); }
            }); };
            r.json = function () { return r.text().then(JSON.parse); };
            return r;
          }
          task.resolve(decorate(response));
        } catch (error) { task.reject(error); }
      }
      window.__auroraNativeFetchResolve = function (id, payload) { settle(pending, id, payload, false); };
      window.__auroraFontResolve = function (id, payload) { settle(fonts, id, payload, true); };
      function send(handler, map, url, options) {
        return new Promise(function (resolve, reject) {
          var id = 'r' + (++seq), signal = options.signal;
          if (signal && signal.aborted) { reject(abortError()); return; }
          if (Object.keys(pending).length + Object.keys(fonts).length >= 32) {
            reject(new TypeError('Too many in-flight requests')); return;
          }
          var abort = function () {
            if (!map[id]) return;
            delete map[id]; cleanup(); reject(abortError());
            handler.postMessage({action:'cancel', document:documentID, id:id});
          };
          var timer;
          function cleanup() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', abort); }
          map[id] = {resolve:resolve, reject:reject, cleanup:cleanup, url:url, generation:options.generation};
          if (signal) signal.addEventListener('abort', abort, {once:true});
          // 原生侧 25s 超时 + GET 首次超时重试一次，需要留出两轮窗口；这里放宽到 60s。
          timer = setTimeout(function () {
            if (!map[id]) return;
            delete map[id]; cleanup(); reject(new TypeError('Native request timed out'));
            handler.postMessage({action:'cancel', document:documentID, id:id});
          }, 60000);
          try { handler.postMessage({id:id, document:documentID, url:url, method:options.method || 'GET',
            headers:options.headers || {}, body:options.body == null ? null : options.body,
            generation:options.generation == null ? null : options.generation}); }
          catch (error) { delete map[id]; cleanup(); reject(error); }
        });
      }
      window.__auroraFetchBinary = function (url, options) {
        return send(fontNative, fonts, String(url), Object.assign({}, options, {method:'GET', headers:{accept:'*/*'}, body:null}));
      };
      window.fetch = function (input, init) {
        return Promise.resolve().then(function () {
          init = init || {};
          var raw = typeof input === 'string' || input instanceof URL ? String(input) : input && input.url;
          var url = new URL(raw, location.href);
          if (!/^https?:$/.test(url.protocol)) {
            // Only bundled relative assets may use WebKit, never file:, javascript:, or arbitrary schemes.
            if (url.protocol === 'aurora:' && url.host === location.host) return originalFetch(input, init);
            throw new TypeError('Unsupported fetch URL');
          }
          if (init.credentials === 'include' || init.redirect && init.redirect !== 'follow')
            throw new TypeError('Credentials and non-follow redirect modes are unsupported');
          var requestInput = input instanceof Request ? input : null;
          if (requestInput && requestInput.bodyUsed) throw new TypeError('Request body already used');
          var method = String(init.method || requestInput && requestInput.method || 'GET').toUpperCase();
          if (method !== 'GET' && method !== 'POST') throw new TypeError('Only GET and POST are supported');
          var headers = new Headers(init.headers || requestInput && requestInput.headers || {}), headerMap = {};
          var body = init.body;
          if (body instanceof URLSearchParams) {
            body = body.toString();
            if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
          }
          if (body != null && typeof body !== 'string') throw new TypeError('Only UTF-8 string and URLSearchParams bodies are supported');
          if (body == null && requestInput && requestInput.body) throw new TypeError('Request stream bodies are unsupported; pass init.body as text');
          if (method === 'GET' && body != null) throw new TypeError('GET cannot have a body');
          if (body != null && new TextEncoder().encode(body).byteLength > 1048576) throw new TypeError('Body exceeds 1 MiB');
          headers.forEach(function (value, key) { headerMap[key] = value; });
          var generation = init.auroraGeneration == null ? init.generation : init.auroraGeneration;
          if (generation != null && (!Number.isSafeInteger(generation) || generation < 0)) throw new TypeError('Invalid generation');
          return send(native, pending, url.href, {method:method, headers:headerMap, body:body,
            signal:init.signal || requestInput && requestInput.signal, generation:generation});
        });
      };
      window.addEventListener('pagehide', function () {
        [pending, fonts].forEach(function (map) { Object.keys(map).forEach(function (id) {
          var task = map[id]; delete map[id]; task.cleanup(); task.reject(abortError());
        }); });
        native.postMessage({action:'cancelAll', document:documentID});
      });
    })();
    """#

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

    /// 起始页的导航桥：收藏/搜索点击交给原生打开真实标签；
    /// 自研内核模式还通过 urlSync 同步真实 URL、fallback 请求回退 WebKit、
    /// openExternal 把 _blank/下载/非 http 链接交给外壳 WebKit/系统处理
    static let shellBridge = """
    (function () {
      if (location.protocol !== 'aurora:' || !/^(start|kernel|settings)$/.test(location.hostname)) return;
      window.AuroraShell = {
        navigate: function (text) {
          try {
            window.webkit.messageHandlers.auroraShell.postMessage({ action: 'navigate', text: String(text) });
          } catch (e) { /* ignore */ }
        },
        urlSync: function (url) {
          try {
            window.webkit.messageHandlers.auroraShell.postMessage({ action: 'urlSync', url: String(url) });
          } catch (e) { /* ignore */ }
        },
        historySync: function (state) {
          try {
            window.webkit.messageHandlers.auroraShell.postMessage({ action: 'historySync', state: state });
          } catch (e) { /* ignore */ }
        },
        fallback: function (url) {
          try {
            window.webkit.messageHandlers.auroraShell.postMessage({ action: 'fallback', url: String(url) });
          } catch (e) { /* ignore */ }
        },
        openExternal: function (url, mode) {
          try {
            window.webkit.messageHandlers.auroraShell.postMessage({ action: 'openExternal', url: String(url), mode: String(mode || 'newtab') });
          } catch (e) { /* ignore */ }
        }
      };
    })();
    """

    /// 内核页标记：让 app.js 的 navigate 保持在内核内渲染
    static let kernelMode = """
    (function () {
      if (location.protocol !== 'aurora:' || location.hostname !== 'kernel') return;
      window.__auroraKernelMode = true;
      var params = new URLSearchParams(location.search);
      if (params.get('auroraRestoreMethod') === 'POST') {
        // A persisted URL contains no POST body. Never silently replay it or replace POST with GET.
        window.__auroraPostRestoreURL = params.get('url') || '';
        window.__auroraPostRestoreMethod = 'POST';
        params.delete('url');
        history.replaceState(null, '', location.pathname + '?' + params.toString() + location.hash);
      }
    })();
    """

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
