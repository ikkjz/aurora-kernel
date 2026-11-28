import Cocoa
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

/// 单个标签：持有一个真实 WKWebView，并负责把状态同步给原生外壳
final class BrowserTab: NSObject {
    let id = UUID()
    let webView: WKWebView
    let bridge: AuroraKernelBridge?
    /// 页面配置类型：远程网页 / 起始页 / 自研内核页
    let kind: AuroraPageKind

    weak var windowController: BrowserWindowController?

    var title: String = "新标签页"
    var isLoading: Bool = false
    var progress: Double = 0
    var lastRequestedURL: String?
    private(set) var translation: WebTranslationSession?
    private var translationNavigation: WKNavigation?
    private var showingErrorPage = false
    private var observations: [NSKeyValueObservation] = []

    init(webView: WKWebView, bridge: AuroraKernelBridge?, kind: AuroraPageKind) {
        self.webView = webView
        self.bridge = bridge
        self.kind = kind
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        observe()
    }

    deinit {
        cleanup()
    }

    func cleanup() {
        observations.forEach { $0.invalidate() }
        observations.removeAll()
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
    }

    var isStartPage: Bool {
        guard let url = webView.url else { return false }
        return url.scheme?.lowercased() == "aurora" && url.host?.lowercased() == "start"
    }

    /// 地址栏展示用的 URL：起始页留空，错误页保留失败前的地址
    var displayURL: String {
        if let originalURL = translation?.originalURL { return originalURL.absoluteString }
        if isStartPage { return "" }
        if showingErrorPage { return lastRequestedURL ?? "" }
        let current = webView.url?.absoluteString ?? ""
        if current.isEmpty || current == "about:blank" { return lastRequestedURL ?? "" }
        return current
    }

    /// 会话恢复用的 URL：跳过错误页的 about:blank
    var sessionURL: String {
        if let originalURL = translation?.originalURL { return originalURL.absoluteString }
        if isStartPage { return "aurora://start/" }
        let current = webView.url?.absoluteString ?? ""
        if current.isEmpty || current == "about:blank" { return lastRequestedURL ?? "" }
        return current
    }

    func load(_ url: URL) {
        clearTranslation()
        // 直接输入/粘贴的二进制地址：WebKit 不会发起主框架导航，改用 WebKit 下载接口
        if let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
           DownloadManager.isLikelyDownload(url) {
            startDownload(url)
            return
        }
        showingErrorPage = false
        lastRequestedURL = url.absoluteString
        auroraDebugLog("LOAD \(url.absoluteString)")
        webView.load(URLRequest(url: url))
        notifyChange()
    }

    /// 用 WebKit 自带的下载接口直接取文件，保持当前页面不变
    func startDownload(_ url: URL) {
        auroraDebugLog("DOWNLOAD start \(url.absoluteString)")
        if #available(macOS 11.3, *) {
            webView.startDownload(using: URLRequest(url: url)) { download in
                DownloadManager.shared.attach(download)
            }
        } else {
            DownloadManager.shared.reportFailure()
        }
        notifyChange()
    }

    func load(_ request: URLRequest) {
        clearTranslation()
        showingErrorPage = false
        lastRequestedURL = request.url?.absoluteString
        webView.load(request)
        notifyChange()
    }

    func translate(choice: WebTranslationChoice) throws {
        guard let source = translation?.originalURL ?? webView.url else {
            throw WebTranslationError.unsupportedPage
        }
        let translatedURL = try WebTranslationURLBuilder.makeURL(source: source, choice: choice)
        showingErrorPage = false
        lastRequestedURL = source.absoluteString
        translation = WebTranslationSession(originalURL: source, provider: choice.provider, target: choice.target)
        translationNavigation = webView.load(URLRequest(url: translatedURL))
        notifyChange()
    }

    func restoreOriginalPage() {
        guard let originalURL = translation?.originalURL else { return }
        load(originalURL)
    }

    private func clearTranslation() {
        translation = nil
        translationNavigation = nil
    }

    func reload() {
        showingErrorPage = false
        webView.reload()
    }

    private func observe() {
        observations.append(webView.observe(\.title, options: [.new]) { [weak self] _, _ in
            self?.syncTitle()
        })
        observations.append(webView.observe(\.url, options: [.new]) { [weak self] _, _ in
            self?.notifyChange()
        })
        observations.append(webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
            guard let self = self else { return }
            self.progress = self.webView.estimatedProgress
            self.notifyChange()
        })
        observations.append(webView.observe(\.isLoading, options: [.new]) { [weak self] _, _ in
            guard let self = self else { return }
            self.isLoading = self.webView.isLoading
            self.notifyChange()
        })
        observations.append(webView.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in
            self?.notifyChange()
        })
        observations.append(webView.observe(\.canGoForward, options: [.new]) { [weak self] _, _ in
            self?.notifyChange()
        })
    }

    private func syncTitle() {
        let raw = webView.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if isStartPage {
            title = "新标签页"
        } else if !raw.isEmpty {
            title = raw
        } else if let host = webView.url?.host, !host.isEmpty {
            title = host
        }
        notifyChange()
    }

    private func notifyChange() {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.notifyChange() }
            return
        }
        windowController?.tabDidChange(self)
    }

    /// 加载失败时显示本地错误页，同时保留原地址
    private func showErrorPage(message: String) {
        let failedURL = lastRequestedURL ?? ""
        showingErrorPage = true
        let html = """
        <!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
        <style>
        body{margin:0;font-family:-apple-system,"PingFang SC",sans-serif;background:#f7f8fa;color:#1f2430}
        .wrap{max-width:560px;margin:12vh auto;padding:0 24px}
        h1{font-size:22px;margin:0 0 12px}
        p{color:#5b6472;line-height:1.7;margin:6px 0}
        code{background:#eef1f4;padding:2px 6px;border-radius:4px;word-break:break-all}
        </style></head><body><div class="wrap">
        <h1>无法打开这个页面</h1>
        <p><code>\(Self.escapeHTML(failedURL))</code></p>
        <p>\(Self.escapeHTML(message))</p>
        <p>请检查网络连接，或稍后重试。</p>
        </div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    private static func escapeHTML(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }
}

// MARK: - 导航代理

extension BrowserTab: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        auroraDebugLog("START \(webView.url?.absoluteString ?? "")")
        isLoading = true
        progress = 0
        notifyChange()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        notifyChange()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isLoading = false
        progress = 1
        if translationNavigation === navigation {
            translationNavigation = nil
        } else if translationNavigation == nil,
                  let originalURL = translation?.originalURL, webView.url == originalURL {
            translation = nil
        }
        if showingErrorPage {
            // 错误页也是本地加载完成，保持地址栏与标签状态即可
            notifyChange()
            return
        }
        syncTitle()
        notifyChange()
        windowController?.tabDidFinish(self)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleFailure(error, navigation: navigation)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleFailure(error, navigation: navigation)
    }

    private func handleFailure(_ error: Error, navigation: WKNavigation?) {
        let nsError = error as NSError
        auroraDebugLog("FAIL \(nsError.code) \(nsError.localizedDescription)")
        // 用户主动取消/新导航打断不算失败
        if nsError.code == NSURLErrorCancelled { return }
        isLoading = false
        progress = 0
        if let session = translation, translationNavigation === navigation {
            clearTranslation()
            // 导航尚未提交时原页面仍在；已提交译文导航则重新加载原地址
            if webView.url != session.originalURL {
                load(session.originalURL)
            } else {
                notifyChange()
            }
            windowController?.translationDidFail(self)
            return
        }
        showErrorPage(message: nsError.localizedDescription)
        notifyChange()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        auroraDebugLog("ACTION \(url.absoluteString) scheme=\(scheme)")
        switch scheme {
        case "http", "https", "file", "about", "aurora", "data":
            decisionHandler(.allow)
        case "mailto", "tel":
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        default:
            // 未知协议交给系统尝试，避免页面卡死
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // 主框架无法展示的内容（zip、dmg 等）交给下载管理器
        auroraDebugLog("RESPONSE mime=\(navigationResponse.response.mimeType ?? "nil") canShow=\(navigationResponse.canShowMIMEType) main=\(navigationResponse.isForMainFrame)")
        if navigationResponse.isForMainFrame && !navigationResponse.canShowMIMEType {
            if #available(macOS 11.3, *) {
                decisionHandler(.download)
                return
            }
        }
        decisionHandler(.allow)
    }

    @available(macOS 11.3, *)
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        auroraDebugLog("DOWNLOAD action-become")
        DownloadManager.shared.attach(download)
    }

    @available(macOS 11.3, *)
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        auroraDebugLog("DOWNLOAD response-become")
        DownloadManager.shared.attach(download)
    }

    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        // 暂不做证书锁定，交给 WebKit 默认处理
        completionHandler(.performDefaultHandling, nil)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // 内容进程崩溃时自动恢复
        webView.reload()
    }
}

// MARK: - UI 代理

extension BrowserTab: WKUIDelegate {
    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard navigationAction.targetFrame == nil, let controller = windowController else { return nil }
        let tab = controller.createTab(configuration: configuration, activate: true)
        return tab.webView
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "好")
        if let window = windowController?.window {
            alert.beginSheetModal(for: window) { _ in completionHandler() }
        } else {
            alert.runModal()
            completionHandler()
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        if let window = windowController?.window {
            alert.beginSheetModal(for: window) { response in
                completionHandler(response == .alertFirstButtonReturn)
            }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 520, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        if let window = windowController?.window {
            alert.beginSheetModal(for: window) { response in
                completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
            }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.begin { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }
}
