using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Uri = System.Uri;

namespace Aurora.Windows;

public sealed class BrowserTab : INotifyPropertyChanged, IDisposable
{
    private static readonly HttpClient HttpClient = new() { Timeout = TimeSpan.FromSeconds(20) };
    private readonly MainWindow owner;
    private readonly WebView2 webView = new();
    private string? lastRequestedUrl;
    private bool showingErrorPage;
    private bool loadingErrorPage;
    private bool isActive;
    private bool isLoading;
    private double progress;
    private double zoomFactor = 1.0;
    private string title = "新标签页";
    private ImageSource? favicon;
    private bool isSuspended;
    private string? kernelTargetUrl;
    private KernelNavigationState? kernelState;
    private bool showingCrashPage;
    /// <summary>
    /// 当前标签正在显示的外壳内置页面（aurora://start/ 或 aurora://settings[/分类]）。
    /// 设置页与起始页在 WebView 里都只是 aurora.local 上的 index.html，地址栏必须显示这个地址，
    /// 否则会出现“页面已经是设置页、地址栏还停在上一个网站”的错位。
    /// </summary>
    private string? shellPageUrl;

    /// <summary>标签身份，用于崩溃恢复计数。</summary>
    public string Id { get; } = Guid.NewGuid().ToString("N");

    /// <summary>最近一次被激活的时间，用于后台标签休眠时按"最近使用"排序保留活动标签。</summary>
    public DateTime ActivatedAt { get; set; } = DateTime.UtcNow;

    public bool IsSuspended => isSuspended;

    public BrowserTab(MainWindow owner, AuroraPageKind kind)
    {
        this.owner = owner;
        Kind = kind;
        webView.DefaultBackgroundColor = ThemeManager.IsDark
            ? System.Drawing.Color.FromArgb(0x17, 0x1B, 0x22)
            : System.Drawing.Color.White;
    }

    public WebView2 WebView => webView;
    public AuroraPageKind Kind { get; }

    public bool IsStartPage => Kind == AuroraPageKind.Start;
    public bool IsKernelPage => Kind == AuroraPageKind.Kernel;

    /// <summary>当前是否显示内置设置页（aurora://settings…）。</summary>
    public bool IsSettingsPage => shellPageUrl is not null
        && shellPageUrl.StartsWith("aurora://settings", StringComparison.OrdinalIgnoreCase);

    /// <summary>外壳内置页面的规范化地址；显示真实网页时为 null。</summary>
    public string? ShellPageUrl => shellPageUrl;

    public bool IsActive
    {
        get => isActive;
        set => SetProperty(ref isActive, value);
    }

    public bool IsLoading
    {
        get => isLoading;
        private set => SetProperty(ref isLoading, value);
    }

    public double Progress
    {
        get => progress;
        private set => SetProperty(ref progress, value);
    }

    public bool CanGoBack => IsKernelPage
        ? kernelState?.CanGoBack == true
        : webView.CoreWebView2?.CanGoBack == true;
    public bool CanGoForward => IsKernelPage
        ? kernelState?.CanGoForward == true
        : webView.CoreWebView2?.CanGoForward == true;
    public double ZoomFactor => zoomFactor;

    /// <summary>内核页正在渲染的真实 http(s) 地址；内置示例页为 null。</summary>
    public string? KernelTargetUrl => kernelTargetUrl;

    /// <summary>内核页通过 historySync 上报的导航状态。</summary>
    public KernelNavigationState? KernelState => kernelState;

    public string Title
    {
        get => title;
        private set => SetProperty(ref title, value);
    }

    public ImageSource? Favicon
    {
        get => favicon;
        private set => SetProperty(ref favicon, value);
    }

    public string DisplayUrl
    {
        get
        {
            // 内置页面显示自己的 aurora:// 地址；起始页保持空地址栏（与 Chrome 的新标签页一致）。
            if (shellPageUrl is { Length: > 0 })
                return IsSettingsPage ? shellPageUrl! : "";
            // 内核页优先展示真实网址，掩盖底层的 aurora.local 包装地址。
            if (IsKernelPage && !string.IsNullOrEmpty(kernelTargetUrl))
                return kernelTargetUrl!;
            if (showingErrorPage)
                return lastRequestedUrl ?? "";
            if (webView.CoreWebView2?.Source is { } source)
                return source;
            return lastRequestedUrl ?? "";
        }
    }

    public string SessionUrl
    {
        get
        {
            if (shellPageUrl is { Length: > 0 })
                return shellPageUrl;
            if (IsStartPage)
                return "aurora://start/";
            if (IsKernelPage)
            {
                if (!string.IsNullOrEmpty(kernelTargetUrl))
                    return "aurora://kernel?url=" + Uri.EscapeDataString(kernelTargetUrl!);
                return lastRequestedUrl ?? "aurora://kernel?page=" + UrlResolver.DefaultKernelPage;
            }
            return DisplayUrl;
        }
    }

    public event PropertyChangedEventHandler? PropertyChanged;
    public event EventHandler? Changed;
    public event EventHandler? Finished;

    public async Task InitializeAsync(CoreWebView2Environment environment)
    {
        await webView.EnsureCoreWebView2Async(environment);
        var core = webView.CoreWebView2;
        core.Settings.IsScriptEnabled = true;
        core.Settings.AreDefaultScriptDialogsEnabled = true;
        core.Settings.AreDefaultContextMenusEnabled = true;
        core.Settings.AreDevToolsEnabled = true;
        core.Settings.IsStatusBarEnabled = true;
        core.Settings.IsBuiltInErrorPageEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        // 不再硬编码过时的 Chrome/124：UA 跟随 WebView2 实际内核版本，末尾附加 Aurora 标识，
        // 原生下载与 fetch 桥共用同一 UA，保证页面内外一致。
        var versionMatch = System.Text.RegularExpressions.Regex.Match(
            environment.BrowserVersionString ?? "", @"\d+(\.\d+)+");
        var chromeVersion = versionMatch.Success ? versionMatch.Value : "124.0.0.0";
        core.Settings.UserAgent =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/" + chromeVersion + " Safari/537.36 Aurora/1.0";
        DownloadManager.UserAgent = core.Settings.UserAgent;
        core.SetVirtualHostNameToFolderMapping("aurora.local", owner.WebDirectory,
            CoreWebView2HostResourceAccessKind.Allow);

        if (Kind != AuroraPageKind.Web)
        {
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Scripts.PlatformBridge());
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Scripts.ShellTheme(ThemeManager.IsDark));
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Scripts.HideChrome());
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Scripts.FetchBridge);
            // 内核页也需要外壳桥：urlSync/historySync/openExternal 均由它上报。
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Scripts.ShellBridge);
            // 密码库载荷由外壳 DPAPI 解密后注入，页面无需直接接触加密文件。
            await core.AddScriptToExecuteOnDocumentCreatedAsync(PasswordVaultStore.BuildInjectionScript());
            if (Kind != AuroraPageKind.Start)
            {
                await core.AddScriptToExecuteOnDocumentCreatedAsync(Scripts.KernelMode);
                await core.AddScriptToExecuteOnDocumentCreatedAsync(Scripts.SerializeDom);
            }
        }

        core.NavigationStarting += Core_NavigationStarting;
        core.SourceChanged += Core_SourceChanged;
        core.ContentLoading += Core_ContentLoading;
        core.HistoryChanged += Core_HistoryChanged;
        core.DocumentTitleChanged += Core_DocumentTitleChanged;
        core.NavigationCompleted += Core_NavigationCompleted;
        core.NewWindowRequested += Core_NewWindowRequested;
        core.DownloadStarting += Core_DownloadStarting;
        core.WebMessageReceived += Core_WebMessageReceived;
        core.PermissionRequested += Core_PermissionRequested;
        core.ProcessFailed += Core_ProcessFailed;
        webView.KeyDown += WebView_KeyDown;

        await ApplyShellThemeAsync(ThemeManager.IsDark);
    }

    /// <summary>
    /// 主题联动：通过 CDP 模拟 prefers-color-scheme——只有自身支持深浅色切换的网站会跟随，
    /// 不支持的网站保持原样（不做任何强制反色）；Aurora 自有页面额外调用 AuroraSetTheme。
    /// </summary>
    public async Task ApplyShellThemeAsync(bool dark)
    {
        if (webView.CoreWebView2 is not { } core)
            return;
        var value = dark ? "dark" : "light";
        webView.DefaultBackgroundColor = dark
            ? System.Drawing.Color.FromArgb(0x17, 0x1B, 0x22)
            : System.Drawing.Color.White;
        try
        {
            await core.CallDevToolsProtocolMethodAsync("Emulation.setEmulatedMedia",
                "{\"features\":[{\"name\":\"prefers-color-scheme\",\"value\":\"" + value + "\"}]}");
        }
        catch (Exception ex)
        {
            System.Diagnostics.Debug.WriteLine("setEmulatedMedia failed: " + ex.Message);
        }
        if (Kind != AuroraPageKind.Web)
            await core.ExecuteScriptAsync("window.AuroraSetTheme && AuroraSetTheme('" + value + "');");
    }

    public void Navigate(Uri uri)
    {
        EnsureResumed();
        if (uri.Scheme is "http" or "https" && DownloadManager.IsLikelyDownload(uri))
        {
            _ = DownloadDirectly(uri);
            return;
        }

        showingErrorPage = false;
        showingCrashPage = false;
        Favicon = null;
        shellPageUrl = UrlResolver.NormalizeShellPage(uri);
        if (IsKernelPage)
        {
            // 与 macOS 一致：真实 http(s) 地址统一包装成 aurora://kernel?url=...，
            // 由自研内核渲染，而不是让 WebView2 直接加载远程页面。
            if (uri.Scheme is "http" or "https")
            {
                kernelTargetUrl = uri.AbsoluteUri;
                uri = UrlResolver.KernelUrl(uri) ?? uri;
            }
            else
            {
                kernelTargetUrl = UrlResolver.KernelTarget(uri);
            }
            kernelState = null;
            Title = string.IsNullOrEmpty(kernelTargetUrl) ? "内核演示" : "加载中…";
        }
        else
        {
            kernelTargetUrl = null;
            Title = IsSettingsPage ? "设置" : Kind == AuroraPageKind.Start ? "新标签页" : "加载中…";
        }
        lastRequestedUrl = uri.AbsoluteUri;
        NotifyChanged();
        webView.CoreWebView2.Navigate(UrlResolver.ToWebUri(uri).AbsoluteUri);
    }

    public void Reload()
    {
        EnsureResumed();
        if (showingCrashPage || showingErrorPage)
        {
            var target = SessionUrl;
            if (Uri.TryCreate(target, UriKind.Absolute, out var recoverUri))
            {
                Navigate(recoverUri);
                return;
            }
        }
        showingErrorPage = false;
        if (IsKernelPage)
        {
            _ = RunKernelCommandAsync("reload");
            return;
        }
        webView.CoreWebView2.Reload();
    }

    public void GoBack()
    {
        EnsureResumed();
        if (IsKernelPage)
        {
            _ = RunKernelCommandAsync("goBack");
            return;
        }
        webView.CoreWebView2?.GoBack();
    }

    public void GoForward()
    {
        EnsureResumed();
        if (IsKernelPage)
        {
            _ = RunKernelCommandAsync("goForward");
            return;
        }
        webView.CoreWebView2?.GoForward();
    }

    /// <summary>内核页的导航由页面内引擎维护，外壳只下达命令；引擎缺失时退回宿主页刷新。</summary>
    private async Task RunKernelCommandAsync(string command)
    {
        if (webView.CoreWebView2 is not { } core)
            return;
        try
        {
            var script = "(function(){var e=window.AuroraApp&&AuroraApp.engine;" +
                         "if(!e||typeof e." + command + "!=='function')return false;" +
                         "try{e." + command + "();}catch(err){return false;}return true;})()";
            var result = await core.ExecuteScriptAsync(script);
            if (!string.Equals(result, "true", StringComparison.OrdinalIgnoreCase))
                core.Reload();
        }
        catch (InvalidOperationException)
        {
            // WebView 已销毁或页面正在切换，忽略；下一次导航会重建状态。
        }
    }

    /// <summary>崩溃恢复：渲染进程重建后重新加载当前内核目标；首次失败时退避重试。</summary>
    public void RecoverAfterCrash()
    {
        if (isSuspended)
            return;
        showingCrashPage = false;
        var target = SessionUrl;
        if (Uri.TryCreate(target, UriKind.Absolute, out var uri))
            Navigate(uri);
        else
            webView.CoreWebView2?.Reload();
    }

    /// <summary>连续崩溃达到熔断阈值后的静态崩溃页。重试按钮由外壳处理，避免无限自动重启。</summary>
    public void ShowCrashPage()
    {
        if (webView.CoreWebView2 is not { } core)
            return;
        showingCrashPage = true;
        showingErrorPage = false;
        kernelState = null;
        Title = "页面已停止响应";
        NotifyChanged();
        core.NavigateToString("""
            <!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
            <style>
              body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
                font-family:"Microsoft YaHei UI",sans-serif;background:#f5f7f9;color:#242a35}
              .box{max-width:420px;padding:32px;text-align:center}
              h1{font-size:18px;margin:0 0 12px}
              p{font-size:13px;color:#5b6472;line-height:1.6;margin:0 0 20px}
              button{font-size:13px;padding:8px 22px;border:0;border-radius:8px;background:#2f6fed;color:#fff;cursor:pointer}
            </style></head><body><div class="box">
              <h1>这个页面连续崩溃，已停止自动恢复</h1>
              <p>Aurora 已保存当前地址。你可以重试，或关闭此标签页。</p>
              <button onclick="window.chrome.webview.postMessage({action:'retry'})">重新加载</button>
            </div></body></html>
            """);
    }

    public bool IsShowingCrashPage => showingCrashPage;
    public void OpenDevTools() => webView.CoreWebView2?.OpenDevToolsWindow();

    public async Task FindAsync(string query)
    {
        if (string.IsNullOrWhiteSpace(query))
            return;
        EnsureResumed();
        var script = $"window.find({JsonSerializer.Serialize(query)}, false, false, true, false, true, false);";
        await webView.CoreWebView2.ExecuteScriptAsync(script);
    }

    public async Task SetZoomAsync(double factor)
    {
        EnsureResumed();
        zoomFactor = Math.Clamp(factor, 0.3, 3.0);
        var script = $"document.documentElement.style.zoom='{zoomFactor.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)}';";
        await webView.CoreWebView2.ExecuteScriptAsync(script);
    }

    public async Task ResetZoomAsync()
    {
        EnsureResumed();
        zoomFactor = 1.0;
        await webView.CoreWebView2.ExecuteScriptAsync("document.documentElement.style.zoom='1';");
    }

    /* ---------------- 后台标签休眠 / 内存回收 ----------------
       对标 macOS 版 fc39bc0：非活动标签挂起渲染进程以降低内存占用，
       切回时即时恢复。WebView2 的 Suspend/Resume 保留页面状态与滚动位置，
       无需像 mac 那样销毁 WKWebView 再重建。 */

    /// <summary>尝试挂起该标签的渲染进程；正在加载或已挂起时跳过并返回 false。</summary>
    public async Task<bool> TrySuspendAsync()
    {
        if (isSuspended || IsLoading || webView.CoreWebView2 is not { } core)
            return false;
        try
        {
            var ok = await core.TrySuspendAsync();
            isSuspended = ok;
            return ok;
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            return false;
        }
    }

    /// <summary>恢复已挂起的标签（同步调用，切回活动标签前执行）。</summary>
    public void Resume()
    {
        if (!isSuspended)
            return;
        try
        {
            webView.CoreWebView2?.Resume();
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
        }
        isSuspended = false;
    }

    /// <summary>任何用户交互（导航、重载、前进后退、查找、缩放）前先解除挂起。</summary>
    private void EnsureResumed()
    {
        if (isSuspended)
            Resume();
    }

    private async Task DownloadDirectly(Uri uri)
    {
        try
        {
            owner.ShowToast("正在下载：" + Path.GetFileName(uri.LocalPath));
            await DownloadManager.DownloadAsync(uri, owner.ShowToast);
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or UnauthorizedAccessException or TaskCanceledException)
        {
            owner.ShowToast("下载失败：" + ex.Message);
        }
    }

    private void Core_NavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (loadingErrorPage)
        {
            loadingErrorPage = false;
            return;
        }
        showingErrorPage = false;
        if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri)
            && uri.Scheme is "mailto" or "tel" or "ms-settings" or "ms-windows-store")
        {
            e.Cancel = true;
            OpenExternal(uri);
            return;
        }

        IsLoading = true;
        Progress = 0;
        if (uri?.Scheme is "http" or "https" && uri.Host != "aurora.local")
            lastRequestedUrl = e.Uri;
        NotifyChanged();
    }

    private void Core_SourceChanged(object? sender, CoreWebView2SourceChangedEventArgs e)
    {
        if (!showingErrorPage)
            NotifyChanged();
    }

    private void Core_ContentLoading(object? sender, CoreWebView2ContentLoadingEventArgs e)
    {
        IsLoading = true;
        if (Progress < 0.15)
            Progress = 0.15;
        NotifyChanged();
        if (Math.Abs(zoomFactor - 1.0) > 0.001)
            _ = SetZoomAsync(zoomFactor);
    }

    private void Core_HistoryChanged(object? sender, object e)
    {
        OnPropertyChanged(nameof(CanGoBack));
        OnPropertyChanged(nameof(CanGoForward));
        NotifyChanged();
    }

    private void Core_DocumentTitleChanged(object? sender, object e)
    {
        var raw = webView.CoreWebView2.DocumentTitle?.Trim();
        if (IsSettingsPage)
            Title = "设置";
        else if (IsStartPage)
            Title = "新标签页";
        else if (IsKernelPage)
            Title = !string.IsNullOrWhiteSpace(kernelState?.Title)
                ? kernelState!.Title!
                : string.IsNullOrEmpty(kernelTargetUrl) ? "内核演示" : "加载中…";
        else if (showingErrorPage)
            Title = "无法打开这个页面";
        else if (!string.IsNullOrWhiteSpace(raw))
            Title = raw;
        else if (webView.CoreWebView2.Source is { } source && Uri.TryCreate(source, UriKind.Absolute, out var uri))
            Title = uri.Host;
        NotifyChanged();
    }

    private void Core_NavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        IsLoading = false;
        Progress = e.IsSuccess ? 1 : 0;
        if (e.IsSuccess && showingErrorPage)
            loadingErrorPage = false;
        if (!e.IsSuccess && !showingErrorPage)
            ShowErrorPage(e.WebErrorStatus.ToString());
        NotifyChanged();
        if (e.IsSuccess)
        {
            if (!showingCrashPage)
                owner.NotifyTabNavigationSucceeded(this);
            Finished?.Invoke(this, EventArgs.Empty);
        }
        if (e.IsSuccess && Kind == AuroraPageKind.Web)
            _ = FetchFaviconAsync();
        // 内核页的宿主是 aurora.local，真实站点图标只能按目标源抓取。
        if (e.IsSuccess && IsKernelPage && !string.IsNullOrEmpty(kernelTargetUrl))
            _ = FetchFaviconAsync(kernelTargetUrl);
    }

    private async Task FetchFaviconAsync(string? fallbackPageUrl = null)
    {
        try
        {
            const string script =
                "(() => { try { const l = document.querySelector('link[rel~=\"icon\"], link[rel=\"shortcut icon\"]'); return l && l.href ? l.href : ''; } catch (e) { return ''; } })()";
            var raw = await webView.CoreWebView2.ExecuteScriptAsync(script);
            var href = JsonSerializer.Deserialize<string>(raw) ?? "";
            if (string.IsNullOrWhiteSpace(href)
                && Uri.TryCreate(fallbackPageUrl ?? webView.CoreWebView2.Source, UriKind.Absolute, out var pageUri))
                href = pageUri.GetLeftPart(UriPartial.Authority) + "/favicon.ico";
            if (!Uri.TryCreate(href, UriKind.Absolute, out var iconUri) || iconUri.Scheme is not ("http" or "https"))
                return;
            using var response = await HttpClient.GetAsync(iconUri);
            if (!response.IsSuccessStatusCode)
                return;
            var data = await response.Content.ReadAsByteArrayAsync();
            if (data.Length is 0 or > 512 * 1024)
                return;
            var image = new BitmapImage();
            using (var stream = new MemoryStream(data))
            {
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.StreamSource = stream;
                image.EndInit();
            }
            image.Freeze();
            await Application.Current.Dispatcher.BeginInvoke(() => Favicon = image);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException
            or NotSupportedException or InvalidOperationException or System.Text.Json.JsonException or UriFormatException)
        {
        }
    }

    private void ShowErrorPage(string message)
    {
        showingErrorPage = true;
        loadingErrorPage = true;
        var failedUrl = lastRequestedUrl ?? "";
        var html = $$"""
            <!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
            <style>
            body{margin:0;font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:#f7f8fa;color:#1f2430}
            .wrap{max-width:560px;margin:12vh auto;padding:0 24px}h1{font-size:22px;margin:0 0 12px}
            p{color:#5b6472;line-height:1.7;margin:6px 0}code{background:#eef1f4;padding:2px 6px;border-radius:4px;word-break:break-all}
            </style></head><body><div class="wrap"><h1>无法打开这个页面</h1>
            <p><code>{{WebUtility.HtmlEncode(failedUrl)}}</code></p><p>{{WebUtility.HtmlEncode(message)}}</p>
            <p>请检查网络连接，或稍后重试。</p></div></body></html>
            """;
        webView.CoreWebView2.NavigateToString(html);
    }

    private void Core_NewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri))
            _ = owner.CreateTabAsync(uri);
    }

    private void Core_DownloadStarting(object? sender, CoreWebView2DownloadStartingEventArgs e)
    {
        var operation = e.DownloadOperation;
        var suggestedName = Path.GetFileName(e.ResultFilePath);
        if (string.IsNullOrWhiteSpace(suggestedName) && Uri.TryCreate(operation.Uri, UriKind.Absolute, out var downloadUri))
            suggestedName = Path.GetFileName(downloadUri.LocalPath);
        e.ResultFilePath = DownloadManager.GetUniquePath(suggestedName);
        operation.StateChanged += (_, _) =>
        {
            if (operation.State == CoreWebView2DownloadState.Completed)
                owner.ShowToast("已下载：" + Path.GetFileName(e.ResultFilePath));
            else if (operation.State == CoreWebView2DownloadState.Interrupted)
                owner.ShowToast("下载失败");
        };
    }

    private bool IsTrustedAuroraMessage(CoreWebView2 core, CoreWebView2WebMessageReceivedEventArgs e)
    {
        return Kind != AuroraPageKind.Web
            && Uri.TryCreate(e.Source, UriKind.Absolute, out var source)
            && Uri.TryCreate(core.Source, UriKind.Absolute, out var topLevel)
            && source == topLevel
            && source.Scheme == Uri.UriSchemeHttps
            && source.Host.Equals("aurora.local", StringComparison.OrdinalIgnoreCase);
    }

    private void Core_WebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var core = (CoreWebView2)sender!;
        var message = e.WebMessageAsJson;
        try
        {
            using var document = JsonDocument.Parse(message);
            var root = document.RootElement;
            if (!root.TryGetProperty("action", out var actionElement))
                return;
            var action = actionElement.GetString();
            // 崩溃页是外壳生成的静态页面（about:blank 来源），只接受重试动作。
            if (showingCrashPage)
            {
                if (action == "retry")
                    owner.RetryTabAfterCrash(this);
                return;
            }
            if (!IsTrustedAuroraMessage(core, e)) return;
            if (action is not ("navigate" or "fetch" or "font" or "history" or "openExternal" or "theme"
                or "urlSync" or "historySync" or "fallback" or "vaultSave" or "startup"))
                return;
            var id = root.TryGetProperty("id", out var idElement) ? idElement.GetString() : null;
            var url = root.TryGetProperty("url", out var urlElement) ? urlElement.GetString() : null;
            if (action == "navigate" && root.TryGetProperty("text", out var textElement))
                owner.NavigateFromOmnibox(textElement.GetString() ?? "");
            else if (action == "fetch" && id is not null && Uri.TryCreate(url, UriKind.Absolute, out var fetchUri))
            {
                var method = root.TryGetProperty("method", out var methodElement) ? methodElement.GetString() : null;
                string? body = root.TryGetProperty("body", out var bodyElement)
                               && bodyElement.ValueKind == JsonValueKind.String ? bodyElement.GetString() : null;
                Dictionary<string, string>? headers = null;
                if (root.TryGetProperty("headers", out var headersElement) && headersElement.ValueKind == JsonValueKind.Object)
                {
                    headers = [];
                    foreach (var property in headersElement.EnumerateObject())
                        if (property.Value.ValueKind == JsonValueKind.String)
                            headers[property.Name] = property.Value.GetString() ?? "";
                }
                _ = FetchAsync(id, fetchUri, method, headers, body, false);
            }
            else if (action == "font" && id is not null && Uri.TryCreate(url, UriKind.Absolute, out var fontUri))
                _ = FetchAsync(id, fontUri, null, null, null, true);
            else if (action == "history")
                _ = ReplyHistoryAsync(core);
            else if (action == "urlSync")
            {
                // 内置页面（起始页 / 设置页切换分类）上报 aurora:// 地址；内核页上报真实 http(s) 地址。
                if (UrlResolver.TryGetShellPageUrl(url, out _))
                {
                    shellPageUrl = UrlResolver.NormalizeShellPage(new Uri(url!));
                    kernelTargetUrl = null;
                    Title = IsSettingsPage ? "设置" : "新标签页";
                    NotifyChanged();
                }
                else if (!string.IsNullOrWhiteSpace(url) && Uri.TryCreate(url, UriKind.Absolute, out var syncedUri)
                    && syncedUri.Scheme is "http" or "https")
                {
                    shellPageUrl = null;
                    kernelTargetUrl = syncedUri.AbsoluteUri;
                    NotifyChanged();
                }
            }
            else if (action == "historySync")
            {
                if (root.TryGetProperty("state", out var stateElement) && stateElement.ValueKind == JsonValueKind.Object)
                    ApplyKernelState(stateElement);
            }
            else if (action == "fallback")
            {
                // 与 macOS 行为一致：不再回退到 WebView2，由内核页自身的提示条告知用户。
                System.Diagnostics.Debug.WriteLine("[Aurora] kernel fallback suppressed: " + url);
            }
            else if (action == "openExternal")
            {
                var mode = root.TryGetProperty("mode", out var modeElement) ? modeElement.GetString() : null;
                if (id is not null)
                    _ = OpenUpdateExternalAsync(core, id, url);
                else
                    owner.HandleExternalOpen(url, mode);
            }
            else if (action == "vaultSave")
            {
                var json = root.TryGetProperty("json", out var jsonElement) ? jsonElement.GetString() : null;
                if (!string.IsNullOrEmpty(json) && !PasswordVaultStore.SaveJson(json))
                    System.Diagnostics.Debug.WriteLine("[Aurora] vault save failed");
            }
            else if (action == "startup")
            {
                // 设置里的“启动时恢复上次的标签页”由页面决定，外壳负责持久化并在下次启动时执行。
                var restore = root.TryGetProperty("restore", out var restoreElement)
                              && restoreElement.ValueKind == JsonValueKind.True;
                owner.SetRestoreTabs(restore);
            }
            else if (action == "theme")
            {
                var theme = root.TryGetProperty("theme", out var themeElement) ? themeElement.GetString() : null;
                owner.ApplyWebTheme(theme);
            }
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or KeyNotFoundException)
        {
        }
    }

    /// <summary>接收内核页的 historySync：标题、前进后退可用性、加载状态与真实地址。</summary>
    private void ApplyKernelState(JsonElement state)
    {
        static string? Text(JsonElement element, string name) =>
            element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
                ? value.GetString()
                : null;
        static bool Flag(JsonElement element, string name) =>
            element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True;

        var url = Text(state, "url");
        var title = Text(state, "title");
        var loading = Flag(state, "loading");
        kernelState = new KernelNavigationState(
            url, title, Flag(state, "canGoBack"), Flag(state, "canGoForward"), loading, Flag(state, "failed"));
        if (!string.IsNullOrWhiteSpace(url) && Uri.TryCreate(url, UriKind.Absolute, out var kernelUrl)
            && kernelUrl.Scheme is "http" or "https")
            kernelTargetUrl = url;
        if (!IsStartPage && !showingErrorPage)
        {
            if (!string.IsNullOrWhiteSpace(title))
                Title = title!;
            else if (string.IsNullOrEmpty(kernelTargetUrl))
                Title = "内核演示";
        }
        IsLoading = loading;
        OnPropertyChanged(nameof(CanGoBack));
        OnPropertyChanged(nameof(CanGoForward));
        NotifyChanged();
    }

    private async Task OpenUpdateExternalAsync(CoreWebView2 core, string id, string? url)
    {
        object payload;
        if (Kind == AuroraPageKind.Web || url != Scripts.UpdateDownloadUrl)
        {
            payload = new { ok = false, error = "invalid URL" };
        }
        else
        {
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(Scripts.UpdateDownloadUrl)
                {
                    UseShellExecute = true
                });
                payload = new { ok = true, error = (string?)null };
            }
            catch (Exception ex) when (ex is Win32Exception or InvalidOperationException)
            {
                payload = new { ok = false, error = "unable to open browser" };
            }
        }
        try
        {
            var json = JsonSerializer.Serialize(payload);
            await core.ExecuteScriptAsync($"window.__auroraOpenExternalResolve && __auroraOpenExternalResolve({JsonSerializer.Serialize(id)}, {json});");
        }
        catch (InvalidOperationException)
        {
            // 页面可能已在原生调用期间关闭。
        }
    }

    /// 回应起始页的历史查询：外壳 HistoryStore 按访问次数取前六名。
    private static async Task ReplyHistoryAsync(CoreWebView2 core)
    {
        var list = HistoryStore.TopByVisits(6).Select(item => new
        {
            url = item.Url,
            title = item.Title,
            visits = Math.Max(1, item.Visits),
            time = new DateTimeOffset(item.LastVisit).ToUnixTimeMilliseconds()
        }).ToList();
        var json = JsonSerializer.Serialize(list);
        await core.ExecuteScriptAsync("window.__auroraHistoryCb && __auroraHistoryCb(" + json + ");");
    }

    // 定位权限只对 Aurora 自有页面自动放行（起始页天气），第三方站点保持默认询问。
    private void Core_PermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        if (e.PermissionKind == CoreWebView2PermissionKind.Geolocation && Kind != AuroraPageKind.Web)
            e.State = CoreWebView2PermissionState.Allow;
    }

    private async Task FetchAsync(string id, Uri uri, string? method, Dictionary<string, string>? headers, string? body, bool binary)
    {
        Dictionary<string, object?> payload = new();
        try
        {
            using var request = new HttpRequestMessage(
                string.IsNullOrEmpty(method) ? HttpMethod.Get : new HttpMethod(method), uri);
            request.Headers.UserAgent.ParseAdd(DownloadManager.UserAgent);
            request.Headers.Accept.ParseAdd(binary ? "*/*" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
            request.Headers.AcceptLanguage.ParseAdd("zh-CN,zh;q=0.9,en;q=0.8");
            string? contentType = null;
            if (headers is not null)
            {
                foreach (var (name, value) in headers)
                {
                    if (name.Equals("Content-Type", StringComparison.OrdinalIgnoreCase))
                    {
                        contentType = value;
                        continue;
                    }
                    if (name.Equals("User-Agent", StringComparison.OrdinalIgnoreCase))
                    {
                        request.Headers.UserAgent.Clear();
                        request.Headers.UserAgent.ParseAdd(value);
                        continue;
                    }
                    if (name.Equals("Accept", StringComparison.OrdinalIgnoreCase))
                    {
                        request.Headers.Accept.Clear();
                        request.Headers.Accept.ParseAdd(value);
                        continue;
                    }
                    if (name.Equals("Accept-Language", StringComparison.OrdinalIgnoreCase))
                    {
                        request.Headers.AcceptLanguage.Clear();
                        request.Headers.AcceptLanguage.ParseAdd(value);
                        continue;
                    }
                    request.Headers.TryAddWithoutValidation(name, value);
                }
            }
            if (body is not null)
            {
                try
                {
                    request.Content = new StringContent(body, Encoding.UTF8, contentType ?? "text/plain;charset=UTF-8");
                }
                catch (FormatException)
                {
                    request.Content = new StringContent(body, Encoding.UTF8);
                }
            }
            using var response = await HttpClient.SendAsync(request);
            var data = await response.Content.ReadAsByteArrayAsync();
            payload["status"] = (int)response.StatusCode;
            payload["url"] = response.RequestMessage?.RequestUri?.AbsoluteUri ?? uri.AbsoluteUri;
            payload["redirected"] = payload["url"] as string != uri.AbsoluteUri;
            if (binary)
            {
                payload["base64"] = Convert.ToBase64String(data);
            }
            else
            {
                string? charset = null;
                if (response.Content.Headers.ContentType?.Parameters is { } parameters)
                    charset = parameters.FirstOrDefault(p => p.Name.Equals("charset", StringComparison.OrdinalIgnoreCase))?.Value;
                payload["text"] = DecodeText(data, charset);
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException)
        {
            payload["error"] = ex.Message;
        }

        var json = JsonSerializer.Serialize(payload);
        var resolver = binary ? "__auroraFontResolve" : "__auroraNativeFetchResolve";
        var script = $"window.{resolver}({JsonSerializer.Serialize(id)}, {json});";
        await webView.CoreWebView2.ExecuteScriptAsync(script);
    }

    private static string DecodeText(byte[] data, string? charset = null)
    {
        if (!string.IsNullOrWhiteSpace(charset))
        {
            try
            {
                return Encoding.GetEncoding(charset.Trim().Trim('"')).GetString(data);
            }
            catch (ArgumentException)
            {
            }
        }
        try
        {
            return new UTF8Encoding(false, true).GetString(data);
        }
        catch (DecoderFallbackException)
        {
            try
            {
                return Encoding.GetEncoding("GB18030").GetString(data);
            }
            catch (ArgumentException)
            {
                return Encoding.Latin1.GetString(data);
            }
        }
    }

    private void Core_ProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
            owner.HandleTabProcessFailure(this);
    }

    private void WebView_KeyDown(object sender, KeyEventArgs e)
    {
        var control = (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control;
        var alt = (Keyboard.Modifiers & ModifierKeys.Alt) == ModifierKeys.Alt;
        var shift = (Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift;

        if (e.Key == Key.F12 || (control && shift && e.Key == Key.I))
        {
            OpenDevTools();
            e.Handled = true;
        }
        else if (control && e.Key == Key.T)
        {
            _ = owner.NewTabAndFocusAsync();
            e.Handled = true;
        }
        else if (control && e.Key == Key.W)
        {
            owner.CloseActiveTab();
            e.Handled = true;
        }
        else if (control && e.Key == Key.L)
        {
            owner.FocusAddress();
            e.Handled = true;
        }
        else if ((control && e.Key == Key.R) || e.Key == Key.F5)
        {
            Reload();
            e.Handled = true;
        }
        else if (alt && e.Key == Key.Left)
        {
            GoBack();
            e.Handled = true;
        }
        else if (alt && e.Key == Key.Right)
        {
            GoForward();
            e.Handled = true;
        }
        else if (control && e.Key == Key.F)
        {
            owner.FindInPage();
            e.Handled = true;
        }
        else if (control && e.Key is Key.OemPlus or Key.Add)
        {
            _ = SetZoomAsync(ZoomFactor + 0.1);
            e.Handled = true;
        }
        else if (control && e.Key is Key.OemMinus or Key.Subtract)
        {
            _ = SetZoomAsync(ZoomFactor - 0.1);
            e.Handled = true;
        }
        else if (control && e.Key is Key.D0 or Key.NumPad0)
        {
            _ = ResetZoomAsync();
            e.Handled = true;
        }
    }

    private static void OpenExternal(Uri uri)
    {
        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(uri.AbsoluteUri)
            {
                UseShellExecute = true
            });
        }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
        }
    }

    private void NotifyChanged() => Changed?.Invoke(this, EventArgs.Empty);

    private bool SetProperty<T>(ref T field, T value, [CallerMemberName] string? propertyName = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value))
            return false;
        field = value;
        OnPropertyChanged(propertyName);
        return true;
    }

    private void OnPropertyChanged([CallerMemberName] string? propertyName = null) =>
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));

    public void Dispose()
    {
        webView.Dispose();
    }
}

/// <summary>内核页经 historySync 上报的导航状态。</summary>
public sealed record KernelNavigationState(
    string? Url,
    string? Title,
    bool CanGoBack,
    bool CanGoForward,
    bool Loading,
    bool Failed);
