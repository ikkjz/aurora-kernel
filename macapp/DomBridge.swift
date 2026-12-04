import Foundation
import WebKit

/// M3-03：QuickJS 页面脚本 → 内核 DOM 的同步桥。
///
/// 线程模型：页面脚本在后台串行队列执行（PageScriptRuntime.evalQueue），调用本桥时
/// 通过主队列 evaluateJavaScript 访问内核，并用信号量阻塞后台队列等待回包。
/// 因为被阻塞的是后台队列而非主线程，且完成回调在主线程执行，所以不会死锁。
final class DomBridge {
    private weak var webView: WKWebView?
    let docId: String

    init(webView: WKWebView?, docId: String) {
        self.webView = webView
        self.docId = docId
    }

    /// 传给 C 回调的不透明上下文（Unmanaged unretained，生命周期由 PageScriptRuntime 持有）。
    var opaqueContext: UnsafeMutableRawPointer {
        Unmanaged.passUnretained(self).toOpaque()
    }

    /// 同步执行一次 DOM 操作：op 为操作名，argsJson 为内核期望的 JSON（合法 JSON 同时是合法 JS 表达式，直接拼接无需转义）。
    /// 返回内核序列化的 JSON 字符串；内核不可达/超时时返回错误 JSON（shim 侧会抛错）。
    func callOp(_ op: String, argsJson: String) -> String {
        guard webView != nil else { return DomBridge.jsonError("webView released") }
        let source = "window.__auroraDomBridge.call("
            + DomBridge.jsLiteral(docId) + ","
            + DomBridge.jsLiteral(op) + ","
            + argsJson + ")"
        var output = DomBridge.jsonError("no bridge result")
        let sema = DispatchSemaphore(value: 0)
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.webView else { sema.signal(); return }
            webView.evaluateJavaScript(source) { value, error in
                if let error = error {
                    output = DomBridge.jsonError("evaluateJavaScript: " + error.localizedDescription)
                } else if let text = value as? String {
                    output = text
                } else {
                    output = DomBridge.jsonError("bridge returned non-string: \(String(describing: value))")
                }
                sema.signal()
            }
        }
        // 后台队列阻塞等待；5s 兜底防止内核无响应时永久挂起（脚本会拿到错误 JSON 而非死锁）。
        _ = sema.wait(timeout: .now() + 5.0)
        return output
    }

    // MARK: - 工具

    static func jsLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8),
              json.count >= 2 else { return "\"\"" }
        return String(json.dropFirst().dropLast())
    }

    static func jsonError(_ message: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: ["ok": false, "error": message]),
              let text = String(data: data, encoding: .utf8) else {
            return "{\"ok\":false,\"error\":\"serialization failed\"}"
        }
        return text
    }
}

/// C → Swift trampoline：QuickJS 调用 __auroraDomOp 时进入此处，再同步调用内核。
/// 返回 malloc 的字符串（strdup），C 侧在用后 free。
private let auroraDomOpTrampoline: @convention(c) (
    UnsafeMutableRawPointer?, UnsafePointer<CChar>?, UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>? = { ctx, opPtr, argsPtr in
    guard let ctx = ctx, let opPtr = opPtr else {
        return DomBridge.jsonError("bridge context missing").withCString { strdup($0) }
    }
    let bridge = Unmanaged<DomBridge>.fromOpaque(ctx).takeUnretainedValue()
    let op = String(cString: opPtr)
    let args = argsPtr.map { String(cString: $0) } ?? "{}"
    let result = bridge.callOp(op, argsJson: args)
    return result.withCString { strdup($0) }
}

extension DomBridge {
    /// 把 trampoline 注册进指定 QuickJS 宿主（PageScriptRuntime 创建时调用一次）。
    func registerOnHost(_ host: QuickJSHost) {
        host.registerDomHandler(auroraDomOpTrampoline, context: opaqueContext)
    }

    /// 注入 QuickJS 全局的页面脚本 shim：定义 window/document/Node/Element/Text，
    /// 全部操作经 __auroraDomOp 同步访问内核。在任何内联脚本之前执行。
    static let bootstrap = """
    (function () {
      function dom(op, args) {
        var raw = __auroraDomOp(op, JSON.stringify(args || {}));
        var res;
        try { res = JSON.parse(raw); } catch (e) { throw new Error('dom bridge parse error: ' + String(raw)); }
        if (!res || !res.ok) throw new Error((res && res.error) || ('dom op failed: ' + op));
        return res.value;
      }
      // 句柄→包装对象缓存：同一内核节点必须映射到同一 JS 包装，
      // 否则 h.nextSibling === sibling、node.parentNode === parent 等身份比较恒为 false。
      // 内核侧 handle 递增分配且不复用，缓存安全。
      var nodeCache = {};
      function makeNode(h) {
        if (h == null) return null;
        var cached = nodeCache[h];
        if (cached) return cached;
        var t = dom('getProperty', { handle: h, name: 'nodeType' });
        var n;
        if (t === 3) n = new TextNode(h);
        else if (t === 1) n = new Element(h);
        else n = new Node(h);
        nodeCache[h] = n;
        return n;
      }
      function prop(h, name) { return dom('getProperty', { handle: h, name: name }); }

      function Node(h) { this.__h = h; }
      Node.prototype = {
        constructor: Node,
        get nodeType() { return prop(this.__h, 'nodeType'); },
        get nodeName() { return prop(this.__h, 'nodeName'); },
        get textContent() { return dom('getTextContent', { handle: this.__h }); },
        set textContent(v) { dom('setTextContent', { handle: this.__h, data: String(v) }); },
        get parentNode() { return makeNode(dom('getParent', { handle: this.__h })); },
        get childNodes() { return dom('getChildNodes', { handle: this.__h }).map(makeNode); },
        get firstChild() { return makeNode(dom('getFirstChild', { handle: this.__h })); },
        get lastChild() { return makeNode(dom('getLastChild', { handle: this.__h })); },
        get nextSibling() { return makeNode(dom('getNextSibling', { handle: this.__h })); },
        get previousSibling() { return makeNode(dom('getPreviousSibling', { handle: this.__h })); },
        appendChild: function (child) {
          dom('appendChild', { parent: this.__h, child: child.__h }); return child;
        },
        insertBefore: function (child, ref) {
          dom('insertBefore', { parent: this.__h, child: child.__h, ref: ref ? ref.__h : null });
          return child;
        },
        removeChild: function (child) {
          dom('removeChild', { parent: this.__h, child: child.__h }); return child;
        }
      };

      function Element(h) { Node.call(this, h); }
      Element.prototype = Object.create(Node.prototype);
      Element.prototype.constructor = Element;
      Element.prototype.tagNameGetter = function () { return prop(this.__h, 'tagName'); };
      Object.defineProperty(Element.prototype, 'tagName', { get: function () { return prop(this.__h, 'tagName'); } });
      Object.defineProperty(Element.prototype, 'id', {
        get: function () { return dom('getAttribute', { handle: this.__h, name: 'id' }) || ''; },
        set: function (v) { dom('setAttribute', { handle: this.__h, name: 'id', value: String(v) }); }
      });
      Object.defineProperty(Element.prototype, 'className', {
        get: function () { return dom('getAttribute', { handle: this.__h, name: 'class' }) || ''; },
        set: function (v) { dom('setAttribute', { handle: this.__h, name: 'class', value: String(v) }); }
      });
      Object.defineProperty(Element.prototype, 'children', {
        get: function () { return dom('getChildElements', { handle: this.__h }).map(makeNode); }
      });
      Element.prototype.getAttribute = function (n) { return dom('getAttribute', { handle: this.__h, name: n }); };
      Element.prototype.setAttribute = function (n, v) { dom('setAttribute', { handle: this.__h, name: n, value: String(v) }); };
      Element.prototype.removeAttribute = function (n) { dom('removeAttribute', { handle: this.__h, name: n }); };
      Element.prototype.querySelector = function (s) { return makeNode(dom('querySelector', { handle: this.__h, selector: s })); };
      Element.prototype.querySelectorAll = function (s) { return dom('querySelectorAll', { handle: this.__h, selector: s }).map(makeNode); };
      Element.prototype.getElementsByTagName = function (t) { return dom('getElementsByTagName', { handle: this.__h, tag: t }).map(makeNode); };

      function TextNode(h) { Node.call(this, h); }
      TextNode.prototype = Object.create(Node.prototype);
      TextNode.prototype.constructor = TextNode;
      Object.defineProperty(TextNode.prototype, 'data', {
        get: function () { return prop(this.__h, 'data'); },
        set: function (v) { dom('setTextData', { handle: this.__h, data: String(v) }); }
      });
      Object.defineProperty(TextNode.prototype, 'textContent', {
        get: function () { return prop(this.__h, 'data'); }
      });

      var docHandle = dom('getDocument', {});
      var document = {
        nodeType: 9,
        get documentElement() { return makeNode(dom('getDocumentElement', {})); },
        get body() { return makeNode(dom('getBody', {})); },
        get head() { return makeNode(dom('getHead', {})); },
        getElementById: function (id) { return makeNode(dom('getElementById', { id: id })); },
        querySelector: function (s) { return makeNode(dom('querySelector', { handle: docHandle, selector: s })); },
        querySelectorAll: function (s) { return dom('querySelectorAll', { handle: docHandle, selector: s }).map(makeNode); },
        getElementsByTagName: function (t) { return dom('getElementsByTagName', { handle: docHandle, tag: t }).map(makeNode); },
        createElement: function (tag) { return makeNode(dom('createElement', { tag: tag })); },
        createTextNode: function (d) { return makeNode(dom('createTextNode', { data: d })); }
      };

      globalThis.window = globalThis;
      globalThis.document = document;
      globalThis.Node = Node;
      globalThis.Element = Element;
      globalThis.HTMLElement = Element;
      globalThis.Text = TextNode;
      globalThis.__auroraDomReady = true;
    })();
    """
}
