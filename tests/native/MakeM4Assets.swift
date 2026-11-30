import AppKit
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

/// 生成 M4 本地验收素材：EXIF 方向 JPEG、动图 GIF、大图 PNG、SVG、海报和 2 秒 H.264 视频。
/// 用法：make-m4-assets <输出目录>
let out = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "test-results/m4/assets")
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
let space = CGColorSpace(name: CGColorSpace.sRGB)!

func image(_ w: Int, _ h: Int, _ draw: (CGContext) -> Void) -> CGImage {
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    draw(ctx)
    return ctx.makeImage()!
}

func write(_ images: [(CGImage, [CFString: Any])], _ name: String, _ type: UTType) {
    let url = out.appendingPathComponent(name)
    let dest = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, images.count, nil)!
    for (img, props) in images { CGImageDestinationAddImage(dest, img, props as CFDictionary) }
    precondition(CGImageDestinationFinalize(dest), "failed to write \(name)")
}

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGColor { CGColor(colorSpace: space, components: [r, g, b, 1])! }

// 存储为 40×20：左半红、右半蓝；方向 6 表示显示时顺时针旋转 90°（显示 20×40，上红下蓝）
let stored = image(40, 20) { c in
    c.setFillColor(color(1, 0, 0)); c.fill(CGRect(x: 0, y: 0, width: 20, height: 20))
    c.setFillColor(color(0, 0, 1)); c.fill(CGRect(x: 20, y: 0, width: 20, height: 20))
}
write([(stored, [kCGImagePropertyOrientation: 6, kCGImageDestinationLossyCompressionQuality: 1.0])], "orient6.jpg", .jpeg)

let frames = [color(1, 0, 0), color(0, 0.8, 0), color(0, 0, 1)].map { c in image(40, 40) { $0.setFillColor(c); $0.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) } }
write(frames.map { ($0, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.15]] as [CFString: Any]) }, "anim.gif", .gif)

let large = image(2400, 1200) { c in
    for i in 0..<24 {
        c.setFillColor(i % 2 == 0 ? color(0.9, 0.5, 0.1) : color(0.1, 0.4, 0.8))
        c.fill(CGRect(x: i * 100, y: 0, width: 100, height: 1200))
    }
}
write([(large, [:])], "large.png", .png)

let poster = image(320, 240) { c in
    c.setFillColor(color(0.2, 0.2, 0.2)); c.fill(CGRect(x: 0, y: 0, width: 320, height: 240))
    c.setFillColor(color(1, 1, 1)); c.fill(CGRect(x: 120, y: 80, width: 80, height: 80))
}
write([(poster, [:])], "poster.png", .png)

try "<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40' viewBox='0 0 40 40'><circle cx='20' cy='20' r='18' fill='#0050ff'/></svg>"
    .write(to: out.appendingPathComponent("icon.svg"), atomically: true, encoding: .utf8)

// 2 秒 30fps H.264：画面按时间从红渐变到蓝，便于确认播放推进
let videoURL = out.appendingPathComponent("test.mp4")
try? FileManager.default.removeItem(at: videoURL)
let writer = try AVAssetWriter(outputURL: videoURL, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264,
                                                                   AVVideoWidthKey: 320, AVVideoHeightKey: 240])
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: 320,
    kCVPixelBufferHeightKey as String: 240])
writer.add(input)
precondition(writer.startWriting(), "writer failed: \(String(describing: writer.error))")
writer.startSession(atSourceTime: .zero)
for frame in 0..<60 {
    while !input.isReadyForMoreMediaData { usleep(2000) }
    var buffer: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &buffer)
    let pb = buffer!
    CVPixelBufferLockBaseAddress(pb, [])
    let ctx = CGContext(data: CVPixelBufferGetBaseAddress(pb), width: 320, height: 240, bitsPerComponent: 8,
                        bytesPerRow: CVPixelBufferGetBytesPerRow(pb), space: space,
                        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    let t = CGFloat(frame) / 59
    ctx.setFillColor(color(1 - t, 0.1, t)); ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 240))
    CVPixelBufferUnlockBaseAddress(pb, [])
    adaptor.append(pb, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 30))
}
input.markAsFinished()
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
precondition(writer.status == .completed, "video failed: \(String(describing: writer.error))")

// 网页字体样本：复制系统自带 TTF（仅本地测试服务使用，不提交仓库）
let fontCandidates = ["/System/Library/Fonts/Supplemental/Courier New.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf"]
if let font = fontCandidates.first(where: { FileManager.default.fileExists(atPath: $0) }) {
    let target = out.appendingPathComponent("webfont.ttf")
    try? FileManager.default.removeItem(at: target)
    try FileManager.default.copyItem(at: URL(fileURLWithPath: font), to: target)
}
print("assets: \(out.path)")
