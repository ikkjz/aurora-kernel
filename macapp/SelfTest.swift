import Cocoa
import WebKit
import Darwin

/// 真机自检：沿用 AURORA_SELFTEST* 环境变量，兼容真实网页与 aurora:// 内核页
final class SelfTestRunner: NSObject, WKScriptMessageHandler {
    private weak var controller: BrowserWindowController?
    private let env = ProcessInfo.processInfo.environment
    private var targetTab: BrowserTab?
    private var handled = false
    private var waitSeconds: Double = 25
    private var isM2: Bool { env["AURORA_M2_TEST"] == "1" }
    private var m2Finished = false
    private var m2Finishing = false
    private var m2Started = Date()
    private var m2Deadline: DispatchWorkItem?
    private var m2InputEvidence: [[String: Any]] = []

    init(controller: BrowserWindowController) {
        self.controller = controller
        super.init()
        if let raw = env["AURORA_SELFTEST_WAIT"], let value = Double(raw), value.isFinite {
            waitSeconds = min(300, max(1, value))
        }
    }

    /// T7：AURORA_SELFTEST_SELF_ENGINE=1 时，把 http(s) URL 包装成 aurora://kernel?url=<encoded>，
    /// 使自检走自研内核渲染真实网页（不置位则默认走 WebKit）。编码方式与菜单“用自研内核打开”一致。
    private func resolvedSelfTestURL() -> String {
        let raw = env["AURORA_SELFTEST_URL"] ?? ""
        guard env["AURORA_SELFTEST_SELF_ENGINE"] == "1",
              let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            return raw
        }
        let encoded = raw.auroraKernelQueryEncoded()
        return "aurora://kernel?url=\(encoded)"
    }

    func start() {
        guard let controller = controller else { return }
        if isM2 {
            m2Started = Date()
            let timeout = DispatchWorkItem { [weak self] in
                self?.finishM2(result: nil, error: "M2 scenario timed out", tab: self?.targetTab)
            }
            m2Deadline = timeout
            DispatchQueue.main.asyncAfter(deadline: .now() + waitSeconds, execute: timeout)
            let target = resolvedSelfTestURL()
            targetTab = target.isEmpty ? controller.createTab(url: URL(string: "aurora://kernel?page=lab")!)
                : controller.openSelfTestURL(target)
            if targetTab == nil { finishM2(result: nil, error: "Invalid self-test URL", tab: nil) }
            return
        }
        if let raw = env["AURORA_MEMORY_STRESS"], let count = Int(raw), count > 0 {
            runMemoryStress(count: count, controller: controller)
            return
        }
        let target = resolvedSelfTestURL()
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
        if isM2 {
            runM2(tab)
            return
        }
        // 可选动作钩子：目标标签加载完成后触发某外壳动作（T2 菜单入口 / T7 复用）
        let action = env["AURORA_SELFTEST_ACTION"] ?? ""
        if action == "openSelfEngine", let controller = controller {
            verifyOpenWithSelfEngine(controller: controller, originTab: tab)
            return
        }
        let target = resolvedSelfTestURL()
        if target.isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                self?.runProbeAndReportShell(tab)
            }
        } else if target.lowercased().hasPrefix("aurora://") {
            if action == "followLink" {
                verifyFollowLink(tab)
            } else {
                pollKernel(tab, deadline: Date().addingTimeInterval(waitSeconds))
            }
        } else {
            // 真实网页：等首屏稳定后再取节点数与截图
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                self?.runProbeAndReportReal(tab)
            }
        }
    }

    // MARK: - Assertion-based M2 harness (separate from legacy SELFTEST OK)

    private func runM2(_ tab: BrowserTab) {
        guard let webView = tab.webView else { finishM2(result: nil, error: "Missing host", tab: tab); return }
        guard let path = env["AURORA_PROBE"], !path.isEmpty else {
            finishM2(result: nil, error: "AURORA_PROBE is required for M2", tab: tab); return
        }
        let source: String
        do { source = try String(contentsOfFile: path, encoding: .utf8) }
        catch { finishM2(result: nil, error: "Cannot read probe: \(error)", tab: tab); return }
        webView.configuration.userContentController.add(WeakScriptHandler(self), name: "auroraM2Test")
        let js = #"""
        (function () {
          var handler = window.webkit.messageHandlers.auroraM2Test;
          var inputs = Object.create(null), inputSeq = 0;
          function input(options) {
            return new Promise(function (resolve, reject) {
              var id = String(++inputSeq);
              var timer = setTimeout(function () { delete inputs[id]; reject(new Error('Native input timeout')); }, 5000);
              inputs[id] = {resolve:resolve, reject:reject, timer:timer};
              handler.postMessage({type:'input', id:id, options:options});
            });
          }
          window.__auroraM2InputResolve = function (id, result) {
            var task = inputs[id]; if (!task) return;
            delete inputs[id]; clearTimeout(task.timer);
            if (result.error) task.reject(new Error(result.error)); else task.resolve(result);
          };
          window.AuroraM2Native = {
            click: function (x, y, options) {
              return input(Object.assign({kind:'click'}, typeof x === 'object' ? x : Object.assign({x:x,y:y},options)));
            },
            key: function (options) { return input(Object.assign({kind:'key'},options)); },
            shell: function (command) { return input({kind:'shell',command:command}); }
          };
          var frame = function () { return new Promise(function (resolve) { requestAnimationFrame(resolve); }); };
          var delay = function () { return new Promise(function (resolve) { setTimeout(resolve,25); }); };
          async function idle() {
            for (;;) {
              var e = window.AuroraApp && AuroraApp.engine;
              if (e && e.doc && e.layoutResult && !(e.pendingSheets && e.pendingSheets())
                  && !e.loading && !e._loading && !e._refreshScheduled && !e._paintRAF) {
                if (typeof e.whenIdle === 'function') await e.whenIdle();
                if (typeof e.whenPaintIdle === 'function') await e.whenPaintIdle();
                await frame(); await frame();
                if (!e.loading && !e._loading && !e._refreshScheduled && !e._paintRAF
                    && !(e.pendingSheets && e.pendingSheets())) return;
              }
              await delay();
            }
          }
          window.__auroraM2WaitForIdle = idle;
          (async function () {
            await idle();
            var result = await (0,eval)(\#(AuroraKernelBridge.jsString(source)));
            await idle();
            // Serialization rejects circular/undefined/non-object results rather than manufacturing a pass.
            handler.postMessage({type:'result', result:JSON.stringify(result)});
          })().catch(function (error) {
            handler.postMessage({type:'exception', error:String(error && (error.stack || error))});
          });
          return 'M2 probe scheduled';
        })();
        """#
        webView.evaluateJavaScript(js) { [weak self] _, error in
            if let error = error { self?.finishM2(result: nil, error: "Probe bootstrap: \(error.localizedDescription)", tab: tab) }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard isM2, !m2Finishing, !m2Finished, let tab = targetTab,
              message.webView === tab.webView, AuroraKernelBridge.trusted(message, in: tab.webView),
              let body = message.body as? [String: Any] else { return }
        switch body["type"] as? String {
        case "result":
            guard let json = body["result"] as? String, let data = json.data(using: .utf8),
                  let result = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                finishM2(result: nil, error: "Probe must return an object {passed, checks, ...}", tab: tab); return
            }
            finishM2(result: result, error: nil, tab: tab)
        case "exception":
            finishM2(result: nil, error: body["error"] as? String ?? "Probe exception", tab: tab)
        case "input":
            guard let id = body["id"] as? String, id.utf8.count < 64,
                  let options = body["options"] as? [String: Any] else { return }
            let result = performM2Input(options, tab: tab)
            tab.webView?.evaluateJavaScript("window.__auroraM2InputResolve(\(AuroraKernelBridge.jsString(id)),\(Self.jsJSON(result)));", completionHandler: nil)
        default: break
        }
    }

    /// AppKit event delivery, not DOM dispatch or direct engine activation. Coordinates are host-view CSS points.
    /// This is synthetic NSEvent input, not hardware/CGEvent injection, and does not establish system IME coverage.
    private func performM2Input(_ options: [String: Any], tab: BrowserTab) -> [String: Any] {
        guard let view = tab.webView, let window = view.window, controller?.activeTab === tab else {
            return ["error": "Input target must be the active visible host"]
        }
        let kind = options["kind"] as? String ?? "click"
        if kind == "shell" {
            let command = options["command"] as? String ?? ""
            switch command {
            case "back": tab.goBack()
            case "forward": tab.goForward()
            case "reload": tab.reload()
            default: return ["error": "Unsupported shell command"]
            }
            let evidence: [String: Any] = ["kind": "shell", "command": command, "delivery": "native-toolbar-action"]
            m2InputEvidence.append(evidence)
            return evidence
        }
        var flags: NSEvent.ModifierFlags = []
        for name in options["modifiers"] as? [String] ?? [] {
            switch name {
            case "command", "meta": flags.insert(.command)
            case "shift": flags.insert(.shift)
            case "option", "alt": flags.insert(.option)
            case "control", "ctrl": flags.insert(.control)
            default: return ["error": "Unsupported modifier"]
            }
        }
        window.makeFirstResponder(view)
        let stamp = ProcessInfo.processInfo.systemUptime
        if kind == "click" {
            guard let x = (options["x"] as? NSNumber)?.doubleValue,
                  let y = (options["y"] as? NSNumber)?.doubleValue, x.isFinite, y.isFinite,
                  x >= 0, y >= 0, x < view.bounds.width, y < view.bounds.height else { return ["error": "Coordinate outside host"] }
            let point = NSPoint(x: x, y: view.isFlipped ? y : view.bounds.height - y)
            let location = view.convert(point, to: nil)
            let button = options["button"] as? String ?? "left"
            guard ["left", "middle", "right"].contains(button) else { return ["error": "Unsupported mouse button"] }
            let down: NSEvent.EventType = button == "middle" ? .otherMouseDown : (button == "right" ? .rightMouseDown : .leftMouseDown)
            let up: NSEvent.EventType = button == "middle" ? .otherMouseUp : (button == "right" ? .rightMouseUp : .leftMouseUp)
            guard let downEvent = NSEvent.mouseEvent(with: down, location: location, modifierFlags: flags,
                timestamp: stamp, windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1),
                  let upEvent = NSEvent.mouseEvent(with: up, location: location, modifierFlags: flags,
                timestamp: stamp + 0.01, windowNumber: window.windowNumber, context: nil, eventNumber: 2, clickCount: 1, pressure: 0) else {
                return ["error": "Cannot construct NSEvent"]
            }
            window.sendEvent(downEvent)
            window.sendEvent(upEvent)
            let evidence: [String: Any] = ["kind": "click", "x": x, "y": y, "button": button,
                "delivery": "NSWindow.sendEvent/NSEvent", "time": stamp, "systemIME": false]
            m2InputEvidence.append(evidence)
            return evidence
        }
        if kind == "key" {
            let characters = options["characters"] as? String ?? ""
            guard let code = (options["keyCode"] as? NSNumber)?.intValue, (0...127).contains(code), characters.utf8.count <= 256 else {
                return ["error": "Key requires keyCode 0...127 and bounded characters"]
            }
            guard let down = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
                timestamp: stamp, windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: UInt16(code)),
                  let up = NSEvent.keyEvent(with: .keyUp, location: .zero, modifierFlags: flags,
                timestamp: stamp + 0.01, windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: UInt16(code)) else {
                return ["error": "Cannot construct key NSEvent"]
            }
            window.sendEvent(down); window.sendEvent(up)
            let evidence: [String: Any] = ["kind": "key", "keyCode": code, "delivery": "NSWindow.sendEvent/NSEvent", "time": stamp, "systemIME": false]
            m2InputEvidence.append(evidence)
            return evidence
        }
        return ["error": "Unsupported input kind"]
    }

    private func finishM2(result: [String: Any]?, error: String?, tab: BrowserTab?) {
        guard !m2Finishing, !m2Finished else { return }
        m2Finishing = true
        m2Deadline?.cancel()
        let reportPath = env["AURORA_M2_REPORT"] ?? NSTemporaryDirectory() + "aurora-m2-\(ProcessInfo.processInfo.processIdentifier).json"
        let snapshotPath = env["AURORA_SNAPSHOT"] ?? reportPath + ".png"
        var evidence: [String: Any] = [
            "hostType": "WKWebView", "renderer": "unknown", "systemIME": "not-tested",
            "inputDelivery": "synthetic AppKit NSEvent, not hardware input",
            "inputEvents": m2InputEvidence, "elapsedSeconds": Date().timeIntervalSince(m2Started),
            "probePath": env["AURORA_PROBE"] ?? "", "finalURL": tab?.displayURL ?? "",
            "sessionURL": tab?.sessionURL ?? "", "tabKind": kindName(tab?.kind),
            "nativeKernelStateReceived": tab?.kernelNavigationState != nil
        ]
        var errors: [String] = error.map { [$0] } ?? []
        var completed = false
        func writeReport() {
            guard !completed else { return }
            completed = true
            self.m2Finished = true
            if let webView = tab?.webView { webView.configuration.userContentController.removeScriptMessageHandler(forName: "auroraM2Test") }
            let probeChecks = result?["checks"] as? [[String: Any]] ?? []
            let checksValid = !probeChecks.isEmpty && probeChecks.allSatisfy { $0["passed"] is Bool }
            let probePassed = result?["passed"] as? Bool == true && checksValid && probeChecks.allSatisfy { $0["passed"] as? Bool == true }
            if !checksValid { errors.append("Probe checks must be a nonempty array of objects with boolean passed") }
            let observed = evidence["engine"] as? [String: Any]
            let custom = observed?["customRenderer"] as? Bool == true
            if !custom { errors.append("Custom renderer evidence missing") }
            var checks = probeChecks
            checks.append(["name": "native.custom-renderer-evidence", "passed": custom])
            checks.append(["name": "native.snapshot", "passed": evidence["snapshot"] is String])
            var report: [String: Any] = ["schema": "aurora.m2.v1", "passed": probePassed && errors.isEmpty,
                "checks": checks, "evidence": evidence, "errors": errors,
                "limitations": ["Synthetic NSEvent delivery is not hardware injection or proof of actual system IME composition.",
                                "Native requests use an isolated ephemeral URLSession, not WebKit cookies."]]
            if let result = result { report["probe"] = result }
            var passed = report["passed"] as? Bool == true
            do {
                let destination = URL(fileURLWithPath: reportPath)
                try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
                let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
                try data.write(to: destination, options: .atomic)
            } catch { passed = false; print("M2_REPORT_ERROR \(error)") }
            print("M2_RESULT \(Self.jsJSON(report))")
            print("M2_REPORT \(reportPath)")
            print(passed ? "M2_TEST PASS" : "M2_TEST FAIL")
            fflush(stdout)
            Darwin.exit(passed ? 0 : 1)
        }
        let watchdog = DispatchWorkItem {
            errors.append("Evidence/snapshot collection timed out")
            writeReport()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: watchdog)
        guard let webView = tab?.webView else { errors.append("No host for evidence"); writeReport(); return }
        let js = #"""
        (function () {
          var e=window.AuroraApp&&AuroraApp.engine;
          if(!e) return {customRenderer:false};
          var s=e.getStats?e.getStats():{};
          return JSON.parse(JSON.stringify({
            customRenderer:!!(e.doc&&e.layoutResult&&e.canvas), hostType:'WKWebView',
            renderer:e.useKernelPaint?'Aurora WASM display-list / Canvas2D':'Aurora JS / Canvas2D',
            layoutMode:s.layoutMode||e.layoutMode||(e.layoutResult&&e.layoutResult.mode)||'unreported',
            computeBackend:e.backend||'unknown',
            wasmStatus:e.wasmStatus||'unknown',
            wasmCapabilities:window.AuroraKernel&&typeof AuroraKernel.getState==='function'?AuroraKernel.getState():null,
            fallbackUsed:!window.__auroraKernelMode, finalURL:e.url||'', title:e.title||'',
            documentGeneration:e.docGen==null?(e.documentGeneration==null?(e._docGen==null?null:e._docGen):e.documentGeneration):e.docGen,
            frameGeneration:e._frameGeneration==null?(e._paintGen==null?null:e._paintGen):e._frameGeneration,
            paintCount:e._paintCount||0,
            pendingSheets:e.pendingSheets?e.pendingSheets():null, paintPending:!!e._paintRAF,
            metrics:s, shellState:e.shellState?e.shellState():null
          }));
        })()
        """#
        webView.evaluateJavaScript(js) { value, evalError in
            guard !completed else { return }
            if let value = value as? [String: Any] {
                evidence["engine"] = value
                evidence["renderer"] = value["renderer"] ?? "unknown"
            } else { errors.append("Cannot gather engine evidence: \(evalError?.localizedDescription ?? "missing result")") }
            webView.takeSnapshot(with: WKSnapshotConfiguration()) { image, snapshotError in
                guard !completed else { return }
                if let image = image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                   let png = rep.representation(using: .png, properties: [:]) {
                    do {
                        let destination = URL(fileURLWithPath: snapshotPath)
                        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
                        try png.write(to: destination, options: .atomic)
                        evidence["snapshot"] = snapshotPath
                        evidence["snapshotWidth"] = rep.pixelsWide
                        evidence["snapshotHeight"] = rep.pixelsHigh
                    } catch { errors.append("Snapshot write failed: \(error)") }
                } else { errors.append("Snapshot failed: \(snapshotError?.localizedDescription ?? "no image")") }
                watchdog.cancel()
                writeReport()
            }
        }
    }

    // MARK: - 菜单入口验证（T2）

    /// 触发“用自研内核打开当前页”，打印前后标签状态：
    /// TR2.1（http(s)）应出现 kernel 标签且 selfEngineTargetURL 为真实 URL；
    /// TR2.2（非 http(s)）不应产生 kernel 标签。
    private func verifyOpenWithSelfEngine(controller: BrowserWindowController, originTab: BrowserTab) {
        let before = controller.tabs.count
        controller.openWithSelfEngine()
        let after = controller.tabs.count
        let activeKind = controller.activeTab?.kind
        let activeTarget = controller.activeTab?.selfEngineTargetURL ?? ""
        print("TRIGGER openSelfEngine tabsBefore=\(before) tabsAfter=\(after) activeKind=\(kindName(activeKind)) selfEngineTarget=\(activeTarget)")
        fflush(stdout)
        if let kernelTab = controller.activeTab, after > before, activeKind == .kernel {
            // 成功新建内核标签：等待自研渲染完成后报告（TR2.1）
            targetTab = kernelTab
            pollKernel(kernelTab, deadline: Date().addingTimeInterval(waitSeconds))
        } else {
            // 未新建（非 http(s) 入口被拦截，TR2.2）
            emit(boxes: 0, nodes: 0, title: "no-self-engine-tab", url: originTab.sessionURL, sheets: 0, tab: originTab)
        }
    }

    private func kindName(_ kind: AuroraPageKind?) -> String {
        switch kind {
        case .start: return "start"
        case .kernel: return "kernel"
        case .none: return "nil"
        }
    }

    // MARK: - 引擎就绪轮询与链接导航验证

    /// 轮询自研引擎就绪（doc 已建且无待处理样式表），不触发终止
    private func pollKernelReady(_ tab: BrowserTab, deadline: Date, completion: @escaping () -> Void) {
        let js = "(function(){try{var e=AuroraApp.engine;if(!e||!e.doc)return false;"
            + "return (e.pendingSheets?e.pendingSheets():0)===0;}catch(err){return false;}})()"
        guard let webView = tab.webView else { completion(); return }
        webView.evaluateJavaScript(js) { [weak self] value, _ in
            guard let self = self else { return }
            if (value as? Bool) == true {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: completion)
            } else if Date() < deadline {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                    self.pollKernelReady(tab, deadline: deadline, completion: completion)
                }
            } else {
                completion()
            }
        }
    }

    /// 从 aurora://kernel?url=<encoded> 解析出真实目标 URL（URLComponents 自动解码）
    private static func extractKernelTarget(_ sessionURL: String) -> String? {
        guard let comps = URLComponents(string: sessionURL) else { return nil }
        return comps.queryItems?.first(where: { $0.name == "url" })?.value
    }

    // MARK: - 链接导航验证（T6）

    /// TR6：自研页就绪后调用 engine.followLink，验证同标签/_blank/下载/非 http 的路由。
    /// 环境变量：AURORA_FOLLOW_HREF（必填）、AURORA_FOLLOW_TARGET、AURORA_FOLLOW_DOWNLOAD=1
    private func verifyFollowLink(_ tab: BrowserTab) {
        pollKernelReady(tab, deadline: Date().addingTimeInterval(waitSeconds)) { [weak self] in
            guard let self = self else { return }
            let href = self.env["AURORA_FOLLOW_HREF"] ?? ""
            let target = self.env["AURORA_FOLLOW_TARGET"] ?? ""
            var attrs: [String: Any] = ["href": href, "target": target]
            if self.env["AURORA_FOLLOW_DOWNLOAD"] == "1" { attrs["download"] = "" }
            let attrsJSON = Self.jsJSON(attrs)
            let callJS = "(function(){try{var e=AuroraApp.engine;if(!e)return 'NO_ENGINE';"
                + "e.followLink({attributes:\(attrsJSON)});return 'called url='+(e.url||'');}catch(err){return 'ERR '+err;}})()"
            tab.webView?.evaluateJavaScript(callJS) { value, _ in
                print("FOLLOW_CALL \((value as? String) ?? "")")
                fflush(stdout)
                // 等自研导航或原生消息落地后再读引擎状态
                DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { [weak self] in
                    guard let self = self else { return }
                    let probe = "(function(){try{var e=AuroraApp.engine;"
                        + "return JSON.stringify({url:e?e.url:'',nodes:(e&&e.stats)?e.stats.nodes:0,"
                        + "logs:(e&&e.logs)?e.logs.slice(-6):[]});}"
                        + "catch(err){return 'ERR '+err;}})()"
                    tab.webView?.evaluateJavaScript(probe) { value, _ in
                        print("FOLLOW_RESULT \((value as? String) ?? "")")
                        fflush(stdout)
                        self.emit(boxes: 0, nodes: 0, title: "follow-link", url: "", sheets: 0, tab: tab)
                    }
                }
            }
        }
    }

    private static func jsJSON(_ obj: Any) -> String {
        if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
           let s = String(data: data, encoding: .utf8) { return s }
        return "null"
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
