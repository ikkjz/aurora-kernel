namespace Aurora.Windows;

public static class UrlResolver
{
    private static readonly string[] ExplicitSchemes =
        ["http://", "https://", "file://", "aurora://", "about:", "data:"];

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

    public static AuroraPageKind KindFor(Uri? uri)
    {
        if (uri?.Scheme.Equals("aurora", StringComparison.OrdinalIgnoreCase) != true)
            return AuroraPageKind.Web;
        return uri.Host.Equals("kernel", StringComparison.OrdinalIgnoreCase) ? AuroraPageKind.Kernel : AuroraPageKind.Start;
    }

    public static Uri ToWebUri(Uri uri)
    {
        if (!uri.Scheme.Equals("aurora", StringComparison.OrdinalIgnoreCase))
            return uri;
        return uri.Host.Equals("kernel", StringComparison.OrdinalIgnoreCase)
            ? new Uri("https://aurora.local/index.html?auroraKernel=1&page=typeset")
            : new Uri("https://aurora.local/index.html");
    }
}

public enum AuroraPageKind
{
    Web,
    Start,
    Kernel
}
