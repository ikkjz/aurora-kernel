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

/// 包内起始页（iOS 用 file:// 读取，避免自定义协议在子资源上的兼容问题）
enum LocalStartPage {
    static var directory: URL? {
        Bundle.main.resourceURL?.appendingPathComponent("web")
    }

    static var indexURL: URL? {
        directory?.appendingPathComponent("index.html")
    }

    /// 判断某个地址是否属于包内起始页
    static func isLocal(_ url: URL?) -> Bool {
        guard let url = url, let dir = directory else { return false }
        return url.standardizedFileURL.path.hasPrefix(dir.standardizedFileURL.path)
    }
}

/// 注入到起始页的脚本：隐藏网页自带 chrome、把首页导航交回原生
enum IOSScripts {
    static let userAgent =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"

    static let hideChrome = """
    (function () {
      var css = '.chrome{display:none !important;}'
        + 'html,body{background:#eef1f3;}'
        + '.home-inner{padding:24px 16px 48px !important;}'
        + '.greeting{font-size:26px !important;}'
        + '.dash{display:block !important;}'
        + '.dash > *{margin-bottom:12px;}';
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
