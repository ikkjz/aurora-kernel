import Foundation

/// 原生 QuickJS 宿主：一个实例对应一个文档的脚本上下文。
/// 每次执行都有时间预算，超时通过 QuickJS 中断回调终止，避免死循环冻结界面。
final class QuickJSHost {
    struct Outcome {
        let ok: Bool
        let value: String
        let error: String
        let interrupted: Bool
        let elapsedMs: Double
    }

    private var handle: OpaquePointer?

    init?(heapLimitMB: Int = 32) {
        let bytes = UInt64(max(1, heapLimitMB)) * 1024 * 1024
        guard let created = aurora_qjs_new(bytes) else { return nil }
        handle = created
    }

    deinit {
        if let handle = handle { aurora_qjs_free(handle) }
    }

    var isAlive: Bool { handle != nil }

    /// M3-03：注册同步 DOM 回调。注册后 QuickJS 全局暴露 __auroraDomOp(op, argsJson)，
    /// 页面脚本的 document/Node shim 经此同步访问内核。handler 返回 malloc 字符串，C 侧用完 free。
    func registerDomHandler(_ handler: @escaping @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>?, UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>?,
                            context: UnsafeMutableRawPointer?) {
        guard let handle = handle else { return }
        let callback: AuroraDomHandler = handler
        aurora_qjs_set_dom_handler(handle, callback, context)
    }

    /// 全局脚本执行；返回字符串化的结果或异常文本。
    func evaluate(_ source: String, budgetMs: UInt64 = 100) -> Outcome {
        guard let handle = handle else {
            return Outcome(ok: false, value: "", error: "QuickJS host released", interrupted: false, elapsedMs: 0)
        }
        let started = Date()
        var valuePointer: UnsafeMutablePointer<CChar>?
        var errorPointer: UnsafeMutablePointer<CChar>?
        var interrupted: Int32 = 0
        let status = source.withCString { text in
            aurora_qjs_eval(handle, text, strlen(text), budgetMs, &valuePointer, &errorPointer, &interrupted)
        }
        defer {
            if let pointer = valuePointer { aurora_qjs_free_string(pointer) }
            if let pointer = errorPointer { aurora_qjs_free_string(pointer) }
        }
        let value = valuePointer.map { String(cString: $0) } ?? ""
        let error = errorPointer.map { String(cString: $0) } ?? ""
        return Outcome(ok: status == 0, value: value, error: error,
                       interrupted: interrupted != 0,
                       elapsedMs: Date().timeIntervalSince(started) * 1000)
    }

    static var engineVersion: String {
        String(cString: aurora_qjs_version())
    }
}

/// M3-01 冒烟自检：验证原生 QuickJS 可执行、可捕获异常、可按预算中断、可释放。
enum QuickJSSmoke {
    static func runIfRequested() {
        guard let enabled = ProcessInfo.processInfo.environment["AURORA_QUICKJS_SMOKE"], enabled == "1" else { return }
        var checks: [[String: Any]] = []
        func check(_ name: String, _ passed: Bool, _ details: [String: Any]) {
            checks.append(["name": name, "passed": passed, "details": details])
        }
        guard let host = QuickJSHost() else {
            print("QUICKJS_SMOKE FAIL {\"error\":\"host unavailable\"}")
            exit(1)
        }
        let arithmetic = host.evaluate("1+2*3")
        check("arithmetic", arithmetic.ok && arithmetic.value == "7",
              ["value": arithmetic.value, "error": arithmetic.error])
        let text = host.evaluate("'Aurora'.toUpperCase()")
        check("string", text.ok && text.value == "AURORA", ["value": text.value])
        let json = host.evaluate("JSON.stringify({engine:'quickjs',ok:true})")
        check("json", json.ok && json.value.contains("\"quickjs\""), ["value": json.value])
        let thrown = host.evaluate("throw new Error('expected failure')")
        check("exception captured", !thrown.ok && thrown.error.contains("expected failure"),
              ["error": thrown.error])
        let started = Date()
        let loop = host.evaluate("while(true){}", budgetMs: 120)
        let timeoutMs = Date().timeIntervalSince(started) * 1000
        check("timeout interrupt", !loop.ok && loop.interrupted && timeoutMs < 3000,
              ["interrupted": loop.interrupted, "elapsedMs": Int(timeoutMs), "error": loop.error])
        check("host alive after interrupt", host.isAlive, ["version": QuickJSHost.engineVersion])

        let passed = checks.allSatisfy { $0["passed"] as? Bool == true }
        let payload: [String: Any] = ["schema": "aurora.m3.quickjs-smoke.v1", "passed": passed,
                                      "version": QuickJSHost.engineVersion, "checks": checks]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            print("QUICKJS_SMOKE \(passed ? "PASS" : "FAIL") \(text)")
        } else {
            print("QUICKJS_SMOKE FAIL {\"error\":\"cannot serialize report\"}")
        }
        fflush(stdout)
        exit(passed ? 0 : 1)
    }
}
