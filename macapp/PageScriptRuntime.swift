import Foundation
import WebKit

/// M3-02：页面脚本执行错误的分类。进入诊断而不是静默丢弃，便于排查站点脚本失败原因。
enum PageScriptErrorKind: String {
    case syntax       // 解析/编译期错误（SyntaxError）
    case runtime      // 运行时异常（含未定义符号、尚未桥接的 Web API）
    case budget       // 超过单任务时间预算被中断回调终止
    case unavailable  // 宿主已释放或不可用
}

/// 单次脚本执行的结果，携带分类与耗时，供诊断与自检引用。
struct PageScriptEvalResult {
    let ok: Bool
    let value: String
    let error: String
    let kind: PageScriptErrorKind
    let interrupted: Bool
    let elapsedMs: Double

    /// 回传给 JS 侧的 JSON 可编码载荷。
    var diagnosticsPayload: [String: Any] {
        ["ok": ok, "value": value, "error": error,
         "kind": kind.rawValue, "interrupted": interrupted,
         "elapsedMs": Int(elapsedMs)]
    }
}

/// 一个文档对应一个 PageScriptRuntime：持有一个 QuickJS context，记录该文档脚本的统计。
/// 导航、休眠、标签销毁时由管理器释放，deinit 触发 QuickJSHost 释放原生 context。
/// domBridge 非空时，创建即注册同步 DOM 回调并预注入页面脚本 shim，脚本在后台队列执行。
final class PageScriptRuntime {
    let docId: String
    let url: String
    let heapMB: Int
    private let domBridge: DomBridge?
    /// 保护 host / 计数器 / released：host 读取后局部强引用，保证释放不与在跑脚本竞态
    private let stateLock = NSLock()
    /// 页面脚本执行队列：串行后台队列；DOM 同步往返在此阻塞不会卡死主线程
    let evalQueue = DispatchQueue(label: "aurora.page-script.eval", qos: .userInitiated)
    private var _evalCount = 0
    private var _errorCounts: [PageScriptErrorKind: Int] = [:]
    private var _lastError: String = ""
    private var _host: QuickJSHost?
    private var _released = false

    init(docId: String, url: String, heapMB: Int, domBridge: DomBridge? = nil) {
        self.docId = docId
        self.url = url
        self.heapMB = heapMB
        self.domBridge = domBridge
        let host = QuickJSHost(heapLimitMB: heapMB)
        self._host = host
        if let host = host, let bridge = domBridge {
            // 注册原生回调 → QuickJS 全局暴露 __auroraDomOp；再预注入 document/Node shim。
            // 这两步都在调用线程（主线程）同步完成，shim 仅定义符号、不触发 DOM 调用，故无往返死锁。
            bridge.registerOnHost(host)
            _ = host.evaluate(DomBridge.bootstrap, budgetMs: 500)
        }
    }

    private func withLock<T>(_ body: () -> T) -> T {
        stateLock.lock(); defer { stateLock.unlock() }
        return body()
    }

    /// 取出当前 host 并局部强引用：即使随后 release 置空，在跑脚本仍持有有效 context。
    private func acquireHost() -> QuickJSHost? {
        withLock { _released ? nil : _host }
    }

    var isAlive: Bool { withLock { _host?.isAlive ?? false } }
    var released: Bool { withLock { _released } }
    var evalCount: Int { withLock { _evalCount } }
    var lastError: String { withLock { _lastError } }
    var errorCounts: [PageScriptErrorKind: Int] { withLock { _errorCounts } }

    /// 同步执行（自检用，无 DOM 时主线程安全）。生产路径请用 evaluateAsync。
    func evaluate(_ source: String, budgetMs: UInt64) -> PageScriptEvalResult {
        withLock { _evalCount += 1 }
        guard let host = acquireHost() else {
            recordError(.unavailable, text: "runtime released")
            return PageScriptEvalResult(ok: false, value: "", error: "runtime released",
                                        kind: .unavailable, interrupted: false, elapsedMs: 0)
        }
        let outcome = host.evaluate(source, budgetMs: budgetMs)
        let kind: PageScriptErrorKind
        if outcome.ok {
            kind = .runtime // 成功路径不使用错误分类，仅占位
        } else if outcome.interrupted {
            kind = .budget
        } else if outcome.error.lowercased().contains("syntax") {
            kind = .syntax
        } else {
            kind = .runtime
        }
        if !outcome.ok { recordError(kind, text: outcome.error) }
        return PageScriptEvalResult(ok: outcome.ok, value: outcome.value, error: outcome.error,
                                    kind: kind, interrupted: outcome.interrupted,
                                    elapsedMs: outcome.elapsedMs)
    }

    /// 在后台队列执行脚本，完成后在主线程回调。DOM 同步往返在此队列上阻塞，安全。
    func evaluateAsync(_ source: String, budgetMs: UInt64,
                       completion: @escaping (PageScriptEvalResult) -> Void) {
        evalQueue.async { [weak self] in
            guard let self = self else { return }
            let result = self.evaluate(source, budgetMs: budgetMs)
            DispatchQueue.main.async { completion(result) }
        }
    }

    private func recordError(_ kind: PageScriptErrorKind, text: String) {
        withLock {
            _errorCounts[kind] = (_errorCounts[kind] ?? 0) + 1
            _lastError = text
        }
    }

    /// 释放原生 context：QuickJSHost 的 deinit 调用 aurora_qjs_free。
    /// 在跑脚本通过 acquireHost 的局部强引用继续持有 context，不会与释放竞态。
    func release() {
        withLock {
            _released = true
            _host = nil
        }
    }

    var diagnostics: [String: Any] {
        let counts = withLock { _errorCounts }
        return [
            "docId": docId,
            "url": url,
            "heapMB": heapMB,
            "alive": isAlive,
            "released": released,
            "evalCount": evalCount,
            "errors": [
                "syntax": counts[.syntax] ?? 0,
                "runtime": counts[.runtime] ?? 0,
                "budget": counts[.budget] ?? 0,
                "unavailable": counts[.unavailable] ?? 0
            ],
            "lastError": lastError
        ]
    }
}

/// 每宿主（webView）一个管理器：按文档 ID 持有 runtime，导航时淘汰旧文档的 runtime。
/// 所有公开方法线程安全；created/released 计数用于自检证明无泄漏增长。
final class PageScriptRuntimeManager {
    private var runtimes: [String: PageScriptRuntime] = [:]
    private let lock = NSLock()
    private(set) var totalCreated = 0
    private(set) var totalReleased = 0
    /// 宿主 webView，由 AuroraKernelBridge 在赋值时注入；create 时据此构造同步 DOM 桥
    weak var webView: WKWebView?
    let defaultHeapMB = 32
    let defaultBudgetMs: UInt64 = 100

    /// 为文档创建 runtime。同 docId 重复创建时先释放旧实例（防御重复创建）。
    func create(docId: String, url: String, heapMB: Int? = nil) {
        let mb = max(1, min(256, heapMB ?? defaultHeapMB))
        let bridge: DomBridge? = webView.map { DomBridge(webView: $0, docId: docId) }
        lock.lock(); defer { lock.unlock() }
        if let existing = runtimes.removeValue(forKey: docId) {
            existing.release()
            totalReleased += 1
        }
        runtimes[docId] = PageScriptRuntime(docId: docId, url: url, heapMB: mb, domBridge: bridge)
        totalCreated += 1
    }

    /// 淘汰指定文档的 runtime（导航离开 / 文档销毁 / 休眠时调用）。
    @discardableResult
    func release(docId: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let rt = runtimes.removeValue(forKey: docId) else { return false }
        rt.release()
        totalReleased += 1
        return true
    }

    func eval(docId: String, source: String, budgetMs: UInt64? = nil) -> PageScriptEvalResult? {
        lock.lock(); let rt = runtimes[docId]; lock.unlock()
        guard let rt = rt else { return nil }
        return rt.evaluate(source, budgetMs: budgetMs ?? defaultBudgetMs)
    }

    /// 生产路径：在 runtime 后台队列执行（可安全做 DOM 同步往返），完成后主线程回调。
    func evalAsync(docId: String, source: String, budgetMs: UInt64? = nil,
                   completion: @escaping (PageScriptEvalResult?) -> Void) {
        lock.lock(); let rt = runtimes[docId]; lock.unlock()
        guard let rt = rt else { completion(nil); return }
        rt.evaluateAsync(source, budgetMs: budgetMs ?? defaultBudgetMs) { result in
            completion(result)
        }
    }

    /// 宿主销毁时释放全部剩余 runtime。
    func releaseAll() {
        lock.lock(); defer { lock.unlock() }
        for rt in runtimes.values { rt.release(); totalReleased += 1 }
        runtimes.removeAll()
    }

    var liveCount: Int {
        lock.lock(); defer { lock.unlock() }
        return runtimes.count
    }

    /// 诊断快照：live 应为当前活跃文档数；leaked = created - released - live，正常应为 0。
    var diagnostics: [String: Any] {
        lock.lock(); defer { lock.unlock() }
        let leaked = totalCreated - totalReleased - runtimes.count
        return [
            "live": runtimes.count,
            "created": totalCreated,
            "released": totalReleased,
            "leaked": leaked,
            "defaultHeapMB": defaultHeapMB,
            "defaultBudgetMs": defaultBudgetMs,
            "runtimes": runtimes.values.map { $0.diagnostics }
        ]
    }
}

// MARK: - 原生无头自检（AURORA_PAGE_SCRIPT_SELFTEST=1）
// 不启动窗口：直接验证管理器的生命周期计数与错误分类，给 M3-02 提供确定性证据。

enum PageScriptSelfTest {
    static func runIfRequested() {
        guard ProcessInfo.processInfo.environment["AURORA_PAGE_SCRIPT_SELFTEST"] == "1" else { return }
        var checks: [[String: Any]] = []
        func check(_ name: String, _ passed: Bool, _ details: [String: Any]) {
            checks.append(["name": name, "passed": passed, "details": details])
        }

        let manager = PageScriptRuntimeManager()

        // 1) 模拟 20 次连续导航：每次创建新文档 runtime 并释放上一个，最终应只剩 1 个存活。
        let navCount = 20
        for i in 0..<navCount {
            let docId = "doc-\(i)"
            if i > 0 { manager.release(docId: "doc-\(i - 1)") }
            manager.create(docId: docId, url: "https://example.test/\(i)")
        }
        let diagAfterNav = manager.diagnostics
        let liveAfterNav = (diagAfterNav["live"] as? Int) ?? -1
        let createdAfterNav = (diagAfterNav["created"] as? Int) ?? -1
        let releasedAfterNav = (diagAfterNav["released"] as? Int) ?? -1
        let leakedAfterNav = (diagAfterNav["leaked"] as? Int) ?? -1
        check("20 navigations leave 1 live runtime",
              liveAfterNav == 1 && createdAfterNav == navCount && releasedAfterNav == navCount - 1 && leakedAfterNav == 0,
              ["live": liveAfterNav, "created": createdAfterNav, "released": releasedAfterNav, "leaked": leakedAfterNav])

        // 2) 释放最后一个，计数应全部归零、无泄漏。
        manager.release(docId: "doc-\(navCount - 1)")
        let diagFinal = manager.diagnostics
        let liveFinal = (diagFinal["live"] as? Int) ?? -1
        let createdFinal = (diagFinal["created"] as? Int) ?? -1
        let releasedFinal = (diagFinal["released"] as? Int) ?? -1
        let leakedFinal = (diagFinal["leaked"] as? Int) ?? -1
        check("release all leaves zero live and no leak",
              liveFinal == 0 && releasedFinal == createdFinal && leakedFinal == 0,
              ["live": liveFinal, "created": createdFinal, "released": releasedFinal, "leaked": leakedFinal])

        // 3) 错误分类：语法 / 运行时 / 预算 三类分别落到对应桶。
        manager.create(docId: "err", url: "https://example.test/err", heapMB: 16)
        let syntax = manager.eval(docId: "err", source: "1 +", budgetMs: 200)
        let runtime = manager.eval(docId: "err", source: "throw new Error('boom')", budgetMs: 200)
        let budget = manager.eval(docId: "err", source: "while(true){}", budgetMs: 120)
        check("syntax error classified",
              syntax != nil && !syntax!.ok && syntax!.kind == .syntax,
              ["error": syntax?.error ?? "nil", "kind": syntax?.kind.rawValue ?? "nil"])
        check("runtime exception classified",
              runtime != nil && !runtime!.ok && runtime!.kind == .runtime,
              ["error": runtime?.error ?? "nil", "kind": runtime?.kind.rawValue ?? "nil"])
        check("budget timeout classified",
              budget != nil && !budget!.ok && budget!.kind == .budget && budget!.interrupted,
              ["error": budget?.error ?? "nil", "kind": budget?.kind.rawValue ?? "nil",
               "interrupted": budget?.interrupted ?? false, "elapsedMs": Int(budget?.elapsedMs ?? 0)])
        let errDiag = manager.eval(docId: "err", source: "1", budgetMs: 100) // 触发一次成功计数
        _ = errDiag
        let errRuntime = (manager.diagnostics["runtimes"] as? [[String: Any]])?
            .first(where: { ($0["docId"] as? String) == "err" })
        let errors = (errRuntime?["errors"] as? [String: Int]) ?? [:]
        check("error counts bucketed correctly",
              (errors["syntax"] ?? 0) >= 1 && (errors["runtime"] ?? 0) >= 1 && (errors["budget"] ?? 0) >= 1,
              ["errors": errors])
        manager.release(docId: "err")
        check("no leak after error runtime released",
              (manager.diagnostics["leaked"] as? Int) == 0,
              ["diag": manager.diagnostics])

        let passed = checks.allSatisfy { $0["passed"] as? Bool == true }
        let payload: [String: Any] = ["schema": "aurora.m3.page-script-self-test.v1",
                                      "passed": passed, "checks": checks,
                                      "finalDiagnostics": manager.diagnostics]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            print("PAGE_SCRIPT_SELFTEST \(passed ? "PASS" : "FAIL") \(text)")
        } else {
            print("PAGE_SCRIPT_SELFTEST FAIL {\"error\":\"cannot serialize report\"}")
        }
        fflush(stdout)
        exit(passed ? 0 : 1)
    }
}
