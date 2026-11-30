import Foundation
import WebKit

/// 原生绘制开关：AURORA_NATIVE_RENDER=1/0 强制开/关；否则读取用户偏好（默认关，避免回归 M1/M2 Canvas 路径）
enum NativePaintSettings {
    static let defaultsKey = "aurora.nativeRender"

    static var enabled: Bool {
        switch ProcessInfo.processInfo.environment["AURORA_NATIVE_RENDER"] {
        case "1": return true
        case "0": return false
        default: return UserDefaults.standard.bool(forKey: defaultsKey)
        }
    }

    /// 页面在文档开始前读取的标志；仅内核页注入
    static let pageFlagScript = """
    (function () {
      if (location.protocol !== 'aurora:' || location.hostname !== 'kernel') return;
      window.__auroraNativePaint = true;
      var css = 'html,body,#app,.workspace,.stage,.canvas-wrap{background:transparent !important}' +
        '.tab-page canvas:not(.overlay){background:transparent !important;opacity:0 !important}';
      function inject() { var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); }
      if (document.head) inject(); else document.addEventListener('DOMContentLoaded', inject);
    })();
    """
}

/// 弱引用转发，避免 WKUserContentController 强持有窗口控制器
final class WeakReplyHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var target: WKScriptMessageHandlerWithReply?
    init(_ target: WKScriptMessageHandlerWithReply) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let target = target else { replyHandler(nil, "host unavailable"); return }
        target.userContentController(controller, didReceive: message, replyHandler: replyHandler)
    }
}

/// auroraPaint 消息：只接受受信任的包内内核页主框架；每条消息恰好回复一次
final class NativePaintBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let rendererFor: (WKWebView) -> NativePageRenderer?

    init(rendererFor: @escaping (WKWebView) -> NativePageRenderer?) {
        self.rendererFor = rendererFor
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let webView = message.webView, AuroraKernelBridge.trusted(message, in: webView),
              let renderer = rendererFor(webView), let body = message.body as? [String: Any],
              let type = body["type"] as? String else {
            replyHandler(nil, "untrusted sender or renderer unavailable")
            return
        }
        switch type {
        case "frame":
            guard let json = body["json"] as? String else { replyHandler(nil, "frame requires json"); return }
            renderer.submit(json: json) { error in
                if let error = error { replyHandler(nil, error) } else { replyHandler(["ok": true], nil) }
            }
        case "font":
            guard let family = body["family"] as? String, family.utf8.count <= 256,
                  let url = body["url"] as? String, NativeResourcePolicy.allowedURLString(url),
                  let document = (body["doc"] as? NSNumber)?.intValue else {
                replyHandler(nil, "invalid font registration"); return
            }
            renderer.registerFont(family: family, url: url, weight: body["weight"] as? String ?? "400",
                                  italic: (body["style"] as? String ?? "normal").lowercased() != "normal", document: document)
            replyHandler(["ok": true], nil)
        case "query":
            let kind = body["kind"] as? String ?? "metrics"
            guard ["metrics", "snapshot"].contains(kind) else { replyHandler(nil, "unknown query"); return }
            renderer.query(kind) { replyHandler($0, nil) }
        case "media":
            guard let id = body["id"] as? String, let action = body["action"] as? String else {
                replyHandler(nil, "invalid media command"); return
            }
            let result = renderer.media.command(id, action: action, value: (body["value"] as? NSNumber)?.doubleValue)
            if let error = result["error"] as? String { replyHandler(nil, error) } else { replyHandler(result, nil) }
        case "mediaStates":
            replyHandler(renderer.media.states(), nil)
        case "saveSnapshot":
            saveSnapshot(renderer, name: body["name"] as? String ?? "", reply: replyHandler)
        default:
            replyHandler(nil, "unknown message type")
        }
    }

    /// 仅自检进程、且显式给出目录时允许落盘；文件名白名单，不接受页面提供的路径
    private func saveSnapshot(_ renderer: NativePageRenderer, name: String, reply: @escaping (Any?, String?) -> Void) {
        let env = ProcessInfo.processInfo.environment
        guard WebViewFactory.isSelfTest, let dir = env["AURORA_NATIVE_SNAPSHOT_DIR"], !dir.isEmpty,
              name.range(of: "^[a-z0-9-]{1,64}$", options: .regularExpression) != nil else {
            reply(nil, "snapshot saving disabled"); return
        }
        renderer.query("snapshot") { result in
            guard let text = result as? String, let comma = text.firstIndex(of: ","),
                  let data = Data(base64Encoded: String(text[text.index(after: comma)...])) else {
                reply(nil, "no native frame"); return
            }
            let url = URL(fileURLWithPath: dir).appendingPathComponent(name + ".png")
            do {
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: url, options: .atomic)
                reply(url.path, nil)
            } catch { reply(nil, error.localizedDescription) }
        }
    }
}
