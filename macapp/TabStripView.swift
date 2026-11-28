import Cocoa

protocol TabStripViewDelegate: AnyObject {
    func tabStrip(_ strip: TabStripView, didSelect tab: BrowserTab)
    func tabStrip(_ strip: TabStripView, didClose tab: BrowserTab)
    func tabStripDidRequestNewTab(_ strip: TabStripView)
}

/// 原生标签条：横向排列标签，末尾是新建按钮
final class TabStripView: NSView {
    weak var delegate: TabStripViewDelegate?

    private let stack = NSStackView()
    private let newButton = NSButton()

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor(calibratedRed: 0.925, green: 0.937, blue: 0.953, alpha: 1).cgColor
        setup()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func setup() {
        stack.orientation = .horizontal
        stack.spacing = 6
        stack.alignment = .centerY
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        newButton.image = NSImage(systemSymbolName: "plus", accessibilityDescription: "新建标签页")
        newButton.imagePosition = .imageOnly
        newButton.isBordered = false
        newButton.contentTintColor = NSColor(calibratedWhite: 0.32, alpha: 1)
        newButton.target = self
        newButton.action = #selector(newTabClicked)
        newButton.translatesAutoresizingMaskIntoConstraints = false
        addSubview(newButton)

        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.heightAnchor.constraint(equalToConstant: 30),
            newButton.leadingAnchor.constraint(equalTo: stack.trailingAnchor, constant: 6),
            newButton.centerYAnchor.constraint(equalTo: centerYAnchor),
            newButton.widthAnchor.constraint(equalToConstant: 24),
            newButton.heightAnchor.constraint(equalToConstant: 24)
        ])
    }

    func reload(tabs: [BrowserTab], active: BrowserTab?) {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for tab in tabs {
            let item = TabItemView(tab: tab, active: tab === active)
            item.onSelect = { [weak self] in
                guard let self = self else { return }
                self.delegate?.tabStrip(self, didSelect: tab)
            }
            item.onClose = { [weak self] in
                guard let self = self else { return }
                self.delegate?.tabStrip(self, didClose: tab)
            }
            stack.addArrangedSubview(item)
            item.widthAnchor.constraint(equalToConstant: 184).isActive = true
            item.heightAnchor.constraint(equalToConstant: 30).isActive = true
        }
    }

    @objc private func newTabClicked() {
        delegate?.tabStripDidRequestNewTab(self)
    }
}

/// 不可点击的文本标签，避免吞掉标签条上的单击手势
final class ClickThroughTextField: NSTextField {
    override func hitTest(_ point: NSPoint) -> NSView? {
        return nil
    }
}

/// 单个标签视图：标题 + 关闭按钮
final class TabItemView: NSView {
    let tab: BrowserTab
    var onSelect: (() -> Void)?
    var onClose: (() -> Void)?

    private let titleLabel = ClickThroughTextField(labelWithString: "")
    private let closeButton = NSButton()

    init(tab: BrowserTab, active: Bool) {
        self.tab = tab
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 8
        layer?.backgroundColor = active
            ? NSColor.white.cgColor
            : NSColor(calibratedWhite: 1.0, alpha: 0.35).cgColor

        titleLabel.stringValue = tab.title
        titleLabel.font = NSFont.systemFont(ofSize: 12, weight: active ? .medium : .regular)
        titleLabel.textColor = NSColor(calibratedWhite: 0.16, alpha: 1)
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.maximumNumberOfLines = 1
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        addSubview(titleLabel)

        closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: "关闭标签页")
        closeButton.imagePosition = .imageOnly
        closeButton.isBordered = false
        closeButton.contentTintColor = NSColor(calibratedWhite: 0.45, alpha: 1)
        closeButton.target = self
        closeButton.action = #selector(closeClicked)
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        addSubview(closeButton)

        NSLayoutConstraint.activate([
            titleLabel.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            titleLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
            titleLabel.trailingAnchor.constraint(lessThanOrEqualTo: closeButton.leadingAnchor, constant: -6),

            closeButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -7),
            closeButton.centerYAnchor.constraint(equalTo: centerYAnchor),
            closeButton.widthAnchor.constraint(equalToConstant: 16),
            closeButton.heightAnchor.constraint(equalToConstant: 16)
        ])

        let click = NSClickGestureRecognizer(target: self, action: #selector(clicked))
        addGestureRecognizer(click)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    @objc private func clicked() {
        onSelect?()
    }

    @objc private func closeClicked() {
        onClose?()
    }
}
