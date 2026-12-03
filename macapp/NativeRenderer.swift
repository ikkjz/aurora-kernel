import AppKit
import Metal
import QuartzCore
import ImageIO
import UniformTypeIdentifiers
import WebKit

/// 原生绘制层：位于透明 WKWebView 之下，不接收鼠标；Metal 呈现 CPU 光栅的保留页面层。
final class NativeRenderView: NSView {
    let metalLayer: CAMetalLayer?

    override init(frame: NSRect) {
        let device = MTLCreateSystemDefaultDevice()
        if let device = device {
            let layer = CAMetalLayer()
            layer.device = device
            layer.pixelFormat = .bgra8Unorm
            layer.framebufferOnly = false
            layer.colorspace = NativePaintSpace.sRGB
            layer.isOpaque = false
            layer.contentsGravity = .resize
            layer.allowsNextDrawableTimeout = true
            metalLayer = layer
        } else {
            metalLayer = nil
        }
        super.init(frame: frame)
        wantsLayer = true
        if let metalLayer = metalLayer { layer = metalLayer }
        layer?.backgroundColor = NSColor.white.cgColor
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override var acceptsFirstResponder: Bool { false }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        layer?.contentsScale = window?.backingScaleFactor ?? 2
    }
}

/// 把保留位图的脏行上传到常驻纹理，再整帧 blit 到 drawable；无 Metal 时退回 CALayer.contents
final class NativeMetalPresenter {
    let device: MTLDevice
    private let queue: MTLCommandQueue
    private var texture: MTLTexture?

    init?(device: MTLDevice?) {
        guard let device = device, let queue = device.makeCommandQueue() else { return nil }
        self.device = device
        self.queue = queue
    }

    func release() { texture = nil }

    var textureBytes: Int { texture.map { $0.width * $0.height * 4 } ?? 0 }

    /// 返回 false 表示本帧未能拿到 drawable（超时/层不可见），调用方计为丢帧
    func present(context: CGContext, damage: Range<Int>, layer: CAMetalLayer,
                 presented: @escaping (CFTimeInterval) -> Void) -> Bool {
        let width = context.width, height = context.height
        guard let base = context.data else { return false }
        if texture?.width != width || texture?.height != height {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
            descriptor.usage = [.shaderRead]
            descriptor.storageMode = .managed
            texture = device.makeTexture(descriptor: descriptor)
        }
        guard let texture = texture else { return false }
        let rows = damage.clamped(to: 0..<height)
        if !rows.isEmpty {
            texture.replace(region: MTLRegionMake2D(0, rows.lowerBound, width, rows.count), mipmapLevel: 0,
                            withBytes: base.advanced(by: rows.lowerBound * context.bytesPerRow), bytesPerRow: context.bytesPerRow)
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if layer.drawableSize != CGSize(width: width, height: height) { layer.drawableSize = CGSize(width: width, height: height) }
        CATransaction.commit()
        guard let drawable = layer.nextDrawable(), drawable.texture.width == width, drawable.texture.height == height,
              let buffer = queue.makeCommandBuffer(), let blit = buffer.makeBlitCommandEncoder() else { return false }
        blit.copy(from: texture, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
                  sourceSize: MTLSize(width: width, height: height, depth: 1), to: drawable.texture,
                  destinationSlice: 0, destinationLevel: 0, destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0))
        blit.endEncoding()
        drawable.addPresentedHandler { d in if d.presentedTime > 0 { presented(d.presentedTime) } }
        buffer.present(drawable)
        buffer.commit()
        // 常驻纹理下一帧还要被 CPU 覆写：等 GPU 读完再返回，避免撕裂
        buffer.waitUntilCompleted()
        return true
    }
}

/// 每个内核标签一个；位图、回放与呈现都在私有串行队列上，视图与媒体只在主线程更新。
final class NativePageRenderer: NativeImageProvider {
    let view = NativeRenderView(frame: .zero)
    let media: NativeMediaController
    weak var webView: WKWebView?
    private let queue = DispatchQueue(label: "aurora.native-paint.render", qos: .userInteractive)
    private let fonts = NativeFontRegistry()
    private lazy var replayer = NativeCanvasReplayer(fonts: fonts, images: self)
    private let presenter: NativeMetalPresenter?
    private let pipeline = NativeImagePipeline.shared

    // 队列内状态
    private var bitmap: CGContext?
    private var pixelSize = (0, 0)
    private var retained: [NativePaintPacket] = []
    private var document = -1
    private var dormant = false
    private var destroyed = false
    private var rerenderScheduled = false
    private var animationToken = 0
    private var replayDelay: Double?
    private let latestFrameLock = NSLock()
    private var latestFrameStart = -1
    private var metrics = Metrics()

    struct Metrics {
        var packets = 0, rejected = 0, skipped = 0, presented = 0, dropped = 0, rerenders = 0, animationTicks = 0
        var textRuns = 0, textMismatches = 0, maxTextDelta: CGFloat = 0, missingImages = 0, images = 0, lastMissingImages = 0
        var raster: [Double] = [], upload: [Double] = [], presentTimes: [Double] = [], latency: [Double] = [], inputToPresent: [Double] = []
        var lastError = ""
        var mismatchSamples: [[String: Any]] = []
        mutating func push(_ value: Double, _ keyPath: WritableKeyPath<Metrics, [Double]>) {
            self[keyPath: keyPath].append(value)
            if self[keyPath: keyPath].count > 2000 { self[keyPath: keyPath].removeFirst(self[keyPath: keyPath].count - 2000) }
        }
    }

    init(webView: WKWebView) {
        self.webView = webView
        self.media = NativeMediaController()
        presenter = NativeMetalPresenter(device: view.metalLayer?.device)
        view.isHidden = true
    }

    var usesMetal: Bool { presenter != nil && view.metalLayer != nil }

    // MARK: - 主线程入口

    /// 校验在渲染队列完成；reply 返回 nil 表示接受，否则给出拒收原因
    func submit(json: String, reply: @escaping (String?) -> Void) {
        queue.async { [weak self] in
            guard let self = self, !self.destroyed else { DispatchQueue.main.async { reply("renderer destroyed") }; return }
            let packet: NativePaintPacket
            do { packet = try NativePaintDecoder.decode(json: json) } catch {
                self.metrics.rejected += 1
                self.metrics.lastError = String(describing: error)
                DispatchQueue.main.async { reply(String(describing: error)) }
                return
            }
            DispatchQueue.main.async { reply(nil) }
            self.apply(packet)
        }
        // 新一帧开始后，排队中的旧帧只更新保留列表，不再光栅
        if let range = json.range(of: "\"frameStart\":true"), !range.isEmpty, let seq = Self.sequence(in: json) {
            latestFrameLock.lock(); latestFrameStart = max(latestFrameStart, seq); latestFrameLock.unlock()
        }
    }

    private static func sequence(in json: String) -> Int? {
        guard let range = json.range(of: "\"seq\":") else { return nil }
        let digits = json[range.upperBound...].prefix(while: { $0.isNumber })
        return Int(digits)
    }

    func registerFont(family: String, url: String, weight: String, italic: Bool, document: Int) {
        pipeline.fetchData(url) { [weak self] data in
            guard let self = self, let data = data else { return }
            self.queue.async {
                guard !self.destroyed else { return }
                if self.fonts.register(family: family, weight: NativeFontRegistry.weightRange(weight), italic: italic,
                                       data: data, document: document) {
                    self.scheduleRerender()
                }
            }
        }
    }

    func setDormant(_ value: Bool) {
        view.isHidden = value || view.isHidden
        media.setHidden(value)
        queue.async { [weak self] in
            guard let self = self else { return }
            self.dormant = value
            if value {
                self.bitmap = nil
                self.pixelSize = (0, 0)
                self.retained.removeAll()
                self.presenter?.release()
                self.animationToken += 1
            }
        }
    }

    func destroy() {
        media.destroy()
        view.removeFromSuperview()
        queue.async { [weak self] in
            guard let self = self else { return }
            self.destroyed = true
            self.bitmap = nil
            self.retained.removeAll()
            self.presenter?.release()
        }
    }

    func query(_ kind: String, reply: @escaping (Any?) -> Void) {
        queue.async { [weak self] in
            guard let self = self else { DispatchQueue.main.async { reply(nil) }; return }
            let result: Any?
            switch kind {
            case "snapshot": result = self.snapshotPNG()
            default: result = self.metricsDictionary()
            }
            DispatchQueue.main.async { reply(result) }
        }
    }

    // MARK: - 渲染队列

    private func apply(_ packet: NativePaintPacket) {
        guard !destroyed, !dormant else { metrics.skipped += 1; return }
        metrics.packets += 1
        if packet.document > document {
            document = packet.document
            fonts.prepare(document: packet.document)
        } else if packet.document < document {
            metrics.skipped += 1
            return
        }
        let size = (packet.pixelWidth, packet.pixelHeight)
        if bitmap == nil || size != pixelSize {
            bitmap = CGContext(data: nil, width: size.0, height: size.1, bitsPerComponent: 8, bytesPerRow: 0,
                               space: NativePaintSpace.sRGB,
                               bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
            pixelSize = size
            retained.removeAll()
        }
        if let band = packet.band {
            retained.removeAll { $0.band == nil ? false : $0.band!.top == band.top }
            retained.append(packet)
            if retained.count > 16 { retained.removeFirst(retained.count - 16) }
        } else {
            retained = [packet]
        }
        latestFrameLock.lock(); let latest = latestFrameStart; latestFrameLock.unlock()
        // 队列里已有更新的整帧/首带：本包内容会被完全覆盖，跳过光栅以免滚动时积压
        if packet.sequence < latest {
            metrics.skipped += 1
            return
        }
        guard let ctx = bitmap else { return }
        let started = CACurrentMediaTime()
        replayDelay = nil
        let stats = replayer.replay(packet, into: ctx, pixelHeight: size.1)
        record(stats)
        let rows: Range<Int>
        if let band = packet.band, !band.last {
            rows = Int((band.top * packet.dpr).rounded(.down))..<Int((band.bottom * packet.dpr).rounded(.up))
        } else {
            rows = 0..<size.1
        }
        metrics.push((CACurrentMediaTime() - started) * 1000, \.raster)
        present(rows: rows, packet: packet)
        scheduleAnimation()
        if packet.band == nil || packet.band!.last {
            let entries = packet.media ?? []
            let hostRect = packet.hostRect, dpr = packet.dpr
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.updateGeometry(hostRect: hostRect)
                self.media.update(entries, hostRect: hostRect, renderView: self.view, webView: self.webView, dpr: dpr)
            }
        }
    }

    private func record(_ stats: NativeReplayStats) {
        metrics.textRuns += stats.textRuns
        metrics.textMismatches += stats.textMismatches
        metrics.maxTextDelta = max(metrics.maxTextDelta, stats.maxTextDelta)
        if metrics.mismatchSamples.count < 12 {
            metrics.mismatchSamples += stats.mismatchSamples.prefix(12 - metrics.mismatchSamples.count)
        }
        metrics.missingImages += stats.missingImages
        metrics.lastMissingImages = stats.missingImages
        metrics.images += stats.images
    }

    private func present(rows: Range<Int>, packet: NativePaintPacket?) {
        guard let ctx = bitmap else { return }
        let started = CACurrentMediaTime()
        let sentAt = packet?.sentAt ?? 0, inputAt = packet?.inputAt
        let onPresented: (CFTimeInterval) -> Void = { [weak self] presented in
            let epoch = Date().timeIntervalSince1970 * 1000 - (CACurrentMediaTime() - presented) * 1000
            self?.queue.async {
                guard let self = self else { return }
                self.metrics.presented += 1
                self.metrics.push(presented * 1000, \.presentTimes)
                if sentAt > 0 { self.metrics.push(epoch - sentAt, \.latency) }
                if let input = inputAt, input > 0 { self.metrics.push(epoch - input, \.inputToPresent) }
            }
        }
        if let presenter = presenter, let layer = view.metalLayer {
            if !presenter.present(context: ctx, damage: rows, layer: layer, presented: onPresented) { metrics.dropped += 1 }
        } else if let image = ctx.makeImage() {
            DispatchQueue.main.async { [weak self] in
                self?.view.layer?.contents = image
                onPresented(CACurrentMediaTime())
            }
        }
        metrics.push((CACurrentMediaTime() - started) * 1000, \.upload)
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.destroyed else { return }
            if self.view.superview != nil, self.dormantOnMain == false { self.view.isHidden = false }
        }
    }

    /// 主线程可见状态（setDormant 同步更新），避免后台队列直接读 NSView
    private var dormantOnMain: Bool { media.hidden }

    private func scheduleRerender() {
        guard !rerenderScheduled else { return }
        rerenderScheduled = true
        queue.async { [weak self] in
            guard let self = self else { return }
            self.rerenderScheduled = false
            self.rerender()
        }
    }

    /// 图片/字体就绪或动图换帧：按到达顺序回放保留包，恢复与 Canvas 相同的分带叠加结果
    private func rerender() {
        guard !destroyed, !dormant, let ctx = bitmap, !retained.isEmpty else { return }
        metrics.rerenders += 1
        let started = CACurrentMediaTime()
        replayDelay = nil
        var stats = NativeReplayStats()
        for packet in retained { stats.merge(replayer.replay(packet, into: ctx, pixelHeight: pixelSize.1)) }
        metrics.missingImages += stats.missingImages
        metrics.lastMissingImages = stats.missingImages
        metrics.push((CACurrentMediaTime() - started) * 1000, \.raster)
        present(rows: 0..<pixelSize.1, packet: nil)
        scheduleAnimation()
    }

    private func scheduleAnimation() {
        guard let delay = replayDelay, !dormant, !destroyed else { return }
        animationToken += 1
        let token = animationToken
        queue.asyncAfter(deadline: .now() + max(0.016, delay)) { [weak self] in
            guard let self = self, token == self.animationToken else { return }
            self.metrics.animationTicks += 1
            self.rerender()
        }
    }

    func image(for ref: NativeImageRef, devicePixels: CGSize) -> CGImage? {
        let result = pipeline.frame(url: ref.url, devicePixels: devicePixels, now: CACurrentMediaTime()) { [weak self] in
            self?.scheduleRerender()
        }
        if let delay = result.nextDelay { replayDelay = min(replayDelay ?? delay, delay) }
        return result.image
    }

    private func snapshotPNG() -> String? {
        guard let image = bitmap?.makeImage() else { return nil }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return "data:image/png;base64," + (data as Data).base64EncodedString()
    }

    private func metricsDictionary() -> [String: Any] {
        func percentile(_ values: [Double], _ p: Double) -> Double {
            guard !values.isEmpty else { return 0 }
            let sorted = values.sorted()
            return sorted[min(sorted.count - 1, Int((Double(sorted.count - 1) * p).rounded()))]
        }
        let intervals = zip(metrics.presentTimes.dropFirst(), metrics.presentTimes).map { $0 - $1 }
        return ["renderer": usesMetal ? "CoreGraphics+Metal" : "CoreGraphics+CALayer",
                "packets": metrics.packets, "rejected": metrics.rejected, "skipped": metrics.skipped,
                "presented": metrics.presented, "dropped": metrics.dropped, "rerenders": metrics.rerenders,
                "animationTicks": metrics.animationTicks, "textRuns": metrics.textRuns,
                "textMismatches": metrics.textMismatches, "maxTextDelta": Double(metrics.maxTextDelta),
                "mismatchSamples": metrics.mismatchSamples,
                "lineCacheHits": replayer.lineCacheHits, "lineCacheMisses": replayer.lineCacheMisses,
                "images": metrics.images, "missingImages": metrics.missingImages, "lastMissingImages": metrics.lastMissingImages, "lastError": metrics.lastError,
                "rasterP50": percentile(metrics.raster, 0.5), "rasterP95": percentile(metrics.raster, 0.95),
                "uploadP95": percentile(metrics.upload, 0.95),
                "latencyP50": percentile(metrics.latency, 0.5), "latencyP95": percentile(metrics.latency, 0.95),
                "inputToPresentP95": percentile(metrics.inputToPresent, 0.95), "inputSamples": metrics.inputToPresent.count,
                "presentIntervals": intervals.suffix(600).map { $0 },
                "backingBytes": (bitmap.map { $0.bytesPerRow * $0.height } ?? 0) + (presenter?.textureBytes ?? 0),
                "retained": retained.count, "pixelWidth": pixelSize.0, "pixelHeight": pixelSize.1,
                "webFonts": fonts.webFontsRegistered, "webFontFailures": fonts.webFontFailures,
                "imagePipeline": pipeline.metrics.dictionary, "dormant": dormant]
    }

    // MARK: - 几何

    private func updateGeometry(hostRect: CGRect) {
        guard let webView = webView, let superview = view.superview else { return }
        let zoom = webView.pageZoom
        let rect = CGRect(x: hostRect.minX * zoom, y: hostRect.minY * zoom, width: hostRect.width * zoom, height: hostRect.height * zoom)
        let frame = superview.convert(rect, from: webView)
        if view.frame != frame { view.frame = frame }
    }
}
