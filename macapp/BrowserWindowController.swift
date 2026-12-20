import Cocoa
import WebKit

/// 原生浏览器窗口：标签条 + 工具栏 + 内容宿主，真实页面由每个标签的 WKWebView 承载
final class BrowserWindowController: NSWindowController, WKScriptMessageHandler {
    private(set) var tabs: [BrowserTab] = []
    private(set) var activeTab: BrowserTab?

    private let tabStrip = TabStripView()
    private let toolbar = NSView()
    private let contentHost = NSView()
    private let progressBar = ProgressBarView()

    private let backButton = NSButton()
    private let forwardButton = NSButton()
    private let reloadButton = NSButton()
    private let homeButton = NSButton()
    private let kernelButton = NSButton()
    private let downloadsButton = NSButton()
    private let translateButton = NSButton()
    private let aiButton = NSButton()
    private let settingsButton = NSButton()
    private let toastLabel = NSTextField(labelWithString: "")
    private var toastTimer: Timer?

    private let omniboxContainer = NSView()
    private let omnibox = OmniboxField()
    private let securityIcon = NSImageView()

    private var tabSignature = ""
    private var sessionSaveWorkItem: DispatchWorkItem?
    private var memoryPressureSource: DispatchSourceMemoryPressure?
    /// 默认只保留活动标签与最近 6 个后台标签；自检可设为 0 关闭休眠做基线对比
    private let liveTabLimit: Int = {
        let env = ProcessInfo.processInfo.environment
        if env["AURORA_HIBERNATION"] == "0" { return Int.max }
        if let raw = env["AURORA_LIVE_TABS"], let value = Int(raw) { return max(1, value) }
        return 7
    }()
    var selfTestRunner: SelfTestRunner?
    /// M4 原生绘制桥：按发送方 WebView 找到所属标签的渲染器
    private lazy var paintBridge = NativePaintBridge { [weak self] webView in
        self?.tabs.first(where: { $0.webView === webView })?.nativeRenderer
    }

    init() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1380, height: 920),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered,
                              defer: false)
        window.title = "Aurora"
        window.minSize = NSSize(width: 900, height: 600)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.isReleasedWhenClosed = false
        window.backgroundColor = NSColor(calibratedRed: 0.925, green: 0.937, blue: 0.953, alpha: 1)
        super.init(window: window)
        setupUI()
        restoreOrCreateTabs()
        setupMemoryManagement()
    }

    deinit {
        memoryPressureSource?.cancel()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    // MARK: - 界面搭建

    private func setupUI() {
        guard let content = window?.contentView else { return }
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor(calibratedRed: 0.973, green: 0.976, blue: 0.98, alpha: 1).cgColor

        tabStrip.delegate = self
        tabStrip.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(tabStrip)

        toolbar.translatesAutoresizingMaskIntoConstraints = false
        toolbar.wantsLayer = true
        toolbar.layer?.backgroundColor = NSColor(calibratedRed: 0.945, green: 0.953, blue: 0.965, alpha: 1).cgColor
        content.addSubview(toolbar)

        progressBar.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(progressBar)

        contentHost.translatesAutoresizingMaskIntoConstraints = false
        contentHost.wantsLayer = true
        contentHost.layer?.masksToBounds = true
        contentHost.layer?.backgroundColor = NSColor.white.cgColor
        content.addSubview(contentHost)

        toastLabel.isHidden = true
        toastLabel.alignment = .center
        toastLabel.font = NSFont.systemFont(ofSize: 12, weight: .medium)
        toastLabel.textColor = NSColor.white
        toastLabel.drawsBackground = true
        toastLabel.backgroundColor = NSColor(calibratedWhite: 0.12, alpha: 0.92)
        toastLabel.wantsLayer = true
        toastLabel.layer?.cornerRadius = 8
        toastLabel.layer?.masksToBounds = true
        toastLabel.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(toastLabel)

        NSLayoutConstraint.activate([
            tabStrip.topAnchor.constraint(equalTo: content.topAnchor),
            tabStrip.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            tabStrip.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            tabStrip.heightAnchor.constraint(equalToConstant: 38),

            toolbar.topAnchor.constraint(equalTo: tabStrip.bottomAnchor),
            toolbar.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            toolbar.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            toolbar.heightAnchor.constraint(equalToConstant: 46),

            progressBar.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            progressBar.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            progressBar.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            progressBar.heightAnchor.constraint(equalToConstant: 2),

            contentHost.topAnchor.constraint(equalTo: progressBar.bottomAnchor),
            contentHost.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            contentHost.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            contentHost.bottomAnchor.constraint(equalTo: content.bottomAnchor),

            toastLabel.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            toastLabel.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -28),
            toastLabel.heightAnchor.constraint(equalToConstant: 30),
            toastLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 200)
        ])

        NotificationCenter.default.addObserver(self, selector: #selector(downloadFinished(_:)),
                                               name: .auroraDownloadFinished, object: nil)

        setupToolbar()
    }

    private func setupToolbar() {
        configureToolButton(backButton, symbol: "chevron.left", tooltip: "后退", action: #selector(goBackAction))
        configureToolButton(forwardButton, symbol: "chevron.right", tooltip: "前进", action: #selector(goForwardAction))
        configureToolButton(reloadButton, symbol: "arrow.clockwise", tooltip: "重新加载", action: #selector(reloadAction))
        configureToolButton(homeButton, symbol: "house", tooltip: "主页", action: #selector(goHomeAction))

        let navStack = NSStackView(views: [backButton, forwardButton, reloadButton, homeButton])
        navStack.orientation = .horizontal
        navStack.spacing = 4
        navStack.alignment = .centerY
        navStack.translatesAutoresizingMaskIntoConstraints = false
        toolbar.addSubview(navStack)

        omniboxContainer.translatesAutoresizingMaskIntoConstraints = false
        omniboxContainer.wantsLayer = true
        omniboxContainer.layer?.cornerRadius = 8
        omniboxContainer.layer?.backgroundColor = NSColor.white.cgColor
        omniboxContainer.layer?.borderWidth = 1
        omniboxContainer.layer?.borderColor = NSColor(calibratedWhite: 0.87, alpha: 1).cgColor
        toolbar.addSubview(omniboxContainer)

        securityIcon.image = NSImage(systemSymbolName: "lock.fill", accessibilityDescription: "安全连接")
        securityIcon.contentTintColor = NSColor(calibratedWhite: 0.55, alpha: 1)
        securityIcon.translatesAutoresizingMaskIntoConstraints = false
        omniboxContainer.addSubview(securityIcon)

        omnibox.translatesAutoresizingMaskIntoConstraints = false
        omnibox.onSubmit = { [weak self] text in self?.navigate(to: text) }
        omnibox.onCancel = { [weak self] in self?.cancelEditing() }
        omniboxContainer.addSubview(omnibox)

        kernelButton.title = "内核"
        kernelButton.isBordered = false
        kernelButton.font = NSFont.systemFont(ofSize: 12, weight: .medium)
        kernelButton.contentTintColor = NSColor(calibratedRed: 0.18, green: 0.43, blue: 0.93, alpha: 1)
        kernelButton.target = self
        kernelButton.action = #selector(openKernelDemo)
        kernelButton.toolTip = "打开 Aurora 自研内核演示"
        kernelButton.translatesAutoresizingMaskIntoConstraints = false
        toolbar.addSubview(kernelButton)

        configureToolButton(downloadsButton, symbol: "arrow.down.circle",
                            tooltip: "打开下载目录", action: #selector(openDownloadsFolder))
        toolbar.addSubview(downloadsButton)

        configureToolButton(translateButton, symbol: "character.book.closed",
                            tooltip: "翻译当前网页", action: #selector(showTranslationMenu))
        toolbar.addSubview(translateButton)

        configureToolButton(aiButton, symbol: "sparkles",
                            tooltip: "AI 助手", action: #selector(toggleAIAssistant))
        toolbar.addSubview(aiButton)

        configureToolButton(settingsButton, symbol: "gearshape",
                            tooltip: "设置", action: #selector(openSettingsPage))
        toolbar.addSubview(settingsButton)

        NSLayoutConstraint.activate([
            navStack.leadingAnchor.constraint(equalTo: toolbar.leadingAnchor, constant: 12),
            navStack.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),

            omniboxContainer.leadingAnchor.constraint(equalTo: navStack.trailingAnchor, constant: 10),
            omniboxContainer.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),
            omniboxContainer.heightAnchor.constraint(equalToConstant: 30),
            omniboxContainer.trailingAnchor.constraint(equalTo: translateButton.leadingAnchor, constant: -10),

            securityIcon.leadingAnchor.constraint(equalTo: omniboxContainer.leadingAnchor, constant: 9),
            securityIcon.centerYAnchor.constraint(equalTo: omniboxContainer.centerYAnchor),
            securityIcon.widthAnchor.constraint(equalToConstant: 12),
            securityIcon.heightAnchor.constraint(equalToConstant: 12),

            omnibox.leadingAnchor.constraint(equalTo: securityIcon.trailingAnchor, constant: 6),
            omnibox.trailingAnchor.constraint(equalTo: omniboxContainer.trailingAnchor, constant: -10),
            omnibox.centerYAnchor.constraint(equalTo: omniboxContainer.centerYAnchor),
            omnibox.heightAnchor.constraint(equalToConstant: 20),

            translateButton.trailingAnchor.constraint(equalTo: aiButton.leadingAnchor, constant: -6),
            translateButton.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),

            aiButton.trailingAnchor.constraint(equalTo: settingsButton.leadingAnchor, constant: -6),
            aiButton.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),

            settingsButton.trailingAnchor.constraint(equalTo: downloadsButton.leadingAnchor, constant: -6),
            settingsButton.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),

            downloadsButton.trailingAnchor.constraint(equalTo: kernelButton.leadingAnchor, constant: -6),
            downloadsButton.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),

            kernelButton.trailingAnchor.constraint(equalTo: toolbar.trailingAnchor, constant: -14),
            kernelButton.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),
            kernelButton.widthAnchor.constraint(equalToConstant: 34)
        ])
    }

    private func configureToolButton(_ button: NSButton, symbol: String, tooltip: String, action: Selector) {
        button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: tooltip)
        button.imagePosition = .imageOnly
        button.isBordered = false
        button.contentTintColor = NSColor(calibratedWhite: 0.28, alpha: 1)
        button.target = self
        button.action = action
        button.toolTip = tooltip
        button.translatesAutoresizingMaskIntoConstraints = false
        button.widthAnchor.constraint(equalToConstant: 28).isActive = true
        button.heightAnchor.constraint(equalToConstant: 28).isActive = true
    }

    // MARK: - 标签管理

    private func restoreOrCreateTabs() {
        // 自检模式由 SelfTestRunner 创建唯一的被测标签，避免与恢复的会话冲突
        if WebViewFactory.isSelfTest { return }

        if let snapshot = SessionStore.load() {
            // 窗口位置始终恢复；标签页只在「启动时恢复上次的标签页」开启后恢复。
            let frame = NSRect(x: snapshot.frameX, y: snapshot.frameY,
                               width: snapshot.width, height: snapshot.height)
            window?.setFrame(frame, display: false)
            if SessionStore.restoreTabs {
                for (index, text) in snapshot.urls.enumerated() {
                    guard let url = URL(string: text) else { continue }
                    createTab(url: url, activate: index == snapshot.activeIndex)
                }
                if !tabs.isEmpty {
                    let index = min(max(0, snapshot.activeIndex), tabs.count - 1)
                    activate(tabs[index])
                    return
                }
            }
        }
        createTab()
    }

    @discardableResult
    func createTab(url: URL? = nil,
                   activate shouldActivate: Bool = true,
                   selfEngineTarget: String? = nil) -> BrowserTab {
        // 远程地址一律包装成自研内核页；无 URL 时加载起始页
        var kind: AuroraPageKind = .start
        var loadURL = url
        var target = selfEngineTarget
        if let url = url {
            if let kernel = WebViewFactory.kernelURL(for: url) {
                kind = .kernel
                loadURL = kernel
                target = url.absoluteString
            } else {
                kind = WebViewFactory.kind(for: url)
            }
        }
        let tab = BrowserTab(kind: kind)
        // 自研内核标签：预置真实目标 URL，地址栏在 urlSync 到达前即可显示真实地址
        tab.selfEngineTargetURL = target
        tab.windowController = self
        tabs.append(tab)
        attachWebView(for: tab)

        if shouldActivate {
            activate(tab)
        }
        renderTabsIfNeeded()

        if let loadURL = loadURL {
            tab.load(loadURL)
        } else {
            // 新标签页：加载本地起始页
            tab.load(URL(string: "aurora://start/")!)
        }
        enforceLiveTabLimit()
        return tab
    }

    /// 新建与唤醒共用同一套配置和约束；WebViewFactory 内部复用单一 WKProcessPool
    @discardableResult
    private func attachWebView(for tab: BrowserTab) -> WKWebView {
        if let existing = tab.webView { return existing }
        let made = WebViewFactory.make(kind: tab.kind, shellHandler: self, paintHandler: paintBridge,
                                       isolation: .configured, tabID: tab.id)
        let config = made.0
        let bridge = made.1

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = WebViewFactory.userAgent
        if #available(macOS 13.3, *) {
            webView.isInspectable = true
        }
        tab.attach(webView: webView, bridge: bridge)
        bridge?.webView = webView

        contentHost.addSubview(webView)
        webView.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: contentHost.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: contentHost.trailingAnchor),
            webView.topAnchor.constraint(equalTo: contentHost.topAnchor),
            webView.bottomAnchor.constraint(equalTo: contentHost.bottomAnchor)
        ])
        webView.isHidden = true
        if tab.kind == .kernel && NativePaintSettings.enabled {
            attachNativeRenderer(for: tab, webView: webView)
        }
        return webView
    }

    /// 原生绘制层在透明 WebView 之下（事件仍由 WebView 命中），媒体视图在其之上
    private func attachNativeRenderer(for tab: BrowserTab, webView: WKWebView) {
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) { webView.underPageBackgroundColor = .clear }
        let renderer = NativePageRenderer(webView: webView)
        renderer.media.eventSink = { [weak webView] id, type, state in
            guard let data = try? JSONSerialization.data(withJSONObject: state),
                  let json = String(data: data, encoding: .utf8) else { return }
            webView?.evaluateJavaScript("window.Aurora&&Aurora.NativePaint&&Aurora.NativePaint._mediaEvent("
                + "\(AuroraKernelBridge.jsString(id)),\(AuroraKernelBridge.jsString(type)),\(json));", completionHandler: nil)
        }
        contentHost.addSubview(renderer.view, positioned: .below, relativeTo: webView)
        tab.attachNativeRenderer(renderer)
    }

    @objc func toggleNativeRendering() {
        let next = !UserDefaults.standard.bool(forKey: NativePaintSettings.defaultsKey)
        UserDefaults.standard.set(next, forKey: NativePaintSettings.defaultsKey)
        showToast(next ? "原生绘制已开启：对新打开的内核标签生效" : "原生绘制已关闭：对新打开的内核标签生效")
    }

    func activate(_ tab: BrowserTab) {
        guard tabs.contains(where: { $0 === tab }) else { return }
        let needsRestore = tab.isHibernated
        activeTab = tab
        tab.markActivated()
        if needsRestore {
            attachWebView(for: tab)
            tab.restoreAfterHibernation()
        }
        for item in tabs {
            let hidden = item !== tab
            item.webView?.isHidden = hidden
            item.setDormant(hidden)
        }
        renderTabsIfNeeded()
        updateChrome()
        enforceLiveTabLimit()
        if window?.firstResponder is NSTextView { return }
        window?.makeFirstResponder(tab.webView)
    }

    func closeTab(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0 === tab }) else { return }
        let wasActive = tab === activeTab
        tab.cleanup()
        ProcessIsolation.release(tabID: tab.id)
        tab.webView?.removeFromSuperview()
        tabs.remove(at: index)

        if tabs.isEmpty {
            activeTab = nil
            createTab()
            saveSession()
            return
        }
        if wasActive {
            let next = tabs[min(index, tabs.count - 1)]
            activate(next)
        }
        renderTabsIfNeeded()
        saveSession()
    }

    @discardableResult
    func openSelfTestURL(_ text: String) -> BrowserTab? {
        let urlText = text.contains("://") ? text : "https://" + text
        guard let url = URL(string: urlText) else { return nil }
        return createTab(url: url)
    }

    /// 自检模式：由 SelfTestRunner 创建唯一的被测标签
    func startSelfTestIfNeeded() {
        guard WebViewFactory.isSelfTest else { return }
        let runner = SelfTestRunner(controller: self)
        selfTestRunner = runner
        runner.start()
    }

    // MARK: - M5 崩溃恢复与自检

    /// M5 自检入口，与 SelfTest.swift 解耦（后者由 M4 并行维护）
    var m5Runner: M5Runner?

    func startM5IfNeeded() {
        guard WebViewFactory.isM5Test else { return }
        let runner = M5Runner(controller: self)
        m5Runner = runner
        runner.start()
    }

    /// 退避后重建宿主并从快照恢复。崩溃后的 WKWebView 不能继续导航，
    /// 否则恢复会卡在已失效的 WebContent 进程上。
    func recoverTabAfterCrash(_ tab: BrowserTab, snapshot: BrowserTab.CrashSnapshot?, delay: TimeInterval, attempt: Int) {
        tab.detachForCrashRecovery()?.removeFromSuperview()
        showToast("页面崩溃，正在自动恢复（第 \(attempt) 次）")
        let seconds = max(0, delay)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self, weak tab] in
            guard let self = self, let tab = tab, self.tabs.contains(where: { $0 === tab }) else { return }
            _ = self.attachWebView(for: tab)
            tab.restoreAfterCrash(snapshot)
            if tab === self.activeTab {
                tab.webView?.isHidden = false
                tab.setDormant(false)
            }
            self.updateChrome()
        }
    }

    /// 达到熔断阈值：不再自动重启，显示静态崩溃页，让用户手动重试。
    func abandonTabAfterCrash(_ tab: BrowserTab, attempt: Int) {
        tab.detachForCrashRecovery()?.removeFromSuperview()
        _ = attachWebView(for: tab)
        tab.showCrashPage(attempt: attempt)
        if tab === activeTab {
            tab.webView?.isHidden = false
            tab.setDormant(false)
        }
        updateChrome()
        showToast("页面多次崩溃，已停止自动恢复")
    }

    /// M5 确定性崩溃注入：与真实 webViewWebContentProcessDidTerminate 走同一入口，
    /// 保证「检测 → 退避 → 恢复 / 熔断」两条路径行为一致。
    func injectCrash(into tab: BrowserTab) {
        auroraDebugLog("CRASH_INJECT tab=\(tab.id.uuidString.prefix(8))")
        tab.handleWebContentProcessTermination(simulated: true)
    }

    // MARK: - 导航

    func navigate(to input: String) {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let url = Self.resolveURL(text) else { return }
        // 内置设置页：独立标签，绝不像普通网址那样替换掉当前网页。
        if Self.isSettingsURL(url) {
            openSettingsURL(url)
            return
        }
        // 起始页同样不替换正在看的网页：当前已是内置页面就原地返回，否则新开标签。
        if Self.isStartURL(url) {
            if let tab = activeTab, tab.kind == .start {
                tab.load(url)
            } else {
                createTab(url: url)
            }
            updateChrome()
            return
        }
        // 直接输入的下载地址：留在当前标签，交给 WebKit 下载，不新建空白页
        if let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
           DownloadManager.isLikelyDownload(url) {
            if let tab = activeTab {
                tab.startDownload(url)
            } else {
                createTab(url: url)
            }
            showToast("已开始下载：\(url.lastPathComponent)")
            updateChrome()
            return
        }
        // 远程地址一律走自研内核；aurora:// 按起始页/内核页区分
        let desiredKind: AuroraPageKind = WebViewFactory.kind(for: url)
        if let tab = activeTab, tab.kind != desiredKind {
            let old = tab
            createTab(url: url)
            closeTab(old)
            return
        }
        if let tab = activeTab {
            // 内核标签需要加载包装后的 aurora://kernel?url=...，而非远程地址本身
            tab.load(WebViewFactory.kernelURL(for: url) ?? url)
        } else {
            createTab(url: url)
        }
        updateChrome()
    }

    /// aurora://settings[/分类]：内置设置页
    static func isSettingsURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "aurora", url.host?.lowercased() == "settings" else { return false }
        return url.user == nil && url.password == nil && url.port == nil
    }

    /// aurora://start/
    static func isStartURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "aurora", url.host?.lowercased() == "start" else { return false }
        return url.user == nil && url.password == nil && url.port == nil
    }

    static func resolveURL(_ text: String) -> URL? {
        let lower = text.lowercased()
        let explicit = ["http://", "https://", "file://", "aurora://", "about:", "data:"]
        if explicit.contains(where: { lower.hasPrefix($0) }) {
            return URL(string: text)
        }
        let hostPart = text.split(separator: "/").first.map(String.init) ?? text
        let looksLikeHost = hostPart.contains(".") || hostPart.lowercased().hasPrefix("localhost")
            || hostPart.contains(":")
        if looksLikeHost, !text.contains(" ") {
            // 内网设备通常只有 HTTP：192.168.1.1 补 https:// 只会拿到证书错误。
            return URL(string: (isPlainHttpHost(hostPart) ? "http://" : "https://") + text)
        }
        let encoded = text.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? text
        return URL(string: "https://www.baidu.com/s?wd=" + encoded)
    }

    /// 判定「通常只有 HTTP」的内网主机：IP 字面量（v4/v6）、localhost。
    /// 与 Windows UrlResolver.IsPlainHttpHost、js/engine.js 的 defaultSchemeForHost 保持一致。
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

    @objc func newTab(_ sender: Any? = nil) {
        createTab()
        focusOmnibox()
    }

    @objc func closeActiveTab() {
        guard let tab = activeTab else { return }
        closeTab(tab)
    }

    @objc func reloadActiveTab() {
        activeTab?.reload()
    }

    @objc func goBack() {
        activeTab?.goBack()
    }

    @objc func goForward() {
        activeTab?.goForward()
    }

    @objc func goHome() {
        // 起始页需要专属配置，统一走 navigate 以便必要时替换页面引擎
        navigate(to: "aurora://start/")
    }

    func focusOmnibox() {
        window?.makeFirstResponder(omnibox)
    }

    private func cancelEditing() {
        window?.makeFirstResponder(activeTab?.webView)
        updateChrome()
    }

    @objc func openKernelDemo() {
        createTab(url: URL(string: "aurora://kernel?page=typeset")!)
    }

    /// 右侧 AI 助手：只在 Aurora 自有页面里存在，其他页面静默忽略
    @objc func toggleAIAssistant() {
        activeTab?.webView?.evaluateJavaScript("window.AuroraAI && window.AuroraAI.toggle();",
                                               completionHandler: nil)
    }

    /// 打开内置设置页（aurora://settings[/分类]）：已有设置标签就切过去；起始页标签原地加载；
    /// 其他页面另开标签——设置页是内置页面，不应该把正在看的网页替换掉。
    @objc func openSettingsPage() {
        if let tab = activeTab, isSettingsTab(tab) {
            if let webView = tab.webView { window?.makeFirstResponder(webView) }
            return
        }
        guard let url = URL(string: "aurora://settings") else { return }
        openSettingsURL(url)
    }

    /// 独立的 URL 重载使用不同方法名，避免 #selector(openSettingsPage) 在 Swift 中产生歧义。
    func openSettingsURL(_ url: URL) {
        if let existing = tabs.first(where: { isSettingsTab($0) }) {
            if existing !== activeTab { activate(existing) }
            existing.load(url)
            updateChrome()
            return
        }
        if let tab = activeTab, tab.kind == .start {
            tab.load(url)
            updateChrome()
        } else {
            createTab(url: url)
        }
    }

    private func isSettingsTab(_ tab: BrowserTab) -> Bool {
        tab.kind == .start && tab.displayURL.lowercased().hasPrefix("aurora://settings")
    }

    /// 菜单/快捷键“用自研内核打开当前页”：仅当活动标签为 http(s) 时新建自研标签
    @objc func openWithSelfEngine() {
        guard let raw = activeTab?.sessionURL,
              let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            NSSound.beep()
            return
        }
        let encoded = raw.auroraKernelQueryEncoded()
        guard let kernelURL = URL(string: "aurora://kernel?url=\(encoded)") else {
            NSSound.beep()
            return
        }
        auroraDebugLog("MENU openWithSelfEngine \(raw)")
        createTab(url: kernelURL, selfEngineTarget: raw)
    }

    @objc func zoomIn() {
        guard let webView = activeTab?.webView else { return }
        webView.pageZoom = min(3.0, webView.pageZoom + 0.1)
    }

    @objc func zoomOut() {
        guard let webView = activeTab?.webView else { return }
        webView.pageZoom = max(0.3, webView.pageZoom - 0.1)
    }

    @objc func zoomReset() {
        activeTab?.webView?.pageZoom = 1.0
    }

    @objc func findInPage() {
        guard let tab = activeTab, let window = window else { return }
        let alert = NSAlert()
        alert.messageText = "在页面中查找"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        field.placeholderString = "输入要查找的文字"
        alert.accessoryView = field
        alert.addButton(withTitle: "查找")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { response in
            guard response == .alertFirstButtonReturn, !field.stringValue.isEmpty,
                  let webView = tab.webView else { return }
            webView.find(field.stringValue, configuration: WKFindConfiguration()) { result in
                if !result.matchFound {
                    NSSound.beep()
                }
            }
        }
    }

    @objc func toggleDevToolsHint() {
        guard let window = window else { return }
        let alert = NSAlert()
        alert.messageText = "开发者工具"
        alert.informativeText = "已对页面启用 Web Inspector。可在 Safari 的“开发”菜单中找到本应用的页面；macOS 13.3 以下会回退到右键“检查元素”。"
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    @objc private func openDownloadsFolder() {
        NSWorkspace.shared.open(DownloadManager.downloadsDirectory)
    }

    @objc private func showTranslationMenu() {
        guard activeTab != nil else { return }
        let menu = NSMenu()
        if activeTab?.translation != nil {
            let restore = NSMenuItem(title: "恢复原网页", action: #selector(restoreOriginalPage), keyEquivalent: "")
            restore.target = self
            menu.addItem(restore)
            menu.addItem(.separator())
        }
        for provider in WebTranslationProvider.allCases {
            for target in WebTranslationTarget.allCases {
                let title = "\(provider.displayName)：\(target.displayName)"
                let item = NSMenuItem(title: title, action: #selector(performTranslation(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = WebTranslationChoice(provider: provider, target: target)
                menu.addItem(item)
            }
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: -4), in: translateButton)
    }

    @objc private func performTranslation(_ sender: NSMenuItem) {
        guard let tab = activeTab,
              let choice = sender.representedObject as? WebTranslationChoice else { return }
        do {
            try tab.translate(choice: choice)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    @objc private func restoreOriginalPage() {
        activeTab?.restoreOriginalPage()
    }

    func translationDidFail(_ tab: BrowserTab) {
        guard tab === activeTab else { return }
        showToast("翻译失败，已保留或恢复原网页，请稍后重试")
    }

    @objc private func downloadFinished(_ note: Notification) {
        enforceLiveTabLimit()
        if let url = note.object as? URL {
            showToast("已下载：\(url.lastPathComponent)")
        } else {
            showToast("下载失败")
        }
    }

    private func showToast(_ text: String) {
        toastTimer?.invalidate()
        toastLabel.stringValue = "  \(text)  "
        toastLabel.isHidden = false
        toastLabel.alphaValue = 1
        toastTimer = Timer.scheduledTimer(withTimeInterval: 2.2, repeats: false) { [weak self] _ in
            guard let self = self else { return }
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.25
                self.toastLabel.animator().alphaValue = 0
            } completionHandler: {
                self.toastLabel.isHidden = true
            }
        }
    }

    // MARK: - 状态同步

    private func renderTabsIfNeeded() {
        var parts: [String] = []
        for tab in tabs {
            parts.append(tab.id.uuidString + "|" + tab.title)
        }
        parts.append("#" + (activeTab?.id.uuidString ?? ""))
        let signature = parts.joined(separator: "||")
        if signature != tabSignature {
            tabSignature = signature
            tabStrip.reload(tabs: tabs, active: activeTab)
        }
    }

    private func updateChrome() {
        guard let tab = activeTab else {
            backButton.isEnabled = false
            forwardButton.isEnabled = false
            omnibox.stringValue = ""
            progressBar.setProgress(0)
            return
        }
        backButton.isEnabled = tab.canGoBack
        forwardButton.isEnabled = tab.canGoForward
        if omnibox.currentEditor() == nil {
            omnibox.stringValue = tab.displayURL
        }
        let secure = tab.displayURL.hasPrefix("https://")
        securityIcon.image = NSImage(systemSymbolName: secure ? "lock.fill" : "globe",
                                     accessibilityDescription: secure ? "安全连接" : "普通连接")
        securityIcon.contentTintColor = secure
            ? NSColor(calibratedRed: 0.16, green: 0.52, blue: 0.30, alpha: 1)
            : NSColor(calibratedWhite: 0.55, alpha: 1)
        translateButton.contentTintColor = tab.translation == nil
            ? NSColor(calibratedWhite: 0.28, alpha: 1)
            : NSColor(calibratedRed: 0.18, green: 0.43, blue: 0.93, alpha: 1)
        translateButton.toolTip = tab.translation == nil ? "翻译当前网页" : "已翻译，点击可恢复原网页"
        progressBar.setProgress(tab.isLoading ? tab.progress : 0)
        if !tab.title.isEmpty {
            window?.title = tab.title
        }
    }

    func tabDidChange(_ tab: BrowserTab) {
        if tab === activeTab {
            updateChrome()
        }
        renderTabsIfNeeded()
        scheduleSessionSave()
    }

    func tabDidFinish(_ tab: BrowserTab) {
        scheduleSessionSave()
        tab.setDormant(tab !== activeTab)
        enforceLiveTabLimit()
        selfTestRunner?.tabDidFinish(tab)
    }

    // MARK: - 内存管理

    private func setupMemoryManagement() {
        guard liveTabLimit != Int.max else { return }
        let source = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: .main)
        source.setEventHandler { [weak self] in
            // 系统内存告警时仅保留当前标签，优先压低 WebContent 驻留数量
            self?.enforceLiveTabLimit(target: 1)
        }
        source.resume()
        memoryPressureSource = source
    }

    /// LRU + 存活上限；加载中或正在下载时暂缓，完成后会再次触发
    private func enforceLiveTabLimit(target: Int? = nil) {
        guard liveTabLimit != Int.max, DownloadManager.shared.activeDownloadCount == 0 else { return }
        let limit = target ?? liveTabLimit
        let alive = tabs.filter { $0.webView != nil }
        // 正在休眠的页面已经视为即将释放，避免并发回调把它们重复计入而过度休眠
        var remaining = alive.count - alive.filter { $0.isHibernating }.count
        let candidates = alive.filter {
            $0 !== activeTab && !$0.isLoading && !$0.isHibernating
        }.sorted { $0.lastActiveAt < $1.lastActiveAt }
        for tab in candidates where remaining > limit {
            tab.hibernate()
            remaining -= 1
        }
    }

    // MARK: - 会话

    private func scheduleSessionSave() {
        guard !WebViewFactory.isSelfTest else { return }
        sessionSaveWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.saveSession() }
        sessionSaveWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8, execute: item)
    }

    func saveSession() {
        guard !WebViewFactory.isSelfTest else { return }
        let urls = tabs.map { $0.sessionURL }.filter { !$0.isEmpty }
        guard !urls.isEmpty else { return }
        let index = tabs.firstIndex(where: { $0 === activeTab }) ?? 0
        SessionStore.save(urls: urls, activeIndex: index, window: window)
    }

    // MARK: - 按钮动作

    @objc private func goBackAction() { goBack() }
    @objc private func goForwardAction() { goForward() }
    @objc private func reloadAction() { reloadActiveTab() }
    @objc private func goHomeAction() { goHome() }

    // MARK: - 起始页消息桥

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        // 「启动时恢复上次的标签页」开关：只接受 Aurora 自有页面上报，落到 UserDefaults。
        if message.name == "auroraStartup" {
            guard AuroraKernelBridge.trusted(message, in: message.webView),
                  let body = message.body as? [String: Any] else { return }
            SessionStore.restoreTabs = (body["restore"] as? Bool) ?? false
            return
        }
        guard message.name == "auroraShell", let sender = message.webView,
              AuroraKernelBridge.trusted(message, in: sender),
              let tab = tabs.first(where: { $0.webView === sender }),
              let body = message.body as? [String: Any] else { return }
        let action = body["action"] as? String ?? "navigate"
        switch action {
        case "historySync":
            guard tab.kind == .kernel, let state = body["state"] as? [String: Any] else { return }
            tab.updateKernelNavigationState(state)
        case "urlSync":
            // 自研内核加载真实网页完成：同步真实 URL（T3 用于地址栏覆盖，T5 用于回退目标）
            guard let url = body["url"] as? String else { return }
            auroraDebugLog("SHELL urlSync \(url)")
            handleSelfEngineURLSync(url, from: message.webView)
        case "fallback":
            // 自研渲染失败提示（不再回退系统 WebKit）
            guard let url = body["url"] as? String else { return }
            auroraDebugLog("SHELL fallback \(url)")
            handleSelfEngineFallback(url, from: message.webView)
        case "openExternal":
            // 自研模式链接：_blank/下载/非 http 交给外壳（T6）
            guard let url = body["url"] as? String, let targetURL = URL(string: url) else { return }
            let mode = (body["mode"] as? String) ?? "newtab"
            auroraDebugLog("SHELL openExternal \(mode) \(url)")
            handleOpenExternal(url: targetURL, mode: mode, from: message.webView)
        case "navigate":
            guard let text = body["text"] as? String, let target = Self.resolveURL(text),
                  Self.isSettingsURL(target) || Self.isStartURL(target)
                    || ResourceLoader.validURL(target) else { return }
            // Background messages must not navigate whichever tab happens to be active.
            if tab === activeTab { navigate(to: target.absoluteString) }
            else { createTab(url: target, activate: false) }
        default:
            break
        }
    }

    /// 自研模式 URL 同步：定位发送消息的自研标签，把地址栏显示覆盖为真实 URL
    private func handleSelfEngineURLSync(_ url: String, from webView: WKWebView?) {
        guard let tab = (tabs.first { $0.webView === webView }),
              tab.kind == .kernel else { return }
        tab.updateSelfEngineTargetURL(url)
        auroraDebugLog("TAB urlSync kind=\(tab.kind) displayURL=\(tab.displayURL)")
    }

    /// 自研模式渲染失败：已移除系统 WebKit 回退，这里只记录日志，
    /// 由内核页自身的提示条告知用户当前页面可能渲染不完整。
    private func handleSelfEngineFallback(_ url: String, from webView: WKWebView?) {
        guard let tab = (tabs.first { $0.webView === webView }),
              tab.kind == .kernel else { return }
        auroraDebugLog("FALLBACK suppressed tab=\(tab.id.uuidString.prefix(8)) url=\(url)")
    }

    /// T6：自研模式下 _blank / 下载 / 非 http 链接交给外壳处理，当前自研标签保留
    private func handleOpenExternal(url: URL, mode: String, from webView: WKWebView?) {
        guard tabs.contains(where: { $0.webView === webView }) else { return }
        switch mode {
        case "system":
            guard ["mailto", "tel"].contains(url.scheme?.lowercased() ?? "") else { return }
            NSWorkspace.shared.open(url)
        case "download":
            guard ResourceLoader.validURL(url) else { return }
            // 按发消息的 webView 定位发送标签（失败回退活动标签），避免后台标签触发的下载错绑前台
            let tab = (tabs.first { $0.webView === webView })
            if let tab = tab {
                tab.startDownload(url)
                showToast("已开始下载：\(url.lastPathComponent)")
            }
        case "newtab":
            guard ResourceLoader.validURL(url) else { return }
            createTab(url: url)
        default:
            return
        }
        updateChrome()
    }
}

// MARK: - 标签条代理

extension BrowserWindowController: TabStripViewDelegate {
    func tabStrip(_ strip: TabStripView, didSelect tab: BrowserTab) {
        activate(tab)
    }

    func tabStrip(_ strip: TabStripView, didClose tab: BrowserTab) {
        closeTab(tab)
    }

    func tabStripDidRequestNewTab(_ strip: TabStripView) {
        newTab(nil)
    }
}

/// 细进度条
final class ProgressBarView: NSView {
    private let fillLayer = CALayer()
    private var progress: Double = 0

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
        fillLayer.backgroundColor = NSColor(calibratedRed: 0.18, green: 0.43, blue: 0.93, alpha: 1).cgColor
        layer?.addSublayer(fillLayer)
        isHidden = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setProgress(_ value: Double) {
        progress = min(1, max(0, value))
        isHidden = progress <= 0.001 || progress >= 0.999
        needsLayout = true
    }

    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fillLayer.frame = CGRect(x: 0, y: 0,
                                 width: bounds.width * CGFloat(progress),
                                 height: bounds.height)
        CATransaction.commit()
    }
}

// MARK: - aurora://kernel?url= 参数编码

/// 把真实 URL 编码为 aurora://kernel?url= 的 query 值。
/// 仅保留 RFC3986 非保留字符（字母数字与 -._~），其余（含 & = ? # : / % 等）全部百分号编码，
/// 避免带查询串 / 片段的真实 URL 被内核 URL 拆散（.urlQueryAllowed 不编码这些字符，会截断）。
/// 解码侧：app.js 的 URLSearchParams.get 与原生 URLComponents.queryItems 均会自动解码一次。
extension String {
    func auroraKernelQueryEncoded() -> String {
        let allowed = CharacterSet(charactersIn:
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return addingPercentEncoding(withAllowedCharacters: allowed) ?? self
    }
}
