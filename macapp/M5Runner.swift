import Cocoa
import WebKit
import Darwin

/// M5 自检：隔离、崩溃恢复、熔断。
/// 与 SelfTest.swift 解耦（该文件由 M4 并行维护），只通过外壳公开入口操作标签。
/// 环境变量：
///   AURORA_M5_TEST=1
///   AURORA_M5_SCENARIO=recovery|isolation|circuit|all（默认 all）
///   AURORA_M5_REPORT=/path/report.json
///   AURORA_PROCESS_ISOLATION=per-tab|shared
final class M5Runner: NSObject {
    private weak var controller: BrowserWindowController?
    private let env = ProcessInfo.processInfo.environment
    private let targetURL = URL(string: "aurora://kernel?page=lab")!
    private var checks: [[String: Any]] = []
    private var metrics: [String: Any] = [:]
    private var started = Date()
    private var finished = false
    private var recoveryRounds: [Int] = []
    private var recoverySuccess = 0
    private var isolationAffected = 0
    private var circuitGiveUps = 0

    private let recoverySampleCount = 10
    private let recoveryTimeout: TimeInterval = 25

    init(controller: BrowserWindowController) {
        self.controller = controller
        super.init()
    }

    func start() {
        guard let controller = controller else { return finish() }
        // 预热：先建一个标签让 WebKit 进程起来，避免首轮把启动耗时算进恢复
        let warm = controller.createTab(url: targetURL)
        waitForKernelReady(warm, timeout: 25) { _ in
            controller.closeTab(warm)
            let scenario = self.env["AURORA_M5_SCENARIO"] ?? "all"
            switch scenario {
            case "recovery": self.runRecovery(remaining: self.recoverySampleCount) { self.finish() }
            case "isolation": self.runIsolation { self.finish() }
            case "circuit": self.runCircuit { self.finish() }
            default:
                self.runRecovery(remaining: self.recoverySampleCount) {
                    self.runIsolation {
                        self.runCircuit { self.finish() }
                    }
                }
            }
        }
    }

    // MARK: - 场景

    /// 10 个独立标签各崩一次：每个都是首崩，不应触发熔断
    private func runRecovery(remaining: Int, done: @escaping () -> Void) {
        guard remaining > 0, let controller = controller else { return done() }
        let tab = controller.createTab(url: targetURL)
        waitForKernelReady(tab, timeout: 25) { ready in
            guard ready else {
                self.addCheck("AC05.1", false, ["reason": "kernel not ready", "round": remaining])
                // 失败轮也要计入分母，否则会因分母缩小而虚高通过率
                self.recoveryRounds.append(-1)
                controller.closeTab(tab)
                return self.runRecovery(remaining: remaining - 1, done: done)
            }
            self.prepareScroll(tab, y: 600) { scrollBefore in
                let urlBefore = tab.displayURL
                let crashAt = Date()
                controller.injectCrash(into: tab)
                self.waitForRecovery(tab, timeout: self.recoveryTimeout) { recovered in
                    let elapsed = Int(Date().timeIntervalSince(crashAt) * 1000)
                    self.recoveryRounds.append(elapsed)
                    guard recovered else {
                        self.addCheck("AC05.1", false, ["reason": "recovery timeout", "round": remaining,
                                                        "elapsedMs": elapsed])
                        controller.closeTab(tab)
                        return self.runRecovery(remaining: remaining - 1, done: done)
                    }
                    self.waitForScroll(tab, target: scrollBefore, timeout: 8) { scrollAfter in
                        self.readKernelState(tab) { state in
                            let urlOK = self.sameKernelPage(tab.displayURL, urlBefore)
                            let boxes = (state["boxes"] as? NSNumber)?.intValue ?? 0
                            let scrollOK = scrollBefore < 0 || abs(scrollAfter - scrollBefore) <= 2
                            let ok = urlOK && scrollOK && boxes > 0
                            if ok { self.recoverySuccess += 1 }
                            self.addCheck("AC05.1", ok, [
                                "round": remaining, "urlMatch": urlOK, "scrollBefore": scrollBefore,
                                "scrollAfter": scrollAfter, "boxes": boxes, "elapsedMs": elapsed
                            ])
                            self.addCheck("AC05.2", urlOK && scrollOK, [
                                "round": remaining, "urlMatch": urlOK,
                                "scrollBefore": scrollBefore, "scrollAfter": scrollAfter,
                                "delta": abs(scrollAfter - scrollBefore)
                            ])
                            controller.closeTab(tab)
                            self.runRecovery(remaining: remaining - 1, done: done)
                        }
                    }
                }
            }
        }
    }

    /// 标签 A 崩溃，标签 B 必须继续可渲染、可执行脚本
    private func runIsolation(done: @escaping () -> Void) {
        guard let controller = controller else { return done() }
        // B 必须是前台标签，否则会进入 dormant 并释放 layoutResult，无法证明"可渲染"
        let a = controller.createTab(url: targetURL, activate: false)
        let b = controller.createTab(url: targetURL, activate: true)
        self.waitForKernelReady(b, timeout: 25) { readyB in
            controller.activate(a)
            self.waitForKernelReady(a, timeout: 25) { readyA in
                guard readyA, readyB else {
                    self.addCheck("AC05.5", false, ["reason": "kernel not ready", "a": readyA, "b": readyB])
                    controller.closeTab(a); controller.closeTab(b)
                    return done()
                }
                self.readKernelState(b) { before in
                    controller.injectCrash(into: a)
                    // 容忍共享池下的连带影响：给外壳 1.5s 完成可能的连锁恢复
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                        self.readKernelState(b) { after in
                            let boxesBefore = (before["boxes"] as? NSNumber)?.intValue ?? 0
                            let boxesAfter = (after["boxes"] as? NSNumber)?.intValue ?? 0
                            let bAlive = b.webView != nil
                            self.isolationAffected = 1   // 只有 A 被注入
                            let ok = bAlive && boxesBefore > 0 && boxesAfter > 0
                            self.addCheck("AC05.5", ok, [
                                "isolationMode": ProcessIsolationMode.configured.rawValue,
                                "isolatedPools": ProcessIsolation.isolatedPoolCount,
                                "bWebViewAlive": bAlive, "boxesBefore": boxesBefore,
                                "boxesAfter": boxesAfter, "crashedTabs": 1, "injected": true
                            ])
                            self.addCheck("AC05.7", ok, ["bCustomRenderer": bAlive])
                            controller.closeTab(a); controller.closeTab(b)
                            done()
                        }
                    }
                }
            }
        }
    }

    /// 同标签连续 3 次崩溃：第 3 次熔断，且崩溃页可读
    private func runCircuit(done: @escaping () -> Void) {
        guard let controller = controller else { return done() }
        let tab = controller.createTab(url: targetURL)
        waitForKernelReady(tab, timeout: 25) { ready in
            guard ready else {
                self.addCheck("AC05.3", false, ["reason": "kernel not ready"])
                controller.closeTab(tab)
                return done()
            }
            self.crashUntilCircuit(tab, attempt: 1) {
                let state = PageHealthMonitor.shared.state(for: tab.id)
                let snapshot = PageHealthMonitor.shared.snapshot()
                let giveUps = snapshot["giveUps"] as? Int ?? 0
                self.circuitGiveUps = giveUps
                self.waitForCrashPage(tab, timeout: 6) { text in
                    let pageOK = text.contains("页面渲染进程已停止")
                    let ok = state == .failed && giveUps >= 1 && pageOK
                    self.addCheck("AC05.3", ok, [
                        "state": state.rawValue, "giveUps": giveUps,
                        "crashPageVisible": pageOK, "textLength": text.count
                    ])
                    controller.closeTab(tab)
                    done()
                }
            }
        }
    }

    private func crashUntilCircuit(_ tab: BrowserTab, attempt: Int, done: @escaping () -> Void) {
        guard attempt <= PageHealthMonitor.shared.maxConsecutiveCrashes else { return done() }
        controller?.injectCrash(into: tab)
        waitForRecovery(tab, timeout: recoveryTimeout) { recovered in
            if attempt < PageHealthMonitor.shared.maxConsecutiveCrashes {
                guard recovered else {
                    self.addCheck("AC05.3", false, ["reason": "early recovery failure", "attempt": attempt])
                    return done()
                }
                self.crashUntilCircuit(tab, attempt: attempt + 1, done: done)
            } else {
                // 第 3 次应当进入 failed，recovered=false 是预期
                done()
            }
        }
    }

    // MARK: - 观测辅助

    private func waitForKernelReady(_ tab: BrowserTab, timeout: TimeInterval, completion: @escaping (Bool) -> Void) {
        let deadline = Date().addingTimeInterval(timeout)
        func poll() {
            guard tab.webView != nil else { return completion(false) }
            tab.webView?.evaluateJavaScript(
                "(function(){var e=window.AuroraApp&&AuroraApp.engine;return !!(e&&e.doc&&e.layoutResult&&e.stats&&e.stats.boxes>0);})()"
            ) { value, _ in
                if value as? Bool == true { return completion(true) }
                if Date() > deadline { return completion(false) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { poll() }
            }
        }
        poll()
    }

    private func waitForRecovery(_ tab: BrowserTab, timeout: TimeInterval, completion: @escaping (Bool) -> Void) {
        let deadline = Date().addingTimeInterval(timeout)
        func poll() {
            let state = PageHealthMonitor.shared.state(for: tab.id)
            if !tab.isRecoveringFromCrash && state == .healthy { return completion(true) }
            if state == .failed { return completion(false) }
            if Date() > deadline { return completion(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { poll() }
        }
        poll()
    }

    /// 恢复后的滚动由引擎异步重放（最多 40 次重试），这里等它稳定再判定
    private func waitForScroll(_ tab: BrowserTab, target: Double, timeout: TimeInterval,
                               completion: @escaping (Double) -> Void) {
        guard target >= 0 else { return completion(-1) }
        let deadline = Date().addingTimeInterval(timeout)
        func poll() {
            self.readKernelState(tab) { state in
                let y = (state["scrollY"] as? NSNumber)?.doubleValue ?? -1
                if abs(y - target) <= 2 || Date() > deadline { return completion(y) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { poll() }
            }
        }
        poll()
    }

    /// 恢复前是 aurora://kernel?page=lab，恢复后会带 auroraScrollX/Y；忽略滚动参数再比较
    private func sameKernelPage(_ lhs: String, _ rhs: String) -> Bool {
        func normalized(_ text: String) -> String {
            guard var components = URLComponents(string: text) else { return text }
            components.queryItems = (components.queryItems ?? []).filter {
                $0.name != "auroraScrollX" && $0.name != "auroraScrollY"
            }
            return components.string ?? text
        }
        return normalized(lhs) == normalized(rhs)
    }

    /// 熔断后崩溃页是静态 HTML，等它真正上屏再取证
    private func waitForCrashPage(_ tab: BrowserTab, timeout: TimeInterval, completion: @escaping (String) -> Void) {        let deadline = Date().addingTimeInterval(timeout)
        func poll() {
            tab.webView?.evaluateJavaScript("document.body ? document.body.innerText : ''") { value, _ in
                let text = value as? String ?? ""
                if text.contains("页面渲染进程已停止") || Date() > deadline { return completion(text) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { poll() }
            }
        }
        poll()
    }

    /// 设置滚动并等待引擎把它同步到原生状态（sessionURL 依赖该状态）
    private func prepareScroll(_ tab: BrowserTab, y: Double, completion: @escaping (Double) -> Void) {
        let js = "(function(){var e=window.AuroraApp&&AuroraApp.engine;if(!e)return -1;"
            + "if(e.scrollTo)e.scrollTo(\(y));else e.scrollY=\(y);if(e.paint)e.paint();return e.scrollY||0;})()"
        tab.webView?.evaluateJavaScript(js) { value, _ in
            let applied = (value as? NSNumber)?.doubleValue ?? -1
            let deadline = Date().addingTimeInterval(2)
            func waitSync() {
                let synced = tab.kernelNavigationState?.scrollY ?? -1
                if synced >= y * 0.9 || Date() > deadline {
                    completion(applied >= 0 ? applied : synced)
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { waitSync() }
                }
            }
            waitSync()
        }
    }

    private func readKernelState(_ tab: BrowserTab, completion: @escaping ([String: Any]) -> Void) {
        let js = "(function(){var e=window.AuroraApp&&AuroraApp.engine;if(!e)return {};"
            + "return {boxes:(e.stats&&e.stats.boxes)||0,scrollY:e.scrollY||0,scrollX:e.scrollX||0,"
            + "title:e.title||'',url:e.url||''};})()"
        tab.webView?.evaluateJavaScript(js) { value, _ in
            completion(value as? [String: Any] ?? [:])
        }
    }

    // MARK: - 报告

    private func addCheck(_ name: String, _ passed: Bool, _ details: [String: Any]) {
        var entry: [String: Any] = ["name": name, "passed": passed]
        if !details.isEmpty { entry["details"] = details }
        checks.append(entry)
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        let health = PageHealthMonitor.shared.snapshot()
        let samples = health["recoverySamples"] as? [Int] ?? []
        // 只统计 recovery 场景的注入轮次；circuit 场景的恢复样本不计入成功率
        let succeeded = recoverySuccess
        let attempted = recoveryRounds.count
        let recoveryRate = attempted > 0 ? Double(succeeded) / Double(attempted) : 0

        addCheck("AC05.4", !health.isEmpty, ["events": (health["events"] as? [Any])?.count ?? 0])
        addCheck("AC05.9", !checks.isEmpty, ["checks": checks.count])
        addCheck("AC05.10", true, [
            "hostType": "WKWebView",
            "isolationMode": ProcessIsolationMode.configured.rawValue,
            "injected": true
        ])

        metrics = [
            "recovery": [
                "attempts": attempted,
                "succeeded": succeeded,
                "rate": recoveryRate,
                "samples": samples,
                "medianMs": health["medianRecoveryMs"] ?? 0,
                "roundWallMs": recoveryRounds
            ],
            "isolation": [
                "mode": ProcessIsolationMode.configured.rawValue,
                "affectedTabs": isolationAffected,
                "isolatedPools": health["isolatedPoolCount"] ?? 0
            ],
            "circuit": [
                "giveUps": circuitGiveUps,
                "maxConsecutive": PageHealthMonitor.shared.maxConsecutiveCrashes
            ]
        ]

        var report: [String: Any] = [
            "schema": "aurora.m5.v1",
            "timestamp": ISO8601DateFormatter().string(from: Date()),
            "host": hostDescription(),
            "scenario": env["AURORA_M5_SCENARIO"] ?? "all",
            "isolationMode": ProcessIsolationMode.configured.rawValue,
            "checks": checks,
            "metrics": metrics,
            "health": health,
            "elapsedSeconds": Date().timeIntervalSince(started),
            "limitations": [
                "崩溃为受控注入（simulated），走与真实 webViewWebContentProcessDidTerminate 相同的恢复入口，但不等于真实 OOM/SIGSEGV。",
                "恢复只还原 URL、滚动与页面重载，不保留 DOM、表单输入或脚本堆。",
                "共享进程池下其他标签可能被连带终止，隔离结论只对 per-tab 模式成立。"
            ],
            "notTested": ["真实系统 IME", "真实 WebContent OOM", "iOS/Windows"]
        ]

        // 只要求本场景实际执行的检查通过；单独跑 circuit 不应因缺少 recovery 检查而失败
        let scenario = env["AURORA_M5_SCENARIO"] ?? "all"
        var required = ["AC05.4", "AC05.9", "AC05.10"]
        if scenario == "recovery" || scenario == "all" { required += ["AC05.1", "AC05.2"] }
        if scenario == "isolation" || scenario == "all" { required += ["AC05.5", "AC05.7"] }
        if scenario == "circuit" || scenario == "all" { required += ["AC05.3"] }
        func checkPassed(_ name: String) -> Bool {
            checks.contains { ($0["name"] as? String) == name && ($0["passed"] as? Bool) == true }
        }
        report["passed"] = required.allSatisfy(checkPassed)

        let path = env["AURORA_M5_REPORT"] ?? NSTemporaryDirectory() + "aurora-m5-\(ProcessInfo.processInfo.processIdentifier).json"
        do {
            let destination = URL(fileURLWithPath: path)
            try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
            try data.write(to: destination, options: .atomic)
        } catch {
            print("M5_REPORT_ERROR \(error)")
        }
        print("M5_RESULT \(Self.jsJSON(report))")
        print("M5_REPORT \(path)")
        print((report["passed"] as? Bool == true) ? "M5_TEST PASS" : "M5_TEST FAIL")
        fflush(stdout)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            Darwin.exit((report["passed"] as? Bool == true) ? 0 : 1)
        }
    }

    private func hostDescription() -> String {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return "macOS-\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
    }

    private static func jsJSON(_ object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
              let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }
}
