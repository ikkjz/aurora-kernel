import Cocoa

/// macOS 浏览器 chrome 色板；动态颜色随系统浅/深色外观变化。
enum BrowserChrome {
    private static func color(_ light: UInt32, _ dark: UInt32) -> NSColor {
        NSColor(name: nil) { appearance in
            let value = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat((value >> 16) & 255) / 255,
                           green: CGFloat((value >> 8) & 255) / 255,
                           blue: CGFloat(value & 255) / 255, alpha: 1)
        }
    }
    static let frame = color(0xDEE5F1, 0x202124)
    static let toolbar = color(0xFFFFFF, 0x292A2D)
    static let field = color(0xF1F3F4, 0x202124)
    static let hover = color(0xE8EAED, 0x3C4043)
    static let tabHover = color(0xCCD5E4, 0x35363A)
    static let text = color(0x202124, 0xE8EAED)
    static let secondary = color(0x5F6368, 0xBDC1C6)
    static let divider = color(0xDADCE0, 0x45474B)
    static let accent = color(0x1A73E8, 0x8AB4F8)

    static func symbol(_ name: String, size: CGFloat = 14, weight: NSFont.Weight = .regular) -> NSImage? {
        NSImage(systemSymbolName: name, accessibilityDescription: nil)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: size, weight: weight))
    }
}

/// 用 draw 而非固定 CGColor 着色，外观变化时不会留下浅色图层。
final class ChromeSurfaceView: NSView {
    let color: NSColor
    init(color: NSColor) { self.color = color; super.init(frame: .zero); wantsLayer = true }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func draw(_ dirtyRect: NSRect) { color.setFill(); bounds.fill() }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); needsDisplay = true }
    override var mouseDownCanMoveWindow: Bool { true }
}

/// 工具栏圆形悬停按钮：保留 NSButton 的键盘、辅助功能和目标/动作分发。
final class ChromeButton: NSButton {
    private var hovered = false
    private var tracking: NSTrackingArea?
    var diameter: CGFloat = 32
    var selected = false { didSet { needsDisplay = true } }

    override init(frame: NSRect) {
        super.init(frame: frame)
        isBordered = false
        bezelStyle = .regularSquare
        imagePosition = .imageOnly
        focusRingType = .none
        contentTintColor = BrowserChrome.secondary
        setContentHuggingPriority(.required, for: .horizontal)
    }
    convenience init() { self.init(frame: .zero) }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func updateTrackingAreas() {
        if let tracking = tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area); tracking = area
        super.updateTrackingAreas()
    }
    override func mouseEntered(with event: NSEvent) { hovered = true; needsDisplay = true }
    override func mouseExited(with event: NSEvent) { hovered = false; needsDisplay = true }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); needsDisplay = true }
    override func draw(_ dirtyRect: NSRect) {
        if isEnabled && (hovered || isHighlighted || selected) {
            (selected ? BrowserChrome.accent.withAlphaComponent(0.12) : BrowserChrome.hover).setFill()
            NSBezierPath(ovalIn: bounds.insetBy(dx: 1, dy: 1)).fill()
        }
        super.draw(dirtyRect)
    }
}

/// 胶囊地址栏，焦点与悬停反馈不依赖 NSTextField 默认边框。
final class ChromeOmniboxContainer: NSView {
    var editing = false { didSet { needsDisplay = true } }
    var onFocus: (() -> Void)?
    private var hovered = false
    private var tracking: NSTrackingArea?

    override init(frame: NSRect) { super.init(frame: frame); wantsLayer = true }
    convenience init() { self.init(frame: .zero) }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func updateTrackingAreas() {
        if let tracking = tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area); tracking = area
        super.updateTrackingAreas()
    }
    override func mouseEntered(with event: NSEvent) { hovered = true; needsDisplay = true }
    override func mouseExited(with event: NSEvent) { hovered = false; needsDisplay = true }
    override func mouseDown(with event: NSEvent) { onFocus?() }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); needsDisplay = true }
    override func draw(_ dirtyRect: NSRect) {
        let rect = bounds.insetBy(dx: 1, dy: 1)
        let path = NSBezierPath(roundedRect: rect, xRadius: rect.height / 2, yRadius: rect.height / 2)
        (editing ? BrowserChrome.toolbar : hovered ? BrowserChrome.hover : BrowserChrome.field).setFill()
        path.fill()
        if editing { BrowserChrome.accent.setStroke(); path.lineWidth = 2; path.stroke() }
    }
}

extension NSImage {
    /// SF Symbols 的 ellipsis 为横向，工具栏更多菜单使用竖向排列。
    func rotatedForToolbar() -> NSImage {
        let side = max(size.width, size.height)
        let source = self
        let result = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            ctx.saveGState()
            ctx.translateBy(x: rect.midX, y: rect.midY)
            ctx.rotate(by: .pi / 2)
            source.draw(in: NSRect(x: -source.size.width / 2, y: -source.size.height / 2, width: source.size.width, height: source.size.height))
            ctx.restoreGState()
            return true
        }
        result.isTemplate = true
        return result
    }
}

/// 本地书签，仅用于原生星标/菜单；不会读取或覆盖 web 起始页的快捷方式。
enum ChromeBookmarks {
    private static let key = "aurora.browser.chromeBookmarks"
    static var items: [[String: String]] { UserDefaults.standard.array(forKey: key) as? [[String: String]] ?? [] }
    static func contains(_ url: String) -> Bool { items.contains { $0["url"] == url } }
    @discardableResult
    static func toggle(url: String, title: String) -> Bool {
        guard let parsed = URL(string: url), ["https", "http"].contains(parsed.scheme?.lowercased() ?? "") else { return false }
        var saved = items
        if contains(url) { saved.removeAll { $0["url"] == url }; UserDefaults.standard.set(saved, forKey: key); return false }
        saved.append(["url": url, "title": title.isEmpty ? url : title])
        UserDefaults.standard.set(Array(saved.suffix(300)), forKey: key)
        return true
    }
}
