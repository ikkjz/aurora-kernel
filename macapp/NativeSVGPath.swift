import Foundation
import CoreGraphics

/// SVG path data → CGPath（用户坐标）。遇到语法错误时按 SVG 规范保留出错前的部分。
enum NativeSVGPath {
    static let maximumCommands = 200_000

    private struct Scanner {
        let bytes: [UInt8]
        var i = 0
        init(_ text: String) { bytes = Array(text.utf8) }

        mutating func skipSeparators() {
            while i < bytes.count, bytes[i] == 0x20 || bytes[i] == 0x09 || bytes[i] == 0x0A || bytes[i] == 0x0D || bytes[i] == 0x0C || bytes[i] == 0x2C { i += 1 }
        }
        var atEnd: Bool { i >= bytes.count }
        func peekCommand() -> UInt8? {
            guard i < bytes.count else { return nil }
            let c = bytes[i]
            return (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) ? c : nil
        }
        mutating func flag() -> Bool? {
            skipSeparators()
            guard i < bytes.count, bytes[i] == 0x30 || bytes[i] == 0x31 else { return nil }
            defer { i += 1 }
            return bytes[i] == 0x31
        }
        mutating func number() -> CGFloat? {
            skipSeparators()
            let start = i
            if i < bytes.count, bytes[i] == 0x2B || bytes[i] == 0x2D { i += 1 }
            var digits = false, dot = false
            while i < bytes.count {
                let c = bytes[i]
                if c >= 0x30 && c <= 0x39 { digits = true; i += 1 }
                else if c == 0x2E && !dot { dot = true; i += 1 }
                else { break }
            }
            guard digits else { i = start; return nil }
            if i < bytes.count, bytes[i] == 0x65 || bytes[i] == 0x45 {
                let mark = i
                i += 1
                if i < bytes.count, bytes[i] == 0x2B || bytes[i] == 0x2D { i += 1 }
                var expDigits = false
                while i < bytes.count, bytes[i] >= 0x30 && bytes[i] <= 0x39 { expDigits = true; i += 1 }
                if !expDigits { i = mark }
            }
            guard let text = String(bytes: bytes[start..<i], encoding: .ascii), let value = Double(text), value.isFinite else { return nil }
            return CGFloat(value)
        }
    }

    static func parse(_ d: String, into path: CGMutablePath = CGMutablePath()) -> CGMutablePath {
        var s = Scanner(d)
        var current = CGPoint.zero, start = CGPoint.zero
        var lastControl: CGPoint?, lastQuad: CGPoint?
        var command: UInt8 = 0
        var count = 0
        func reflect(_ p: CGPoint?, _ around: CGPoint) -> CGPoint {
            guard let p = p else { return around }
            return CGPoint(x: 2 * around.x - p.x, y: 2 * around.y - p.y)
        }
        loop: while count < maximumCommands {
            s.skipSeparators()
            if s.atEnd { break }
            if let c = s.peekCommand() { command = c; s.i += 1 }
            else if command == 0 { break }
            count += 1
            let relative = command >= 0x61
            let base = relative ? current : .zero
            func point() -> CGPoint? {
                guard let x = s.number(), let y = s.number() else { return nil }
                return CGPoint(x: base.x + x, y: base.y + y)
            }
            switch command | 0x20 {
            case 0x6D: // m
                guard let p = point() else { break loop }
                path.move(to: p); current = p; start = p
                command = relative ? 0x6C : 0x4C // 后续坐标对按 lineto 处理
                lastControl = nil; lastQuad = nil
            case 0x6C: // l
                guard let p = point() else { break loop }
                if path.isEmpty { path.move(to: current) }
                path.addLine(to: p); current = p; lastControl = nil; lastQuad = nil
            case 0x68: // h
                guard let x = s.number() else { break loop }
                current = CGPoint(x: relative ? current.x + x : x, y: current.y)
                if path.isEmpty { path.move(to: current) } else { path.addLine(to: current) }
                lastControl = nil; lastQuad = nil
            case 0x76: // v
                guard let y = s.number() else { break loop }
                current = CGPoint(x: current.x, y: relative ? current.y + y : y)
                if path.isEmpty { path.move(to: current) } else { path.addLine(to: current) }
                lastControl = nil; lastQuad = nil
            case 0x63: // c
                guard let c1 = point(), let c2 = point(), let p = point() else { break loop }
                if path.isEmpty { path.move(to: current) }
                path.addCurve(to: p, control1: c1, control2: c2); current = p; lastControl = c2; lastQuad = nil
            case 0x73: // s
                let c1 = reflect(lastControl, current)
                guard let c2 = point(), let p = point() else { break loop }
                if path.isEmpty { path.move(to: current) }
                path.addCurve(to: p, control1: c1, control2: c2); current = p; lastControl = c2; lastQuad = nil
            case 0x71: // q
                guard let c = point(), let p = point() else { break loop }
                if path.isEmpty { path.move(to: current) }
                path.addQuadCurve(to: p, control: c); current = p; lastQuad = c; lastControl = nil
            case 0x74: // t
                let c = reflect(lastQuad, current)
                guard let p = point() else { break loop }
                if path.isEmpty { path.move(to: current) }
                path.addQuadCurve(to: p, control: c); current = p; lastQuad = c; lastControl = nil
            case 0x61: // a
                guard let rx = s.number(), let ry = s.number(), let rotation = s.number(),
                      let large = s.flag(), let sweep = s.flag(), let p = point() else { break loop }
                if path.isEmpty { path.move(to: current) }
                addArc(path, from: current, to: p, rx: abs(rx), ry: abs(ry), degrees: rotation, large: large, sweep: sweep)
                current = p; lastControl = nil; lastQuad = nil
            case 0x7A: // z
                if !path.isEmpty { path.closeSubpath() }
                current = start; lastControl = nil; lastQuad = nil
            default:
                break loop
            }
        }
        return path
    }

    /// SVG 规范 F.6.5：端点参数化 → 中心参数化
    static func addArc(_ path: CGMutablePath, from p0: CGPoint, to p1: CGPoint, rx inRx: CGFloat, ry inRy: CGFloat,
                       degrees: CGFloat, large: Bool, sweep: Bool) {
        guard p0 != p1 else { return }
        var rx = inRx, ry = inRy
        if rx == 0 || ry == 0 { path.addLine(to: p1); return }
        let phi = degrees * .pi / 180, cosPhi = cos(phi), sinPhi = sin(phi)
        let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
        let x1 = cosPhi * dx + sinPhi * dy, y1 = -sinPhi * dx + cosPhi * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 { rx *= sqrt(lambda); ry *= sqrt(lambda) }
        let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var coef = den == 0 ? 0 : sqrt(max(0, num / den))
        if large == sweep { coef = -coef }
        let cx1 = coef * rx * y1 / ry, cy1 = -coef * ry * x1 / rx
        let cx = cosPhi * cx1 - sinPhi * cy1 + (p0.x + p1.x) / 2
        let cy = sinPhi * cx1 + cosPhi * cy1 + (p0.y + p1.y) / 2
        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            let a = atan2(ux * vy - uy * vx, ux * vx + uy * vy)
            return a
        }
        let theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
        var delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
        if !sweep && delta > 0 { delta -= 2 * .pi }
        if sweep && delta < 0 { delta += 2 * .pi }
        let transform = CGAffineTransform(translationX: cx, y: cy).rotated(by: phi).scaledBy(x: rx, y: ry)
        // y 向下的数值坐标中角度增加即 sweep=1；CoreGraphics 的 clockwise=false 表示角度增加
        path.addArc(center: .zero, radius: 1, startAngle: theta1, endAngle: theta1 + delta,
                    clockwise: delta < 0, transform: transform)
    }
}
