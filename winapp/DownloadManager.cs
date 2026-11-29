using System.IO;
using System.Net;
using System.Net.Http;

namespace Aurora.Windows;

public static class DownloadManager
{
    private static readonly HashSet<string> DownloadExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        "zip", "dmg", "pkg", "exe", "msi", "7z", "rar", "tar", "gz", "bz2", "xz", "iso", "apk", "ipa", "crx", "deb", "rpm"
    };

    public static string DownloadsDirectory => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");

    public static bool IsLikelyDownload(Uri uri) => DownloadExtensions.Contains(Path.GetExtension(uri.AbsolutePath).TrimStart('.'));

    public static string GetUniquePath(string suggestedFileName)
    {
        Directory.CreateDirectory(DownloadsDirectory);
        var invalid = Path.GetInvalidFileNameChars();
        var name = string.Concat(suggestedFileName.Select(c => invalid.Contains(c) ? '_' : c)).Trim();
        if (string.IsNullOrWhiteSpace(name))
            name = "下载文件";

        var target = Path.Combine(DownloadsDirectory, name);
        var baseName = Path.GetFileNameWithoutExtension(name);
        var extension = Path.GetExtension(name);
        var counter = 1;
        while (File.Exists(target))
        {
            var candidate = string.IsNullOrEmpty(extension)
                ? $"{baseName} ({counter})"
                : $"{baseName} ({counter}){extension}";
            target = Path.Combine(DownloadsDirectory, candidate);
            counter++;
        }
        return target;
    }

    public static async Task DownloadAsync(Uri uri, Action<string>? status = null, CancellationToken cancellationToken = default)
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.UserAgent.ParseAdd(UserAgent);
        request.Headers.Accept.ParseAdd("*/*");
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        response.EnsureSuccessStatusCode();

        var fileName = response.Content.Headers.ContentDisposition?.FileName?.Trim('"')
                       ?? Path.GetFileName(uri.LocalPath);
        if (string.IsNullOrWhiteSpace(fileName))
            fileName = "下载文件";
        var target = GetUniquePath(fileName);
        status?.Invoke("正在下载：" + Path.GetFileName(target));
        await using var source = await response.Content.ReadAsStreamAsync(cancellationToken);
        await using var destination = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None,
            81920, true);
        await source.CopyToAsync(destination, cancellationToken);
        status?.Invoke("已下载：" + Path.GetFileName(target));
    }

    // 默认回退 UA；启动时会被替换为 WebView2 真实内核版本 + Aurora 标识（见 BrowserTab）
    public static string UserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
}
