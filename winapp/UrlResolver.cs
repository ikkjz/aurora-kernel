namespace Aurora.Windows;

public static class UrlResolver
{
    private static readonly string[] ExplicitSchemes =
        ["http://", "https://", "file://", "aurora://", "about:", "data:"];

    /// <summary>内核页在未指定 page/url 时展示的默认内置示例。</summary>
    public const string DefaultKernelPage = "typeset";

    public static Uri? Resolve(string? input)
    {
        var text = input?.Trim();
        if (string.IsNullOrWhiteSpace(text))
            return null;

        if (ExplicitSchemes.Any(prefix => text.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)))
            return Uri.TryCreate(text, UriKind.Absolute, out var explicitUri) ? explicitUri : null;

        var hostPart = text.Split('/', 2)[0];
        var looksLikeHost = hostPart.Contains('.') || hostPart.StartsWith("localhost", StringComparison.OrdinalIgnoreCase)
                            || hostPart.Contains(':');
        if (looksLikeHost && !text.Any(char.IsWhiteSpace))
            return Uri.TryCreate("https://" + text, UriKind.Absolute, out var hostUri) ? hostUri : null;

        return new Uri("https://www.baidu.com/s?wd=" + Uri.EscapeDataString(text), UriKind.Absolute);
    }

    /// <summary>
    /// 与 macOS <c>WebViewFactory.kind(for:)</c> 对齐：真实 http(s) 网页交给自研内核渲染，
    /// aurora:// 按 start/kernel 区分，其余协议仍由 WebView2 直接加载。
    /// </summary>
    public static AuroraPageKind KindFor(Uri? uri)
    {
        if (uri is null)
            return AuroraPageKind.Start;
        if (uri.Scheme is "http" or "https")
            return AuroraPageKind.Kernel;
        if (!uri.Scheme.Equals("aurora", StringComparison.OrdinalIgnoreCase))
            return AuroraPageKind.Web;
        return uri.Host.Equals("kernel", StringComparison.OrdinalIgnoreCase) ? AuroraPageKind.Kernel : AuroraPageKind.Start;
    }

    /// <summary>把真实 http(s) 地址包装成 <c>aurora://kernel?url=...</c>；其他协议返回 null。</summary>
    public static Uri? KernelUrl(Uri target)
    {
        if (target.Scheme is not ("http" or "https"))
            return null;
        return new Uri("aurora://kernel?url=" + Uri.EscapeDataString(target.AbsoluteUri));
    }

    /// <summary>从内核页地址中取出真实目标网址；内置示例页返回 null。</summary>
    public static string? KernelTarget(Uri kernelUri)
    {
        if (!kernelUri.Scheme.Equals("aurora", StringComparison.OrdinalIgnoreCase)
            || !kernelUri.Host.Equals("kernel", StringComparison.OrdinalIgnoreCase))
            return null;
        foreach (var part in kernelUri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var pair = part.Split('=', 2);
            if (pair.Length != 2 || !pair[0].Equals("url", StringComparison.OrdinalIgnoreCase))
                continue;
            var value = Uri.UnescapeDataString(pair[1]);
            if (value.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || value.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                return value;
        }
        return null;
    }

    /// <summary>
    /// 把 aurora:// 地址映射到本地虚拟主机。内核页必须保留 url/page 与滚动参数，
    /// 否则自研内核只能显示默认示例页。
    /// </summary>
    public static Uri ToWebUri(Uri uri)
    {
        if (!uri.Scheme.Equals("aurora", StringComparison.OrdinalIgnoreCase))
            return uri;
        // 内置设置页：aurora://settings[/section] → index.html?auroraSettings=section
        if (uri.Host.Equals("settings", StringComparison.OrdinalIgnoreCase))
        {
            var section = uri.AbsolutePath.Trim('/');
            if (string.IsNullOrEmpty(section))
            {
                // 兼容 aurora://settings?section=passwords 写法
                foreach (var part in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
                {
                    var pair = part.Split('=', 2);
                    if (pair.Length == 2 && pair[0].Equals("section", StringComparison.OrdinalIgnoreCase))
                    {
                        section = Uri.UnescapeDataString(pair[1]).Trim('/');
                        break;
                    }
                }
            }
            if (string.IsNullOrEmpty(section))
                section = "appearance";
            return new Uri("https://aurora.local/index.html?auroraSettings=" + Uri.EscapeDataString(section));
        }
        if (!uri.Host.Equals("kernel", StringComparison.OrdinalIgnoreCase))
            return new Uri("https://aurora.local/index.html");

        var kept = new List<string>();
        foreach (var part in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var key = part.Split('=', 2)[0];
            if (key.Equals("url", StringComparison.OrdinalIgnoreCase)
                || key.Equals("page", StringComparison.OrdinalIgnoreCase)
                || key.Equals("auroraRestoreMethod", StringComparison.OrdinalIgnoreCase)
                || key.StartsWith("auroraScroll", StringComparison.OrdinalIgnoreCase))
            {
                kept.Add(part);
            }
        }
        if (kept.Count == 0)
            kept.Add("page=" + DefaultKernelPage);
        return new Uri("https://aurora.local/index.html?auroraKernel=1&" + string.Join("&", kept));
    }
}

public enum AuroraPageKind
{
    Web,
    Start,
    Kernel
}
