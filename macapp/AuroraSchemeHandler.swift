import Foundation
import WebKit

/// aurora:// 自定义协议：从应用包内提供起始页与自研内核页的静态资源
final class AuroraSchemeHandler: NSObject, WKURLSchemeHandler {
    private let webDir: URL
    private let webRootPath: String

    init(webDir: URL) {
        self.webDir = webDir
        self.webRootPath = webDir.standardizedFileURL.path
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "Aurora", code: -1))
            return
        }
        var path = url.path
        // aurora://settings/<section> 统一回落到起始页，由前端读取 location 还原分类
        if url.host?.lowercased() == "settings" {
            path = "/index.html"
        }
        if path.isEmpty || path == "/" {
            path = "/index.html"
        }
        let relative = String(path.dropFirst())
        let target = webDir.appendingPathComponent(relative).standardizedFileURL

        // 只允许读取 web 目录内的文件，阻止路径穿越
        guard target.path.hasPrefix(webRootPath),
              let data = try? Data(contentsOf: target) else {
            urlSchemeTask.didFailWithError(NSError(domain: "Aurora", code: 404,
                                                   userInfo: [NSLocalizedDescriptionKey: "资源不存在"]))
            return
        }

        let response = URLResponse(url: url,
                                   mimeType: Self.mimeType(for: target.pathExtension),
                                   expectedContentLength: data.count,
                                   textEncodingName: target.pathExtension == "html" ? "utf-8" : nil)
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // 读取是同步完成的，无需额外取消
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html"
        case "css": return "text/css"
        case "js", "mjs": return "application/javascript"
        case "json": return "application/json"
        case "wasm": return "application/wasm"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "ico": return "image/x-icon"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        case "txt": return "text/plain"
        default: return "application/octet-stream"
        }
    }
}
