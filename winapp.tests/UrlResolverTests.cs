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
}
