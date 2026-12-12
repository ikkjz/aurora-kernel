import Cocoa

/// 会话恢复：保存窗口位置与各标签最后 URL
enum SessionStore {
    private static let key = "aurora.browser.session"
    private static let restoreKey = "aurora.browser.restoreTabs"

    /// 设置项：启动时是否恢复上次的标签页。默认关闭——冷启动只显示起始页，
    /// 只有用户在设置里打开「启动时恢复上次的标签页」后才恢复会话标签。
    static var restoreTabs: Bool {
        get { UserDefaults.standard.bool(forKey: restoreKey) }
        set { UserDefaults.standard.set(newValue, forKey: restoreKey) }
    }

    struct Snapshot: Codable {
        var urls: [String]
        var activeIndex: Int
        var frameX: Double
        var frameY: Double
        var width: Double
        var height: Double
    }

    static func save(urls: [String], activeIndex: Int, window: NSWindow?) {
        let frame = window?.frame ?? NSRect(x: 0, y: 0, width: 1380, height: 920)
        let snap = Snapshot(urls: urls,
                            activeIndex: max(0, activeIndex),
                            frameX: Double(frame.origin.x),
                            frameY: Double(frame.origin.y),
                            width: Double(frame.size.width),
                            height: Double(frame.size.height))
        if let data = try? JSONEncoder().encode(snap) {
            UserDefaults.standard.set(data, forKey: key)
        }
    }

    static func load() -> Snapshot? {
        guard let data = UserDefaults.standard.data(forKey: key),
              let snap = try? JSONDecoder().decode(Snapshot.self, from: data),
              !snap.urls.isEmpty else { return nil }
        return snap
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}
