import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var selftestNavigated = false
    private var selftestHandled = false

    private static let userAgent =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15"

    /// 覆盖页面的 fetch：http(s) 请求交给原生 URLSession，绕开 WebView 的 CORS 限制
    private static let fetchBridgeJS = """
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

      // 二进制资源（字体）走原生桥，返回 ArrayBuffer，绕开 CORS 与文本解码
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

    /// 注入到所有 frame：收到序列化请求时，把当前 DOM（含 Shadow DOM）序列化后回传给父页面
    private static let serializeScript = #"""
    (function () {
      var VOID = { area:1, base:1, br:1, col:1, embed:1, hr:1, img:1, input:1, link:1, meta:1, param:1, source:1, track:1, wbr:1, keygen:1 };
      function escText(s) { return String(s).replace(/[&<>]/g, function (c) { return c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'; }); }
      function escAttr(s) { return String(s).replace(/[&<>"]/g, function (c) { return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'; }); }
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
        // <style> 内是原始 CSS 文本，绝不能做 HTML 转义，否则 > & 会破坏选择器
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

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMainMenu()

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "auroraFetch")
        config.userContentController.add(self, name: "auroraFont")
        // file:// 壳页面加载跨域脚本 / 模块 / fetch 所需：允许本地文件访问网络与通用资源
        config.setValue(true, forKey: "allowUniversalAccessFromFileURLs")
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
        config.userContentController.addUserScript(
            WKUserScript(source: Self.fetchBridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        // 序列化脚本注入所有 frame：真实 URL 沙箱 iframe 完成后回传 DOM
        config.userContentController.addUserScript(
            WKUserScript(source: Self.serializeScript, injectionTime: .atDocumentEnd, forMainFrameOnly: false)
        )
        // macOS 原生窗口已自带红绿灯，隐藏页面里的装饰性圆点并收紧工具栏留白
        let selftest = ProcessInfo.processInfo.environment["AURORA_SELFTEST"] == "1"
        let shellCSS = """
        (function () {
          var css = '.traffic { display: none !important; } .toolbar { padding-left: 16px !important; }';
          if (\(selftest ? "true" : "false")) {
            // 自检/截图时不显示开发者面板，保证画布宽度接近真实视口
            css += ' .devtools { display: none !important; }';
          }
          function inject() {
            var style = document.createElement('style');
            style.textContent = css;
            document.head.appendChild(style);
          }
          if (document.head) { inject(); } else { document.addEventListener('DOMContentLoaded', inject); }
        })();
        """
        config.userContentController.addUserScript(
            WKUserScript(source: shellCSS, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        )

        webView = WKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = Self.userAgent
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1380, height: 920),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Aurora"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(calibratedRed: 0.933, green: 0.941, blue: 0.953, alpha: 1)
        window.minSize = NSSize(width: 1024, height: 680)
        window.contentView = webView
        window.center()
        window.makeKeyAndOrderFront(nil)

        loadApp()
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    private func loadApp() {
        guard let resources = Bundle.main.resourceURL else { return }
        let webDir = resources.appendingPathComponent("web", isDirectory: true)
        let index = webDir.appendingPathComponent("index.html")
        webView.loadFileURL(index, allowingReadAccessTo: webDir)
    }

    /* ---------------- 原生网络桥 ---------------- */

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        if message.name == "auroraFont" {
            handleBinaryRequest(message)
            return
        }
        guard message.name == "auroraFetch",
              let body = message.body as? [String: Any],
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
                // 去掉默认端口，避免出现 https://host:443/ 这类地址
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
                self.webView.evaluateJavaScript(js, completionHandler: nil)
            }
        }.resume()
    }

    /// 字体等二进制资源：返回 base64，供 FontFace(ArrayBuffer) 使用
    private func handleBinaryRequest(_ message: WKScriptMessage) {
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
                self.webView.evaluateJavaScript(js, completionHandler: nil)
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

    private static func jsString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8),
              json.count >= 2 else { return "\"\"" }
        return String(json.dropFirst().dropLast())
    }

    /* ---------------- 加载结果 ---------------- */

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard ProcessInfo.processInfo.environment["AURORA_SELFTEST"] == "1", !selftestHandled else { return }
        selftestHandled = true

        if let target = ProcessInfo.processInfo.environment["AURORA_SELFTEST_URL"], !selftestNavigated {
            selftestNavigated = true
            webView.evaluateJavaScript(
                "window.__selftestNav='pending';" +
                "AuroraApp.engine.navigate(\(Self.jsString(target))).then(function(){window.__selftestNav='ok';}," +
                "function(e){window.__selftestNav='err:'+e;});"
            )
            // AURORA_SELFTEST_WAIT 控制最长等待秒数；导航一完成就提前报告，批量测试更快
            let budget = Double(ProcessInfo.processInfo.environment["AURORA_SELFTEST_WAIT"] ?? "") ?? 25.0
            let deadline = Date().addingTimeInterval(budget)
            var reported = false

            func report() {
                if reported { return }
                reported = true
                webView.evaluateJavaScript(
                    "(function(){var e=AuroraApp.engine,s=e.getStats();" +
                    "return s.boxes+' boxes | '+s.nodes+' nodes | '+e.title+' | '+e.url+' | '+e.sheets.length+' sheets" +
                    " | nav='+(window.__selftestNav||'pending')+' | docH='+Math.round(e.docHeight||0)" +
                    "+' | t='+Math.round(s.style)+'/'+Math.round(s.layout)+'/'+Math.round(s.paint);})()"
                ) { result, error in
                    if let error = error {
                        print("SELFTEST FAIL \(error.localizedDescription)")
                    } else {
                        print("SELFTEST OK \(result ?? "nil")")
                    }
                    if let snapPath = ProcessInfo.processInfo.environment["AURORA_SNAPSHOT"] {
                        webView.takeSnapshot(with: nil) { image, _ in
                            if let image = image,
                               let tiff = image.tiffRepresentation,
                               let rep = NSBitmapImageRep(data: tiff),
                               let png = rep.representation(using: .png, properties: [:]) {
                                try? png.write(to: URL(fileURLWithPath: snapPath))
                                print("SNAPSHOT \(snapPath)")
                            }
                            NSApp.terminate(nil)
                        }
                    } else {
                        NSApp.terminate(nil)
                    }
                }
            }

            func finish() {
                // 可选：AURORA_PROBE 指向一个 JS 文件，在页面加载完成后执行并打印结果
                if let probePath = ProcessInfo.processInfo.environment["AURORA_PROBE"],
                   let js = try? String(contentsOfFile: probePath, encoding: .utf8) {
                    webView.evaluateJavaScript(js) { value, error in
                        if let error = error {
                            print("PROBE ERROR \(error.localizedDescription)")
                        } else if let value = value {
                            print("PROBE \(value)")
                        }
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { report() }
                    }
                    return
                }
                // 让异步图片解码与重绘追上来
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { report() }
            }

            func poll() {
                if reported { return }
                webView.evaluateJavaScript("window.__selftestNav || 'pending'") { value, _ in
                    if reported { return }
                    let nav = (value as? String) ?? "pending"
                    if nav == "ok" {
                        // 等外部样式表全部落地，避免截到半套样式
                        webView.evaluateJavaScript(
                            "(AuroraApp.engine.pendingSheets?AuroraApp.engine.pendingSheets():0)"
                        ) { pendingValue, _ in
                            let pending = (pendingValue as? NSNumber)?.intValue ?? 0
                            if pending > 0 && Date() < deadline {
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { poll() }
                            } else {
                                finish()
                            }
                        }
                    } else if nav.hasPrefix("err:") {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { report() }
                    } else if Date() > deadline {
                        report()
                    } else {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { poll() }
                    }
                }
            }
            poll()
            return
        }

        let reportShell = {
            webView.evaluateJavaScript(
                "(function(){var e=AuroraApp.engine,s=e.getStats(),t=document.querySelector('.traffic');" +
                "return s.boxes+'|'+s.nodes+'|'+e.title+'|traffic:'+(t?getComputedStyle(t).display:'missing');})()"
            ) { result, error in
                if let error = error {
                    print("SELFTEST FAIL \(error.localizedDescription)")
                } else {
                    print("SELFTEST OK \(result ?? "nil")")
                }
                if let snapPath = ProcessInfo.processInfo.environment["AURORA_SNAPSHOT"] {
                    // 无导航的界面自检也支持截图，便于检查外壳与起始页
                    webView.takeSnapshot(with: nil) { image, _ in
                        if let image = image,
                           let tiff = image.tiffRepresentation,
                           let rep = NSBitmapImageRep(data: tiff),
                           let png = rep.representation(using: .png, properties: [:]) {
                            try? png.write(to: URL(fileURLWithPath: snapPath))
                            print("SNAPSHOT \(snapPath)")
                        }
                        NSApp.terminate(nil)
                    }
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                        NSApp.terminate(nil)
                    }
                }
            }
        }

        // 界面自检同样支持 AURORA_PROBE，可在截图前操作外壳
        if let probePath = ProcessInfo.processInfo.environment["AURORA_PROBE"],
           let js = try? String(contentsOfFile: probePath, encoding: .utf8) {
            webView.evaluateJavaScript(js) { value, error in
                if let error = error {
                    print("PROBE ERROR \(error.localizedDescription)")
                } else if let value = value {
                    print("PROBE \(value)")
                }
                // 界面自检等待时长与 AURORA_SELFTEST_WAIT 一致，便于等异步数据（如天气）落位
                let shellWait = Double(ProcessInfo.processInfo.environment["AURORA_SELFTEST_WAIT"] ?? "") ?? 0.6
                DispatchQueue.main.asyncAfter(deadline: .now() + shellWait) { reportShell() }
            }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { reportShell() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        NSLog("Aurora 加载失败: %@", error.localizedDescription)
    }

    /* ---------------- JS 对话框 ---------------- */

    func webView(_ webView: WKWebView,
                 runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "好")
        if let window = window {
            alert.beginSheetModal(for: window) { _ in completionHandler() }
        } else {
            alert.runModal()
            completionHandler()
        }
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        if let window = window {
            alert.beginSheetModal(for: window) { response in
                completionHandler(response == .alertFirstButtonReturn)
            }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 520, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        if let window = window {
            alert.beginSheetModal(for: window) { response in
                completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
            }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
        }
    }

    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil {
            webView.load(navigationAction.request)
        }
        return nil
    }

    /* ---------------- 菜单 ---------------- */

    private func buildMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 Aurora",
                        action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
                        keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 Aurora", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 Aurora", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)

        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = windowMenu
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
