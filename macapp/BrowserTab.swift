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

struct KernelNavigationState {
    var url: String
    var title: String
    var canGoBack: Bool
    var canGoForward: Bool
    var loading: Bool
    var method: String
    var scrollX: Double
    var scrollY: Double
    var generation: Int?
}

/// 单个标签：持有一个真实 WKWebView，并负责把状态同步给原生外壳
final class BrowserTab: NSObject {
    let id = UUID()
    /// 休眠标签会真正销毁 WKWebView；所有访问都必须处理空值
    private(set) var webView: WKWebView?
    private(set) var bridge: AuroraKernelBridge?
    /// M4：可选的原生绘制层（CoreGraphics + Metal），与 WebView 同生同灭
    private(set) var nativeRenderer: NativePageRenderer?
    /// 页面配置类型：起始页 / 自研内核页（远程网页一律走自研内核渲染）
    var kind: AuroraPageKind

    weak var windowController: BrowserWindowController?

    var title: String = "新标签页"
    var isLoading: Bool = false
    var progress: Double = 0
    var lastRequestedURL: String?
    /// 自研内核模式下当前加载的真实 http(s) URL；非空时地址栏显示它，而非 aurora://kernel?url=...
    var selfEngineTargetURL: String?
    /// Read-only API for the shell/test harness. Updated only by this tab's trusted main frame.
    private(set) var kernelNavigationState: KernelNavigationState?
    private var kernelRequestWasPOST = false
    private var kernelStateGeneration: Int?
    private(set) var lastActiveAt = Date()
    private(set) var isHibernating = false
    private(set) var snapshot: NSImage?
    private(set) var translation: WebTranslationSession?
    private var translationNavigation: WKNavigation?
    private var showingErrorPage = false
    /// loadHTMLString 产生的 about:blank 主框架导航需要放行，否则错误页/崩溃页会被导航策略静默取消
    private var loadingLocalHTML = false
    private var observations: [NSKeyValueObservation] = []
    private var hibernatedURL: String?
    private var savedScrollX: Double?
    private var savedScrollY: Double?
    private var restoredBackURLs: [URL] = []
    private var restoredForwardURLs: [URL] = []
    // M5：崩溃恢复状态。恢复期间到达的重复终止回调会被忽略，避免重入。
    private(set) var isRecoveringFromCrash = false
    private var crashRecoveryStartedAt: Date?
    private var crashRecoveryURL: String?
    private var crashWasSimulated = false

    var isHibernated: Bool { webView == nil }
    var canGoBack: Bool {
        kind == .kernel ? (kernelNavigationState?.canGoBack ?? false)
            : (!restoredBackURLs.isEmpty || (webView?.canGoBack ?? false))
    }
    var canGoForward: Bool {
        kind == .kernel ? (kernelNavigationState?.canGoForward ?? false)
            : (!restoredForwardURLs.isEmpty || (webView?.canGoForward ?? false))
    }

    init(kind: AuroraPageKind) {
        self.kind = kind
        super.init()
    }

    /// 创建或唤醒时绑定新 WebView；工厂保证所有标签仍共用同一 ProcessPool
    func attach(webView: WKWebView, bridge: AuroraKernelBridge?) {
        self.webView = webView
        self.bridge = bridge
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        snapshot = nil
        observe()
    }

    deinit {
        cleanup()
    }

    func attachNativeRenderer(_ renderer: NativePageRenderer) {
        nativeRenderer?.destroy()
        nativeRenderer = renderer
    }

    func cleanup() {
        nativeRenderer?.destroy()
        nativeRenderer = nil
        observations.forEach { $0.invalidate() }
        observations.removeAll()
        bridge?.invalidate()
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        bridge?.webView = nil
    }

    func markActivated() {
        lastActiveAt = Date()
    }

    /// 内核页即使还未达到休眠上限，隐藏时也先释放画布与渲染缓存
    func setDormant(_ dormant: Bool) {
        nativeRenderer?.setDormant(dormant)
        guard kind == .kernel, let webView = webView else { return }
        let flag = dormant ? "true" : "false"
        webView.evaluateJavaScript("(function(){var e=window.AuroraApp&&AuroraApp.engine;if(e&&e.setDormant)e.setDormant(\(flag));})()",
                                   completionHandler: nil)
    }

    private var currentURL: URL? {
        webView?.url ?? hibernatedURL.flatMap { URL(string: $0) }
    }

    var isStartPage: Bool {
        guard let url = currentURL else { return false }
        return url.scheme?.lowercased() == "aurora" && url.host?.lowercased() == "start"
    }

    /// 地址栏展示用的 URL：起始页留空，错误页保留失败前的地址；
    /// 自研内核模式优先展示真实 URL，掩盖底层的 aurora://kernel?url=...
    var displayURL: String {
        if let originalURL = translation?.originalURL { return originalURL.absoluteString }
        if let target = selfEngineTargetURL, !target.isEmpty { return target }
        if isStartPage { return "" }
        if showingErrorPage { return lastRequestedURL ?? "" }
        let current = currentURL?.absoluteString ?? ""
        if current.isEmpty || current == "about:blank" { return lastRequestedURL ?? "" }
        return current
    }

    /// Persist the latest committed custom URL, with one encoding pass and the wrapper's other settings intact.
    var sessionURL: String {
        if let originalURL = translation?.originalURL { return originalURL.absoluteString }
        if kind == .kernel, let target = selfEngineTargetURL, let url = URL(string: target), ResourceLoader.validURL(url) {
            let wrapper = currentURL?.absoluteString ?? lastRequestedURL ?? "aurora://kernel/"
            return Self.kernelSessionURL(wrapper: wrapper, target: target, post: kernelRequestWasPOST,
                                         scrollX: kernelNavigationState?.scrollX ?? savedScrollX,
                                         scrollY: kernelNavigationState?.scrollY ?? savedScrollY)
        }
        if isStartPage { return "aurora://start/" }
        let current = currentURL?.absoluteString ?? ""
        if current.isEmpty || current == "about:blank" { return lastRequestedURL ?? hibernatedURL ?? "" }
        return current
    }

    static func kernelSessionURL(wrapper: String, target: String, post: Bool, scrollX: Double?, scrollY: Double?) -> String {
        var components = URLComponents(string: wrapper) ?? URLComponents(string: "aurora://kernel/")!
        if components.scheme != "aurora" || components.host != "kernel" {
            components = URLComponents(string: "aurora://kernel/")!
        }
        var items = (components.queryItems ?? []).filter { !["url", "auroraRestoreMethod", "auroraScrollX", "auroraScrollY"].contains($0.name) }
        // 内置页（aurora://kernel?page=lab）没有真实目标地址，不能写入空的 url 参数
        if !target.isEmpty { items.append(URLQueryItem(name: "url", value: target)) }
        if post { items.append(URLQueryItem(name: "auroraRestoreMethod", value: "POST")) }
        if let x = scrollX, x.isFinite { items.append(URLQueryItem(name: "auroraScrollX", value: String(x))) }
        if let y = scrollY, y.isFinite { items.append(URLQueryItem(name: "auroraScrollY", value: String(y))) }
        components.percentEncodedQuery = items.map { $0.name.auroraKernelQueryEncoded() + "=" + ($0.value ?? "").auroraKernelQueryEncoded() }.joined(separator: "&")
        return components.string ?? "aurora://kernel/"
    }

    func updateSelfEngineTargetURL(_ url: String) {
        guard kernelNavigationState == nil, let target = URL(string: url), ResourceLoader.validURL(target) else { return }
        selfEngineTargetURL = url
        notifyChange()
    }

    func updateKernelNavigationState(_ payload: [String: Any]) {
        guard kind == .kernel, let url = payload["url"] as? String,
              let title = payload["title"] as? String,
              let back = (payload["canGoBack"] ?? payload["back"]) as? Bool,
              let forward = (payload["canGoForward"] ?? payload["forward"]) as? Bool,
              let loading = (payload["loading"] ?? payload["isLoading"]) as? Bool,
              url.utf8.count <= 16_384, title.utf8.count <= 8192 else { return }
        guard let stateURL = URL(string: url), ResourceLoader.validURL(stateURL)
                || url == "about:start" || (stateURL.scheme == "aurora" && stateURL.user == nil && stateURL.password == nil) else { return }
        let generation = ((payload["documentGeneration"] ?? payload["generation"]) as? NSNumber)?.intValue
        if let generation = generation, let previous = kernelStateGeneration, generation < previous { return }
        if let generation = generation { kernelStateGeneration = generation }
        let method = (payload["method"] as? String ?? payload["requestMethod"] as? String ?? "GET").uppercased()
        guard method == "GET" || method == "POST" else { return }
        let x = (payload["scrollX"] as? NSNumber)?.doubleValue ?? 0
        let y = (payload["scrollY"] as? NSNumber)?.doubleValue ?? 0
        kernelNavigationState = KernelNavigationState(url: url, title: title, canGoBack: back,
            canGoForward: forward, loading: loading, method: method,
            scrollX: x.isFinite ? x : 0, scrollY: y.isFinite ? y : 0, generation: generation)
        isLoading = loading
        progress = loading ? 0.5 : 1
        // Loading messages describe a pending target. Persist only committed URLs.
        if !loading && payload["failed"] as? Bool != true {
            if let target = URL(string: url), ResourceLoader.validURL(target) {
                selfEngineTargetURL = url
                kernelRequestWasPOST = method == "POST"
            }
            if !title.isEmpty { self.title = title }
        }
        notifyChange()
    }

    private func prepareKernelLoad(_ url: URL) {
        guard kind == .kernel else { return }
        kernelNavigationState = nil
        kernelStateGeneration = nil
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        selfEngineTargetURL = items.first { $0.name == "url" }?.value
        kernelRequestWasPOST = items.first { $0.name == "auroraRestoreMethod" }?.value == "POST"
        savedScrollX = items.first { $0.name == "auroraScrollX" }.flatMap { Double($0.value ?? "") }
        savedScrollY = items.first { $0.name == "auroraScrollY" }.flatMap { Double($0.value ?? "") }
    }

    func load(_ url: URL) {
        clearTranslation()
        prepareKernelLoad(url)
        // 直接输入/粘贴的二进制地址：WebKit 不会发起主框架导航，改用 WebKit 下载接口
        if let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
           DownloadManager.isLikelyDownload(url) {
            startDownload(url)
            return
        }
        showingErrorPage = false
        lastRequestedURL = url.absoluteString
        hibernatedURL = nil
        restoredBackURLs.removeAll()
        restoredForwardURLs.removeAll()
        auroraDebugLog("LOAD \(url.absoluteString)")
        guard let webView = webView else {
            hibernatedURL = url.absoluteString
            notifyChange()
            return
        }
        isLoading = true
        webView.load(URLRequest(url: url))
        notifyChange()
    }

    /// 用 WebKit 自带的下载接口直接取文件，保持当前页面不变
    func startDownload(_ url: URL) {
        guard let webView = webView else { return }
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
        if let url = request.url { prepareKernelLoad(url) }
        showingErrorPage = false
        lastRequestedURL = request.url?.absoluteString
        hibernatedURL = nil
        restoredBackURLs.removeAll()
        restoredForwardURLs.removeAll()
        guard let webView = webView else { return }
        isLoading = true
        webView.load(request)
        notifyChange()
    }

    func translate(choice: WebTranslationChoice) throws {
        guard let webView = webView, let source = translation?.originalURL ?? webView.url else {
            throw WebTranslationError.unsupportedPage
        }
        let translatedURL = try WebTranslationURLBuilder.makeURL(source: source, choice: choice)
        showingErrorPage = false
        isLoading = true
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

    /// Never reload a kernel wrapper: the engine owns history and POST resubmission decisions.
    private func performKernelCommand(_ command: String) {
        guard kind == .kernel, ["reload", "goBack", "goForward"].contains(command),
              let webView = webView, webView.url.map(AuroraKernelBridge.trustedHostURL) == true else { return }
        let js = "(function(){var e=window.AuroraApp&&AuroraApp.engine;if(!e||typeof e.\(command)!=='function')return false;"
            + "Promise.resolve().then(function(){return e.\(command)();}).catch(function(err){console.error('Native navigation',err);});return true;})()"
        webView.evaluateJavaScript(js) { value, error in
            if error != nil || value as? Bool != true { auroraDebugLog("Kernel command unavailable: \(command)") }
        }
    }

    func reload() {
        if kind == .kernel { performKernelCommand("reload"); return }
        guard let webView = webView else { return }
        showingErrorPage = false
        isLoading = true
        webView.reload()
    }

    func goBack() {
        if kind == .kernel { performKernelCommand("goBack"); return }
        guard let webView = webView else { return }
        if let target = restoredBackURLs.popLast() {
            if let current = currentURL { restoredForwardURLs.append(current) }
            lastRequestedURL = target.absoluteString
            isLoading = true
            webView.load(URLRequest(url: target))
        } else {
            webView.goBack()
        }
        notifyChange()
    }

    func goForward() {
        if kind == .kernel { performKernelCommand("goForward"); return }
        guard let webView = webView else { return }
        if let target = restoredForwardURLs.popLast() {
            if let current = currentURL { restoredBackURLs.append(current) }
            lastRequestedURL = target.absoluteString
            isLoading = true
            webView.load(URLRequest(url: target))
        } else {
            webView.goForward()
        }
        notifyChange()
    }

    /// 唤醒：重新加载休眠前地址，原生历史由恢复栈补足，滚动位置在 didFinish 恢复
    func restoreAfterHibernation() {        guard let webView = webView else { return }
        let text = hibernatedURL ?? lastRequestedURL ?? "aurora://start/"
        guard let url = URL(string: text) else { return }
        hibernatedURL = nil
        lastRequestedURL = text
        showingErrorPage = false
        isLoading = true
        kernelStateGeneration = nil
        kernelNavigationState = nil
        bridge?.documentWillChange()
        webView.load(URLRequest(url: url))
        notifyChange()
    }

    // MARK: - M5 崩溃恢复

    struct CrashSnapshot {
        let url: String
        let scrollX: Double
        let scrollY: Double
        let simulated: Bool
    }

    /// 崩溃瞬间可可靠取得的状态：URL 与最后一次引擎同步的滚动位置。
    /// 页面 DOM、表单输入、脚本堆不在此列（休眠唤醒同样不保留），不做虚假承诺。
    func makeCrashSnapshot(simulated: Bool = false) -> CrashSnapshot? {
        let x = kernelNavigationState?.scrollX ?? savedScrollX ?? 0
        let y = kernelNavigationState?.scrollY ?? savedScrollY ?? 0
        var url = sessionURL
        // 内置页的 sessionURL 不带真实目标，需要显式补上滚动参数才能还原位置
        if kind == .kernel, !url.contains("auroraScrollY") {
            url = Self.kernelSessionURL(wrapper: url, target: selfEngineTargetURL ?? "",
                                        post: kernelRequestWasPOST, scrollX: x, scrollY: y)
        }
        guard !url.isEmpty, URL(string: url) != nil else { return nil }
        return CrashSnapshot(url: url, scrollX: x, scrollY: y, simulated: simulated)
    }

    /// 真实 WebContent 终止与 M5 注入共用同一入口，保证两条路径行为一致。
    func handleWebContentProcessTermination(simulated: Bool) {
        guard webView != nil, !isRecoveringFromCrash, !isHibernating else { return }
        isRecoveringFromCrash = true
        crashWasSimulated = simulated
        isLoading = false
        progress = 0
        let snapshot = makeCrashSnapshot(simulated: simulated)
        let url = snapshot?.url ?? displayURL
        let action = PageHealthMonitor.shared.decide(tabID: id, url: url, simulated: simulated)
        notifyChange()
        switch action {
        case .recover(let delay, let attempt):
            auroraDebugLog("CRASH tab=\(id.uuidString.prefix(8)) attempt=\(attempt) delay=\(delay) simulated=\(simulated)")
            windowController?.recoverTabAfterCrash(self, snapshot: snapshot, delay: delay, attempt: attempt)
        case .giveUp(let attempt):
            auroraDebugLog("CRASH_GIVE_UP tab=\(id.uuidString.prefix(8)) attempt=\(attempt) simulated=\(simulated)")
            windowController?.abandonTabAfterCrash(self, attempt: attempt)
        }
    }

    /// 摘掉已失效的宿主，返回旧 WebView 供调用方从视图树移除
    @discardableResult
    func detachForCrashRecovery() -> WKWebView? {
        let old = webView
        nativeRenderer?.destroy()
        nativeRenderer = nil
        observations.forEach { $0.invalidate() }
        observations.removeAll()
        bridge?.invalidate()
        bridge?.webView = nil
        old?.stopLoading()
        old?.navigationDelegate = nil
        old?.uiDelegate = nil
        webView = nil
        bridge = nil
        isLoading = false
        progress = 0
        return old
    }

    /// 用崩溃快照重建页面；滚动位置由 sessionURL 里的 auroraScrollX/Y 在 didFinish 恢复
    func restoreAfterCrash(_ snapshot: CrashSnapshot?) {
        guard let raw = snapshot?.url, let url = URL(string: raw) else {
            isRecoveringFromCrash = false
            showCrashPage(attempt: 0)
            return
        }
        crashRecoveryStartedAt = Date()
        crashRecoveryURL = raw
        showingErrorPage = false
        hibernatedURL = nil
        lastRequestedURL = raw
        prepareKernelLoad(url)
        isLoading = true
        bridge?.documentWillChange()
        webView?.load(URLRequest(url: url))
        notifyChange()
    }

    /// 熔断后的静态崩溃页。调用前宿主必须是新建的健康 WebView，避免在死进程上继续加载。
    func showCrashPage(attempt: Int) {
        isRecoveringFromCrash = false
        crashRecoveryStartedAt = nil
        showingErrorPage = true
        isLoading = false
        progress = 0
        let failedURL = crashRecoveryURL ?? lastRequestedURL ?? displayURL
        let html = """
        <!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
        <style>
        body{margin:0;font-family:-apple-system,"PingFang SC",sans-serif;background:#f7f8fa;color:#1f2430}
        .wrap{max-width:560px;margin:12vh auto;padding:0 24px}
        h1{font-size:22px;margin:0 0 12px}
        p{color:#5b6472;line-height:1.7;margin:6px 0}
        code{background:#eef1f4;padding:2px 6px;border-radius:4px;word-break:break-all}
        </style></head><body><div class="wrap">
        <h1>页面渲染进程已停止</h1>
        <p><code>\(Self.escapeHTML(failedURL))</code></p>
        <p>该页面连续崩溃 \(max(attempt, PageHealthMonitor.shared.maxConsecutiveCrashes)) 次，已停止自动恢复，避免拖垮其他标签。</p>
        <p>按 ⌘R 重新加载，或关闭此标签。</p>
        </div></body></html>
        """
        loadingLocalHTML = true
        webView?.loadHTMLString(html, baseURL: nil)
        notifyChange()
    }

    /// didFinish / didFail 收口：一次恢复只记一次结果
    private func finishCrashRecovery(success: Bool) {
        guard isRecoveringFromCrash else { return }
        let elapsed = crashRecoveryStartedAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? 0
        isRecoveringFromCrash = false
        crashRecoveryStartedAt = nil
        PageHealthMonitor.shared.recordRecovery(tabID: id, success: success,
                                                milliseconds: elapsed,
                                                url: crashRecoveryURL ?? displayURL)
        crashRecoveryURL = nil
        crashWasSimulated = false
    }

    /// 后台休眠：先抓取滚动位置与小缩略图，再释放 WebContent 对应的整个 WKWebView
    func hibernate(completion: @escaping (Bool) -> Void = { _ in }) {
        guard let webView = webView, !isHibernating, !isLoading,
              windowController?.activeTab !== self else {
            completion(false)
            return
        }
        isHibernating = true
        let savedURL = sessionURL
        let backURLs = webView.backForwardList.backList.compactMap { $0.url }
        let forwardURLs = webView.backForwardList.forwardList.reversed().compactMap { $0.url }
        var scrollX = 0.0
        var scrollY = 0.0
        var thumbnail: NSImage?
        let group = DispatchGroup()

        group.enter()
        webView.evaluateJavaScript("(function(){var e=window.AuroraApp&&AuroraApp.engine;return e?[e.scrollX||0,e.scrollY||0]:[window.scrollX||0,window.scrollY||0];})()") { value, _ in
            if let values = value as? [Any], values.count >= 2 {
                scrollX = (values[0] as? NSNumber)?.doubleValue ?? 0
                scrollY = (values[1] as? NSNumber)?.doubleValue ?? 0
            }
            group.leave()
        }
        group.enter()
        webView.takeSnapshot(with: WKSnapshotConfiguration()) { image, _ in
            thumbnail = image
            group.leave()
        }

        var finalized = false
        func finalize() {
            guard !finalized else { return }
            finalized = true
            guard self.webView === webView,
                  !self.isLoading, self.windowController?.activeTab !== self else {
                self.isHibernating = false
                completion(false)
                return
            }
            if var state = self.kernelNavigationState {
                state.scrollX = scrollX
                state.scrollY = scrollY
                self.kernelNavigationState = state
            }
            self.hibernatedURL = self.kind == .kernel ? self.sessionURL : savedURL
            self.savedScrollX = scrollX
            self.savedScrollY = scrollY
            self.restoredBackURLs = backURLs
            self.restoredForwardURLs = forwardURLs
            if let thumbnail = thumbnail { self.snapshot = self.makeThumbnail(thumbnail) }
            self.cleanup()
            webView.removeFromSuperview()
            self.webView = nil
            self.bridge = nil
            self.isHibernating = false
            self.isLoading = false
            self.progress = 0
            self.notifyChange()
            completion(true)
        }
        group.notify(queue: .main) { finalize() }
        // 隐藏页面的截图回调可能不返回；两秒后直接释放，不能卡在半休眠状态
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { finalize() }
    }

    private func restoreScrollPosition(on webView: WKWebView) {
        guard let x = savedScrollX, let y = savedScrollY else { return }
        if kind != .kernel {
            savedScrollX = nil
            savedScrollY = nil
            webView.evaluateJavaScript("window.scrollTo(\(x),\(y));", completionHandler: nil)
            return
        }
        restoreKernelScroll(on: webView, x: x, y: y, attempts: 40)
    }

    /// 内核页在 WK didFinish 后仍会异步解析文档，等待 Engine 就绪再恢复滚动
    private func restoreKernelScroll(on webView: WKWebView, x: Double, y: Double, attempts: Int) {
        guard self.webView === webView else { return }
        let js = "(function(){var e=window.AuroraApp&&AuroraApp.engine;"
            + "if(!e||!e.doc||!e.layoutResult||e._loading||e._refreshScheduled||e._paintRAF||(e.pendingSheets&&e.pendingSheets()))return false;"
            + "e.scrollX=\(x);if(e.scrollTo)e.scrollTo(\(y));else e.scrollY=\(y);e.paint();e.paintOverlay();return true;})()"
        webView.evaluateJavaScript(js) { [weak self, weak webView] value, _ in
            guard let self = self, let webView = webView else { return }
            if (value as? Bool) == true {
                self.savedScrollX = nil
                self.savedScrollY = nil
            } else if attempts > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                    self.restoreKernelScroll(on: webView, x: x, y: y, attempts: attempts - 1)
                }
            }
        }
    }

    private func makeThumbnail(_ image: NSImage) -> NSImage {
        let result = NSImage(size: NSSize(width: 192, height: 120))
        result.lockFocus()
        image.draw(in: NSRect(x: 0, y: 0, width: 192, height: 120),
                   from: NSRect(origin: .zero, size: image.size), operation: .sourceOver, fraction: 1)
        result.unlockFocus()
        return result
    }

    private func observe() {
        guard let webView = webView else { return }
        observations.append(webView.observe(\.title, options: [.new]) { [weak self] _, _ in
            self?.syncTitle()
        })
        observations.append(webView.observe(\.url, options: [.new]) { [weak self] _, _ in
            self?.notifyChange()
        })
        observations.append(webView.observe(\.estimatedProgress, options: [.new]) { [weak self, weak webView] _, _ in
            guard let self = self else { return }
            if self.kind == .kernel, let state = self.kernelNavigationState {
                self.progress = state.loading ? 0.5 : 1
            } else { self.progress = webView?.estimatedProgress ?? 0 }
            self.notifyChange()
        })
        observations.append(webView.observe(\.isLoading, options: [.new]) { [weak self, weak webView] _, _ in
            guard let self = self else { return }
            self.isLoading = self.kind == .kernel ? (self.kernelNavigationState?.loading ?? (webView?.isLoading ?? false))
                : (webView?.isLoading ?? false)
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
        if kind == .kernel, let state = kernelNavigationState, !state.title.isEmpty {
            title = state.title
            notifyChange()
            return
        }
        let raw = webView?.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if isStartPage {
            title = "新标签页"
        } else if !raw.isEmpty {
            title = raw
        } else if let host = currentURL?.host, !host.isEmpty {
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
        guard let webView = webView else { return }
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
        loadingLocalHTML = true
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
        bridge?.documentWillChange()
        kernelNavigationState = nil
        kernelStateGeneration = nil
        isLoading = true
        progress = 0
        notifyChange()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        notifyChange()
    }

    /// M5：WebContent 进程被系统终止（OOM、SIGSEGV、看门狗）。恢复由 PageHealthMonitor 决策。
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard self.webView === webView else { return }
        auroraDebugLog("WEB_CONTENT_TERMINATED \(displayURL)")
        handleWebContentProcessTermination(simulated: false)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loadingLocalHTML = false
        isLoading = kind == .kernel ? (kernelNavigationState?.loading ?? false) : false
        progress = isLoading ? 0.5 : 1
        if translationNavigation === navigation {
            translationNavigation = nil
        } else if translationNavigation == nil,
                  let originalURL = translation?.originalURL, webView.url == originalURL {
            translation = nil
        }
        if showingErrorPage {
            // 错误页也是本地加载完成，保持地址栏与标签状态即可
            finishCrashRecovery(success: false)
            notifyChange()
            windowController?.tabDidFinish(self)
            return
        }
        finishCrashRecovery(success: true)
        restoreScrollPosition(on: webView)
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
        loadingLocalHTML = false
        // 用户主动取消/新导航打断不算失败
        if nsError.code == NSURLErrorCancelled { return }
        isLoading = false
        progress = 0
        finishCrashRecovery(success: false)
        if let session = translation, translationNavigation === navigation {
            clearTranslation()
            // 导航尚未提交时原页面仍在；已提交译文导航则重新加载原地址
            if webView?.url != session.originalURL {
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
        let targetFrame = navigationAction.targetFrame
        // 子框架导航不受「主文档必须是 aurora://」限制：脚本沙箱就是靠隐藏 iframe 驱动的，
        // iframe 的首次 about:blank 导航在某些 WebKit 版本里 targetFrame 为空，
        // 若被当成主框架 cancel 掉，会让宿主页面的事件循环停住（整页零盒）。
        if targetFrame?.isMainFrame == false {
            if ["http", "https", "about", "data"].contains(url.scheme?.lowercased() ?? "") {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
            }
            return
        }
        // 错误页与崩溃页由 loadHTMLString 产生 about:blank，必须放行
        if loadingLocalHTML && url.absoluteString == "about:blank" {
            decisionHandler(.allow)
            return
        }
        let targetHost = url.host?.lowercased() ?? ""
        // 起始页标签同时承载 aurora://settings；内核标签只允许 kernel
        let allowedHosts: Set<String> = kind == .kernel ? ["kernel"] : ["start", "settings"]
        guard AuroraKernelBridge.trustedHostURL(url), allowedHosts.contains(targetHost) else {
            decisionHandler(.cancel)
            return
        }
        // 用户进入新页面后，休眠前的历史栈不再与当前 WebKit 导航树混用
        if navigationAction.navigationType == .linkActivated || navigationAction.navigationType == .formSubmitted {
            restoredBackURLs.removeAll()
            restoredForwardURLs.removeAll()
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
            // Unknown and script schemes are blocked; only explicit mailto/tel actions leave the app.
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
}

// MARK: - UI 代理

extension BrowserTab: WKUIDelegate {
    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard navigationAction.targetFrame == nil, let controller = windowController else { return nil }
        // 弹出窗口同样走自研内核：从导航请求取真实地址新建内核标签，不创建 WebKit 页面
        if let url = navigationAction.request.url {
            let scheme = url.scheme?.lowercased() ?? ""
            if scheme == "http" || scheme == "https" {
                controller.createTab(url: url, activate: true)
            }
        }
        return nil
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
