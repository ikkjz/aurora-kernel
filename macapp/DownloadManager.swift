import Cocoa
import WebKit

extension Notification.Name {
    /// 下载完成/失败：用户界面据此显示轻提示
    static let auroraDownloadFinished = Notification.Name("AuroraDownloadFinished")
}

/// 下载管理：保存到 ~/Downloads，文件名冲突时自动加序号
final class DownloadManager: NSObject {
    static let shared = DownloadManager()

    /// WebKit 无法直接显示的常见下载类型：地址栏直接打开时走原生下载
    private static let likelyExtensions: Set<String> = [
        "zip", "dmg", "pkg", "exe", "msi", "7z", "rar", "tar", "gz", "bz2",
        "xz", "iso", "apk", "ipa", "crx", "deb", "rpm"
    ]

    private var destinations: [ObjectIdentifier: URL] = [:]
    private var activeDownloads: Set<ObjectIdentifier> = []
    /// 有下载进行时暂停标签休眠，避免销毁发起下载的 WebView
    var activeDownloadCount: Int { activeDownloads.count }

    static func isLikelyDownload(_ url: URL) -> Bool {
        likelyExtensions.contains(url.pathExtension.lowercased())
    }

    static var downloadsDirectory: URL {
        FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Downloads")
    }

    /// 生成不冲突的保存路径：同名文件存在时追加序号
    private static func uniqueDestination(for filename: String) -> URL {
        let directory = downloadsDirectory
        var name = filename.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { name = "下载文件" }

        var target = directory.appendingPathComponent(name)
        let base = target.deletingPathExtension().lastPathComponent
        let ext = target.pathExtension
        var counter = 1
        while FileManager.default.fileExists(atPath: target.path) {
            let candidate = ext.isEmpty
                ? "\(base) (\(counter))"
                : "\(base) (\(counter)).\(ext)"
            target = directory.appendingPathComponent(candidate)
            counter += 1
        }
        return target
    }

    @available(macOS 11.3, *)
    func attach(_ download: WKDownload) {
        activeDownloads.insert(ObjectIdentifier(download))
        download.delegate = self
    }

    /// 标记下载失败：界面据此提示
    func reportFailure() {
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .auroraDownloadFinished, object: nil)
        }
    }
}

@available(macOS 11.3, *)
extension DownloadManager: WKDownloadDelegate {
    func download(_ download: WKDownload,
                  decideDestinationUsing response: URLResponse,
                  suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let target = Self.uniqueDestination(for: suggestedFilename)
        destinations[ObjectIdentifier(download)] = target
        auroraDebugLog("DOWNLOAD destination=\(target.path)")
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        let id = ObjectIdentifier(download)
        activeDownloads.remove(id)
        let target = destinations.removeValue(forKey: id)
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .auroraDownloadFinished, object: target)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let id = ObjectIdentifier(download)
        activeDownloads.remove(id)
        destinations.removeValue(forKey: id)
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .auroraDownloadFinished, object: nil)
        }
    }
}
