import AppKit
import CoreText
import ImageIO
import UniformTypeIdentifiers

/// M4 原生绘制单元测试：与应用同一份 macapp 源码一起编译（除 main.swift），不启动浏览器窗口。
@main
struct NativePaintTests {
    static var passed = 0
    static var failed: [String] = []

    static func check(_ name: String, _ condition: @autoclosure () -> Bool, _ detail: @autoclosure () -> String = "") {
        if condition() { passed += 1; print("PASS \(name)") }
        else { failed.append(name); print("FAIL \(name) \(detail())") }
    }

    static func packet(_ ops: [Any], fonts: [String: Any] = [:], gradients: [String: Any] = [:],
                       images: [String: Any] = [:], paths: [String: Any] = [:], size: [Any] = [100, 100, 1]) -> [String: Any] {
        ["seq": 1, "v": 1, "doc": 1, "size": size, "rect": [0, 0, 100, 100], "band": NSNull(), "t": 0,
         "fonts": fonts, "gradients": gradients, "images": images, "paths": paths, "ops": ops]
    }

    static func json(_ object: Any) -> String {
        String(data: try! JSONSerialization.data(withJSONObject: object), encoding: .utf8)!
    }

    static func rejects(_ name: String, _ object: [String: Any]) {
        do { _ = try NativePaintDecoder.decode(object); check(name, false, "accepted") }
        catch { check(name, true) }
    }

    final class StaticImages: NativeImageProvider {
        var images: [String: CGImage] = [:]
        func image(for ref: NativeImageRef, devicePixels: CGSize) -> CGImage? { images[ref.url] }
    }

    static func render(_ object: [String: Any], images: NativeImageProvider? = nil, fonts: NativeFontRegistry = NativeFontRegistry())
        -> (CGContext, NativeReplayStats) {
        let p = try! NativePaintDecoder.decode(object)
        let ctx = CGContext(data: nil, width: p.pixelWidth, height: p.pixelHeight, bitsPerComponent: 8, bytesPerRow: 0,
                            space: NativePaintSpace.sRGB,
                            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        let stats = NativeCanvasReplayer(fonts: fonts, images: images).replay(p, into: ctx, pixelHeight: p.pixelHeight)
        return (ctx, stats)
    }

    /// 读取画布坐标（左上原点）像素，返回 BGRA 预乘值
    static func pixel(_ ctx: CGContext, _ x: Int, _ y: Int) -> (b: Int, g: Int, r: Int, a: Int) {
        let p = ctx.data!.assumingMemoryBound(to: UInt8.self).advanced(by: y * ctx.bytesPerRow + x * 4)
        return (Int(p[0]), Int(p[1]), Int(p[2]), Int(p[3]))
    }

    static func main() {
        decoderTests()
        rasterTests()
        textTests()
        fontTests()
        imageTests()
        print("{\"suite\":\"M4 native-paint\",\"passed\":\(passed),\"failed\":\(failed.count)}")
        exit(failed.isEmpty ? 0 : 1)
    }

    // MARK: - 契约校验

    static func decoderTests() {
        let ok = try? NativePaintDecoder.decode(packet([3, 1, 0, 0, 1, 0, 0, 6, 255, 0, 0, 1, 28, 0, 0, 10, 10]))
        check("decoder accepts valid packet", ok?.ops.count == 3)
        check("decoder from JSON string", (try? NativePaintDecoder.decode(json: json(packet([1, 2])))) != nil)
        rejects("rejects unknown opcode", packet([99]))
        rejects("rejects null operand (NaN from JSON)", packet([28, 0, NSNull(), 1, 1]))
        rejects("rejects huge magnitude", packet([28, 0, 0, 1e9, 1]))
        rejects("rejects truncated operation", packet([28, 0, 0]))
        rejects("rejects boolean as number", packet([5, true]))
        rejects("rejects color out of range", packet([6, 300, 0, 0, 1]))
        rejects("rejects unknown font handle", packet([12, 7]))
        rejects("rejects unknown image handle", packet([32, 1, 0, 0, 1, 1]))
        rejects("rejects file image URL", packet([], images: ["1": ["file:///etc/passwd", 1, 1]]))
        rejects("rejects non-path opcode inside Path2D", packet([], paths: ["1": ["ops": [28, 0, 0, 1, 1]]]))
        rejects("rejects excessive save depth", packet(Array(repeating: 1, count: 600)))
        rejects("rejects wrong version", { var p = packet([]); p["v"] = 2; return p }())
        rejects("rejects absurd viewport", packet([], size: [100000, 10, 1]))
        rejects("rejects negative arc radius", packet([17, 0, 0, -1, 0, 1, 0]))
        rejects("rejects invalid band", { var p = packet([]); p["band"] = [50, 10, false]; return p }())
        let big = String(repeating: "x", count: NativePaintDecoder.maximumJSONBytes + 1)
        check("rejects oversized JSON", (try? NativePaintDecoder.decode(json: big)) == nil)
    }

    // MARK: - CoreGraphics 回放

    static func rasterTests() {
        var (ctx, _) = render(packet([6, 255, 0, 0, 1, 28, 10, 10, 20, 20]))
        check("fillRect lands at canvas y-down coordinates", pixel(ctx, 15, 15).r == 255 && pixel(ctx, 15, 15).a == 255)
        check("outside fillRect stays transparent", pixel(ctx, 5, 5).a == 0 && pixel(ctx, 15, 35).a == 0)

        (ctx, _) = render(packet([3, 2, 0, 0, 2, 0, 0, 6, 0, 0, 255, 1, 28, 10, 10, 5, 5]))
        check("setTransform scales geometry", pixel(ctx, 25, 25).b == 255 && pixel(ctx, 15, 15).a == 0)

        (ctx, _) = render(packet([5, 0.5, 6, 0, 255, 0, 1, 28, 0, 0, 100, 100]))
        check("globalAlpha", abs(pixel(ctx, 50, 50).a - 128) <= 2)

        (ctx, _) = render(packet([13, 18, 0, 0, 50, 50, 25, 0, 6, 255, 0, 0, 1, 28, 0, 0, 100, 100]))
        check("clip limits fill", pixel(ctx, 10, 10).a == 255 && pixel(ctx, 60, 60).a == 0)

        (ctx, _) = render(packet([6, 0, 0, 255, 1, 1, 13, 18, 0, 0, 10, 10, 25, 0, 6, 255, 0, 0, 1, 2, 28, 0, 0, 100, 100]))
        check("restore restores clip and fill", pixel(ctx, 60, 60).b == 255 && pixel(ctx, 60, 60).r == 0)

        (ctx, _) = render(packet([6, 255, 0, 0, 1, 28, 0, 0, 100, 100, 30, 20, 20, 10, 10]))
        check("clearRect clears", pixel(ctx, 25, 25).a == 0 && pixel(ctx, 50, 50).a == 255)

        (ctx, _) = render(packet([8, 1, 28, 0, 0, 100, 100],
                                 gradients: ["1": [0, 0, 0, 0, 100, 0, 0, [0, 255, 0, 0, 1, 1, 0, 0, 255, 1]]]))
        check("linear gradient endpoints", pixel(ctx, 1, 50).r > 240 && pixel(ctx, 98, 50).b > 240)

        (ctx, _) = render(packet([13, 17, 50, 50, 30, 0, 6.2832, 0, 6, 0, 0, 0, 1, 23, 0]))
        check("arc fill circle", pixel(ctx, 50, 50).a == 255 && pixel(ctx, 2, 2).a == 0)

        (ctx, _) = render(packet([3, 2, 0, 0, 2, 0, 0, 10, 4, 7, 0, 0, 0, 1, 13, 14, 10, 25, 15, 40, 25, 24]))
        // 用户坐标 lineWidth=4 在 2 倍缩放下应为 8 像素（y=50 ± 4）
        check("stroke width follows transform", pixel(ctx, 50, 46).a > 200 && pixel(ctx, 50, 54).a < 60 && pixel(ctx, 50, 42).a < 60)

        (ctx, _) = render(packet([11, 0, 0, 0, 1, 0, 10, 10, 6, 255, 0, 0, 1, 28, 10, 10, 20, 20]))
        check("shadow offset in canvas pixels", pixel(ctx, 35, 35).a == 255 && pixel(ctx, 35, 35).r == 0)

        (ctx, _) = render(packet([6, 0, 128, 0, 1, 26, 1, 0], paths: ["1": ["d": "M10 10 h20 v20 h-20 z"]]))
        check("SVG path fill", pixel(ctx, 20, 20).g >= 127 && pixel(ctx, 35, 20).a == 0)

        let arc = NativeSVGPath.parse("M10 50 A40 40 0 0 1 90 50").boundingBoxOfPath
        check("SVG arc sweep upward in y-down space", arc.minY < 15 && arc.maxY <= 50.5, "\(arc)")
        let packed = NativeSVGPath.parse("M0,0L10-5l5.5.5Z").boundingBoxOfPath
        check("SVG compact numbers", abs(packed.maxX - 15.5) < 0.01 && abs(packed.minY + 5) < 0.01, "\(packed)")

        (ctx, _) = render(packet([6, 255, 0, 0, 1, 28, 0, 0, 100, 50, 1, 2, 2, 6, 0, 0, 0, 0]))
        check("unbalanced restore ignored", pixel(ctx, 10, 10).r == 255)

        (ctx, _) = render(packet([13, 40, 10, 10, 80, 80, 40, 6, 0, 0, 0, 1, 23, 0]))
        check("roundRect corners", pixel(ctx, 50, 50).a == 255 && pixel(ctx, 12, 12).a == 0)

        let images = StaticImages()
        let red = CGContext(data: nil, width: 4, height: 2, bitsPerComponent: 8, bytesPerRow: 0, space: NativePaintSpace.sRGB,
                            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        red.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1)); red.fill(CGRect(x: 0, y: 1, width: 4, height: 1))
        red.setFillColor(CGColor(red: 0, green: 0, blue: 1, alpha: 1)); red.fill(CGRect(x: 0, y: 0, width: 4, height: 1))
        images.images["https://example.test/a.png"] = red.makeImage()
        (ctx, _) = render(packet([32, 1, 0, 0, 40, 20], images: ["1": ["https://example.test/a.png", 4, 2]]), images: images)
        check("drawImage keeps image upright", pixel(ctx, 20, 2).r > 200 && pixel(ctx, 20, 17).b > 200)
        var stats: NativeReplayStats
        (ctx, stats) = render(packet([32, 1, 0, 0, 40, 20], images: ["1": ["https://example.test/missing.png", 4, 2]]), images: images)
        check("missing image counted", stats.missingImages == 1)
    }

    // MARK: - CoreText

    static func textTests() {
        let fonts = NativeFontRegistry()
        let spec = NativeFontSpec(italic: false, weight: 400, size: 20, families: ["Helvetica", "sans-serif"])
        let width = CGFloat(CTLineGetTypographicBounds(NativeCanvasReplayer.line("Hello", font: fonts.font(spec)), nil, nil, nil))
        var (ctx, stats) = render(packet([12, 1, 6, 0, 0, 0, 1, 31, "Hello", 10, 40, Double(width)],
                                         fonts: ["1": [0, 400, 20, "Helvetica", "sans-serif"]]), fonts: fonts)
        var dark = 0
        for y in 20..<45 { for x in 10..<70 where pixel(ctx, x, y).a > 128 { dark += 1 } }
        check("fillText draws glyphs above baseline", dark > 60 && pixel(ctx, 50, 60).a == 0, "dark=\(dark)")
        check("matching JS width is not a mismatch", stats.textRuns == 1 && stats.textMismatches == 0)
        (ctx, stats) = render(packet([12, 1, 31, "Hello", 10, 40, Double(width + 9)], fonts: ["1": [0, 400, 20, "Helvetica"]]), fonts: fonts)
        check("width mismatch is reported", stats.textMismatches == 1 && stats.maxTextDelta > 8)
        (ctx, _) = render(packet([12, 1, 34, 2, 31, "Hello", 50, 40, 0], fonts: ["1": [0, 400, 20, "Helvetica"]]), fonts: fonts)
        var left = 100, right = 0
        for y in 20..<45 { for x in 0..<100 where pixel(ctx, x, y).a > 128 { left = min(left, x); right = max(right, x) } }
        check("textAlign center", abs((left + right) / 2 - 50) <= 2, "\(left)-\(right)")

        let cjk = NativeCanvasReplayer.line("中文", font: fonts.font(spec))
        let runs = CTLineGetGlyphRuns(cjk) as! [CTRun]
        let runFont = CFDictionaryGetValue(CTRunGetAttributes(runs[0]), Unmanaged.passUnretained(kCTFontAttributeName).toOpaque())
            .map { Unmanaged<CTFont>.fromOpaque($0).takeUnretainedValue() }
        check("CJK falls back from Helvetica", runFont.map { CTFontCopyFamilyName($0) as String != "Helvetica" } ?? false)
        let emoji = NativeCanvasReplayer.line("👩‍👩‍👧", font: fonts.font(spec))
        check("emoji ZWJ sequence shapes to one glyph", CTLineGetGlyphCount(emoji) == 1, "\(CTLineGetGlyphCount(emoji))")
        let hoefler = NativeFontSpec(italic: false, weight: 400, size: 20, families: ["Hoefler Text"])
        let ligature = NativeCanvasReplayer.line("ffi", font: fonts.font(hoefler))
        check("standard ligature ffi", CTLineGetGlyphCount(ligature) < 3, "\(CTLineGetGlyphCount(ligature))")
        let arabic = NativeCanvasReplayer.line("سلام", font: fonts.font(spec))
        check("Arabic shaping produces glyphs", CTLineGetGlyphCount(arabic) >= 3)
    }

    static func family(_ font: CTFont) -> String { CTFontCopyFamilyName(font) as String }

    static func fontTests() {
        let fonts = NativeFontRegistry()
        func spec(_ families: [String], weight: Int = 400, italic: Bool = false) -> NativeFontSpec {
            NativeFontSpec(italic: italic, weight: weight, size: 16, families: families)
        }
        check("sans-serif → Helvetica", family(fonts.font(spec(["sans-serif"]))) == "Helvetica")
        check("serif → Times", family(fonts.font(spec(["serif"]))) == "Times")
        check("monospace → Courier", family(fonts.font(spec(["monospace"]))) == "Courier")
        check("-apple-system → system UI", family(fonts.font(spec(["-apple-system"]))).hasPrefix(".") ||
              family(fonts.font(spec(["-apple-system"]))).contains("SF"))
        check("unknown family falls through", family(fonts.font(spec(["NoSuchFamily123", "serif"]))) == "Times")
        let bold = fonts.font(spec(["Helvetica"], weight: 700))
        check("weight 700 selects bold face", CTFontGetSymbolicTraits(bold).contains(.traitBold))
        let italic = fonts.font(spec(["Helvetica"], italic: true))
        check("italic selects oblique face", CTFontGetSymbolicTraits(italic).contains(.traitItalic))
        check("weight range parsing", NativeFontRegistry.weightRange("100 900") == 100...900 && NativeFontRegistry.weightRange("bold") == 700...700)
        let candidates = ["/System/Library/Fonts/Supplemental/Courier New.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf",
                          "/Library/Fonts/Arial Unicode.ttf"]
        if let path = candidates.first(where: { FileManager.default.fileExists(atPath: $0) }),
           let data = FileManager.default.contents(atPath: path) {
            check("web font registers", fonts.register(family: "\"My Web Font\"", weight: 400...400, italic: false, data: data, document: 3))
            let web = fonts.font(spec(["My Web Font", "serif"]))
            check("web font resolves by CSS family", family(web) != "Times", family(web))
            fonts.prepare(document: 4)
            check("new document drops web fonts", family(fonts.font(spec(["My Web Font", "serif"]))) == "Times")
        } else {
            check("web font sample available", false, "no system TTF found")
        }
        check("invalid font data rejected", !fonts.register(family: "Broken", weight: 400...400, italic: false, data: Data([1, 2, 3]), document: 5))
    }

    // MARK: - ImageIO

    static func encode(_ image: CGImage, type: UTType, properties: [CFString: Any] = [:]) -> Data {
        let data = NSMutableData()
        let dest = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, image, properties as CFDictionary)
        CGImageDestinationFinalize(dest)
        return data as Data
    }

    static func solid(_ w: Int, _ h: Int, _ color: CGColor) -> CGImage {
        let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: NativePaintSpace.sRGB,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(color); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage()!
    }

    static func imageTests() {
        let rotated = encode(solid(40, 20, CGColor(red: 1, green: 0, blue: 0, alpha: 1)), type: .jpeg,
                             properties: [kCGImagePropertyOrientation: 6])
        let decoded = NativeImagePipeline.decode(data: rotated, url: "t", maxDimension: 1024)
        check("EXIF orientation applied", decoded?.frames.first.map { $0.width == 20 && $0.height == 40 } ?? false)
        let large = encode(solid(1000, 500, CGColor(red: 0, green: 1, blue: 0, alpha: 1)), type: .png)
        let small = NativeImagePipeline.decode(data: large, url: "t", maxDimension: 256)
        check("downsampled decode", small?.frames.first.map { max($0.width, $0.height) == 256 } ?? false)
        check("malformed image rejected", NativeImagePipeline.decode(data: Data([0x89, 0x50, 1, 2, 3]), url: "t", maxDimension: 64) == nil)

        let gif = NSMutableData()
        let dest = CGImageDestinationCreateWithData(gif, UTType.gif.identifier as CFString, 3, nil)!
        for (i, delay) in [0.05, 0.2, 0.0].enumerated() {
            CGImageDestinationAddImage(dest, solid(8, 8, CGColor(red: CGFloat(i) / 2, green: 0, blue: 0, alpha: 1)),
                                       [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: delay]] as CFDictionary)
        }
        CGImageDestinationFinalize(dest)
        let animated = NativeImagePipeline.decode(data: gif as Data, url: "g", maxDimension: 64)
        check("animated GIF frames", animated?.frames.count == 3)
        check("GIF delays with browser clamp", animated.map { abs($0.delays[0] - 0.05) < 0.011 && abs($0.delays[1] - 0.2) < 0.011 && abs($0.delays[2] - 0.1) < 0.001 } ?? false,
              "\(animated?.delays ?? [])")

        let svg = Data("<svg xmlns='http://www.w3.org/2000/svg' width='10' height='20'><rect width='10' height='20' fill='blue'/></svg>".utf8)
        let vector = NativeImagePipeline.decode(data: svg, url: "s", maxDimension: 64)
        check("SVG image rasterized at target size", vector?.frames.first.map { $0.height == 64 && $0.width == 32 } ?? false)

        check("data URL decoding", NativeImagePipeline.decodeDataURL("data:text/plain;base64,QUJD") == Data("ABC".utf8)
              && NativeImagePipeline.decodeDataURL("data:,a%20b") == Data("a b".utf8))
        check("resource policy", NativeResourcePolicy.allowedURLString("https://example.com/a.png")
              && !NativeResourcePolicy.allowedURLString("file:///etc/passwd")
              && !NativeResourcePolicy.allowedURLString("https://user:pw@example.com/a.png"))

        // 预算：三张 ~110KB 位图在 150KB 预算下必须淘汰旧项
        let pipeline = NativeImagePipeline.shared
        pipeline.budgetBytes = 150_000
        var urls: [String] = []
        for i in 0..<3 {
            let png = encode(solid(165, 165, CGColor(red: 0, green: 0, blue: CGFloat(i) / 3, alpha: 1)), type: .png)
            urls.append("data:image/png;base64," + png.base64EncodedString())
        }
        for url in urls {
            let done = DispatchSemaphore(value: 0)
            if pipeline.frame(url: url, devicePixels: CGSize(width: 200, height: 200), now: CACurrentMediaTime(), onReady: { done.signal() }).image == nil {
                _ = done.wait(timeout: .now() + 5)
            }
        }
        let m = pipeline.metrics
        check("decoded byte budget enforced", m.evictions >= 1 && m.decodedBytes <= 150_000 + 165 * 165 * 4, "\(m.dictionary)")
        pipeline.purge(keepingFraction: 0)
        check("purge releases decoded images", pipeline.metrics.decodedBytes == 0)
    }
}
