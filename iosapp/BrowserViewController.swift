import UIKit
import WebKit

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
        // 兼容旧地址：aurora://start 指向包内起始页
        if lower.hasPrefix("aurora://") {
            return LocalStartPage.indexURL
        }
        let explicit = ["http://", "https://", "file://", "about:", "data:"]
        if explicit.contains(where: { lower.hasPrefix($0) }) {
            return URL(string: text)
        }
        let hostPart = text.split(separator: "/").first.map(String.init) ?? text
        let looksLikeHost = hostPart.contains(".") || hostPart.lowercased().hasPrefix("localhost")
        if looksLikeHost, !text.contains(" ") {
            return URL(string: "https://" + text)
        }
        let encoded = text.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? text
        return URL(string: "https://www.baidu.com/s?wd=" + encoded)
    }

    @objc private func goBack() { activeTab?.webView.goBack() }
    @objc private func goForward() { activeTab?.webView.goForward() }
    @objc private func reloadPage() { activeTab?.webView.reload() }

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
