import CoreGraphics
import CoreText
import QuartzCore

/// 按 Canvas2D 语义把 aurora.dl.v1 包回放到 CoreGraphics 位图（CPU 参考光栅后端）。
/// 坐标约定：画布像素空间 y 向下；位图基础变换做一次翻转；画布矩阵 M 只在每次绘制时临时拼接。
protocol NativeImageProvider: AnyObject {
    func image(for ref: NativeImageRef, devicePixels: CGSize) -> CGImage?
}

struct NativeReplayStats {
    var ops = 0, textRuns = 0, textMismatches = 0, images = 0, missingImages = 0
    var maxTextDelta: CGFloat = 0
    var nextAnimationDelay: Double?
    /// 宽度不一致的前若干个文字片段（诊断用）
    var mismatchSamples: [[String: Any]] = []

    mutating func merge(_ other: NativeReplayStats) {
        ops += other.ops; textRuns += other.textRuns; textMismatches += other.textMismatches
        images += other.images; missingImages += other.missingImages
        maxTextDelta = max(maxTextDelta, other.maxTextDelta)
        mismatchSamples += other.mismatchSamples.prefix(max(0, 12 - mismatchSamples.count))
        if let d = other.nextAnimationDelay { nextAnimationDelay = min(nextAnimationDelay ?? d, d) }
    }
}

final class NativeCanvasReplayer {
    private enum Paint { case color(NativeRGBA), gradient(NativeGradient) }

    private struct State {
        var matrix = CGAffineTransform.identity
        var fill = Paint.color(.black)
        var stroke = Paint.color(.black)
        var lineWidth: CGFloat = 1
        var alpha: CGFloat = 1
        var shadowColor = NativeRGBA.clear
        var shadowBlur: CGFloat = 0
        var shadowOffset = CGSize.zero
        var font = NativeFontSpec(italic: false, weight: 400, size: 10, families: ["sans-serif"])
        var align = 0, baseline = 0, cap = 0, join = 0
    }

    let fonts: NativeFontRegistry
    weak var images: NativeImageProvider?

    /// 整形缓存：同一字体+文本的 CTLine 及度量；滚动重绘时绝大多数命中
    private struct LineKey: Hashable { let font: NativeFontSpec; let text: String }
    private struct ShapedLine { let line: CTLine; let width: CGFloat; let ascent: CGFloat; let descent: CGFloat }
    private var lines: [LineKey: ShapedLine] = [:]
    private var linesGeneration = -1
    private(set) var lineCacheHits = 0
    private(set) var lineCacheMisses = 0
    static let lineCacheLimit = 8192
    /// JS 与原生测得的文字宽度差超过该阈值记为不一致（仅诊断，不拉伸字形）
    static let textTolerance: CGFloat = 0.75

    init(fonts: NativeFontRegistry, images: NativeImageProvider?) {
        self.fonts = fonts
        self.images = images
    }

    func replay(_ packet: NativePaintPacket, into ctx: CGContext, pixelHeight: Int) -> NativeReplayStats {
        var stats = NativeReplayStats()
        var state = State()
        var stack: [State] = []
        var path = CGMutablePath()
        var pathCache: [Int: CGPath] = [:]
        ctx.saveGState()
        ctx.translateBy(x: 0, y: CGFloat(pixelHeight))
        ctx.scaleBy(x: 1, y: -1)
        ctx.setShouldAntialias(true)
        ctx.setAllowsFontSmoothing(false)
        ctx.setShouldSmoothFonts(false)
        ctx.interpolationQuality = .high

        func userPath(_ id: Int) -> CGPath? {
            if let cached = pathCache[id] { return cached }
            guard let source = packet.paths[id] else { return nil }
            let built = CGMutablePath()
            if let d = source.svg { _ = NativeSVGPath.parse(d, into: built) }
            for op in source.ops { Self.append(op, to: built, transform: .identity) }
            pathCache[id] = built
            return built
        }

        for op in packet.ops {
            stats.ops += 1
            switch op {
            case .save:
                stack.append(state)
                ctx.saveGState()
            case .restore:
                if let previous = stack.popLast() { state = previous; ctx.restoreGState() }
            case .setTransform(let t): state.matrix = t
            case .alpha(let a): state.alpha = a
            case .fillColor(let c): state.fill = .color(c)
            case .strokeColor(let c): state.stroke = .color(c)
            case .fillGradient(let id): if let g = packet.gradients[id] { state.fill = .gradient(g) }
            case .strokeGradient(let id): if let g = packet.gradients[id] { state.stroke = .gradient(g) }
            case .lineWidth(let w): state.lineWidth = w
            case .shadow(let color, let blur, let x, let y):
                state.shadowColor = color; state.shadowBlur = blur; state.shadowOffset = CGSize(width: x, height: y)
            case .font(let id): if let f = packet.fonts[id] { state.font = f }
            case .textAlign(let v): state.align = v
            case .textBaseline(let v): state.baseline = v
            case .lineCap(let v): state.cap = v
            case .lineJoin(let v): state.join = v
            case .beginPath: path = CGMutablePath()
            case .moveTo, .lineTo, .arcTo, .arc, .rect, .closePath, .ellipse, .bezier, .quad, .roundRect:
                Self.append(op, to: path, transform: state.matrix)
            case .fill(let evenOdd): fillDevice(path, evenOdd: evenOdd, state: state, ctx: ctx)
            case .stroke: strokeDevice(path, state: state, ctx: ctx)
            case .clip(let evenOdd):
                ctx.addPath(path)
                ctx.clip(using: evenOdd ? .evenOdd : .winding)
            case .fillPath(let id, let evenOdd):
                if let user = userPath(id) {
                    var m = state.matrix
                    if let device = user.copy(using: &m) { fillDevice(device, evenOdd: evenOdd, state: state, ctx: ctx) }
                }
            case .strokePath(let id):
                if let user = userPath(id) { strokeUser(user, state: state, ctx: ctx) }
            case .fillRect(let r):
                fillDevice(Self.devicePath(rect: r, state.matrix), evenOdd: false, state: state, ctx: ctx)
            case .strokeRect(let r):
                strokeUser(CGPath(rect: r, transform: nil), state: state, ctx: ctx)
            case .clearRect(let r):
                ctx.saveGState()
                ctx.setBlendMode(.clear)
                ctx.addPath(Self.devicePath(rect: r, state.matrix))
                ctx.fillPath()
                ctx.restoreGState()
            case .fillText(let text, let point, let expected):
                drawText(text, at: point, expected: expected, state: state, ctx: ctx, stats: &stats)
            case .drawImage(let id, let dest):
                drawImage(id, source: nil, dest: dest, packet: packet, state: state, ctx: ctx, stats: &stats)
            case .drawImageSub(let id, let source, let dest):
                drawImage(id, source: source, dest: dest, packet: packet, state: state, ctx: ctx, stats: &stats)
            }
        }
        while stack.popLast() != nil { ctx.restoreGState() }
        ctx.restoreGState()
        return stats
    }

    // MARK: - 路径

    static func devicePath(rect: CGRect, _ m: CGAffineTransform) -> CGPath {
        var t = m
        return CGPath(rect: rect.standardized, transform: &t)
    }

    static func append(_ op: NativePaintOp, to path: CGMutablePath, transform t: CGAffineTransform) {
        switch op {
        case .moveTo(let p): path.move(to: p, transform: t)
        case .lineTo(let p):
            if path.isEmpty { path.move(to: p, transform: t) } else { path.addLine(to: p, transform: t) }
        case .arcTo(let p1, let p2, let r):
            if path.isEmpty { path.move(to: p1, transform: t) }
            path.addArc(tangent1End: p1, tangent2End: p2, radius: r, transform: t)
        case .arc(let c, let r, let start, let end, let ccw):
            // y 向下的数值坐标：Canvas 顺时针（角度递增）对应 CG clockwise=false
            let sweep = normalizedSweep(start: start, end: end, anticlockwise: ccw)
            path.addArc(center: c, radius: r, startAngle: start, endAngle: start + sweep, clockwise: sweep < 0, transform: t)
        case .rect(let r):
            path.addRect(r, transform: t)
        case .closePath:
            if !path.isEmpty { path.closeSubpath() }
        case .ellipse(let c, let rx, let ry, let rotation, let start, let end, let ccw):
            let local = t.translatedBy(x: c.x, y: c.y).rotated(by: rotation).scaledBy(x: rx, y: ry)
            let sweep = normalizedSweep(start: start, end: end, anticlockwise: ccw)
            path.addArc(center: .zero, radius: 1, startAngle: start, endAngle: start + sweep, clockwise: sweep < 0, transform: local)
        case .bezier(let c1, let c2, let p):
            if path.isEmpty { path.move(to: c1, transform: t) }
            path.addCurve(to: p, control1: c1, control2: c2, transform: t)
        case .quad(let c, let p):
            if path.isEmpty { path.move(to: c, transform: t) }
            path.addQuadCurve(to: p, control: c, transform: t)
        case .roundRect(let r, let radius):
            let rr = r.standardized
            let rad = min(radius, rr.width / 2, rr.height / 2)
            if rad <= 0 { path.addRect(rr, transform: t) }
            else { path.addRoundedRect(in: rr, cornerWidth: rad, cornerHeight: rad, transform: t) }
        default: break
        }
    }

    /// Canvas arc 规范：|sweep| ≥ 2π 时画整圆，否则按方向归一到 (−2π, 2π)
    static func normalizedSweep(start: CGFloat, end: CGFloat, anticlockwise: Bool) -> CGFloat {
        let full = 2 * CGFloat.pi
        var sweep = end - start
        if !anticlockwise {
            if sweep >= full { return full }
            if sweep < 0 { sweep = sweep.truncatingRemainder(dividingBy: full) + full }
            return sweep
        }
        if sweep <= -full { return -full }
        if sweep > 0 { sweep = sweep.truncatingRemainder(dividingBy: full) - full }
        return sweep
    }

    // MARK: - 填充 / 描边

    private func applyCommon(_ state: State, _ ctx: CGContext) {
        ctx.setAlpha(state.alpha)
        if state.shadowColor.a > 0 && (state.shadowBlur > 0 || state.shadowOffset != .zero) {
            // Canvas 阴影偏移不受当前矩阵影响，单位为画布像素；位图 base space 为 y 向上
            ctx.setShadow(offset: CGSize(width: state.shadowOffset.width, height: -state.shadowOffset.height),
                          blur: state.shadowBlur, color: state.shadowColor.cgColor)
        }
    }

    private func gradient(_ g: NativeGradient) -> CGGradient? {
        guard !g.stops.isEmpty else { return nil }
        let sorted = g.stops.enumerated().sorted { $0.element.0 == $1.element.0 ? $0.offset < $1.offset : $0.element.0 < $1.element.0 }
        let colors = sorted.map { $0.element.1.cgColor } as CFArray
        var locations = sorted.map { $0.element.0 }
        return CGGradient(colorsSpace: NativePaintSpace.sRGB, colors: colors, locations: &locations)
    }

    private func drawGradient(_ g: NativeGradient, matrix: CGAffineTransform, ctx: CGContext) {
        guard let cg = gradient(g) else { return }
        ctx.concatenate(matrix)
        let options: CGGradientDrawingOptions = [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        if g.radial {
            ctx.drawRadialGradient(cg, startCenter: g.p0, startRadius: g.r0, endCenter: g.p1, endRadius: g.r1, options: options)
        } else {
            ctx.drawLinearGradient(cg, start: g.p0, end: g.p1, options: options)
        }
    }

    private func fillDevice(_ path: CGPath, evenOdd: Bool, state: State, ctx: CGContext) {
        guard !path.isEmpty else { return }
        ctx.saveGState()
        applyCommon(state, ctx)
        switch state.fill {
        case .color(let c):
            ctx.addPath(path)
            ctx.setFillColor(c.cgColor)
            ctx.fillPath(using: evenOdd ? .evenOdd : .winding)
        case .gradient(let g):
            ctx.addPath(path)
            ctx.clip(using: evenOdd ? .evenOdd : .winding)
            drawGradient(g, matrix: state.matrix, ctx: ctx)
        }
        ctx.restoreGState()
    }

    private func strokeDevice(_ path: CGPath, state: State, ctx: CGContext) {
        guard !path.isEmpty else { return }
        var inverse = state.matrix.inverted()
        guard state.matrix.a * state.matrix.d - state.matrix.b * state.matrix.c != 0,
              let user = path.copy(using: &inverse) else { return }
        strokeUser(user, state: state, ctx: ctx)
    }

    private func strokeUser(_ path: CGPath, state: State, ctx: CGContext) {
        guard !path.isEmpty else { return }
        ctx.saveGState()
        applyCommon(state, ctx)
        ctx.concatenate(state.matrix)
        ctx.addPath(path)
        ctx.setLineWidth(state.lineWidth)
        ctx.setLineCap([CGLineCap.butt, .round, .square][state.cap])
        ctx.setLineJoin([CGLineJoin.miter, .round, .bevel][state.join])
        ctx.setMiterLimit(10)
        switch state.stroke {
        case .color(let c):
            ctx.setStrokeColor(c.cgColor)
            ctx.strokePath()
        case .gradient(let g):
            ctx.replacePathWithStrokedPath()
            ctx.clip()
            drawGradient(g, matrix: .identity, ctx: ctx)
        }
        ctx.restoreGState()
    }

    // MARK: - 文字

    static func line(_ text: String, font: CTFont) -> CTLine {
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true
        ]
        return CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
    }

    private func shape(_ text: String, _ spec: NativeFontSpec) -> ShapedLine {
        if linesGeneration != fonts.generation {
            lines.removeAll()
            linesGeneration = fonts.generation
        }
        let key = LineKey(font: spec, text: text)
        if let hit = lines[key] { lineCacheHits += 1; return hit }
        lineCacheMisses += 1
        let line = Self.line(text, font: fonts.font(spec))
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        let width = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        let shaped = ShapedLine(line: line, width: width, ascent: ascent, descent: descent)
        if lines.count >= Self.lineCacheLimit { lines.removeAll(keepingCapacity: true) }
        lines[key] = shaped
        return shaped
    }

    private func drawText(_ text: String, at point: CGPoint, expected: CGFloat, state: State, ctx: CGContext,
                          stats: inout NativeReplayStats) {
        guard !text.isEmpty else { return }
        let shaped = shape(text, state.font)
        let line = shaped.line, width = shaped.width, ascent = shaped.ascent, descent = shaped.descent
        stats.textRuns += 1
        if expected > 0 {
            let delta = abs(width - expected)
            stats.maxTextDelta = max(stats.maxTextDelta, delta)
            if delta > max(Self.textTolerance, expected * 0.01) {
                stats.textMismatches += 1
                if stats.mismatchSamples.count < 12 {
                    stats.mismatchSamples.append(["text": String(text.prefix(40)), "expected": Double(expected),
                                                  "native": Double(width), "families": state.font.families,
                                                  "size": Double(state.font.size), "weight": state.font.weight,
                                                  "resolved": CTFontCopyFamilyName(fonts.font(state.font)) as String])
                }
            }
        }
        let dx: CGFloat
        switch state.align {
        case 2: dx = -width / 2
        case 3, 4: dx = -width
        default: dx = 0
        }
        let dy: CGFloat
        switch state.baseline {
        case 1: dy = ascent
        case 2: dy = ascent * 0.8
        case 3: dy = (ascent - descent) / 2
        case 4, 5: dy = -descent
        default: dy = 0
        }
        ctx.saveGState()
        applyCommon(state, ctx)
        ctx.concatenate(state.matrix)
        switch state.fill {
        case .color(let c): ctx.setFillColor(c.cgColor)
        case .gradient(let g): ctx.setFillColor((g.stops.first?.1 ?? .black).cgColor)
        }
        ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        ctx.textPosition = CGPoint(x: point.x + dx, y: point.y + dy)
        CTLineDraw(line, ctx)
        ctx.restoreGState()
    }

    // MARK: - 图片

    private func drawImage(_ id: Int, source: CGRect?, dest: CGRect, packet: NativePaintPacket, state: State,
                           ctx: CGContext, stats: inout NativeReplayStats) {
        guard let ref = packet.images[id], dest.width != 0, dest.height != 0 else { return }
        let deviceBox = dest.applying(state.matrix)
        guard let image = images?.image(for: ref, devicePixels: CGSize(width: abs(deviceBox.width), height: abs(deviceBox.height))) else {
            stats.missingImages += 1
            return
        }
        var drawn: CGImage = image
        if let source = source, ref.naturalSize.width > 0, ref.naturalSize.height > 0 {
            let sx = CGFloat(image.width) / ref.naturalSize.width, sy = CGFloat(image.height) / ref.naturalSize.height
            let crop = CGRect(x: source.minX * sx, y: source.minY * sy, width: source.width * sx, height: source.height * sy)
                .integral.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
            guard !crop.isEmpty, let cropped = image.cropping(to: crop) else { return }
            drawn = cropped
        }
        stats.images += 1
        ctx.saveGState()
        applyCommon(state, ctx)
        ctx.concatenate(state.matrix)
        ctx.translateBy(x: dest.minX, y: dest.minY + dest.height)
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(drawn, in: CGRect(x: 0, y: 0, width: dest.width, height: dest.height))
        ctx.restoreGState()
    }
}
