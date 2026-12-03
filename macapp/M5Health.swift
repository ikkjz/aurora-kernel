import Cocoa
import WebKit

// MARK: - 进程隔离

/// 渲染宿主的进程隔离档位。
/// - shared：所有标签共用一个 WKProcessPool（1.3.0 起的内存优化默认值）
/// - perTab：每个标签独立进程池 + 非持久化数据存储，崩溃只影响自身
enum ProcessIsolationMode: String {
    case shared
    case perTab = "per-tab"

    /// 环境变量优先于用户偏好，便于自检与灰度
    static var configured: ProcessIsolationMode {
        if let raw = ProcessInfo.processInfo.environment["AURORA_PROCESS_ISOLATION"]?.lowercased(),
           let mode = ProcessIsolationMode(rawValue: raw) {
            return mode
        }
        if let stored = UserDefaults.standard.string(forKey: "aurora.processIsolation")?.lowercased(),
           let mode = ProcessIsolationMode(rawValue: stored) {
            return mode
        }
        return .shared
    }
}

/// 进程池与数据存储的分配点。池按标签缓存，关闭标签时释放，避免休眠/唤醒反复建池。
enum ProcessIsolation {
    private static let sharedPool = WKProcessPool()
    private static var perTabPools: [UUID: WKProcessPool] = [:]

    static func pool(for tabID: UUID?, mode: ProcessIsolationMode) -> WKProcessPool {
        guard mode == .perTab, let tabID = tabID else { return sharedPool }
        if let existing = perTabPools[tabID] { return existing }
        let pool = WKProcessPool()
        perTabPools[tabID] = pool
        return pool
    }

    static func dataStore(for mode: ProcessIsolationMode) -> WKWebsiteDataStore {
        mode == .perTab ? .nonPersistent() : .default()
    }

    static func release(tabID: UUID) {
        perTabPools.removeValue(forKey: tabID)
    }

    static var isolatedPoolCount: Int { perTabPools.count }
}

// MARK: - 页面健康

enum PageHealthState: String {
    case healthy
    case recovering
    case failed
}

enum CrashAction {
    /// 延迟后重建宿主；attempt 从 1 开始
    case recover(delay: TimeInterval, attempt: Int)
    /// 连续崩溃达到上限，停止自动恢复
    case giveUp(attempt: Int)
}

/// 页面渲染宿主的健康账本：崩溃计数、退避、恢复耗时、事件流。
/// 所有公开方法都在主线程调用；内部加锁只为保证自检导出时不会读到半写入状态。
final class PageHealthMonitor {
    static let shared = PageHealthMonitor()

    struct Record {
        var state: PageHealthState = .healthy
        var consecutiveCrashes = 0
        var totalCrashes = 0
        var lastCrashAt: Date?
        var lastRecoveryMs: Int?
        var recoverySamples: [Int] = []
        var giveUps = 0
    }

    private var records: [UUID: Record] = [:]
    private var events: [[String: Any]] = []
    private let lock = NSLock()

    /// 同标签连续崩溃达到该值即熔断，不再自动重载
    let maxConsecutiveCrashes = 3
    /// 两次崩溃间隔超过该值则视为新一轮，重置连续计数
    let consecutiveResetWindow: TimeInterval = 60
    /// 第 1/2/3 次恢复的等待时间
    let recoveryDelays: [TimeInterval] = [0, 1, 2]
    private let maxEvents = 200
    private let maxSamplesPerTab = 20

    func decide(tabID: UUID, url: String, simulated: Bool) -> CrashAction {
        lock.lock()
        defer { lock.unlock() }
        var record = records[tabID] ?? Record()
        if let last = record.lastCrashAt, Date().timeIntervalSince(last) > consecutiveResetWindow {
            record.consecutiveCrashes = 0
        }
        record.totalCrashes += 1
        record.consecutiveCrashes += 1
        record.lastCrashAt = Date()
        let attempt = record.consecutiveCrashes
        let giveUp = attempt >= maxConsecutiveCrashes
        record.state = giveUp ? .failed : .recovering
        if giveUp { record.giveUps += 1 }
        records[tabID] = record
        appendEventLocked([
            "kind": "crash", "tab": tabID.uuidString, "url": url,
            "attempt": attempt, "simulated": simulated, "state": record.state.rawValue
        ])
        if giveUp { return .giveUp(attempt: attempt) }
        let delay = recoveryDelays[min(max(attempt - 1, 0), recoveryDelays.count - 1)]
        return .recover(delay: delay, attempt: attempt)
    }

    func recordRecovery(tabID: UUID, success: Bool, milliseconds: Int, url: String) {
        lock.lock()
        defer { lock.unlock() }
        var record = records[tabID] ?? Record()
        if success {
            record.state = .healthy
            // 恢复成功不等于页面稳定：连续计数只在 decide() 的时间窗口外重置，
            // 否则「崩溃→恢复→崩溃」会无限循环，熔断永远不触发。
            record.recoverySamples.append(max(0, milliseconds))
            if record.recoverySamples.count > maxSamplesPerTab { record.recoverySamples.removeFirst() }
        } else {
            record.state = .failed
        }
        record.lastRecoveryMs = max(0, milliseconds)
        records[tabID] = record
        appendEventLocked([
            "kind": "recovery", "tab": tabID.uuidString, "url": url,
            "success": success, "durationMs": max(0, milliseconds)
        ])
    }

    func state(for tabID: UUID) -> PageHealthState {
        lock.lock()
        defer { lock.unlock() }
        return records[tabID]?.state ?? .healthy
    }

    func snapshot() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        var tabs: [[String: Any]] = []
        for (id, record) in records {
            tabs.append([
                "tab": id.uuidString,
                "state": record.state.rawValue,
                "consecutiveCrashes": record.consecutiveCrashes,
                "totalCrashes": record.totalCrashes,
                "giveUps": record.giveUps,
                "lastRecoveryMs": record.lastRecoveryMs ?? 0,
                "recoverySamples": record.recoverySamples
            ])
        }
        let samples = records.values.flatMap { $0.recoverySamples }.sorted()
        let median = samples.isEmpty ? 0 : samples[samples.count / 2]
        let crashes = records.values.reduce(0) { $0 + $1.totalCrashes }
        let giveUps = records.values.reduce(0) { $0 + $1.giveUps }
        return [
            "tabs": tabs,
            "events": events,
            "totalCrashes": crashes,
            "giveUps": giveUps,
            "recoverySamples": samples,
            "recoveries": samples.count,
            "medianRecoveryMs": median,
            "isolationMode": ProcessIsolationMode.configured.rawValue,
            "isolatedPoolCount": ProcessIsolation.isolatedPoolCount
        ]
    }

    func reset() {
        lock.lock()
        defer { lock.unlock() }
        records.removeAll()
        events.removeAll()
    }

    private func appendEventLocked(_ event: [String: Any]) {
        var entry = event
        entry["at"] = ISO8601DateFormatter().string(from: Date())
        events.append(entry)
        if events.count > maxEvents { events.removeFirst(events.count - maxEvents) }
    }
}

/// 崩溃注入开关解析：`AURORA_M5_CRASH_INJECT=tab:count`，tab 为标签序号（0 起）
enum CrashInjection {
    static var plan: [(tab: Int, count: Int)] {
        guard let raw = ProcessInfo.processInfo.environment["AURORA_M5_CRASH_INJECT"], !raw.isEmpty else { return [] }
        return raw.split(separator: ",").compactMap { entry in
            let parts = entry.split(separator: ":")
            guard parts.count == 2, let tab = Int(parts[0]), let count = Int(parts[1]), count > 0 else { return nil }
            return (tab, count)
        }
    }
}
