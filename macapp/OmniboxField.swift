import Cocoa

/// 地址栏输入框：回车提交，Esc 取消
final class OmniboxField: NSTextField {
    var onSubmit: ((String) -> Void)?
    var onCancel: (() -> Void)?

    init() {
        super.init(frame: .zero)
        isBordered = false
        isBezeled = false
        drawsBackground = false
        font = NSFont.systemFont(ofSize: 13)
        textColor = NSColor(calibratedWhite: 0.13, alpha: 1)
        placeholderString = "搜索或输入网址"
        focusRingType = .none
        lineBreakMode = .byTruncatingTail
        cell?.isScrollable = true
        cell?.wraps = false
        delegate = self
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func becomeFirstResponder() -> Bool {
        let ok = super.becomeFirstResponder()
        if ok, let editor = currentEditor() {
            editor.selectedRange = NSRange(location: 0, length: stringValue.count)
        }
        return ok
    }
}

extension OmniboxField: NSTextFieldDelegate {
    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            onSubmit?(stringValue)
            return true
        }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            onCancel?()
            return true
        }
        return false
    }
}
