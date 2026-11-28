import UIKit
import WebKit

/// 单个标签：持有独立的 WKWebView
final class BrowserTab {
    let id = UUID()
    let webView: WKWebView
    var title: String = "新标签页"
    var observations: [NSKeyValueObservation] = []

    init(webView: WKWebView) {
        self.webView = webView
    }

    deinit {
        observations.forEach { $0.invalidate() }
    }
}

/// aurora:// 页面（起始页/内核演示）由包内 web 目录提供
final class AuroraSchemeHandler: NSObject, WKURLSchemeHandler {
    private static var webDirectory: URL? {
        Bundle.main.resourceURL?.appendingPathComponent("web")
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
              let root = Self.webDirectory else {
            urlSchemeTask.didFailWithError(NSError(domain: "Aurora", code: 404))
            return
        }
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let target = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
        // 防目录穿越
        guard target.path.hasPrefix(root.standardizedFileURL.path),
              let data = try? Data(contentsOf: target) else {
            urlSchemeTask.didFailWithError(NSError(domain: "Aurora", code: 404))
            return
        }
        let headers = ["Content-Type": Self.mimeType(target.pathExtension)]
        let response = URLResponse(url: url,
                                   mimeType: headers["Content-Type"],
                                   expectedContentLength: data.count,
                                   textEncodingName: target.pathExtension == "html" ? "utf-8" : nil)
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private static func mimeType(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        default: return "application/octet-stream"
        }
    }
}

/// 注入到 aurora:// 页面的脚本：隐藏网页自带 chrome、把首页导航交回原生
enum IOSScripts {
    static let userAgent =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"

    static let hideChrome = """
    (function () {
      var css = '.chrome{display:none !important;} html,body{background:#eef1f3;}';
      function inject() {
        var style = document.createElement('style');
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
      }
      if (document.head) { inject(); } else { document.addEventListener('DOMContentLoaded', inject); }
    })();
    """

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
}
