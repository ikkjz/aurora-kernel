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

    // MARK: - 内核页

    private func pollKernel(_ tab: BrowserTab, deadline: Date) {
        let js = "(function(){try{var e=AuroraApp.engine;if(!e||!e.doc)return false;"
            + "var p=(e.pendingSheets?e.pendingSheets():0);return p===0;}catch(err){return false;}})()"
        tab.webView.evaluateJavaScript(js) { [weak self] value, _ in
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
        tab.webView.evaluateJavaScript(js) { [weak self] value, _ in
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
        tab.webView.evaluateJavaScript(js) { [weak self] value, _ in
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
            tab.webView.evaluateJavaScript(js) { value, _ in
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
              let source = try? String(contentsOfFile: path, encoding: .utf8) else {
            completion()
            return
        }
        tab.webView.evaluateJavaScript(source) { value, error in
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
        let config = WKSnapshotConfiguration()
        tab.webView.takeSnapshot(with: config) { image, error in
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
