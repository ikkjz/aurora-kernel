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
        {
            // 内网地址只提供 HTTP：给 192.168.1.1 补 https:// 只会拿到证书错误。
            var scheme = IsPlainHttpHost(HostOfAuthority(hostPart)) ? "http://" : "https://";
            return Uri.TryCreate(scheme + text, UriKind.Absolute, out var hostUri) ? hostUri : null;
        }

        return new Uri("https://www.baidu.com/s?wd=" + Uri.EscapeDataString(text), UriKind.Absolute);
    }

    /// <summary>从 authority 中去掉端口，IPv6 字面量保留方括号。</summary>
    private static string HostOfAuthority(string authority)
    {
        var text = authority;
        if (text.StartsWith('['))
        {
            var end = text.IndexOf(']');
            return end > 0 ? text[..(end + 1)] : text;
        }
        var colon = text.IndexOf(':');
        return colon >= 0 ? text[..colon] : text;
    }

    /// <summary>
    /// 判定「通常只有 HTTP」的内网主机：IP 字面量（v4/v6）、localhost。
    /// 与 js/engine.js 的 defaultSchemeForHost、macOS/iOS 的 resolveURL 规则保持一致。
    /// </summary>
    public static bool IsPlainHttpHost(string? host)
    {
        var name = (host ?? "").Trim().ToLowerInvariant();
        if (name.Length == 0)
            return false;
        if (name is "localhost" || name.StartsWith("localhost.", StringComparison.Ordinal))
            return true;
        if (name.StartsWith('[') || name.Contains(':'))
            return true;
        var parts = name.Split('.');
        if (parts.Length != 4)
            return false;
        foreach (var part in parts)
        {
            if (part.Length is 0 or > 3 || !part.All(char.IsAsciiDigit))
                return false;
            if (int.Parse(part, System.Globalization.CultureInfo.InvariantCulture) > 255)
                return false;
        }
        return true;
    }

    /// <summary>
    /// 把 aurora://start/ 与 aurora://settings[/分类] 归一化成外壳地址；
    /// 其它地址返回 null。设置页分类缺省或非法时回落到 aurora://settings。
    /// </summary>
    public static string? NormalizeShellPage(Uri? uri)
    {
        if (uri is null || !uri.Scheme.Equals("aurora", StringComparison.OrdinalIgnoreCase))
            return null;
        var host = uri.Host.ToLowerInvariant();
        if (host is "start")
            return "aurora://start/";
        if (host is not "settings")
            return null;
        if (!string.IsNullOrEmpty(uri.UserInfo) || !uri.IsDefaultPort || !string.IsNullOrEmpty(uri.Fragment))
            return null;
        var section = uri.AbsolutePath.Trim('/');
        if (section.Length == 0 && uri.Query.Length > 1)
        {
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
        if (!IsSettingsSection(section))
            return "aurora://settings";
        return section.Equals("appearance", StringComparison.OrdinalIgnoreCase)
            ? "aurora://settings"
            : "aurora://settings/" + section.ToLowerInvariant();
    }

    /// <summary>地址栏输入的是不是外壳内置页面（起始页 / 设置页）。</summary>
    public static bool TryGetShellPageUrl(string? input, out Uri uri)
    {
        uri = null!;
        var text = input?.Trim();
        if (string.IsNullOrEmpty(text))
            return false;
        if (!Uri.TryCreate(text, UriKind.Absolute, out var parsed))
            return false;
        if (NormalizeShellPage(parsed) is not { } normalized)
            return false;
        uri = new Uri(normalized);
        return true;
    }

    private static bool IsSettingsSection(string? value)
    {
        if (string.IsNullOrEmpty(value) || value.Length > 32)
            return false;
        foreach (var c in value)
        {
            if (c is >= 'a' and <= 'z' or >= 'A' and <= 'Z' or >= '0' and <= '9' or '-')
                continue;
            return false;
        }
        return true;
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
