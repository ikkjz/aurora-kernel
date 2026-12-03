import Cocoa
import WebKit

/// 在真实 AppKit 窗口中验证 chrome；不写会话，不访问用户标签，不以静态示意图冒充应用截图。
@main
final class ChromeSmoke: NSObject, NSApplicationDelegate {
    private var controller: BrowserWindowController!
    private var checks: [[String: Any]] = []
    private var out: URL { URL(fileURLWithPath: ProcessInfo.processInfo.environment["AURORA_UI_OUT"] ?? "/tmp/aurora-chrome-ui-results") }

    static func main() {
        let app = NSApplication.shared
        let delegate = ChromeSmoke()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        app.run()
        withExtendedLifetime(delegate) {}
    }

    func check(_ name: String, _ passed: Bool) {
        checks.append(["name": name, "passed": passed])
        print(passed ? "PASS \(name)" : "FAIL \(name)")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        controller = BrowserWindowController()
        controller.showWindow(nil)
        let first = controller.createTab(url: URL(string: "aurora://start/"))
        _ = controller.createTab(url: URL(string: "aurora://kernel?page=typeset"), activate: false)
        _ = controller.createTab(url: URL(string: "aurora://kernel?page=flex"), activate: false)
        controller.activate(first)
        controller.window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 7) { self.beginChecks() }
    }

    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap { descendants($0) } }

    private func beginChecks() {
        guard let window = controller.window, let content = window.contentView,
              let strip = descendants(content).compactMap({ $0 as? TabStripView }).first,
              let field = descendants(content).compactMap({ $0 as? OmniboxField }).first,
              let web = controller.activeTab?.webView else { finish(); return }
        content.layoutSubtreeIfNeeded()
        check("titlebar shares content area", window.styleMask.contains(.fullSizeContentView))
        check("window layout resolves", !content.hasAmbiguousLayout)
        check("tabs are present", descendants(strip).compactMap { $0 as? TabItemView }.count == 3)
        check("tab row height is 44", abs(strip.bounds.height - 44) < 1)
        check("omnibox is capsule height", abs((field.superview?.bounds.height ?? 0) - 36) < 1)
        let buttons = descendants(content).compactMap { $0 as? NSButton }
        check("toolbar actions wired", ["下载", "本地个人资料", "自定义及控制 Aurora"].allSatisfy { title in buttons.contains { $0.toolTip == title && $0.target != nil && $0.action != nil } })
        field.stringValue = "https://example.test/中文"
        window.makeFirstResponder(field)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            self.check("address focus selects UTF-16 range", field.currentEditor()?.selectedRange.length == (field.stringValue as NSString).length)
            self.check("address focus highlights capsule", (field.superview as? ChromeOmniboxContainer)?.editing == true)
            field.onCancel?()
            self.check("Escape returns address focus", field.currentEditor() == nil)
            let count = self.controller.tabs.count
            buttons.first(where: { $0.toolTip == "新建标签页 (⌘T)" })?.performClick(nil)
            self.check("new tab button creates a tab", self.controller.tabs.count == count + 1)
            self.controller.closeActiveTab()
            self.check("close tab preserves remaining tabs", self.controller.tabs.count == count)
            if let first = self.controller.tabs.first { self.controller.activate(first) }
            self.testOverflow(strip, window: window)
            self.testStart(web, window: window)
        }
    }

    private func testOverflow(_ strip: TabStripView, window: NSWindow) {
        let many = (0..<36).map { i -> BrowserTab in
            let tab = BrowserTab(kind: .start); tab.title = "标签页 \(i + 1)"; return tab
        }
        strip.reload(tabs: many, active: many.last)
        window.contentView?.layoutSubtreeIfNeeded()
        let scroll = strip.subviews.compactMap { $0 as? NSScrollView }.first
        check("overflow has scrollable document", (scroll?.documentView?.frame.width ?? 0) > (scroll?.bounds.width ?? 0))
        let selected = descendants(strip).compactMap { $0 as? TabItemView }.first { $0.tab === many.last }
        check("active overflow tab revealed", (selected?.visibleRect.width ?? 0) > 20)
        strip.reload(tabs: controller.tabs, active: controller.activeTab)
        window.setContentSize(NSSize(width: 800, height: 520))
        window.contentView?.layoutSubtreeIfNeeded()
        let field = descendants(window.contentView!).compactMap { $0 as? OmniboxField }.first!
        check("compact window keeps usable address width", field.bounds.width >= 200)
        window.setContentSize(NSSize(width: 1280, height: 840))
        window.contentView?.layoutSubtreeIfNeeded()
    }

    private func testStart(_ web: WKWebView, window: NSWindow) {
        // 截图前回到静止状态：地址栏失焦、浅色外观（与系统外观设置无关）
        window.makeFirstResponder(web)
        window.appearance = NSAppearance(named: .aqua)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
            let field = self.descendants(window.contentView!).compactMap { $0 as? OmniboxField }.first
            self.check("capsule focus clears after blur", (field?.superview as? ChromeOmniboxContainer)?.editing == false)
            let js = """
            (function(){var h=document.getElementById('home'),s=document.getElementById('home-search');
            return {skin:!!document.getElementById('aurora-mac-chrome-start'),
            label:getComputedStyle(document.getElementById('greeting'),'::after').content,
            searchWidth:s.getBoundingClientRect().width,
            grid:document.querySelectorAll('.shortcut-item').length,
            weatherHidden:getComputedStyle(document.querySelector('.dash>.col-mid')).display==='none',
            placeholder:document.getElementById('home-query').placeholder,
            pageBackground:getComputedStyle(document.body).backgroundColor};})()
            """
            web.evaluateJavaScript(js) { result, error in
                let d = result as? [String: Any] ?? [:]
                self.check("macOS-only new tab skin installed", d["skin"] as? Bool == true && error == nil)
                self.check("Aurora branding retained", (d["label"] as? String ?? "").contains("Aurora"))
                self.check("new tab search width is 560px", abs((d["searchWidth"] as? Double ?? 0) - 560) < 2)
                self.check("shortcuts retained", (d["grid"] as? Int ?? 0) > 0)
                self.check("new tab hides dashboard clutter", d["weatherHidden"] as? Bool == true)
                self.check("light new tab page uses white background", (d["pageBackground"] as? String) == "rgb(255, 255, 255)")
                self.snapshot(name: "chrome-light", web: web) {
                    window.appearance = NSAppearance(named: .darkAqua)
                    window.contentView?.needsDisplay = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                        web.evaluateJavaScript("getComputedStyle(document.body).backgroundColor") { value, _ in
                            self.check("dark new tab page follows appearance", (value as? String) != "rgb(255, 255, 255)")
                            self.snapshot(name: "chrome-dark", web: web) { self.finish() }
                        }
                    }
                }
            }
        }
    }

    private func snapshot(name: String, web: WKWebView, completion: @escaping () -> Void) {
        guard let window = controller.window, let content = window.contentView,
              let frame = content.superview,
              let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { completion(); return }
        frame.cacheDisplay(in: frame.bounds, to: rep)
        web.takeSnapshot(with: nil) { page, error in
            let combined = NSImage(size: frame.bounds.size)
            combined.lockFocus()
            rep.draw(in: frame.bounds)
            if let page = page {
                let rect = frame.convert(web.bounds, from: web)
                page.draw(in: rect)
            }
            combined.unlockFocus()
            if let tiff = combined.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
               let png = bitmap.representation(using: .png, properties: [:]) {
                try? png.write(to: self.out.appendingPathComponent(name + ".png"))
                self.check("snapshot saved: \(name)", error == nil)
            } else { self.check("snapshot saved: \(name)", false) }
            completion()
        }
    }

    private func finish() {
        let passed = !checks.isEmpty && checks.allSatisfy { $0["passed"] as? Bool == true }
        let result: [String: Any] = ["passed": passed, "checks": checks,
                                   "scope": "macOS browser UI only", "screenshots": ["chrome-light.png", "chrome-dark.png"],
                                   "isolation": "committed HEAD plus UI files; in-progress M5 excluded"]
        if let data = try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: out.appendingPathComponent("ui-report.json"))
        }
        print("UI_SMOKE \(passed ? "PASS" : "FAIL") \(out.path)")
        fflush(stdout)
        exit(passed ? 0 : 1)
    }
}
