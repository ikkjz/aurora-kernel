import Foundation
import CoreGraphics

/// M4 原生绘制指令契约 aurora.dl.v1：JS 录制 Canvas2D 调用 → 原生校验 → CoreGraphics 回放。
/// 每个包自带完整初始状态与资源表，可独立回放；任何畸形数据整体拒收，不做部分执行。
enum NativePaintOpcode: Int {
    case save = 1, restore = 2, setTransform = 3, alpha = 5
    case fillColor = 6, strokeColor = 7, fillGradient = 8, strokeGradient = 9
    case lineWidth = 10, shadow = 11, font = 12
    case beginPath = 13, moveTo = 14, lineTo = 15, arcTo = 16, arc = 17, rect = 18, closePath = 19
    case ellipse = 20, bezierCurveTo = 21, quadraticCurveTo = 22
    case fill = 23, stroke = 24, clip = 25, fillPath = 26, strokePath = 27
    case fillRect = 28, strokeRect = 29, clearRect = 30, fillText = 31
    case drawImage = 32, drawImageSub = 33, textAlign = 34, textBaseline = 35
    case lineCap = 36, lineJoin = 37, roundRect = 40

    /// 数字参数个数（fillText 另带一个前置字符串）
    var arity: Int {
        switch self {
        case .save, .restore, .beginPath, .closePath, .stroke: return 0
        case .alpha, .fillGradient, .strokeGradient, .lineWidth, .font, .fill, .clip,
             .strokePath, .textAlign, .textBaseline, .lineCap, .lineJoin: return 1
        case .moveTo, .lineTo, .fillPath: return 2
        case .fillText: return 3
        case .fillColor, .strokeColor, .rect, .quadraticCurveTo, .fillRect, .strokeRect, .clearRect: return 4
        case .arcTo, .drawImage, .roundRect: return 5
        case .setTransform, .arc, .bezierCurveTo: return 6
        case .shadow: return 7
        case .ellipse: return 8
        case .drawImageSub: return 9
        }
    }

    static let pathOpcodes: Set<NativePaintOpcode> = [.moveTo, .lineTo, .arcTo, .arc, .rect, .closePath,
                                                       .ellipse, .bezierCurveTo, .quadraticCurveTo, .roundRect]
}

struct NativeRGBA: Equatable {
    var r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat
    static let black = NativeRGBA(r: 0, g: 0, b: 0, a: 1)
    static let clear = NativeRGBA(r: 0, g: 0, b: 0, a: 0)
    var cgColor: CGColor {
        CGColor(colorSpace: NativePaintSpace.sRGB, components: [r, g, b, a]) ?? CGColor(gray: 0, alpha: a)
    }
}

enum NativePaintSpace {
    static let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
}

struct NativeFontSpec: Equatable, Hashable {
    var italic: Bool
    var weight: Int
    var size: CGFloat
    var families: [String]
}

struct NativeGradient {
    var radial: Bool
    var p0: CGPoint, r0: CGFloat, p1: CGPoint, r1: CGFloat
    var stops: [(CGFloat, NativeRGBA)]
}

struct NativeImageRef {
    var url: String
    var naturalSize: CGSize
}

/// Path2D 在填充时才进入当前变换；先应用 SVG d，再追加录制的方法调用
struct NativePathSource {
    var svg: String?
    var ops: [NativePaintOp]
}

indirect enum NativePaintOp {
    case save, restore
    case setTransform(CGAffineTransform)
    case alpha(CGFloat)
    case fillColor(NativeRGBA), strokeColor(NativeRGBA)
    case fillGradient(Int), strokeGradient(Int)
    case lineWidth(CGFloat)
    case shadow(NativeRGBA, CGFloat, CGFloat, CGFloat)
    case font(Int)
    case beginPath
    case moveTo(CGPoint), lineTo(CGPoint)
    case arcTo(CGPoint, CGPoint, CGFloat)
    case arc(CGPoint, CGFloat, CGFloat, CGFloat, Bool)
    case rect(CGRect)
    case closePath
    case ellipse(CGPoint, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, Bool)
    case bezier(CGPoint, CGPoint, CGPoint)
    case quad(CGPoint, CGPoint)
    case roundRect(CGRect, CGFloat)
    case fill(evenOdd: Bool), stroke, clip(evenOdd: Bool)
    case fillPath(Int, evenOdd: Bool), strokePath(Int)
    case fillRect(CGRect), strokeRect(CGRect), clearRect(CGRect)
    case fillText(String, CGPoint, CGFloat)
    case drawImage(Int, CGRect)
    case drawImageSub(Int, CGRect, CGRect)
    case textAlign(Int), textBaseline(Int), lineCap(Int), lineJoin(Int)
}

struct NativeBand: Equatable {
    var top: CGFloat
    var bottom: CGFloat
    var last: Bool
}

/// 已校验的一个绘制包：一个分带或一整帧
struct NativePaintPacket {
    var sequence: Int
    var document: Int
    var cssSize: CGSize
    var dpr: CGFloat
    var hostRect: CGRect
    var band: NativeBand?
    var sentAt: Double
    var inputAt: Double?
    var ops: [NativePaintOp]
    var fonts: [Int: NativeFontSpec]
    var gradients: [Int: NativeGradient]
    var images: [Int: NativeImageRef]
    var paths: [Int: NativePathSource]
    var media: [[String: Any]]?

    var pixelWidth: Int { max(1, min(16_384, Int((cssSize.width * dpr).rounded()))) }
    var pixelHeight: Int { max(1, min(16_384, Int((cssSize.height * dpr).rounded()))) }
}

struct NativePaintError: Error, CustomStringConvertible {
    let description: String
    init(_ text: String) { description = text }
}

enum NativePaintDecoder {
    static let version = 1
    static let maximumJSONBytes = 24 * 1_048_576
    static let maximumOps = 600_000
    static let maximumTableEntries = 20_000
    static let maximumTextBytes = 8 * 1_048_576
    static let maximumSaveDepth = 512
    static let maximumMagnitude = 10_000_000.0

    static func decode(json: String) throws -> NativePaintPacket {
        guard json.utf8.count <= maximumJSONBytes else { throw NativePaintError("packet exceeds size limit") }
        guard let data = json.data(using: .utf8),
              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NativePaintError("packet is not a JSON object")
        }
        return try decode(root)
    }

    private static func number(_ value: Any?, _ name: String) throws -> Double {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else {
            throw NativePaintError("\(name) must be a number")
        }
        let d = n.doubleValue
        guard d.isFinite, abs(d) <= maximumMagnitude else { throw NativePaintError("\(name) is not finite or too large") }
        return d
    }

    private static func int(_ value: Any?, _ name: String, _ range: ClosedRange<Int>) throws -> Int {
        let d = try number(value, name)
        guard d.rounded() == d, let i = Int(exactly: d), range.contains(i) else { throw NativePaintError("\(name) out of range") }
        return i
    }

    private static func color(_ values: ArraySlice<Double>) throws -> NativeRGBA {
        let c = Array(values)
        guard c.count == 4, c[0...2].allSatisfy({ (0...255).contains($0) }), (0...1).contains(c[3]) else {
            throw NativePaintError("color out of range")
        }
        return NativeRGBA(r: CGFloat(c[0] / 255), g: CGFloat(c[1] / 255), b: CGFloat(c[2] / 255), a: CGFloat(c[3]))
    }

    static func decode(_ root: [String: Any]) throws -> NativePaintPacket {
        guard try int(root["v"], "v", 0...1000) == version else { throw NativePaintError("unsupported packet version") }
        let size = root["size"] as? [Any] ?? []
        guard size.count == 3 else { throw NativePaintError("size must be [cssWidth, cssHeight, dpr]") }
        let width = try number(size[0], "width"), height = try number(size[1], "height"), dpr = try number(size[2], "dpr")
        guard width >= 1, height >= 1, width <= 8192, height <= 8192, dpr > 0, dpr <= 4 else {
            throw NativePaintError("viewport out of range")
        }
        let rectValues = root["rect"] as? [Any] ?? [0, 0, width, height]
        guard rectValues.count == 4 else { throw NativePaintError("rect must have four numbers") }
        let rect = try rectValues.enumerated().map { try number($0.element, "rect\($0.offset)") }
        var band: NativeBand?
        if let raw = root["band"] as? [Any] {
            guard raw.count == 3 else { throw NativePaintError("band must be [top, bottom, last]") }
            let top = try number(raw[0], "band.top"), bottom = try number(raw[1], "band.bottom")
            guard top >= 0, bottom > top, bottom <= height + 1 else { throw NativePaintError("band out of range") }
            band = NativeBand(top: CGFloat(top), bottom: CGFloat(bottom), last: (raw[2] as? NSNumber)?.boolValue ?? false)
        } else if root["band"] != nil, !(root["band"] is NSNull) {
            throw NativePaintError("band must be an array or null")
        }

        var fonts: [Int: NativeFontSpec] = [:]
        if let table = root["fonts"] as? [String: Any] {
            guard table.count <= maximumTableEntries else { throw NativePaintError("too many fonts") }
            for (key, value) in table {
                guard let id = Int(key), let entry = value as? [Any], entry.count >= 4, entry.count <= 24 else {
                    throw NativePaintError("invalid font entry")
                }
                let families = try entry.dropFirst(3).map { item -> String in
                    guard let name = item as? String, !name.isEmpty, name.utf8.count <= 256 else { throw NativePaintError("invalid font family") }
                    return name
                }
                let size = try number(entry[2], "font.size")
                guard size > 0, size <= 2048 else { throw NativePaintError("font size out of range") }
                fonts[id] = NativeFontSpec(italic: try int(entry[0], "font.italic", 0...1) == 1,
                                           weight: try int(entry[1], "font.weight", 1...1000),
                                           size: CGFloat(size), families: families)
            }
        }
        var gradients: [Int: NativeGradient] = [:]
        if let table = root["gradients"] as? [String: Any] {
            guard table.count <= maximumTableEntries else { throw NativePaintError("too many gradients") }
            for (key, value) in table {
                guard let id = Int(key), let entry = value as? [Any], entry.count == 8, let rawStops = entry[7] as? [Any],
                      rawStops.count % 5 == 0, rawStops.count <= 5 * 256 else { throw NativePaintError("invalid gradient") }
                let n = try entry[0...6].enumerated().map { try number($0.element, "gradient\($0.offset)") }
                let stops = try stride(from: 0, to: rawStops.count, by: 5).map { i -> (CGFloat, NativeRGBA) in
                    let v = try rawStops[i..<(i + 5)].map { try number($0, "stop") }
                    guard (0...1).contains(v[0]) else { throw NativePaintError("gradient stop out of range") }
                    return (CGFloat(v[0]), try color(v[1...4]))
                }
                guard n[3] >= 0, n[6] >= 0 else { throw NativePaintError("negative gradient radius") }
                gradients[id] = NativeGradient(radial: n[0] == 1, p0: CGPoint(x: n[1], y: n[2]), r0: CGFloat(n[3]),
                                               p1: CGPoint(x: n[4], y: n[5]), r1: CGFloat(n[6]), stops: stops)
            }
        }
        var images: [Int: NativeImageRef] = [:]
        if let table = root["images"] as? [String: Any] {
            guard table.count <= maximumTableEntries else { throw NativePaintError("too many images") }
            for (key, value) in table {
                guard let id = Int(key), let entry = value as? [Any], entry.count == 3, let url = entry[0] as? String,
                      url.utf8.count <= 2 * 1_048_576, NativeResourcePolicy.allowedURLString(url) else {
                    throw NativePaintError("invalid or disallowed image")
                }
                let w = try number(entry[1], "image.width"), h = try number(entry[2], "image.height")
                guard w >= 0, h >= 0, w <= 100_000, h <= 100_000 else { throw NativePaintError("image size out of range") }
                images[id] = NativeImageRef(url: url, naturalSize: CGSize(width: w, height: h))
            }
        }
        var textBudget = 0
        var paths: [Int: NativePathSource] = [:]
        if let table = root["paths"] as? [String: Any] {
            guard table.count <= maximumTableEntries else { throw NativePaintError("too many paths") }
            for (key, value) in table {
                guard let id = Int(key), let entry = value as? [String: Any] else { throw NativePaintError("invalid path") }
                var svg: String?
                if let d = entry["d"] as? String {
                    textBudget += d.utf8.count
                    guard textBudget <= maximumTextBytes else { throw NativePaintError("path data exceeds budget") }
                    svg = d
                }
                let ops = try decodeOps(entry["ops"] as? [Any] ?? [], pathOnly: true, textBudget: &textBudget)
                paths[id] = NativePathSource(svg: svg, ops: ops.ops)
            }
        }
        let decoded = try decodeOps(root["ops"] as? [Any] ?? [], pathOnly: false, textBudget: &textBudget)
        for op in decoded.ops {
            switch op {
            case .font(let id): guard fonts[id] != nil else { throw NativePaintError("unknown font handle") }
            case .fillGradient(let id), .strokeGradient(let id): guard gradients[id] != nil else { throw NativePaintError("unknown gradient handle") }
            case .drawImage(let id, _), .drawImageSub(let id, _, _): guard images[id] != nil else { throw NativePaintError("unknown image handle") }
            case .fillPath(let id, _), .strokePath(let id): guard paths[id] != nil else { throw NativePaintError("unknown path handle") }
            default: break
            }
        }
        var media: [[String: Any]]?
        if let list = root["media"] as? [Any] {
            guard list.count <= 64 else { throw NativePaintError("too many media elements") }
            media = try list.map { item in
                guard let entry = item as? [String: Any] else { throw NativePaintError("invalid media entry") }
                return entry
            }
        }
        return NativePaintPacket(sequence: try int(root["seq"], "seq", 0...Int.max / 2),
                                 document: try int(root["doc"], "doc", 0...Int.max / 2),
                                 cssSize: CGSize(width: width, height: height), dpr: CGFloat(dpr),
                                 hostRect: CGRect(x: rect[0], y: rect[1], width: max(0, rect[2]), height: max(0, rect[3])),
                                 band: band, sentAt: (root["t"] as? NSNumber)?.doubleValue ?? 0,
                                 inputAt: (root["input"] as? NSNumber)?.doubleValue,
                                 ops: decoded.ops, fonts: fonts, gradients: gradients, images: images, paths: paths, media: media)
    }

    private static func decodeOps(_ flat: [Any], pathOnly: Bool, textBudget: inout Int) throws -> (ops: [NativePaintOp], depth: Int) {
        guard flat.count <= maximumOps * 4 else { throw NativePaintError("operation stream too long") }
        var ops: [NativePaintOp] = []
        ops.reserveCapacity(min(flat.count / 3, maximumOps))
        var i = 0, depth = 0
        func pt(_ a: Double, _ b: Double) -> CGPoint { CGPoint(x: a, y: b) }
        while i < flat.count {
            let rawCode = try int(flat[i], "opcode", 0...1000)
            guard let code = NativePaintOpcode(rawValue: rawCode) else { throw NativePaintError("unsupported opcode \(rawCode)") }
            if pathOnly && !NativePaintOpcode.pathOpcodes.contains(code) { throw NativePaintError("opcode \(rawCode) not allowed in Path2D") }
            i += 1
            var text: String?
            if code == .fillText {
                guard i < flat.count, let s = flat[i] as? String else { throw NativePaintError("fillText requires text") }
                textBudget += s.utf8.count
                guard s.utf8.count <= 65_536, textBudget <= maximumTextBytes else { throw NativePaintError("text exceeds budget") }
                text = s
                i += 1
            }
            guard i + code.arity <= flat.count else { throw NativePaintError("truncated operation \(rawCode)") }
            let a = try (0..<code.arity).map { try number(flat[i + $0], "operand") }
            i += code.arity
            guard ops.count < maximumOps else { throw NativePaintError("too many operations") }
            switch code {
            case .save:
                depth += 1
                guard depth <= maximumSaveDepth else { throw NativePaintError("save depth exceeds limit") }
                ops.append(.save)
            case .restore: depth = max(0, depth - 1); ops.append(.restore)
            case .setTransform: ops.append(.setTransform(CGAffineTransform(a: a[0], b: a[1], c: a[2], d: a[3], tx: a[4], ty: a[5])))
            case .alpha: ops.append(.alpha(CGFloat(min(1, max(0, a[0])))))
            case .fillColor: ops.append(.fillColor(try color(a[0...3])))
            case .strokeColor: ops.append(.strokeColor(try color(a[0...3])))
            case .fillGradient: ops.append(.fillGradient(try int(a[0], "gradient", 0...Int.max / 2)))
            case .strokeGradient: ops.append(.strokeGradient(try int(a[0], "gradient", 0...Int.max / 2)))
            case .lineWidth: guard a[0] > 0 else { throw NativePaintError("lineWidth must be positive") }; ops.append(.lineWidth(CGFloat(a[0])))
            case .shadow:
                guard a[4] >= 0 else { throw NativePaintError("shadow blur must be non-negative") }
                ops.append(.shadow(try color(a[0...3]), CGFloat(a[4]), CGFloat(a[5]), CGFloat(a[6])))
            case .font: ops.append(.font(try int(a[0], "font", 0...Int.max / 2)))
            case .beginPath: ops.append(.beginPath)
            case .moveTo: ops.append(.moveTo(pt(a[0], a[1])))
            case .lineTo: ops.append(.lineTo(pt(a[0], a[1])))
            case .arcTo: guard a[4] >= 0 else { throw NativePaintError("arcTo radius negative") }; ops.append(.arcTo(pt(a[0], a[1]), pt(a[2], a[3]), CGFloat(a[4])))
            case .arc: guard a[2] >= 0 else { throw NativePaintError("arc radius negative") }; ops.append(.arc(pt(a[0], a[1]), CGFloat(a[2]), CGFloat(a[3]), CGFloat(a[4]), a[5] != 0))
            case .rect: ops.append(.rect(CGRect(x: a[0], y: a[1], width: a[2], height: a[3])))
            case .closePath: ops.append(.closePath)
            case .ellipse:
                guard a[2] >= 0, a[3] >= 0 else { throw NativePaintError("ellipse radius negative") }
                ops.append(.ellipse(pt(a[0], a[1]), CGFloat(a[2]), CGFloat(a[3]), CGFloat(a[4]), CGFloat(a[5]), CGFloat(a[6]), a[7] != 0))
            case .bezierCurveTo: ops.append(.bezier(pt(a[0], a[1]), pt(a[2], a[3]), pt(a[4], a[5])))
            case .quadraticCurveTo: ops.append(.quad(pt(a[0], a[1]), pt(a[2], a[3])))
            case .roundRect: guard a[4] >= 0 else { throw NativePaintError("roundRect radius negative") }; ops.append(.roundRect(CGRect(x: a[0], y: a[1], width: a[2], height: a[3]), CGFloat(a[4])))
            case .fill: ops.append(.fill(evenOdd: a[0] == 1))
            case .stroke: ops.append(.stroke)
            case .clip: ops.append(.clip(evenOdd: a[0] == 1))
            case .fillPath: ops.append(.fillPath(try int(a[0], "path", 0...Int.max / 2), evenOdd: a[1] == 1))
            case .strokePath: ops.append(.strokePath(try int(a[0], "path", 0...Int.max / 2)))
            case .fillRect: ops.append(.fillRect(CGRect(x: a[0], y: a[1], width: a[2], height: a[3])))
            case .strokeRect: ops.append(.strokeRect(CGRect(x: a[0], y: a[1], width: a[2], height: a[3])))
            case .clearRect: ops.append(.clearRect(CGRect(x: a[0], y: a[1], width: a[2], height: a[3])))
            case .fillText: ops.append(.fillText(text ?? "", pt(a[0], a[1]), CGFloat(a[2])))
            case .drawImage: ops.append(.drawImage(try int(a[0], "image", 0...Int.max / 2), CGRect(x: a[1], y: a[2], width: a[3], height: a[4])))
            case .drawImageSub:
                ops.append(.drawImageSub(try int(a[0], "image", 0...Int.max / 2),
                                         CGRect(x: a[1], y: a[2], width: a[3], height: a[4]),
                                         CGRect(x: a[5], y: a[6], width: a[7], height: a[8])))
            case .textAlign: ops.append(.textAlign(try int(a[0], "textAlign", 0...4)))
            case .textBaseline: ops.append(.textBaseline(try int(a[0], "textBaseline", 0...5)))
            case .lineCap: ops.append(.lineCap(try int(a[0], "lineCap", 0...2)))
            case .lineJoin: ops.append(.lineJoin(try int(a[0], "lineJoin", 0...2)))
            }
        }
        return (ops, depth)
    }
}

/// 原生绘制可加载的资源：http(s)、data:、包内 aurora://（路径受限）；禁止 file: 与凭据 URL
enum NativeResourcePolicy {
    static func allowedURLString(_ text: String) -> Bool {
        if text.hasPrefix("data:") { return text.utf8.count <= 16 * 1_048_576 }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "aurora" { return url.user == nil && url.password == nil }
        return ResourceLoader.validURL(url)
    }
}
