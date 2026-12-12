import UIKit
import WebKit
import Darwin

/// 弱引用消息代理，避免 WKUserContentController 强持有控制器
private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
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

/// AI 请求重定向守卫：公网地址 302 到私网/环回地址时直接拒绝
private final class AIProxyRedirectGuard: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        if let url = request.url, BrowserViewController.isAllowedAIURL(url) {
            completionHandler(request)
        } else {
            completionHandler(nil)
        }
    }
}

/// iOS 版浏览器主界面：顶部地址栏、底部工具栏、每个标签一个 WKWebView
final class BrowserViewController: UIViewController {

    private static let processPool = WKProcessPool()
    /// 包内起始页（file:// 读取）
    private static var startURL: URL? { LocalStartPage.indexURL }

    private var tabs: [BrowserTab] = []
    private var activeIndex = 0
    private var activeTab: BrowserTab? {
        tabs.indices.contains(activeIndex) ? tabs[activeIndex] : nil
    }

    private let container = UIView()
    private let addressField = UITextField()
    private let progressView = UIProgressView(progressViewStyle: .default)
    private let backButton = UIButton(type: .system)
    private let forwardButton = UIButton(type: .system)
    private let reloadButton = UIButton(type: .system)
    private let homeButton = UIButton(type: .system)
    private let translateButton = UIButton(type: .system)
    private let aiButton = UIButton(type: .system)
    private let settingsButton = UIButton(type: .system)
    private let newTabButton = UIButton(type: .system)
    private let tabsButton = UIButton(type: .system)
    private var downloadNames: [ObjectIdentifier: String] = [:]

    // MARK: - 生命周期

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        setupChrome()
        addTab(url: initialURLFromArguments(), activate: true)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .default }

    /// 支持 simctl 传入 --url：便于无人值守验证
    private func initialURLFromArguments() -> URL? {
        let args = ProcessInfo.processInfo.arguments
        if let index = args.firstIndex(of: "--url"), index + 1 < args.count {
            return URL(string: args[index + 1])
        }
        return nil
    }

    // MARK: - 界面

    private func setupChrome() {
        container.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(container)

        addressField.translatesAutoresizingMaskIntoConstraints = false
        addressField.borderStyle = .roundedRect
        addressField.backgroundColor = .secondarySystemBackground
        addressField.font = .systemFont(ofSize: 15)
        addressField.autocapitalizationType = .none
        addressField.autocorrectionType = .no
        addressField.keyboardType = .URL
        addressField.returnKeyType = .go
        addressField.clearButtonMode = .whileEditing
        addressField.placeholder = "搜索或输入网址"
        addressField.delegate = self
        addressField.addTarget(self, action: #selector(selectAllText), for: .editingDidBegin)
        view.addSubview(addressField)

        progressView.translatesAutoresizingMaskIntoConstraints = false
        progressView.progressTintColor = UIColor(red: 0.20, green: 0.42, blue: 0.95, alpha: 1)
        progressView.trackTintColor = .clear
        progressView.isHidden = true
        view.addSubview(progressView)

        let bottomBar = UIStackView(arrangedSubviews: [
            makeToolButton(backButton, symbol: "chevron.left", action: #selector(goBack)),
            makeToolButton(forwardButton, symbol: "chevron.right", action: #selector(goForward)),
            makeToolButton(reloadButton, symbol: "arrow.clockwise", action: #selector(reloadPage)),
            makeToolButton(homeButton, symbol: "house", action: #selector(goHome)),
            makeToolButton(translateButton, symbol: "character.book.closed", action: #selector(showTranslationMenu)),
            makeToolButton(aiButton, symbol: "sparkles", action: #selector(toggleAIAssistant)),
            makeToolButton(settingsButton, symbol: "gearshape", action: #selector(openSettingsPage)),
            makeToolButton(newTabButton, symbol: "plus", action: #selector(newTab)),
            makeToolButton(tabsButton, symbol: "square.on.square", action: #selector(showTabs))
        ])
        bottomBar.translatesAutoresizingMaskIntoConstraints = false
        bottomBar.axis = .horizontal
        bottomBar.distribution = .fillEqually
        bottomBar.alignment = .center
        view.addSubview(bottomBar)

        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            addressField.topAnchor.constraint(equalTo: guide.topAnchor, constant: 6),
            addressField.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 12),
            addressField.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -12),
            addressField.heightAnchor.constraint(equalToConstant: 36),

            progressView.topAnchor.constraint(equalTo: addressField.bottomAnchor, constant: 4),
            progressView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            progressView.heightAnchor.constraint(equalToConstant: 2),

            container.topAnchor.constraint(equalTo: progressView.bottomAnchor),
            container.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            container.bottomAnchor.constraint(equalTo: bottomBar.topAnchor),

            bottomBar.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 8),
            bottomBar.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -8),
            bottomBar.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -2),
            bottomBar.heightAnchor.constraint(equalToConstant: 42)
        ])
        refreshChrome()
    }

    @discardableResult
    private func makeToolButton(_ button: UIButton, symbol: String, action: Selector) -> UIButton {
        button.setImage(UIImage(systemName: symbol), for: .normal)
        button.tintColor = .label
        button.addTarget(self, action: action, for: .touchUpInside)
        button.heightAnchor.constraint(equalToConstant: 36).isActive = true
        return button
    }

    // MARK: - 标签管理

    private func makeTab(url: URL?) -> BrowserTab {
        let aurora = LocalStartPage.isLocal(url)
        let config = WKWebViewConfiguration()
        config.processPool = Self.processPool
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true

        if aurora {
            // 起始页以 file:// 加载，允许页内读取同目录资源（wasm 等）
            config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
            config.userContentController.add(WeakScriptHandler(self), name: "auroraShell")
            config.userContentController.add(WeakScriptHandler(self), name: "auroraPlatform")
            config.userContentController.add(WeakScriptHandler(self), name: "auroraAIFetch")
            config.userContentController.addUserScript(
                WKUserScript(source: IOSScripts.platformBridge, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
            config.userContentController.addUserScript(
                WKUserScript(source: IOSScripts.shellBridge, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
            config.userContentController.addUserScript(
                WKUserScript(source: IOSScripts.hideChrome, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
        }

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = IOSScripts.userAgent
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.keyboardDismissMode = .onDrag
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }

        let tab = BrowserTab(webView: webView)
        tab.observations.append(webView.observe(\.title, options: [.new]) { [weak self] _, _ in
            self?.syncTitle()
        })
        tab.observations.append(webView.observe(\.url, options: [.new]) { [weak self] _, _ in
            self?.refreshChrome()
        })
        tab.observations.append(webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
            self?.refreshProgress()
        })
        tab.observations.append(webView.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in
            self?.refreshChrome()
        })
        tab.observations.append(webView.observe(\.canGoForward, options: [.new]) { [weak self] _, _ in
            self?.refreshChrome()
        })
        return tab
    }

    private func addTab(url: URL?, activate shouldActivate: Bool) {
        // 先把 nil 归一成起始页地址，保证注入脚本与页面配置一致
        let target = url ?? Self.startURL
        let tab = makeTab(url: target)
        container.addSubview(tab.webView)
        tab.webView.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            tab.webView.topAnchor.constraint(equalTo: container.topAnchor),
            tab.webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            tab.webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            tab.webView.bottomAnchor.constraint(equalTo: container.bottomAnchor)
        ])
        tab.webView.isHidden = true
        tabs.append(tab)
        if shouldActivate {
            activate(tab)
        }
        load(target, in: tab)
        refreshChrome()
    }

    private func activate(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0 === tab }) else { return }
        activeIndex = index
        for item in tabs {
            item.webView.isHidden = (item !== tab)
        }
        container.bringSubviewToFront(tab.webView)
        refreshChrome()
    }

    private func closeActiveTab() {
        guard tabs.indices.contains(activeIndex) else { return }
        let closing = tabs.remove(at: activeIndex)
        closing.webView.removeFromSuperview()
        closing.observations.forEach { $0.invalidate() }
        if tabs.isEmpty {
            activeIndex = 0
            addTab(url: nil, activate: true)
            return
        }
        activeIndex = min(activeIndex, tabs.count - 1)
        activate(tabs[activeIndex])
    }

    private func load(_ url: URL?, in tab: BrowserTab) {
        guard let url = url else { return }
        tab.translation = nil
        tab.translationNavigation = nil
        if LocalStartPage.isLocal(url) {
            let root = LocalStartPage.directory ?? url.deletingLastPathComponent()
            tab.webView.loadFileURL(url, allowingReadAccessTo: root)
        } else {
            tab.webView.load(URLRequest(url: url))
        }
    }

    // MARK: - 导航

    private func navigate(to input: String) {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let url = Self.resolveURL(text) else { return }
        let desiredAurora = LocalStartPage.isLocal(url)
        let currentAurora = LocalStartPage.isLocal(activeTab?.webView.url)
        // 起始页/内核页需要专属配置，类型不匹配时新建标签
        if activeTab == nil || desiredAurora != currentAurora {
            addTab(url: url, activate: true)
        } else if let tab = activeTab {
            load(url, in: tab)
        }
        addressField.resignFirstResponder()
    }

    static func resolveURL(_ text: String) -> URL? {
        let lower = text.lowercased()
        // 兼容旧地址：aurora://start 指向包内起始页；aurora://settings/<section> 还原到设置分类
        if lower.hasPrefix("aurora://") {
            if let parsed = URL(string: text), parsed.host?.lowercased() == "settings",
               let base = LocalStartPage.indexURL {
                var section = parsed.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                if section.isEmpty,
                   let components = URLComponents(url: parsed, resolvingAgainstBaseURL: false),
                   let query = components.queryItems?.first(where: { $0.name.lowercased() == "section" })?.value {
                    section = query.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                }
                if var target = URLComponents(url: base, resolvingAgainstBaseURL: false) {
                    target.query = "auroraSettings=" + (section.isEmpty ? "appearance" : section)
                    if let settingsURL = target.url { return settingsURL }
                }
            }
            return LocalStartPage.indexURL
        }
        let explicit = ["http://", "https://", "file://", "about:", "data:"]
        if explicit.contains(where: { lower.hasPrefix($0) }) {
            return URL(string: text)
        }
        let hostPart = text.split(separator: "/").first.map(String.init) ?? text
        let looksLikeHost = hostPart.contains(".") || hostPart.lowercased().hasPrefix("localhost")
            || hostPart.contains(":")
        if looksLikeHost, !text.contains(" ") {
            // 内网设备通常只有 HTTP：给 192.168.1.1 补 https:// 只会拿到证书错误。
            return URL(string: (isPlainHttpHost(hostPart) ? "http://" : "https://") + text)
        }
        let encoded = text.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? text
        return URL(string: "https://www.baidu.com/s?wd=" + encoded)
    }

    /// 判定「通常只有 HTTP」的内网主机：IP 字面量（v4/v6）、localhost。
    /// 与 Windows UrlResolver.IsPlainHttpHost、macOS isPlainHttpHost、js/engine.js 规则一致。
    static func isPlainHttpHost(_ authority: String) -> Bool {
        var host = authority
        if host.hasPrefix("["), let end = host.firstIndex(of: "]") {
            host = String(host[host.startIndex...end])
        } else if let colon = host.firstIndex(of: ":") {
            host = String(host[host.startIndex..<colon])
        }
        let name = host.lowercased()
        if name.isEmpty { return false }
        if name == "localhost" || name.hasPrefix("localhost.") { return true }
        if name.hasPrefix("[") || name.contains(":") { return true }
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        return parts.allSatisfy { part in
            !part.isEmpty && part.count <= 3 && part.allSatisfy { $0.isNumber } && (Int(part) ?? 256) <= 255
        }
    }

    @objc private func goBack() { activeTab?.webView.goBack() }
    @objc private func goForward() { activeTab?.webView.goForward() }
    @objc private func reloadPage() { activeTab?.webView.reload() }

    /// 右侧 AI 助手仅在包内起始页/设置页可用
    @objc private func toggleAIAssistant() {
        guard let tab = activeTab, LocalStartPage.isLocal(tab.webView.url) else {
            let alert = UIAlertController(title: "AI 助手",
                                          message: "AI 助手目前只在 Aurora 内置页面中可用。",
                                          preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "知道了", style: .default))
            present(alert, animated: true)
            return
        }
        tab.webView.evaluateJavaScript("window.AuroraAI && window.AuroraAI.toggle();",
                                       completionHandler: nil)
    }

    /// 打开内置设置页；起始页内直接切换，其他页面新建内置标签
    @objc private func openSettingsPage() {
        guard let url = Self.resolveURL("aurora://settings") else { return }
        if let tab = activeTab, LocalStartPage.isLocal(tab.webView.url) {
            load(url, in: tab)
        } else {
            addTab(url: url, activate: true)
        }
    }

    @objc private func showTranslationMenu() {
        guard let tab = activeTab else { return }
        let sheet = UIAlertController(title: "翻译当前网页",
                                      message: "原网页地址将发送给第三方翻译服务",
                                      preferredStyle: .actionSheet)
        if tab.translation != nil {
            sheet.addAction(UIAlertAction(title: "恢复原网页", style: .default) { [weak self, weak tab] _ in
                guard let self = self, let tab = tab, let originalURL = tab.translation?.originalURL else { return }
                self.load(originalURL, in: tab)
            })
        }
        for provider in WebTranslationProvider.allCases {
            for target in WebTranslationTarget.allCases {
                let choice = WebTranslationChoice(provider: provider, target: target)
                let title = "\(provider.displayName)：\(target.displayName)"
                sheet.addAction(UIAlertAction(title: title, style: .default) { [weak self, weak tab] _ in
                    guard let self = self, let tab = tab else { return }
                    self.startTranslation(choice: choice, in: tab)
                })
            }
        }
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = translateButton
            popover.sourceRect = translateButton.bounds
        }
        present(sheet, animated: true)
    }

    private func startTranslation(choice: WebTranslationChoice, in tab: BrowserTab) {
        guard let source = tab.translation?.originalURL ?? tab.webView.url else {
            showAlert("无法翻译", WebTranslationError.unsupportedPage.localizedDescription)
            return
        }
        do {
            let translatedURL = try WebTranslationURLBuilder.makeURL(source: source, choice: choice)
            tab.translation = WebTranslationSession(originalURL: source,
                                                    provider: choice.provider,
                                                    target: choice.target)
            tab.translationNavigation = tab.webView.load(URLRequest(url: translatedURL))
            refreshChrome()
        } catch {
            showAlert("无法翻译", error.localizedDescription)
        }
    }

    @objc private func goHome() {
        guard let tab = activeTab else { return }
        if LocalStartPage.isLocal(tab.webView.url) {
            load(Self.startURL, in: tab)
        } else {
            addTab(url: Self.startURL, activate: true)
        }
    }

    @objc private func newTab() {
        addTab(url: nil, activate: true)
        addressField.becomeFirstResponder()
    }

    @objc private func showTabs() {
        let sheet = UIAlertController(title: "标签页（\(tabs.count)）", message: nil, preferredStyle: .actionSheet)
        for (index, tab) in tabs.enumerated() {
            let name = tab.title.isEmpty ? "新标签页" : tab.title
            let prefix = index == activeIndex ? "● " : ""
            sheet.addAction(UIAlertAction(title: prefix + String(name.prefix(28)), style: .default) { [weak self] _ in
                self?.activate(tab)
            })
        }
        sheet.addAction(UIAlertAction(title: "关闭当前标签", style: .destructive) { [weak self] _ in
            self?.closeActiveTab()
        })
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = tabsButton
            popover.sourceRect = tabsButton.bounds
        }
        present(sheet, animated: true)
    }

    @objc private func selectAllText() {
        addressField.selectAll(nil)
    }

    // MARK: - 状态同步

    private func syncTitle() {
        guard let tab = activeTab else { return }
        if LocalStartPage.isLocal(tab.webView.url) {
            tab.title = "新标签页"
        } else if let raw = tab.webView.title, !raw.isEmpty {
            tab.title = raw
        } else if let host = tab.webView.url?.host {
            tab.title = host
        }
        refreshChrome()
    }

    private func refreshChrome() {
        guard let tab = activeTab else { return }
        let isAurora = LocalStartPage.isLocal(tab.webView.url)
        if addressField.isFirstResponder == false {
            if let originalURL = tab.translation?.originalURL {
                addressField.text = originalURL.absoluteString
            } else if isAurora || tab.webView.url == nil {
                addressField.text = ""
            } else {
                addressField.text = tab.webView.url?.absoluteString
            }
        }
        translateButton.tintColor = tab.translation == nil ? .label : .systemBlue
        translateButton.accessibilityLabel = tab.translation == nil ? "翻译当前网页" : "已翻译，点击可恢复原网页"
        aiButton.isEnabled = isAurora
        aiButton.alpha = isAurora ? 1 : 0.35
        aiButton.accessibilityLabel = "AI 助手"
        backButton.isEnabled = tab.webView.canGoBack
        forwardButton.isEnabled = tab.webView.canGoForward
        tabsButton.accessibilityLabel = "标签页 \(tabs.count)"
        refreshProgress()
    }

    private func refreshProgress() {
        guard let tab = activeTab else { return }
        let value = tab.webView.estimatedProgress
        progressView.isHidden = value <= 0.001 || value >= 0.999
        progressView.setProgress(Float(value), animated: false)
    }

    private func showAlert(_ title: String, _ message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        present(alert, animated: true)
    }
}

// MARK: - 地址栏

extension BrowserViewController: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        navigate(to: textField.text ?? "")
        return true
    }
}

// MARK: - 导航代理

extension BrowserViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let tab = tabs.first(where: { $0.webView === webView }) else { return }
        if tab.translationNavigation === navigation {
            tab.translationNavigation = nil
        } else if tab.translationNavigation == nil,
                  let originalURL = tab.translation?.originalURL, webView.url == originalURL {
            tab.translation = nil
        }
        if tab === activeTab { refreshChrome() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleNavigationFailure(error, navigation: navigation, webView: webView)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleNavigationFailure(error, navigation: navigation, webView: webView)
    }

    private func handleNavigationFailure(_ error: Error, navigation: WKNavigation?, webView: WKWebView) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        guard let tab = tabs.first(where: { $0.webView === webView }),
              let session = tab.translation, tab.translationNavigation === navigation else { return }
        tab.translation = nil
        tab.translationNavigation = nil
        if webView.url != session.originalURL {
            load(session.originalURL, in: tab)
        }
        if tab === activeTab {
            showAlert("翻译失败", "已保留或恢复原网页，请稍后重试")
        }
        refreshChrome()
    }

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        switch url.scheme?.lowercased() ?? "" {
        case "http", "https", "file", "about", "aurora", "data", "blob":
            decisionHandler(.allow)
        case "mailto", "tel", "sms", "facetime":
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        default:
            if UIApplication.shared.canOpenURL(url) {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame && !navigationResponse.canShowMIMEType {
            if #available(iOS 14.5, *) {
                decisionHandler(.download)
                return
            }
        }
        decisionHandler(.allow)
    }

    @available(iOS 14.5, *)
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse,
                 didBecome download: WKDownload) {
        download.delegate = self
    }

    @available(iOS 14.5, *)
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction,
                 didBecome download: WKDownload) {
        download.delegate = self
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}

// MARK: - 新窗口与 JS 弹窗

extension BrowserViewController: WKUIDelegate {
    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard navigationAction.targetFrame == nil else { return nil }
        addTab(url: navigationAction.request.url, activate: true)
        return tabs.last?.webView
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text)
        })
        present(alert, animated: true)
    }
}

// MARK: - aurora 页面消息桥

extension BrowserViewController: WKScriptMessageHandler {
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        let body = message.body as? [String: Any]
        if message.name == "auroraShell", isTrustedLocalStartFrame(message),
           let text = body?["text"] as? String {
            navigate(to: text)
            return
        }
        if message.name == "auroraAIFetch" {
            guard isTrustedLocalStartFrame(message), let webView = message.webView,
                  let id = body?["id"] as? String,
                  let raw = body?["url"] as? String,
                  let url = URL(string: raw) else { return }
            handleAIFetch(webView: webView, id: id, url: url, body: body ?? [:])
            return
        }
        guard message.name == "auroraPlatform", isTrustedLocalStartFrame(message),
              let webView = message.webView,
              let id = body?["id"] as? String,
              let url = body?["url"] as? String else { return }
        guard url == IOSScripts.updateDownloadURL, let target = URL(string: IOSScripts.updateDownloadURL) else {
            resolveExternal(webView: webView, id: id, ok: false, error: "invalid URL")
            return
        }
        UIApplication.shared.open(target, options: [:]) { [weak self] success in
            self?.resolveExternal(webView: webView, id: id, ok: success)
        }
    }

    private func resolveExternal(webView: WKWebView, id: String, ok: Bool, error: String? = nil) {
        var payload: [String: Any] = ["ok": ok]
        if let error = error { payload["error"] = error }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let escapedID = String(data: (try? JSONSerialization.data(withJSONObject: [id])) ?? Data(), encoding: .utf8) ?? "\"\""
        let script = "window.__auroraOpenExternalResolve && __auroraOpenExternalResolve(\(escapedID), \(json));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    // MARK: - AI 请求代理（仅内置页面，限制 http(s) 且拒绝本机/私网地址）

    private static let aiProxyAllowedHeaders: Set<String> = [
        "content-type", "accept", "authorization", "x-api-key", "anthropic-version",
        "anthropic-dangerous-direct-browser-access"
    ]

    private func handleAIFetch(webView: WKWebView, id: String, url: URL, body: [String: Any]) {
        let method = ((body["method"] as? String) ?? "POST").uppercased()
        guard method == "POST" || method == "GET" else {
            resolveAIFetch(webView: webView, id: id, payload: ["error": "unsupported method"])
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 60
        if let headers = body["headers"] as? [String: Any] {
            for (key, value) in headers {
                guard Self.aiProxyAllowedHeaders.contains(key.lowercased()) else { continue }
                request.setValue(String(describing: value), forHTTPHeaderField: key)
            }
        }
        if let payload = body["body"] as? String, method == "POST" {
            guard payload.utf8.count <= 1_048_576 else {
                resolveAIFetch(webView: webView, id: id, payload: ["error": "request body too large"])
                return
            }
            request.httpBody = Data(payload.utf8)
        }
        // DNS 解析可能阻塞：把校验与请求放到后台队列；重定向目标会再次校验
        DispatchQueue.global(qos: .utility).async { [weak self, weak webView] in
            guard let self, let webView else { return }
            guard Self.isAllowedAIURL(url) else {
                DispatchQueue.main.async {
                    self.resolveAIFetch(webView: webView, id: id, payload: ["error": "blocked URL"])
                }
                return
            }
            let redirectGuard = AIProxyRedirectGuard()
            let session = URLSession(configuration: .ephemeral, delegate: redirectGuard, delegateQueue: nil)
            let task = session.dataTask(with: request) { data, response, error in
                session.finishTasksAndInvalidate()
                DispatchQueue.main.async {
                    if let error {
                        self.resolveAIFetch(webView: webView, id: id,
                                            payload: ["error": error.localizedDescription])
                        return
                    }
                    guard let data, data.count <= 4_194_304 else {
                        self.resolveAIFetch(webView: webView, id: id,
                                            payload: ["error": "response too large"])
                        return
                    }
                    let http = response as? HTTPURLResponse
                    let text = String(data: data, encoding: .utf8) ?? ""
                    self.resolveAIFetch(webView: webView, id: id, payload: [
                        "status": http?.statusCode ?? 0,
                        "body": text
                    ])
                }
            }
            task.resume()
        }
    }

    private func resolveAIFetch(webView: WKWebView, id: String, payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8),
              let idData = try? JSONSerialization.data(withJSONObject: [id]),
              let idJSON = String(data: idData, encoding: .utf8) else { return }
        let script = "window.__auroraAIFetchResolve && window.__auroraAIFetchResolve(\(idJSON), \(json));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    fileprivate static func isAllowedAIURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              var host = url.host?.lowercased() else { return false }
        while host.hasSuffix(".") { host.removeLast() }
        guard !host.isEmpty else { return false }
        if host == "localhost" || host.hasSuffix(".localhost") ||
            host.hasSuffix(".local") || host.hasSuffix(".internal") {
            return false
        }
        // 纯数字 / 点 / 十六进制写法必须是标准 IPv4：挡住 127.1、2130706433 等变体
        if host.range(of: "^[0-9.]+$", options: .regularExpression) != nil ||
            host.range(of: "^0[xX][0-9a-fA-F.]+$", options: .regularExpression) != nil {
            var addr = in_addr()
            guard host.withCString({ inet_pton(AF_INET, $0, &addr) }) == 1 else { return false }
            return !isPrivateIPv4(addr)
        }
        if isLiteralIP(host) {
            return !isPrivateAddress(host)
        }
        // 域名必须解析成功，且所有解析结果都是公网地址（阻断 nip.io 之类的 DNS 绕过）
        return resolvesToPublicAddress(host)
    }

    fileprivate static func isLiteralIP(_ host: String) -> Bool {
        var v4 = in_addr()
        var v6 = in6_addr()
        return host.withCString { inet_pton(AF_INET, $0, &v4) } == 1 ||
            host.withCString { inet_pton(AF_INET6, $0, &v6) } == 1
    }

    fileprivate static func resolvesToPublicAddress(_ host: String) -> Bool {
        var hints = addrinfo(ai_flags: 0, ai_family: AF_UNSPEC, ai_socktype: SOCK_STREAM,
                             ai_protocol: 0, ai_addrlen: 0, ai_canonname: nil,
                             ai_addr: nil, ai_next: nil)
        var result: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, nil, &hints, &result) == 0, let list = result else { return false }
        defer { freeaddrinfo(list) }
        var cursor: UnsafeMutablePointer<addrinfo>? = list
        var found = false
        while let info = cursor {
            var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(info.pointee.ai_addr, info.pointee.ai_addrlen, &buffer,
                           socklen_t(buffer.count), nil, 0, NI_NUMERICHOST) == 0 {
                var address = String(cString: buffer)
                if let percent = address.firstIndex(of: "%") {
                    address = String(address[..<percent])
                }
                found = true
                if isPrivateAddress(address) { return false }
            }
            cursor = info.pointee.ai_next
        }
        return found
    }

    fileprivate static func isPrivateAddress(_ host: String) -> Bool {
        var ipv4 = in_addr()
        if host.withCString({ inet_pton(AF_INET, $0, &ipv4) }) == 1 {
            return isPrivateIPv4(ipv4)
        }
        var ipv6 = in6_addr()
        if host.withCString({ inet_pton(AF_INET6, $0, &ipv6) }) == 1 {
            return isPrivateIPv6(ipv6)
        }
        return true
    }

    fileprivate static func isPrivateIPv4(_ addr: in_addr) -> Bool {
        let value = UInt32(bigEndian: addr.s_addr)
        let first = UInt8((value >> 24) & 0xFF)
        let second = UInt8((value >> 16) & 0xFF)
        let third = UInt8((value >> 8) & 0xFF)
        if first == 0 || first == 10 || first == 127 { return true }
        if first == 100 && (64...127).contains(second) { return true }
        if first == 169 && second == 254 { return true }
        if first == 172 && (16...31).contains(second) { return true }
        if first == 192 && second == 0 { return true }
        if first == 192 && second == 88 && third == 99 { return true }
        if first == 192 && second == 168 { return true }
        if first == 198 && (18...19).contains(second) { return true }
        if first == 198 && second == 51 && third == 100 { return true }
        if first == 203 && second == 0 && third == 113 { return true }
        if first >= 224 { return true }
        return false
    }

    fileprivate static func isPrivateIPv6(_ addr: in6_addr) -> Bool {
        let bytes = withUnsafeBytes(of: addr) { Array($0) }
        guard bytes.count == 16 else { return true }
        // :: 与 IPv4-compatible ::a.b.c.d
        if bytes[0..<12].allSatisfy({ $0 == 0 }) { return true }
        // IPv4-mapped ::ffff:a.b.c.d
        if bytes[0..<10].allSatisfy({ $0 == 0 }) && bytes[10] == 0xFF && bytes[11] == 0xFF {
            let ipv4 = (UInt32(bytes[12]) << 24) | (UInt32(bytes[13]) << 16) |
                (UInt32(bytes[14]) << 8) | UInt32(bytes[15])
            var mapped = in_addr()
            mapped.s_addr = in_addr_t(ipv4).bigEndian
            return isPrivateIPv4(mapped)
        }
        if bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0x80 { return true } // fe80::/10
        if bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0xC0 { return true } // fec0::/10
        if (bytes[0] & 0xFE) == 0xFC { return true } // fc00::/7
        if bytes[0] == 0xFF { return true } // ff00::/8
        if bytes[0] == 0x20 && bytes[1] == 0x01 && bytes[2] == 0x0D && bytes[3] == 0xB8 { return true }
        if bytes[0] == 0x20 && bytes[1] == 0x01 && bytes[2] == 0 && bytes[3] == 0 { return true }
        if bytes[0] == 0x20 && bytes[1] == 0x02 { return true }
        if bytes[0] == 0x00 && bytes[1] == 0x64 && bytes[2] == 0xFF && bytes[3] == 0x9B { return true }
        return false
    }
}

// MARK: - 下载（保存到「文件」App 的 Aurora 目录）

@available(iOS 14.5, *)
extension BrowserViewController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let manager = FileManager.default
        guard let directory = manager.urls(for: .documentDirectory, in: .userDomainMask).first else {
            completionHandler(nil)
            return
        }
        var name = suggestedFilename.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { name = "下载文件" }
        var target = directory.appendingPathComponent(name)
        let base = target.deletingPathExtension().lastPathComponent
        let ext = target.pathExtension
        var counter = 1
        while manager.fileExists(atPath: target.path) {
            let candidate = ext.isEmpty ? "\(base) (\(counter))" : "\(base) (\(counter)).\(ext)"
            target = directory.appendingPathComponent(candidate)
            counter += 1
        }
        downloadNames[ObjectIdentifier(download)] = target.lastPathComponent
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        let name = downloadNames.removeValue(forKey: ObjectIdentifier(download)) ?? ""
        showAlert("下载完成", name.isEmpty ? "文件已保存到「文件」App 的 Aurora 目录" : "已保存：\(name)")
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadNames.removeValue(forKey: ObjectIdentifier(download))
        showAlert("下载失败", error.localizedDescription)
    }
}
