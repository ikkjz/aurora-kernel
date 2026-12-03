import Cocoa
import Darwin

/// Aurora 浏览器原生入口：窗口、菜单与应用生命周期
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var windowController: BrowserWindowController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // 自检输出走管道时关闭缓冲，保证 SELFTEST/PROBE 行及时可见
        setbuf(stdout, nil)

        // M3-01 冒烟自检：只验证原生 QuickJS 宿主，不启动窗口与渲染路径
        QuickJSSmoke.runIfRequested()
        // M3-02 页面脚本运行时生命周期自检：不启动窗口，验证 create/release 计数与错误分类
        PageScriptSelfTest.runIfRequested()

        buildMainMenu()

        let controller = BrowserWindowController()
        windowController = controller
        controller.showWindow(nil)
        controller.window?.makeKeyAndOrderFront(nil)
        controller.window?.orderFrontRegardless()
        NSApp.activate(ignoringOtherApps: true)
        // 自检时打印窗口状态，便于无人值守验证
        if WebViewFactory.isSelfTest, let win = controller.window {
            print("WINDOW visible=\(win.isVisible) mini=\(win.isMiniaturized) key=\(win.isKeyWindow) frame=\(win.frame)")
            fflush(stdout)
        }

        if WebViewFactory.isSelfTest {
            controller.startSelfTestIfNeeded()
        }
        if WebViewFactory.isM5Test {
            controller.startM5IfNeeded()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        windowController?.saveSession()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    // MARK: - 菜单动作（转发给窗口控制器）

    @objc private func newTabAction() { windowController?.newTab(nil) }
    @objc private func closeTabAction() { windowController?.closeActiveTab() }
    @objc private func reloadAction() { windowController?.reloadActiveTab() }
    @objc private func backAction() { windowController?.goBack() }
    @objc private func forwardAction() { windowController?.goForward() }
    @objc private func homeAction() { windowController?.goHome() }
    @objc private func focusAddressAction() { windowController?.focusOmnibox() }
    @objc private func kernelDemoAction() { windowController?.openKernelDemo() }
    @objc private func findAction() { windowController?.findInPage() }
    @objc private func zoomInAction() { windowController?.zoomIn() }
    @objc private func zoomOutAction() { windowController?.zoomOut() }
    @objc private func zoomResetAction() { windowController?.zoomReset() }
    @objc private func devToolsAction() { windowController?.toggleDevToolsHint() }
    @objc private func nativeRenderAction(_ sender: NSMenuItem) {
        windowController?.toggleNativeRendering()
        sender.state = UserDefaults.standard.bool(forKey: NativePaintSettings.defaultsKey) ? .on : .off
    }

    // MARK: - 菜单

    private func buildMainMenu() {
        let mainMenu = NSMenu()

        // 应用菜单
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        appMenu.addItem(withTitle: "关于 Aurora", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        let hideItem = appMenu.addItem(withTitle: "隐藏 Aurora", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        hideItem.keyEquivalentModifierMask = [.command]
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 Aurora", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        // 文件
        let fileItem = NSMenuItem()
        mainMenu.addItem(fileItem)
        let fileMenu = NSMenu(title: "文件")
        fileItem.submenu = fileMenu
        addItem(fileMenu, "新建标签页", "t", [.command], #selector(newTabAction))
        addItem(fileMenu, "关闭标签页", "w", [.command], #selector(closeTabAction))
        fileMenu.addItem(.separator())
        addItem(fileMenu, "打开内核演示", "k", [.command, .shift], #selector(kernelDemoAction))

        // 编辑
        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "编辑")
        editItem.submenu = editMenu
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenu.addItem(.separator())
        addItem(editMenu, "查找", "f", [.command], #selector(findAction))

        // 历史
        let historyItem = NSMenuItem()
        mainMenu.addItem(historyItem)
        let historyMenu = NSMenu(title: "历史")
        historyItem.submenu = historyMenu
        addItem(historyMenu, "后退", "[", [.command], #selector(backAction))
        addItem(historyMenu, "前进", "]", [.command], #selector(forwardAction))
        addItem(historyMenu, "重新加载", "r", [.command], #selector(reloadAction))
        historyMenu.addItem(.separator())
        addItem(historyMenu, "主页", "h", [.command, .shift], #selector(homeAction))

        // 显示
        let viewItem = NSMenuItem()
        mainMenu.addItem(viewItem)
        let viewMenu = NSMenu(title: "显示")
        viewItem.submenu = viewMenu
        addItem(viewMenu, "聚焦地址栏", "l", [.command], #selector(focusAddressAction))
        addItem(viewMenu, "放大", "+", [.command], #selector(zoomInAction))
        addItem(viewMenu, "缩小", "-", [.command], #selector(zoomOutAction))
        addItem(viewMenu, "实际大小", "0", [.command], #selector(zoomResetAction))
        viewMenu.addItem(.separator())
        addItem(viewMenu, "原生绘制（实验）", "", [], #selector(nativeRenderAction(_:)))
        viewMenu.items.last?.state = UserDefaults.standard.bool(forKey: NativePaintSettings.defaultsKey) ? .on : .off
        addItem(viewMenu, "开发者工具说明", "i", [.command, .option], #selector(devToolsAction))

        // 窗口
        let windowItem = NSMenuItem()
        mainMenu.addItem(windowItem)
        let windowMenu = NSMenu(title: "窗口")
        windowItem.submenu = windowMenu
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = mainMenu
    }

    private func addItem(_ menu: NSMenu, _ title: String, _ key: String,
                         _ modifiers: NSEvent.ModifierFlags, _ action: Selector) {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        item.target = self
        menu.addItem(item)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
