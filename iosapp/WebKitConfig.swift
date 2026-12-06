import UIKit
import WebKit

enum WebTranslationProvider: CaseIterable {
    case baidu

    var displayName: String { "百度翻译" }
}

enum WebTranslationTarget: CaseIterable {
    case simplifiedChinese
    case english

    var displayName: String {
        switch self {
        case .simplifiedChinese: return "简体中文"
        case .english: return "English"
        }
    }
}

struct WebTranslationChoice {
    let provider: WebTranslationProvider
    let target: WebTranslationTarget
}

struct WebTranslationSession {
    let originalURL: URL
    let provider: WebTranslationProvider
    let target: WebTranslationTarget
}

enum WebTranslationError: LocalizedError {
    case unsupportedPage
    case privatePage
    case baiduRequiresHTTPS

    var errorDescription: String? {
        switch self {
        case .unsupportedPage: return "仅支持翻译公开 HTTP(S) 网页"
        case .privatePage: return "翻译服务无法访问本机或局域网页面"
        case .baiduRequiresHTTPS: return "百度网页翻译仅支持 HTTPS，请打开网页的 HTTPS 版本"
        }
    }
}

enum WebTranslationURLBuilder {
    static func makeURL(source: URL, choice: WebTranslationChoice) throws -> URL {
        guard let scheme = source.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = source.host, !host.isEmpty else {
            throw WebTranslationError.unsupportedPage
        }
        let normalizedHost = host.lowercased()
        if normalizedHost == "localhost" || normalizedHost == "127.0.0.1" || normalizedHost == "::1"
            || normalizedHost.hasSuffix(".local") {
            throw WebTranslationError.privatePage
        }
        if choice.provider == .baidu && scheme == "http" {
            throw WebTranslationError.baiduRequiresHTTPS
        }

        var components = URLComponents(string: "https://fanyi.baidu.com/transpage")!
        components.queryItems = [
            URLQueryItem(name: "query", value: source.absoluteString),
            URLQueryItem(name: "source", value: "url"),
            URLQueryItem(name: "ie", value: "utf8"),
            URLQueryItem(name: "from", value: "auto"),
            URLQueryItem(name: "to", value: choice.target == .simplifiedChinese ? "zh" : "en"),
            URLQueryItem(name: "render", value: "1")
        ]
        return components.url!
    }
}

/// 单个标签：持有独立的 WKWebView
final class BrowserTab {
    let id = UUID()
    let webView: WKWebView
    var title: String = "新标签页"
    var translation: WebTranslationSession?
    var translationNavigation: WKNavigation?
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
        guard let url = url, url.isFileURL == true, let dir = directory else { return false }
        let path = url.standardizedFileURL.path
        let dirPath = dir.standardizedFileURL.path
        let prefix = dirPath.hasSuffix("/") ? dirPath : dirPath + "/"
        return path == dirPath || path.hasPrefix(prefix)
    }
}

/// 所有 iOS Aurora 原生消息只接受包内起始页的主框架。
func isTrustedLocalStartFrame(_ message: WKScriptMessage) -> Bool {
    message.frameInfo.isMainFrame && LocalStartPage.isLocal(message.frameInfo.request.url)
}

/// 注入到起始页的脚本：隐藏网页自带 chrome、把首页导航交回原生
enum IOSScripts {
    static let updateDownloadURL = "https://github.com/ikkjz/aurora-kernel/releases/latest"

    static var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    }

    /// 仅包内起始页注入实际版本和固定下载页外部打开桥。
    static let platformBridge = """
    (function () {
      if (window.top !== window || location.protocol !== 'file:') return;
      window.__AURORA_APP_VERSION__ = "\(IOSScripts.appVersion)";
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
          if (url !== "\(IOSScripts.updateDownloadURL)") {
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
      var aiPending = {}, aiSeq = 0;
      window.__auroraAIFetchResolve = function (id, payload) {
        var task = aiPending[id];
        if (!task) return;
        delete aiPending[id];
        if (!payload || payload.error) {
          task.reject(new Error((payload && payload.error) || 'request failed'));
          return;
        }
        var status = payload.status || 0;
        var text = payload.body || '';
        task.resolve({
          ok: status >= 200 && status < 300,
          status: status,
          text: function () { return Promise.resolve(text); },
          json: function () { return Promise.resolve(JSON.parse(text || 'null')); }
        });
      };
      window.AuroraPlatform.aiFetch = function (url, options) {
        return new Promise(function (resolve, reject) {
          var id = 'a' + (++aiSeq);
          aiPending[id] = { resolve: resolve, reject: reject };
          options = options || {};
          try {
            window.webkit.messageHandlers.auroraAIFetch.postMessage({
              id: id,
              url: String(url),
              method: String(options.method || 'POST'),
              headers: options.headers || {},
              body: options.body == null ? null : String(options.body)
            });
          } catch (e) {
            delete aiPending[id];
            reject(e);
          }
        });
      };
    })();
    """

    // 自定义 UA：与 macOS 版一致，保留真实 WebKit 内核标识，产品标识为 Aurora。
    static let userAgent =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Aurora/1.0 Mobile/15E148"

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
