import AppKit
import AVFoundation
import AVKit
import WebKit

/// 原生 <video>/<audio>：AVFoundation 播放，视图叠在 WKWebView 之上并按引擎几何裁剪。
/// 媒体事件回传给引擎内部状态（供默认控件/测试使用）；页面脚本 DOM 事件属于 M3，此处不派发。
final class NativeMediaController {
    static let maximumItems = 8
    private(set) var hidden = false
    private var items: [String: NativeMediaItem] = [:]
    var eventSink: ((String, String, [String: Any]) -> Void)?

    var count: Int { items.count }

    func update(_ entries: [[String: Any]], hostRect: CGRect, renderView: NSView, webView: WKWebView?, dpr: CGFloat) {
        guard let webView = webView, let host = webView.superview else { return }
        var seen = Set<String>()
        let zoom = webView.pageZoom
        for entry in entries {
            guard let id = entry["id"] as? String, id.utf8.count <= 64, let src = entry["src"] as? String,
                  let rect = Self.rect(entry["rect"]) else { continue }
            seen.insert(id)
            let item: NativeMediaItem
            if let existing = items[id], existing.source == src {
                item = existing
            } else {
                items[id]?.destroy()
                guard items.count < Self.maximumItems || items[id] != nil else {
                    eventSink?(id, "error", ["message": "media budget exceeded"])
                    continue
                }
                guard let url = Self.mediaURL(src) else {
                    eventSink?(id, "error", ["message": "unsupported media URL"])
                    continue
                }
                let created = NativeMediaItem(id: id, source: src, url: url, audio: entry["kind"] as? String == "audio",
                                              webView: webView, sink: { [weak self] id, type, state in self?.eventSink?(id, type, state) })
                host.addSubview(created.container, positioned: .above, relativeTo: webView)
                items[id] = created
                item = created
            }
            item.configure(controls: entry["controls"] as? Bool ?? false, autoplay: entry["autoplay"] as? Bool ?? false,
                           muted: entry["muted"] as? Bool ?? false, loop: entry["loop"] as? Bool ?? false,
                           poster: entry["poster"] as? String)
            // 元素视口坐标 → 画布所在宿主坐标 → contentHost；裁剪取祖先 overflow 与视口交集
            let viewport = CGRect(x: 0, y: 0, width: hostRect.width, height: hostRect.height)
            var clip = (Self.rect(entry["clip"]) ?? viewport).intersection(viewport)
            if entry["visible"] as? Bool == false { clip = .null }
            if clip.isNull || clip.isEmpty {
                item.container.isHidden = true
                continue
            }
            func toHost(_ r: CGRect) -> CGRect {
                let page = CGRect(x: (hostRect.minX + r.minX) * zoom, y: (hostRect.minY + r.minY) * zoom,
                                  width: r.width * zoom, height: r.height * zoom)
                return host.convert(page, from: webView)
            }
            item.container.frame = toHost(clip)
            item.playerView.frame = item.container.convert(toHost(rect), from: host)
            item.container.isHidden = hidden
        }
        for (id, item) in items where !seen.contains(id) {
            item.destroy()
            items.removeValue(forKey: id)
        }
    }

    /// 后台标签：隐藏并暂停视频；纯音频继续播放
    func setHidden(_ value: Bool) {
        hidden = value
        for item in items.values {
            item.container.isHidden = value
            if value && !item.audio { item.player.pause() }
        }
    }

    func destroy() {
        items.values.forEach { $0.destroy() }
        items.removeAll()
    }

    func command(_ id: String, action: String, value: Double?) -> [String: Any] {
        guard let item = items[id] else { return ["error": "unknown media element"] }
        switch action {
        case "play": item.userInitiatedPlay()
        case "pause": item.player.pause()
        case "seek":
            guard let value = value, value.isFinite, value >= 0 else { return ["error": "invalid seek time"] }
            item.seek(to: value)
        case "mute": item.player.isMuted = (value ?? 1) != 0
        case "volume":
            guard let value = value, (0...1).contains(value) else { return ["error": "invalid volume"] }
            item.player.volume = Float(value)
        case "state": break
        default: return ["error": "unsupported media command"]
        }
        return item.state()
    }

    func states() -> [[String: Any]] { items.values.map { $0.state() } }

    static func rect(_ value: Any?) -> CGRect? {
        guard let a = value as? [Any], a.count == 4 else { return nil }
        let n = a.compactMap { ($0 as? NSNumber)?.doubleValue }
        guard n.count == 4, n.allSatisfy({ $0.isFinite && abs($0) < 1e7 }), n[2] >= 0, n[3] >= 0 else { return nil }
        return CGRect(x: n[0], y: n[1], width: n[2], height: n[3])
    }

    /// 仅允许 http(s) 与包内 aurora:// 资源；后者解析为 web 目录内的文件（防目录穿越）
    static func mediaURL(_ text: String) -> URL? {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased() else { return nil }
        if scheme == "http" || scheme == "https" { return ResourceLoader.validURL(url) ? url : nil }
        guard scheme == "aurora" else { return nil }
        let root = WebViewFactory.webDirectory.standardizedFileURL.resolvingSymlinksInPath()
        let relative = String(url.path.drop(while: { $0 == "/" }))
        let file = root.appendingPathComponent(relative).standardizedFileURL.resolvingSymlinksInPath()
        return file.path.hasPrefix(root.path + "/") && FileManager.default.fileExists(atPath: file.path) ? file : nil
    }
}

final class NativeMediaContainerView: NSView {
    weak var webView: WKWebView?
    override var isFlipped: Bool { true }
    override func scrollWheel(with event: NSEvent) { webView?.scrollWheel(with: event) }
}

final class NativePlayerView: AVPlayerView {
    override func scrollWheel(with event: NSEvent) { nextResponder?.scrollWheel(with: event) }
}

final class NativeMediaItem {
    let id: String
    let source: String
    let audio: Bool
    let player: AVPlayer
    let container = NativeMediaContainerView()
    let playerView = NativePlayerView()
    private let sink: (String, String, [String: Any]) -> Void
    private var observations: [NSKeyValueObservation] = []
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var loop = false
    private var autoplayHandled = false
    private var autoplay = false
    private var configuredPoster: String?
    private var posterView: NSImageView?
    private var everPlayed = false
    private var lastPlaying = false

    init(id: String, source: String, url: URL, audio: Bool, webView: WKWebView, sink: @escaping (String, String, [String: Any]) -> Void) {
        self.id = id
        self.source = source
        self.audio = audio
        self.sink = sink
        player = AVPlayer(url: url)
        player.automaticallyWaitsToMinimizeStalling = true
        container.webView = webView
        container.wantsLayer = true
        container.layer?.masksToBounds = true
        playerView.player = player
        playerView.controlsStyle = .none
        playerView.videoGravity = .resizeAspect
        playerView.autoresizingMask = []
        container.addSubview(playerView)
        observe()
    }

    func configure(controls: Bool, autoplay: Bool, muted: Bool, loop: Bool, poster: String?) {
        let style: AVPlayerViewControlsStyle = controls ? .inline : .none
        if playerView.controlsStyle != style { playerView.controlsStyle = style }
        if player.isMuted != muted && !everPlayed { player.isMuted = muted }
        self.loop = loop
        self.autoplay = autoplay
        if poster != configuredPoster {
            configuredPoster = poster
            loadPoster(poster)
        }
        tryAutoplay()
    }

    /// 与浏览器默认策略一致：仅静音媒体可自动播放
    private func tryAutoplay() {
        guard autoplay, !autoplayHandled, player.currentItem?.status == .readyToPlay else { return }
        autoplayHandled = true
        if player.isMuted { player.play() } else { sink(id, "autoplayblocked", state()) }
    }

    func userInitiatedPlay() {
        if let item = player.currentItem, item.duration.isNumeric,
           CMTimeCompare(item.currentTime(), item.duration) >= 0 { player.seek(to: .zero) }
        player.play()
    }

    func seek(to seconds: Double) {
        let time = CMTime(seconds: seconds, preferredTimescale: 600)
        sink(id, "seeking", state())
        player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
            DispatchQueue.main.async {
                guard let self = self, finished else { return }
                self.sink(self.id, "seeked", self.state())
            }
        }
    }

    private func loadPoster(_ poster: String?) {
        posterView?.removeFromSuperview()
        posterView = nil
        guard let poster = poster, !poster.isEmpty, !everPlayed else { return }
        NativeImagePipeline.shared.fetchData(poster) { [weak self] data in
            DispatchQueue.main.async {
                guard let self = self, self.configuredPoster == poster, !self.everPlayed,
                      let data = data, let image = NSImage(data: data) else { return }
                let view = NSImageView(image: image)
                view.imageScaling = .scaleProportionallyUpOrDown
                view.frame = self.playerView.contentOverlayView?.bounds ?? .zero
                view.autoresizingMask = [.width, .height]
                self.playerView.contentOverlayView?.addSubview(view)
                self.posterView = view
            }
        }
    }

    private func observe() {
        guard let item = player.currentItem else { return }
        observations.append(item.observe(\.status, options: [.new]) { [weak self] item, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                switch item.status {
                case .readyToPlay:
                    self.sink(self.id, "loadedmetadata", self.state())
                    self.tryAutoplay()
                case .failed:
                    var state = self.state()
                    state["message"] = item.error?.localizedDescription ?? "media failed"
                    self.sink(self.id, "error", state)
                default: break
                }
            }
        })
        observations.append(player.observe(\.timeControlStatus, options: [.new]) { [weak self] player, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                let playing = player.timeControlStatus == .playing
                if playing && !self.lastPlaying {
                    self.everPlayed = true
                    self.posterView?.removeFromSuperview()
                    self.posterView = nil
                    self.sink(self.id, "playing", self.state())
                } else if player.timeControlStatus == .paused && self.lastPlaying {
                    self.sink(self.id, "pause", self.state())
                }
                self.lastPlaying = playing
            }
        })
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] _ in
            guard let self = self, self.player.timeControlStatus == .playing else { return }
            self.sink(self.id, "timeupdate", self.state())
        }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            guard let self = self else { return }
            if self.loop {
                self.player.seek(to: .zero)
                self.player.play()
            } else {
                self.sink(self.id, "ended", self.state())
            }
        }
    }

    /// 播放器在宿主 contentHost 中的位置（CSS 点），供验收确认几何跟随
    var hostFrame: [Double] {
        guard let host = container.superview, !container.isHidden else { return [] }
        let r = host.convert(playerView.frame, from: container)
        return [Double(r.minX), Double(host.isFlipped ? r.minY : host.bounds.height - r.maxY), Double(r.width), Double(r.height)]
    }

    func state() -> [String: Any] {
        let item = player.currentItem
        let duration = item.map { $0.duration.isNumeric ? $0.duration.seconds : 0 } ?? 0
        let size = item?.presentationSize ?? .zero
        return ["id": id, "currentTime": player.currentTime().seconds.isFinite ? player.currentTime().seconds : 0,
                "duration": duration.isFinite ? duration : 0, "paused": player.timeControlStatus != .playing,
                "muted": player.isMuted, "volume": Double(player.volume),
                "ended": duration > 0 && player.currentTime().seconds >= duration - 0.05,
                "videoWidth": Double(size.width), "videoHeight": Double(size.height),
                "readyState": item?.status == .readyToPlay ? 4 : 0, "error": item?.error?.localizedDescription ?? NSNull(),
                "frame": hostFrame]
    }

    func destroy() {
        player.pause()
        observations.forEach { $0.invalidate() }
        observations.removeAll()
        if let timeObserver = timeObserver { player.removeTimeObserver(timeObserver) }
        timeObserver = nil
        if let endObserver = endObserver { NotificationCenter.default.removeObserver(endObserver) }
        endObserver = nil
        player.replaceCurrentItem(with: nil)
        playerView.player = nil
        container.removeFromSuperview()
    }
}
