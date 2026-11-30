import AppKit
import ImageIO

/// ImageIO 图片管线：原生取数、后台按需降采样解码、方向/色彩空间处理、动图帧、全局字节预算。
/// 所有公开方法线程安全；网络请求在主队列经 ResourceLoader 发出（无 Cookie、受大小/时间限制）。
final class NativeImagePipeline {
    static let shared = NativeImagePipeline()

    static let maximumEncodedBytes = ResourceLoader.maximumResponseBytes
    static let maximumSourcePixels = 100_000_000
    static let maximumDecodedDimension = 8192
    static let maximumFrames = 300
    var budgetBytes = 192 * 1_048_576

    struct Decoded {
        let frames: [CGImage]
        let delays: [Double]
        let maxDimension: Int
        let cost: Int
        var lastUse: CFTimeInterval
        var started: CFTimeInterval
        var duration: Double { delays.reduce(0, +) }
    }

    private enum Phase {
        case fetching
        case encoded(Data)
        case failed(CFTimeInterval)
    }

    struct Metrics {
        var decodedBytes = 0, entries = 0, decodes = 0, evictions = 0, failures = 0, fetches = 0, svgRasterized = 0
        var dictionary: [String: Any] {
            ["decodedBytes": decodedBytes, "entries": entries, "decodes": decodes, "evictions": evictions,
             "failures": failures, "fetches": fetches, "svgRasterized": svgRasterized]
        }
    }

    private let lock = NSLock()
    private var decoded: [String: Decoded] = [:]
    private var sources: [String: Phase] = [:]
    private var decoding: Set<String> = []
    private var waiters: [String: [() -> Void]] = [:]
    private var metricsStorage = Metrics()
    private let decodeQueue: OperationQueue = {
        let q = OperationQueue()
        q.name = "aurora.native-image-decode"
        q.maxConcurrentOperationCount = 2
        q.qualityOfService = .userInitiated
        return q
    }()
    private let loader = ResourceLoader()
    private var memorySource: DispatchSourceMemoryPressure?
    private var requestSeq = 0

    private init() {
        let source = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: .main)
        source.setEventHandler { [weak self] in self?.purge(keepingFraction: 0.25) }
        source.resume()
        memorySource = source
    }

    var metrics: Metrics {
        lock.lock(); defer { lock.unlock() }
        var m = metricsStorage
        m.entries = decoded.count
        m.decodedBytes = decoded.values.reduce(0) { $0 + $1.cost }
        return m
    }

    /// 返回当前帧；尚未就绪时安排取数/解码并在就绪后调用 onReady（可能在任意线程）。
    /// nextDelay：动图下一帧切换前的剩余秒数，静态图为 nil。
    func frame(url: String, devicePixels: CGSize, now: CFTimeInterval, onReady: @escaping () -> Void) -> (image: CGImage?, nextDelay: Double?) {
        let needed = Self.bucket(max(devicePixels.width, devicePixels.height))
        lock.lock()
        if var entry = decoded[url] {
            entry.lastUse = now
            decoded[url] = entry
            let enough = entry.maxDimension >= needed || entry.frames.count > 1
            if !enough, !decoding.contains(url) { scheduleDecodeLocked(url: url, needed: needed, onReady: onReady) }
            lock.unlock()
            return Self.select(entry, now: now)
        }
        switch sources[url] {
        case .failed(let at)? where now - at < 30:
            lock.unlock()
            return (nil, nil)
        case .fetching?:
            waiters[url, default: []].append(onReady)
            lock.unlock()
        case .encoded?:
            if !decoding.contains(url) { scheduleDecodeLocked(url: url, needed: needed, onReady: onReady) }
            else { waiters[url, default: []].append(onReady) }
            lock.unlock()
        default:
            sources[url] = .fetching
            waiters[url, default: []].append(onReady)
            metricsStorage.fetches += 1
            lock.unlock()
            fetch(url) { [weak self] data in
                guard let self = self else { return }
                self.lock.lock()
                if let data = data {
                    self.sources[url] = .encoded(data)
                    self.scheduleDecodeLocked(url: url, needed: needed, onReady: nil)
                } else {
                    self.sources[url] = .failed(CACurrentMediaTime())
                    self.metricsStorage.failures += 1
                    let pending = self.waiters.removeValue(forKey: url) ?? []
                    self.lock.unlock()
                    pending.forEach { $0() }
                    return
                }
                self.lock.unlock()
            }
        }
        return (nil, nil)
    }

    private static func select(_ entry: Decoded, now: CFTimeInterval) -> (image: CGImage?, nextDelay: Double?) {
        guard entry.frames.count > 1, entry.duration > 0 else { return (entry.frames.first, nil) }
        var t = (now - entry.started).truncatingRemainder(dividingBy: entry.duration)
        for (index, delay) in entry.delays.enumerated() {
            if t < delay { return (entry.frames[index], delay - t) }
            t -= delay
        }
        return (entry.frames.last, entry.delays.last)
    }

    static func bucket(_ pixels: CGFloat) -> Int {
        let p = max(1, Int(pixels.rounded(.up)))
        var b = 64
        while b < p && b < maximumDecodedDimension { b *= 2 }
        return min(b, maximumDecodedDimension)
    }

    private func scheduleDecodeLocked(url: String, needed: Int, onReady: (() -> Void)?) {
        if let onReady = onReady { waiters[url, default: []].append(onReady) }
        guard case .encoded(let data)? = sources[url], !decoding.contains(url) else { return }
        decoding.insert(url)
        decodeQueue.addOperation { [weak self] in
            guard let self = self else { return }
            let result = Self.decode(data: data, url: url, maxDimension: needed)
            self.lock.lock()
            self.decoding.remove(url)
            self.metricsStorage.decodes += 1
            if let result = result {
                self.decoded[url] = result
                self.enforceBudgetLocked(protecting: url)
            } else {
                self.sources[url] = .failed(CACurrentMediaTime())
                self.metricsStorage.failures += 1
            }
            let pending = self.waiters.removeValue(forKey: url) ?? []
            self.lock.unlock()
            pending.forEach { $0() }
        }
    }

    static func decode(data: Data, url: String, maxDimension: Int) -> Decoded? {
        let now = CACurrentMediaTime()
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options), CGImageSourceGetCount(source) > 0 else {
            return rasterizeVector(data: data, maxDimension: maxDimension, now: now)
        }
        let count = min(CGImageSourceGetCount(source), maximumFrames)
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
              w > 0, h > 0, w * h <= maximumSourcePixels else { return nil }
        let target = min(maxDimension, max(w, h))
        let thumb: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                      kCGImageSourceCreateThumbnailWithTransform: true,
                                      kCGImageSourceShouldCacheImmediately: true,
                                      kCGImageSourceThumbnailMaxPixelSize: target]
        var frames: [CGImage] = [], delays: [Double] = [], cost = 0
        for index in 0..<count {
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, index, thumb as CFDictionary) else { break }
            cost += image.width * image.height * 4
            if cost > 128 * 1_048_576 { break }
            frames.append(image)
            delays.append(count > 1 ? frameDelay(source, index) : 0)
        }
        guard !frames.isEmpty else { return nil }
        return Decoded(frames: frames, delays: delays, maxDimension: target, cost: cost, lastUse: now, started: now)
    }

    /// 浏览器约定：≤10ms 的帧延迟按 100ms 处理
    static func frameDelay(_ source: CGImageSource, _ index: Int) -> Double {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any] else { return 0.1 }
        let dictionaries: [(CFString, CFString, CFString)] = [
            (kCGImagePropertyGIFDictionary, kCGImagePropertyGIFUnclampedDelayTime, kCGImagePropertyGIFDelayTime),
            (kCGImagePropertyPNGDictionary, kCGImagePropertyAPNGUnclampedDelayTime, kCGImagePropertyAPNGDelayTime),
            (kCGImagePropertyWebPDictionary, kCGImagePropertyWebPUnclampedDelayTime, kCGImagePropertyWebPDelayTime),
            (kCGImagePropertyHEICSDictionary, kCGImagePropertyHEICSUnclampedDelayTime, kCGImagePropertyHEICSDelayTime)
        ]
        for (dictionary, unclamped, clamped) in dictionaries {
            guard let info = props[dictionary] as? [CFString: Any] else { continue }
            let value = (info[unclamped] as? NSNumber)?.doubleValue ?? (info[clamped] as? NSNumber)?.doubleValue ?? 0
            return value <= 0.010 ? 0.1 : value
        }
        return 0.1
    }

    /// ImageIO 不解 SVG：用 NSImage 在后台位图中栅格化（NSImage 绘制到私有位图上下文）
    static func rasterizeVector(data: Data, maxDimension: Int, now: CFTimeInterval) -> Decoded? {
        guard data.count <= 4 * 1_048_576, let image = NSImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let scale = min(CGFloat(maxDimension) / max(image.size.width, image.size.height), 8)
        let w = max(1, Int((image.size.width * scale).rounded())), h = max(1, Int((image.size.height * scale).rounded()))
        guard w * h <= 64_000_000, let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                                     space: NativePaintSpace.sRGB,
                                                     bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
        let previous = NSGraphicsContext.current
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
        image.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
        NSGraphicsContext.current = previous
        guard let cg = ctx.makeImage() else { return nil }
        shared.lock.lock(); shared.metricsStorage.svgRasterized += 1; shared.lock.unlock()
        return Decoded(frames: [cg], delays: [0], maxDimension: max(w, h), cost: w * h * 4, lastUse: now, started: now)
    }

    private func enforceBudgetLocked(protecting url: String) {
        var total = decoded.values.reduce(0) { $0 + $1.cost }
        guard total > budgetBytes else { return }
        for (key, entry) in decoded.sorted(by: { $0.value.lastUse < $1.value.lastUse }) where key != url {
            decoded.removeValue(forKey: key)
            sources.removeValue(forKey: key)
            total -= entry.cost
            metricsStorage.evictions += 1
            if total <= budgetBytes { break }
        }
    }

    /// 内存压力或测试：按最近使用保留一部分，其余释放（编码数据一并丢弃）
    func purge(keepingFraction fraction: Double) {
        lock.lock(); defer { lock.unlock() }
        let keep = Int(Double(budgetBytes) * max(0, min(1, fraction)))
        var total = 0
        for (key, entry) in decoded.sorted(by: { $0.value.lastUse > $1.value.lastUse }) {
            total += entry.cost
            if total > keep {
                decoded.removeValue(forKey: key)
                sources.removeValue(forKey: key)
                metricsStorage.evictions += 1
            }
        }
        for (key, phase) in sources { if case .encoded = phase, decoded[key] == nil { sources.removeValue(forKey: key) } }
    }

    // MARK: - 取数

    /// 字体等其他原生资源复用同一取数策略（同样的协议、大小与时间限制）
    func fetchData(_ text: String, completion: @escaping (Data?) -> Void) {
        guard NativeResourcePolicy.allowedURLString(text) else { completion(nil); return }
        fetch(text, completion: completion)
    }

    private func fetch(_ text: String, completion: @escaping (Data?) -> Void) {
        if text.hasPrefix("data:") {
            DispatchQueue.global(qos: .userInitiated).async { completion(Self.decodeDataURL(text)) }
            return
        }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased() else { completion(nil); return }
        if scheme == "aurora" {
            DispatchQueue.global(qos: .userInitiated).async { completion(Self.bundleData(url)) }
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { completion(nil); return }
            do {
                let request = try ResourceLoader.request(url: url, method: "GET",
                    headers: ["Accept": "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5"], body: nil)
                self.requestSeq += 1
                self.loader.load(token: "image:\(self.requestSeq)", request: request) { result in
                    switch result {
                    case .success(let reply) where (200..<300).contains(reply.response.statusCode):
                        completion(reply.data.count <= Self.maximumEncodedBytes ? reply.data : nil)
                    default: completion(nil)
                    }
                }
            } catch { completion(nil) }
        }
    }

    static func decodeDataURL(_ text: String) -> Data? {
        guard let comma = text.firstIndex(of: ",") else { return nil }
        let header = text[text.index(text.startIndex, offsetBy: 5)..<comma].lowercased()
        let payload = String(text[text.index(after: comma)...])
        if header.hasSuffix(";base64") { return Data(base64Encoded: payload, options: .ignoreUnknownCharacters) }
        return payload.removingPercentEncoding.map { Data($0.utf8) }
    }

    /// aurora:// 只读包内 web 目录，解析符号链接后必须仍在目录内
    static func bundleData(_ url: URL) -> Data? {
        let root = WebViewFactory.webDirectory.standardizedFileURL.resolvingSymlinksInPath()
        var path = url.path
        if url.host?.lowercased() == "start" || url.host?.lowercased() == "kernel" { path = String(path.drop(while: { $0 == "/" })) }
        else { path = (url.host ?? "") + url.path }
        let file = root.appendingPathComponent(path).standardizedFileURL.resolvingSymlinksInPath()
        guard file.path.hasPrefix(root.path + "/"),
              let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= maximumEncodedBytes else { return nil }
        return try? Data(contentsOf: file)
    }
}
