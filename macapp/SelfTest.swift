import Cocoa
import WebKit
import Darwin

/// 真机自检：沿用 AURORA_SELFTEST* 环境变量，兼容真实网页与 aurora:// 内核页
final class SelfTestRunner {
    private weak var controller: BrowserWindowController?
    private let env = ProcessInfo.processInfo.environment
    private var targetTab: BrowserTab?
    private var handled = false
    private var waitSeconds: Double = 25

    init(controller: BrowserWindowController) {
        self.controller = controller
        if let raw = env["AURORA_SELFTEST_WAIT"], let value = Double(raw) {
            waitSeconds = value
        }
    }

    func start() {
        guard let controller = controller else { return }
        if let raw = env["AURORA_MEMORY_STRESS"], let count = Int(raw), count > 0 {
            runMemoryStress(count: count, controller: controller)
            return
        }
        let target = env["AURORA_SELFTEST_URL"] ?? ""
        if target.isEmpty {
            // 无 URL：报告原生外壳本身
            targetTab = controller.createTab()
        } else {
            targetTab = controller.openSelfTestURL(target)
        }
    }

    func tabDidFinish(_ tab: BrowserTab) {
        guard !handled, tab === targetTab else { return }
        handled = true
        let target = env["AURORA_SELFTEST_URL"] ?? ""
        if target.isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                self?.runProbeAndReportShell(tab)
            }
        } else if target.lowercased().hasPrefix("aurora://") {
            pollKernel(tab, deadline: Date().addingTimeInterval(waitSeconds))
        } else {
            // 真实网页：等首屏稳定后再取节点数与截图
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                self?.runProbeAndReportReal(tab)
            }
        }
    }

    // MARK: - 多标签内存压力

    private func runMemoryStress(count: Int, controller: BrowserWindowController) {
        let text = env["AURORA_MEMORY_URL"] ?? "aurora://kernel?page=lab"
        guard let url = URL(string: text) else { return }
        createStressTab(index: 0, count: count, url: url, controller: controller)
    }

    /// 逐页打开，避免 50 个 WASM/Canvas 同时初始化把主线程与 WebContent 瞬时打满
    private func createStressTab(index: Int, count: Int, url: URL, controller: BrowserWindowController) {
        guard index < count else {
            reportMemory(stage: "created")
            DispatchQueue.main.asyncAfter(deadline: .now() + waitSeconds) { [weak self, weak controller] in
                self?.finishMemoryStress(controller: controller)
            }
            return
        }
        let tab = controller.createTab(url: url)
        waitForStressLoad(tab, deadline: Date().addingTimeInterval(15)) { [weak self, weak controller] in
            guard let self = self, let controller = controller else { return }
            self.createStressTab(index: index + 1, count: count, url: url, controller: controller)
        }
    }

    private func waitForStressLoad(_ tab: BrowserTab, deadline: Date, completion: @escaping () -> Void) {
        if (!tab.isLoading && tab.webView?.url != nil) || Date() >= deadline {
            completion()
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self, weak tab] in
            guard let self = self, let tab = tab else { return }
            self.waitForStressLoad(tab, deadline: deadline, completion: completion)
        }
    }

    private func finishMemoryStress(controller: BrowserWindowController?) {
        guard let controller = controller else { return }
        let alive = controller.tabs.filter { $0.webView != nil }.count
        let asleep = controller.tabs.filter { $0.isHibernated }.count
        print("MEMORY_STRESS tabs=\(controller.tabs.count) alive=\(alive) hibernated=\(asleep)")
        reportMemory(stage: "settled")
        guard let first = controller.tabs.first else {
            NSApp.terminate(nil)
            return
        }
        let wasHibernated = first.isHibernated
        controller.activate(first)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak first] in
            self?.reportMemory(stage: "restored")
            print("MEMORY_RESTORE wasHibernated=\(wasHibernated) alive=\(first?.webView != nil) url=\(first?.sessionURL ?? "")")
            fflush(stdout)
            NSApp.terminate(nil)
        }
    }

    /// 主进程用活动监视器同口径 phys_footprint；WebKit 辅助进程补充 RSS 便于估算总量
    private func reportMemory(stage: String) {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.stride / MemoryLayout<natural_t>.stride)
        let status = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        let footprintMB = status == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576.0 : 0
        var webkitRSS = 0

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/ps")
        process.arguments = ["-axo", "rss=,comm="]
        let pipe = Pipe()
        process.standardOutput = pipe
        if (try? process.run()) != nil {
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            for line in String(data: data, encoding: .utf8)?.split(separator: "\n") ?? [] {
                let fields = line.split(maxSplits: 1, whereSeparator: { $0 == " " || $0 == "\t" })
                guard fields.count == 2, let rss = Int(fields[0].trimmingCharacters(in: .whitespaces)) else { continue }
                let command = fields[1]
                if command.contains("com.apple.WebKit.WebContent")
                    || command.contains("com.apple.WebKit.Networking")
                    || command.contains("com.apple.WebKit.GPU") {
                    webkitRSS += rss
                }
            }
        }
        print(String(format: "MEMORY stage=%@ appFootprintMB=%.1f webKitRSSMB=%.1f observedTotalMB=%.1f",
                     stage, footprintMB, Double(webkitRSS) / 1024.0,
                     footprintMB + Double(webkitRSS) / 1024.0))
        fflush(stdout)
    }

    // MARK: - 内核页

    private func pollKernel(_ tab: BrowserTab, deadline: Date) {
        let js = "(function(){try{var e=AuroraApp.engine;if(!e||!e.doc)return false;"
            + "var p=(e.pendingSheets?e.pendingSheets():0);return p===0;}catch(err){return false;}})()"
        guard let webView = tab.webView else { return }
        webView.evaluateJavaScript(js) { [weak self] value, _ in
            guard let self = self else { return }
            if (value as? Bool) == true {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                    self.runProbeAndReportKernel(tab)
                }
            } else if Date() < deadline {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                    self.pollKernel(tab, deadline: deadline)
                }
            } else {
                self.runProbeAndReportKernel(tab)
            }
        }
    }

    private func runProbeAndReportKernel(_ tab: BrowserTab) {
        runProbe(on: tab) { [weak self] in
            self?.reportKernel(tab)
        }
    }

    private func reportKernel(_ tab: BrowserTab) {
        let js = "(function(){try{var e=AuroraApp.engine,s=e.getStats();"
            + "return [s.boxes,s.nodes,e.title||'',e.url||'',(e.sheets?e.sheets.length:0)];"
            + "}catch(err){return null;}})()"
        guard let webView = tab.webView else { return }
        webView.evaluateJavaScript(js) { [weak self] value, _ in
            var boxes = 0
            var nodes = 0
            var title = ""
            var url = tab.displayURL
            var sheets = 0
            if let arr = value as? [Any], arr.count >= 5 {
                boxes = (arr[0] as? NSNumber)?.intValue ?? 0
                nodes = (arr[1] as? NSNumber)?.intValue ?? 0
                title = arr[2] as? String ?? ""
                url = arr[3] as? String ?? url
                sheets = (arr[4] as? NSNumber)?.intValue ?? 0
            }
            self?.emit(boxes: boxes, nodes: nodes, title: title, url: url, sheets: sheets, tab: tab)
        }
    }

    // MARK: - 真实网页 / 外壳

    private func runProbeAndReportReal(_ tab: BrowserTab) {
        runProbe(on: tab) { [weak self] in
            self?.reportReal(tab)
        }
    }

    private func reportReal(_ tab: BrowserTab) {
        let js = "(function(){return [document.querySelectorAll('*').length,"
            + "document.title||'',location.href||''];})()"
        guard let webView = tab.webView else { return }
        webView.evaluateJavaScript(js) { [weak self] value, _ in
            var nodes = 0
            var title = tab.title
            var url = tab.displayURL
            if let arr = value as? [Any], arr.count >= 3 {
                nodes = (arr[0] as? NSNumber)?.intValue ?? 0
                title = (arr[1] as? String) ?? title
                url = (arr[2] as? String) ?? url
            }
            // 真实页面没有 canvas 布局盒，boxes 记为 0；批次脚本据此只统计成功/节点数
            self?.emit(boxes: 0, nodes: nodes, title: title, url: url, sheets: 0, tab: tab)
        }
    }

    private func runProbeAndReportShell(_ tab: BrowserTab) {
        runProbe(on: tab) { [weak self] in
            let js = "(function(){return [document.querySelectorAll('*').length,"
                + "document.title||'',location.href||''];})()"
            guard let webView = tab.webView else { return }
            webView.evaluateJavaScript(js) { value, _ in
                var nodes = 0
                var title = "原生外壳"
                var url = tab.displayURL
                if let arr = value as? [Any], arr.count >= 3 {
                    nodes = (arr[0] as? NSNumber)?.intValue ?? 0
                    title = (arr[1] as? String) ?? title
                    url = (arr[2] as? String) ?? url
                }
                self?.emit(boxes: 0, nodes: nodes, title: title, url: url, sheets: 0, tab: tab)
            }
        }
    }

    // MARK: - 公共输出

    private func runProbe(on tab: BrowserTab, completion: @escaping () -> Void) {
        guard let path = env["AURORA_PROBE"], !path.isEmpty,
              let source = try? String(contentsOfFile: path, encoding: .utf8),
              let webView = tab.webView else {
            completion()
            return
        }
        webView.evaluateJavaScript(source) { value, error in
            if let error = error {
                print("PROBE ERROR \(error.localizedDescription)")
            } else if let value = value {
                print("PROBE \(value)")
            }
            fflush(stdout)
            completion()
        }
    }

    private func emit(boxes: Int, nodes: Int, title: String, url: String, sheets: Int, tab: BrowserTab) {
        let safeTitle = title.replacingOccurrences(of: "|", with: "/")
            .replacingOccurrences(of: "\n", with: " ")
        let safeURL = url.replacingOccurrences(of: " ", with: "%20")
        print("SELFTEST OK \(boxes) boxes | \(nodes) nodes | \(safeTitle) | \(safeURL) | \(sheets) sheets")
        fflush(stdout)
        takeSnapshot(tab) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                NSApp.terminate(nil)
            }
        }
    }

    private func takeSnapshot(_ tab: BrowserTab, completion: @escaping () -> Void) {
        guard let path = env["AURORA_SNAPSHOT"], !path.isEmpty else {
            completion()
            return
        }
        guard let webView = tab.webView else {
            completion()
            return
        }
        let config = WKSnapshotConfiguration()
        webView.takeSnapshot(with: config) { image, error in
            if let image = image,
               let tiff = image.tiffRepresentation,
               let rep = NSBitmapImageRep(data: tiff),
               let png = rep.representation(using: .png, properties: [:]) {
                try? png.write(to: URL(fileURLWithPath: path))
                print("SNAPSHOT \(path)")
            } else {
                print("SNAPSHOT FAILED \(error?.localizedDescription ?? "")")
            }
            fflush(stdout)
            completion()
        }
    }
}
