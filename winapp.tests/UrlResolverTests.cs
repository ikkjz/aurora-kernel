using Aurora.Windows;
using Xunit;

namespace Aurora.Windows.Tests;

public class UrlResolverTests
{
    [Theory]
    [InlineData("https://example.com/a?b=1")]
    [InlineData("http://example.com/")]
    public void HttpUrlsBecomeKernelPages(string raw)
    {
        Assert.Equal(AuroraPageKind.Kernel, UrlResolver.KindFor(new Uri(raw)));
    }

    [Fact]
    public void AuroraUrlsKeepStartAndKernelKinds()
    {
        Assert.Equal(AuroraPageKind.Start, UrlResolver.KindFor(new Uri("aurora://start/")));
        Assert.Equal(AuroraPageKind.Kernel, UrlResolver.KindFor(new Uri("aurora://kernel?page=typeset")));
    }

    [Fact]
    public void NonHttpProtocolsStayWeb()
    {
        Assert.Equal(AuroraPageKind.Web, UrlResolver.KindFor(new Uri("file:///C:/tmp/a.html")));
    }

    [Fact]
    public void KernelUrlRoundTripsQueryAndFragment()
    {
        var target = new Uri("https://example.com/a?b=1&c=2#frag");
        var wrapped = UrlResolver.KernelUrl(target);
        Assert.NotNull(wrapped);
        Assert.Equal(target.AbsoluteUri, UrlResolver.KernelTarget(wrapped!));
    }

    [Fact]
    public void KernelUrlRejectsNonHttp()
    {
        Assert.Null(UrlResolver.KernelUrl(new Uri("mailto:a@example.com")));
    }

    [Fact]
    public void ToWebUriPreservesTarget()
    {
        var wrapped = new Uri("aurora://kernel?url=" + Uri.EscapeDataString("https://example.com/x?y=1"));
        var web = UrlResolver.ToWebUri(wrapped);
        Assert.Equal("https", web.Scheme);
        Assert.Equal("aurora.local", web.Host);
        Assert.Contains("auroraKernel=1", web.Query);
        Assert.Contains("url=https%3A%2F%2Fexample.com%2Fx%3Fy%3D1", web.Query);
    }

    [Fact]
    public void ToWebUriKeepsBuiltInPage()
    {
        var web = UrlResolver.ToWebUri(new Uri("aurora://kernel?page=lab"));
        Assert.Contains("page=lab", web.Query);
    }

    [Fact]
    public void ToWebUriDefaultsToTypeset()
    {
        var web = UrlResolver.ToWebUri(new Uri("aurora://kernel"));
        Assert.Contains("page=typeset", web.Query);
    }

    [Fact]
    public void StartPageMapsToIndex()
    {
        Assert.Equal("https://aurora.local/index.html", UrlResolver.ToWebUri(new Uri("aurora://start/")).AbsoluteUri);
    }

    [Fact]
    public void SettingsPageMapsToShellQuery()
    {
        Assert.Equal(AuroraPageKind.Start, UrlResolver.KindFor(new Uri("aurora://settings/passwords")));
        Assert.Equal("https://aurora.local/index.html?auroraSettings=passwords",
            UrlResolver.ToWebUri(new Uri("aurora://settings/passwords")).AbsoluteUri);
        Assert.Equal("https://aurora.local/index.html?auroraSettings=appearance",
            UrlResolver.ToWebUri(new Uri("aurora://settings")).AbsoluteUri);
        Assert.Equal("https://aurora.local/index.html?auroraSettings=passwords",
            UrlResolver.ToWebUri(new Uri("aurora://settings?section=passwords")).AbsoluteUri);
    }

    // 内网设备（IP 字面量 / localhost）通常只提供 HTTP：补协议时不能替用户升级成 HTTPS，
    // 192.168.1.1 没有证书，升级后只会得到“无法打开这个页面”。
    [Theory]
    [InlineData("192.168.1.1", "http://192.168.1.1/")]
    [InlineData("10.0.0.5/admin", "http://10.0.0.5/admin")]
    [InlineData("127.0.0.1:8080/x", "http://127.0.0.1:8080/x")]
    [InlineData("localhost", "http://localhost/")]
    [InlineData("localhost:3000", "http://localhost:3000/")]
    public void IntranetHostsDefaultToHttp(string raw, string expected)
    {
        var uri = UrlResolver.Resolve(raw);
        Assert.NotNull(uri);
        Assert.Equal(expected, uri!.AbsoluteUri);
    }

    [Fact]
    public void Ipv6LiteralDefaultsToHttp()
    {
        var uri = UrlResolver.Resolve("[::1]:8080");
        Assert.NotNull(uri);
        Assert.Equal("http", uri!.Scheme);
        Assert.Equal(8080, uri.Port);
    }

    [Theory]
    [InlineData("example.com")]
    [InlineData("bilibili.com/video/BV1xx411c7mD")]
    [InlineData("www.baidu.com/s?wd=aurora")]
    public void PublicHostsKeepHttps(string raw)
    {
        var uri = UrlResolver.Resolve(raw);
        Assert.NotNull(uri);
        Assert.Equal("https", uri!.Scheme);
    }

    [Theory]
    [InlineData("999.1.1.1")]
    [InlineData("1.2.3")]
    public void NonIntranetLookalikesKeepHttps(string raw)
    {
        var uri = UrlResolver.Resolve(raw);
        Assert.NotNull(uri);
        Assert.Equal("https", uri!.Scheme);
    }

    [Fact]
    public void PlainTextStillSearches()
    {
        var uri = UrlResolver.Resolve("失败是成功之母");
        Assert.NotNull(uri);
        Assert.Equal("https", uri!.Scheme);
        Assert.Contains("baidu.com/s?wd=", uri.AbsoluteUri);
    }

    [Theory]
    [InlineData("aurora://settings", "aurora://settings")]
    [InlineData("aurora://settings/", "aurora://settings")]
    [InlineData("aurora://settings/appearance", "aurora://settings")]
    [InlineData("aurora://settings/passwords", "aurora://settings/passwords")]
    [InlineData("aurora://settings/password", "aurora://settings/password")]
    [InlineData("aurora://settings?section=ai", "aurora://settings/ai")]
    [InlineData("aurora://start/", "aurora://start/")]
    public void ShellPagesNormalize(string raw, string expected)
    {
        Assert.Equal(expected, UrlResolver.NormalizeShellPage(new Uri(raw)));
    }

    [Fact]
    public void ShellPageRejectsRealUrlsAndKernelPages()
    {
        Assert.Null(UrlResolver.NormalizeShellPage(new Uri("https://example.com/")));
        Assert.Null(UrlResolver.NormalizeShellPage(new Uri("aurora://kernel?page=lab")));
        Assert.False(UrlResolver.TryGetShellPageUrl("https://bilibili.com", out _));
        Assert.False(UrlResolver.TryGetShellPageUrl("哔哩哔哩", out _));
    }

    [Fact]
    public void ShellPageRejectsPortUserInfoAndFragment()
    {
        Assert.Null(UrlResolver.NormalizeShellPage(new Uri("aurora://settings:8443/passwords")));
        Assert.Null(UrlResolver.NormalizeShellPage(new Uri("aurora://user@settings/passwords")));
        Assert.Null(UrlResolver.NormalizeShellPage(new Uri("aurora://settings/password#x")));
    }

    [Fact]
    public void ShellPageRejectsInvalidSection()
    {
        Assert.Equal("aurora://settings", UrlResolver.NormalizeShellPage(new Uri("aurora://settings/...")));
        Assert.Equal("aurora://settings", UrlResolver.NormalizeShellPage(new Uri("aurora://settings/a b")));
    }

    [Fact]
    public void TryGetShellPageUrlReturnsCanonicalUri()
    {
        Assert.True(UrlResolver.TryGetShellPageUrl(" aurora://settings/password ", out var settings));
        Assert.Equal("aurora://settings/password", settings.AbsoluteUri);
        Assert.True(UrlResolver.TryGetShellPageUrl("aurora://start/", out var start));
        Assert.Equal("aurora://start/", start.AbsoluteUri);
    }
}
