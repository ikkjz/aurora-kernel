using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Uri = System.Uri;

namespace Aurora.Windows;

public partial class MainWindow : Window
{
    private readonly ObservableCollection<BrowserTab> tabs = [];
    private readonly DispatcherTimer sessionTimer = new() { Interval = TimeSpan.FromMilliseconds(800) };
    private readonly DispatcherTimer toastTimer = new() { Interval = TimeSpan.FromMilliseconds(2200) };
    private readonly DispatcherTimer metricsTimer = new() { Interval = TimeSpan.FromSeconds(3) };
    private readonly SessionSnapshot? initialSession;
    private readonly SystemMetrics systemMetrics = new();
    private readonly CrashRecoveryTracker crashTracker = new();
    private CoreWebView2Environment? environment;
    private BrowserTab? activeTab;
    private bool restoringSession;
    /// <summary>设置项：启动时是否恢复上次的标签页（由页面上报，持久化到会话文件）。</summary>
    private bool restoreTabs;
    private int navigationGeneration;

    private static readonly System.Windows.Media.SolidColorBrush SecureIconBrush =
        new(System.Windows.Media.Color.FromRgb(0x2A, 0x8A, 0x4B));
    private static readonly System.Windows.Media.SolidColorBrush InsecureIconBrush =
        new(System.Windows.Media.Color.FromRgb(0xB4, 0x6A, 0x00));
    private static readonly System.Windows.Media.SolidColorBrush MutedIconBrush =
        new(System.Windows.Media.Color.FromRgb(0x7C, 0x85, 0x94));

    private static readonly (string Key, string Label)[] PermissionLabels =
    [
        ("camera", "摄像头"), ("microphone", "麦克风"), ("geolocation", "定位"), ("notifications", "通知")
    ];

    /// <summary>
    /// 后台标签休眠预算：只保留活动标签与最近使用的若干标签为活动状态，其余挂起以回收内存。
    /// 对标 macOS 版：AURORA_HIBERNATION=0 关闭休眠；AURORA_LIVE_TABS=N 覆盖数量；默认 7。
    /// </summary>
    private static readonly int LiveTabLimit = ReadLiveTabLimit();

    private static int ReadLiveTabLimit()
    {
        var env = Environment.GetEnvironmentVariables();
        if (string.Equals(env["AURORA_HIBERNATION"] as string, "0", StringComparison.Ordinal))
            return int.MaxValue;
        var raw = env["AURORA_LIVE_TABS"] as string;
        return int.TryParse(raw, out var value) ? Math.Max(1, value) : 7;
    }

    public MainWindow()
    {
        InitializeComponent();
        DataContext = this;
        Title = "Aurora";
        initialSession = SessionStore.Load();
        RestoreWindowBounds(initialSession);
        metricsTimer.Tick += (_, _) => InjectMetrics();
        sessionTimer.Tick += (_, _) =>
        {
            sessionTimer.Stop();
            SaveSession();
        };
        toastTimer.Tick += (_, _) => Toast.Opacity = 0;
        ThemeManager.Changed += dark => _ = SyncTabsThemeAsync(dark);
    }

    public ObservableCollection<BrowserTab> Tabs => tabs;
    public ObservableCollection<HistoryEntry> Suggestions { get; } = [];
    public string WebDirectory => Path.Combine(AppContext.BaseDirectory, "web");

    public RelayCommand NewTabCommand { get; private set; } = null!;
    public RelayCommand CloseTabCommand { get; private set; } = null!;
    public RelayCommand FocusAddressCommand { get; private set; } = null!;
    public RelayCommand ReloadCommand { get; private set; } = null!;
    public RelayCommand BackCommand { get; private set; } = null!;
    public RelayCommand ForwardCommand { get; private set; } = null!;
    public RelayCommand FindCommand { get; private set; } = null!;
    public RelayCommand DevToolsCommand { get; private set; } = null!;
    public RelayCommand ZoomInCommand { get; private set; } = null!;
    public RelayCommand ZoomOutCommand { get; private set; } = null!;
    public RelayCommand ZoomResetCommand { get; private set; } = null!;

    private async void Window_Loaded(object sender, RoutedEventArgs e)
    {
        NewTabCommand = new RelayCommand(() => _ = CreateTabAsync());
        CloseTabCommand = new RelayCommand(CloseActiveTab);
        FocusAddressCommand = new RelayCommand(FocusAddress);
        ReloadCommand = new RelayCommand(() => activeTab?.Reload());
        BackCommand = new RelayCommand(() => activeTab?.GoBack());
        ForwardCommand = new RelayCommand(() => activeTab?.GoForward());
        FindCommand = new RelayCommand(FindInPage);
        DevToolsCommand = new RelayCommand(() => activeTab?.OpenDevTools());
        ZoomInCommand = new RelayCommand(() => _ = ZoomAsync(0.1));
        ZoomOutCommand = new RelayCommand(() => _ = ZoomAsync(-0.1));
        ZoomResetCommand = new RelayCommand(() => _ = activeTab?.ResetZoomAsync());

        try
        {
            var userDataFolder = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Aurora", "WebView2");
            environment = await CoreWebView2Environment.CreateAsync(null, userDataFolder);
            restoringSession = true;
            var snapshot = initialSession;
            if (snapshot is not null)
            {
                // 主题与窗口位置始终恢复；标签页只在用户打开「启动时恢复上次的标签页」后恢复，
                // 默认冷启动只显示起始页（需求：一打开看到的就是起始页）。
                ThemeManager.Apply(snapshot.DarkMode);
                UpdateThemeMenuItem();
                restoreTabs = snapshot.RestoreTabs;
                if (snapshot.RestoreTabs)
                {
                    BrowserTab? restoredActive = null;
                    for (var i = 0; i < snapshot.Urls.Count && i < 50; i++)
                    {
                        var uri = UrlResolver.Resolve(snapshot.Urls[i]);
                        if (uri is null)
                            continue;
                        var isActive = i == snapshot.ActiveIndex;
                        await CreateTabAsync(uri, isActive);
                        if (isActive)
                            restoredActive = tabs[^1];
                    }
                    if (restoredActive is null && tabs.Count > 0)
                        ActivateTab(tabs[Math.Clamp(snapshot.ActiveIndex, 0, tabs.Count - 1)]);
                }
            }
            restoringSession = false;
            if (tabs.Count == 0)
                await CreateTabAsync();
            metricsTimer.Start();
            InjectMetrics();
            if (App.SelfTest)
                _ = RunSelfTestAsync();
        }
        catch (Exception ex)
        {
            restoringSession = false;
            var detail = ex.Message;
            if (detail.IndexOf("WebView2", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                detail = "Aurora 需要 Microsoft Edge WebView2 Runtime 才能运行。\n" +
                         "请先安装运行时后重试：https://go.microsoft.com/fwlink/p/?LinkId=212470\n\n" +
                         detail;
            }
            MessageBox.Show(this, "Aurora 初始化失败：\n" + detail, "Aurora", MessageBoxButton.OK, MessageBoxImage.Error);
            Close();
        }
    }

    internal async Task<BrowserTab> CreateTabAsync(Uri? uri = null, bool activate = true)
    {
        if (environment is null)
            throw new InvalidOperationException("WebView2 尚未初始化");
        uri ??= new Uri("aurora://start/");
        var kind = UrlResolver.KindFor(uri);
        var tab = new BrowserTab(this, kind);
        tab.Changed += Tab_Changed;
        tab.Finished += (_, _) =>
        {
            ScheduleSessionSave();
            RecordHistory(tab);
        };
        ContentHost.Children.Add(tab.WebView);
        tabs.Add(tab);
        if (activate)
            ActivateTab(tab);
        try
        {
            await tab.InitializeAsync(environment);
            tab.Navigate(uri);
            return tab;
        }
        catch
        {
            tab.Changed -= Tab_Changed;
            ContentHost.Children.Remove(tab.WebView);
            tabs.Remove(tab);
            tab.Dispose();
            throw;
        }
    }

    private async Task CreateTabAsync(Uri uri) => await CreateTabAsync(uri, true);

    /// <summary>渲染进程崩溃：按退避策略恢复，连续崩溃达到阈值后显示静态崩溃页。</summary>
    internal void HandleTabProcessFailure(BrowserTab tab)
    {
        var decision = crashTracker.Record(tab.Id, DateTimeOffset.UtcNow);
        if (decision.Kind == CrashDecisionKind.GiveUp)
        {
            tab.ShowCrashPage();
            ShowToast("页面连续崩溃，已停止自动恢复");
            return;
        }
        _ = RecoverTabAsync(tab, decision.Delay);
    }

    private async Task RecoverTabAsync(BrowserTab tab, TimeSpan delay)
    {
        if (delay > TimeSpan.Zero)
            await Task.Delay(delay);
        if (tabs.Contains(tab))
            tab.RecoverAfterCrash();
    }

    /// <summary>崩溃页上的“重新加载”：清除熔断记录后按会话地址重建。</summary>
    internal void RetryTabAfterCrash(BrowserTab tab)
    {
        crashTracker.Reset(tab.Id);
        tab.RecoverAfterCrash();
    }

    /// <summary>页面成功加载后清除该标签的崩溃累积计数。</summary>
    internal void NotifyTabNavigationSucceeded(BrowserTab tab) => crashTracker.Reset(tab.Id);

    /// <summary>内核页链接外溢：新标签、下载或系统协议交给外壳处理。</summary>
    internal void HandleExternalOpen(string? url, string? mode)
    {
        if (string.IsNullOrWhiteSpace(url))
            return;
        switch (mode)
        {
            case "system":
                if (!Uri.TryCreate(url, UriKind.Absolute, out var systemUri)
                    || systemUri.Scheme is not ("mailto" or "tel"))
                    return;
                try
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
                catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
                {
                }
                return;
            case "download":
                if (Uri.TryCreate(url, UriKind.Absolute, out var downloadUri) && downloadUri.Scheme is "http" or "https")
                    _ = DownloadWithToastAsync(downloadUri);
                return;
            default:
                if (Uri.TryCreate(url, UriKind.Absolute, out var tabUri) && tabUri.Scheme is "http" or "https")
                    _ = CreateTabAsync(tabUri);
                return;
        }
    }

    private async Task DownloadWithToastAsync(Uri uri)
    {
        try
        {
            ShowToast("正在下载：" + Path.GetFileName(uri.LocalPath));
            await DownloadManager.DownloadAsync(uri, ShowToast);
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or UnauthorizedAccessException or TaskCanceledException)
        {
            ShowToast("下载失败：" + ex.Message);
        }
    }

    private void ActivateTab(BrowserTab tab)
    {
        activeTab = tab;
        tab.ActivatedAt = DateTime.UtcNow;
        tab.Resume();
        foreach (var item in tabs)
        {
            item.IsActive = ReferenceEquals(item, tab);
            item.WebView.Visibility = ReferenceEquals(item, tab) ? Visibility.Visible : Visibility.Collapsed;
        }
        UpdateChrome();
        _ = EnforceLiveTabLimitAsync();
    }

    /// <summary>
    /// 保留活动标签与最近使用的 LiveTabLimit 个标签为活动状态，其余后台标签挂起渲染进程以回收内存。
    /// 正在加载的标签不挂起，避免打断导航。
    /// </summary>
    private async Task EnforceLiveTabLimitAsync()
    {
        if (activeTab is null || LiveTabLimit == int.MaxValue)
            return;
        var order = tabs
            .OrderByDescending(t => ReferenceEquals(t, activeTab) ? DateTime.MaxValue : t.ActivatedAt)
            .ToList();
        for (var i = 0; i < order.Count; i++)
        {
            var tab = order[i];
            if (i < LiveTabLimit)
                tab.Resume();
            else if (!ReferenceEquals(tab, activeTab))
                await tab.TrySuspendAsync();
        }
    }

    private void CloseTab(BrowserTab tab)
    {
        var index = tabs.IndexOf(tab);
        if (index < 0)
            return;
        var wasActive = ReferenceEquals(activeTab, tab);
        crashTracker.Reset(tab.Id);
        tab.Changed -= Tab_Changed;
        tab.Dispose();
        ContentHost.Children.Remove(tab.WebView);
        tabs.RemoveAt(index);

        if (tabs.Count == 0)
        {
            activeTab = null;
            _ = CreateTabAsync();
        }
        else if (wasActive)
        {
            ActivateTab(tabs[Math.Min(index, tabs.Count - 1)]);
        }
        ScheduleSessionSave();
    }

    public void CloseActiveTab()
    {
        if (activeTab is not null)
            CloseTab(activeTab);
    }

    private void Tab_Changed(object? sender, EventArgs e)
    {
        if (sender is BrowserTab tab && ReferenceEquals(tab, activeTab))
            UpdateChrome();
        if (!restoringSession)
            ScheduleSessionSave();
    }

    private void UpdateChrome()
    {
        if (activeTab is null)
        {
            BackButton.IsEnabled = false;
            ForwardButton.IsEnabled = false;
            AddressBox.Text = "";
            ProgressTrack.Visibility = Visibility.Collapsed;
            return;
        }

        BackButton.IsEnabled = activeTab.CanGoBack;
        ForwardButton.IsEnabled = activeTab.CanGoForward;
        if (!AddressBox.IsKeyboardFocusWithin)
            AddressBox.Text = activeTab.DisplayUrl;
        UpdateSecurityIndicator(activeTab);
        Title = string.IsNullOrWhiteSpace(activeTab.Title) ? "Aurora" : activeTab.Title + " - Aurora";
        ProgressTrack.Visibility = activeTab.Progress > 0.001 && activeTab.Progress < 0.999
            ? Visibility.Visible
            : Visibility.Collapsed;
        ProgressTrack.Width = Math.Max(0, ActualWidth - 2);
        ProgressFill.Width = ProgressTrack.Width * Math.Clamp(activeTab.Progress, 0, 1);
    }

    internal void NavigateFromOmnibox(string input) => _ = NavigateFromOmniboxAsync(input);

    /// <summary>地址栏左侧的安全图标：HTTPS 绿锁 / HTTP 琥珀开锁 / 内置页面灰图标。</summary>
    private void UpdateSecurityIndicator(BrowserTab? tab)
    {
        var url = tab?.DisplayUrl ?? "";
        if (tab is { IsSettingsPage: true })
        {
            SecurityIcon.Text = "\uE713";
            SecurityIcon.Foreground = MutedIconBrush;
            SecurityButton.ToolTip = "Aurora 设置页（本地页面，不经过网络）";
            return;
        }
        if (string.IsNullOrEmpty(url))
        {
            SecurityIcon.Text = "\uE774";
            SecurityIcon.Foreground = MutedIconBrush;
            SecurityButton.ToolTip = "Aurora 起始页（本地页面，不经过网络）";
            return;
        }
        if (url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            SecurityIcon.Text = "\uE72E";
            SecurityIcon.Foreground = SecureIconBrush;
            SecurityButton.ToolTip = "连接安全（HTTPS，已加密）· 点击查看详情";
            return;
        }
        if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        {
            SecurityIcon.Text = "\uE785";
            SecurityIcon.Foreground = InsecureIconBrush;
            SecurityButton.ToolTip = "连接不安全（HTTP，未加密）· 点击查看详情";
            return;
        }
        SecurityIcon.Text = "\uE774";
        SecurityIcon.Foreground = MutedIconBrush;
        SecurityButton.ToolTip = "此页面没有连接信息";
    }

    /// <summary>点锁图标：展示当前连接是 HTTPS 还是 HTTP，以及该站点已记录的权限。</summary>
    private async void Security_Click(object sender, RoutedEventArgs e)
    {
        if (PageInfoPopup.IsOpen)
        {
            PageInfoPopup.IsOpen = false;
            return;
        }
        await ShowPageInfoAsync();
    }

    private async Task ShowPageInfoAsync()
    {
        var tab = activeTab;
        if (tab is null)
        {
            PageInfoTitle.Text = "没有打开的页面";
            PageInfoTitle.Foreground = MutedIconBrush;
            PageInfoOrigin.Text = "";
            PageInfoPerms.Text = "";
            PageInfoPermissionsButton.Visibility = Visibility.Collapsed;
            PageInfoPopup.IsOpen = true;
            return;
        }
        var display = tab.DisplayUrl;
        if (tab.IsSettingsPage)
        {
            PageInfoTitle.Text = "Aurora 设置页";
            PageInfoTitle.Foreground = MutedIconBrush;
            PageInfoOrigin.Text = display;
            PageInfoPerms.Text = "设置页由浏览器本地渲染，不经过网络。";
            PageInfoPermissionsButton.Visibility = Visibility.Visible;
            PageInfoPopup.IsOpen = true;
            return;
        }
        if (string.IsNullOrEmpty(display))
        {
            PageInfoTitle.Text = "Aurora 起始页";
            PageInfoTitle.Foreground = MutedIconBrush;
            PageInfoOrigin.Text = "本地页面";
            PageInfoPerms.Text = "起始页由浏览器本地渲染，不经过网络。";
            PageInfoPermissionsButton.Visibility = Visibility.Visible;
            PageInfoPopup.IsOpen = true;
            return;
        }
        if (!Uri.TryCreate(display, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        {
            PageInfoTitle.Text = "页面信息";
            PageInfoTitle.Foreground = MutedIconBrush;
            PageInfoOrigin.Text = display;
            PageInfoPerms.Text = "";
            PageInfoPermissionsButton.Visibility = Visibility.Visible;
            PageInfoPopup.IsOpen = true;
            return;
        }
        var https = uri.Scheme == Uri.UriSchemeHttps;
        PageInfoTitle.Text = https ? "连接安全" : "连接不安全";
        PageInfoTitle.Foreground = https ? SecureIconBrush : InsecureIconBrush;
        PageInfoOrigin.Text = uri.GetLeftPart(UriPartial.Authority);
        PageInfoPerms.Text = https
            ? "你与此网站之间传输的数据已加密（HTTPS）。"
            : "此网站使用未加密的 HTTP 连接，网络中的其他人可能查看或篡改传输内容。内网设备通常只提供 HTTP。";
        PageInfoPermissionsButton.Visibility = Visibility.Visible;
        PageInfoPopup.IsOpen = true;
        var summary = await ReadSitePermissionSummaryAsync(tab, uri.GetLeftPart(UriPartial.Authority));
        if (!string.IsNullOrEmpty(summary) && PageInfoPopup.IsOpen)
            PageInfoPerms.Text = PageInfoPerms.Text + "\n" + summary;
    }

    /// <summary>从页面 localStorage 读取该站点的权限记录，拼成“权限：摄像头：已允许 · 定位：询问”。</summary>
    private static async Task<string> ReadSitePermissionSummaryAsync(BrowserTab tab, string origin)
    {
        if (tab.WebView.CoreWebView2 is not { } core)
            return "";
        try
        {
            var script =
                "(function(){try{var s=JSON.parse(localStorage.getItem('aurora3.settings')||'{}');" +
                "var m=(s&&s.sitePermissions)||{};return JSON.stringify(m[" +
                System.Text.Json.JsonSerializer.Serialize(origin) + "]||{});}catch(e){return '{}';}})()";
            var raw = await core.ExecuteScriptAsync(script);
            var json = System.Text.Json.JsonSerializer.Deserialize<string>(raw) ?? "{}";
            using var document = System.Text.Json.JsonDocument.Parse(json);
            var root = document.RootElement;
            if (root.ValueKind != System.Text.Json.JsonValueKind.Object)
                return "";
            var parts = new List<string>();
            foreach (var (key, label) in PermissionLabels)
            {
                if (!root.TryGetProperty(key, out var value)
                    || value.ValueKind != System.Text.Json.JsonValueKind.String)
                    continue;
                parts.Add(label + "：" + (value.GetString() switch
                {
                    "allow" => "已允许",
                    "block" => "已阻止",
                    _ => "询问"
                }));
            }
            return parts.Count == 0 ? "" : "权限：" + string.Join(" · ", parts);
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException
            or System.Text.Json.JsonException)
        {
            return "";
        }
    }

    private void PageInfoPermissions_Click(object sender, RoutedEventArgs e)
    {
        PageInfoPopup.IsOpen = false;
        _ = OpenSettingsAsync(new Uri("aurora://settings/permissions"));
    }

    /// <summary>
    /// 打开内置设置页：已有设置标签就切过去并定位分类；当前标签本身就是内置页面时原地加载；
    /// 否则新开一个标签——绝不把当前网页标签替换掉。
    /// </summary>
    internal async Task OpenSettingsAsync(Uri uri)
    {
        var canonical = UrlResolver.NormalizeShellPage(uri);
        var target = canonical is null ? uri : new Uri(canonical);
        var existing = tabs.FirstOrDefault(tab => tab.IsSettingsPage);
        if (existing is not null)
        {
            if (!ReferenceEquals(existing, activeTab))
                ActivateTab(existing);
            if (!string.Equals(existing.ShellPageUrl, canonical, StringComparison.OrdinalIgnoreCase))
                existing.Navigate(target);
            FocusContent();
            return;
        }
        if (activeTab is { Kind: AuroraPageKind.Start } shellTab)
        {
            shellTab.Navigate(target);
            FocusContent();
            return;
        }
        try
        {
            await CreateTabAsync(target);
        }
        catch (Exception ex)
        {
            ShowToast("无法打开设置页：" + ex.Message);
            return;
        }
        FocusContent();
    }

    /// <summary>打开起始页：当前是内置页面就在原地返回，否则新开标签，不替换正在看的网页。</summary>
    private async Task OpenStartPageAsync()
    {
        var start = new Uri("aurora://start/");
        if (activeTab is { Kind: AuroraPageKind.Start } shellTab)
        {
            shellTab.Navigate(start);
        }
        else
        {
            try
            {
                await CreateTabAsync(start);
            }
            catch (Exception ex)
            {
                ShowToast("无法打开起始页：" + ex.Message);
                return;
            }
        }
        FocusContent();
    }

    /// <summary>页面上报「启动时恢复上次的标签页」开关，外壳负责持久化，下次启动生效。</summary>
    internal void SetRestoreTabs(bool restore)
    {
        if (restoreTabs == restore)
            return;
        restoreTabs = restore;
        ScheduleSessionSave();
    }

    private async Task NavigateFromOmniboxAsync(string input)
    {
        // aurora://settings… 是内置页面，交给 OpenSettingsAsync 处理：
        // 否则会被当成普通网址走“替换当前标签”的分支，页面显示设置、地址栏还留着上一个网站。
        if (UrlResolver.TryGetShellPageUrl(input, out var shellUri))
        {
            if (shellUri.Host.Equals("settings", StringComparison.OrdinalIgnoreCase))
                await OpenSettingsAsync(shellUri);
            else
                await OpenStartPageAsync();
            return;
        }
        var generation = ++navigationGeneration;
        var uri = UrlResolver.Resolve(input);
        if (uri is null)
            return;
        var desiredKind = UrlResolver.KindFor(uri);
        if (activeTab is null || activeTab.Kind != desiredKind)
        {
            var previous = activeTab;
            BrowserTab? created = null;
            try
            {
                created = await CreateTabAsync(uri, false);
            }
            catch (Exception ex)
            {
                ShowToast("无法打开标签页：" + ex.Message);
                return;
            }
            if (generation != navigationGeneration)
            {
                CloseTab(created);
                return;
            }
            ActivateTab(created);
            // 起始页会被新页面“接管”；设置页是用户显式打开的内置页，离开时应保留在标签栏里。
            if (previous is not null && tabs.Contains(previous) && !previous.IsSettingsPage)
                CloseTab(previous);
            FocusContent();
            return;
        }
        activeTab.Navigate(uri);
        FocusContent();
    }

    public async Task NewTabAndFocusAsync()
    {
        await CreateTabAsync();
        FocusAddress();
    }

    public void FocusAddress()
    {
        AddressBox.Focus();
        AddressBox.SelectAll();
    }

    private void FocusContent() => activeTab?.WebView.Focus();

    private void RestoreWindowBounds(SessionSnapshot? snapshot)
    {
        var work = new WindowRect(SystemParameters.WorkArea.Left, SystemParameters.WorkArea.Top,
            SystemParameters.WorkArea.Width, SystemParameters.WorkArea.Height);
        var saved = snapshot is null ? default : new WindowRect(snapshot.Left, snapshot.Top, snapshot.Width, snapshot.Height);
        var plan = WindowPlacement.ToPlan(snapshot is not null, snapshot?.PlacementVersion ?? 0,
            saved, work, MinWidth, MinHeight, snapshot?.Maximized == true,
            new WindowRect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop,
                SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight));
        Left = plan.Bounds.Left;
        Top = plan.Bounds.Top;
        Width = plan.Bounds.Width;
        Height = plan.Bounds.Height;
        WindowState = plan.Maximized ? WindowState.Maximized : WindowState.Normal;
    }

    private void InjectMetrics()
    {
        var tab = activeTab;
        if (tab is null || tab.Kind == AuroraPageKind.Web || tab.WebView.CoreWebView2?.Source is not { } source
            || !Uri.TryCreate(source, UriKind.Absolute, out var uri) || uri.Scheme != "https" || uri.Host != "aurora.local")
            return;
        var metrics = systemMetrics.Next();
        var json = System.Text.Json.JsonSerializer.Serialize(new
        {
            cpu = metrics.CpuPercent,
            memAvailPct = metrics.MemoryAvailablePercent,
            ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
        });
        try
        {
            var script = "window.__auroraPerf=" + json + ";" +
                "if(window.AuroraApp&&AuroraApp.engine&&typeof AuroraApp.engine.samplePerformance==='function'){AuroraApp.engine.samplePerformance(true);}";
            _ = tab.WebView.CoreWebView2.ExecuteScriptAsync(script);
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            // Metrics are advisory; a page unload must never interrupt the browser shell.
        }
    }

    private void ScheduleSessionSave()
    {
        if (restoringSession)
            return;
        sessionTimer.Stop();
        sessionTimer.Start();
    }

    private void SaveSession()
    {
        if (tabs.Count == 0)
            return;
        var index = activeTab is null ? 0 : tabs.IndexOf(activeTab);
        var bounds = WindowState == WindowState.Normal ? new Rect(Left, Top, Width, Height) : RestoreBounds;
        try
        {
            SessionStore.Save(new SessionSnapshot
            {
                Urls = tabs.Select(tab => tab.SessionUrl).Where(url => !string.IsNullOrWhiteSpace(url)).ToList(),
                ActiveIndex = Math.Max(0, index),
                Left = bounds.Left,
                Top = bounds.Top,
                Width = bounds.Width,
                Height = bounds.Height,
                Maximized = WindowState == WindowState.Maximized,
                DarkMode = ThemeManager.IsDark,
                RestoreTabs = restoreTabs,
                PlacementVersion = 1
            });
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
        }
    }

    private void Window_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        sessionTimer.Stop();
        metricsTimer.Stop();
        SaveSession();
    }

    private void AddressBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            SuggestPopup.IsOpen = false;
            NavigateFromOmnibox(AddressBox.Text);
            FocusContent();
            e.Handled = true;
        }
        else if (e.Key == Key.Escape)
        {
            SuggestPopup.IsOpen = false;
            AddressBox.Text = activeTab?.DisplayUrl ?? "";
            FocusContent();
            e.Handled = true;
        }
    }

    private void AddressBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!AddressBox.IsKeyboardFocusWithin)
        {
            SuggestPopup.IsOpen = false;
            return;
        }
        var text = AddressBox.Text.Trim();
        Suggestions.Clear();
        if (text.Length == 0)
        {
            SuggestPopup.IsOpen = false;
            return;
        }
        foreach (var entry in HistoryStore.Query(text, 8))
            Suggestions.Add(entry);
        SuggestPopup.IsOpen = Suggestions.Count > 0;
    }

    private void Suggestion_Click(object sender, MouseButtonEventArgs e)
    {
        if (sender is FrameworkElement { Tag: HistoryEntry entry })
        {
            SuggestPopup.IsOpen = false;
            NavigateFromOmnibox(entry.Url);
        }
    }

    private void Theme_Click(object sender, RoutedEventArgs e)
    {
        ThemeManager.Apply(!ThemeManager.IsDark);
        UpdateThemeMenuItem();
        ScheduleSessionSave();
    }

    /// Web 起始页选择主题后同步外壳，避免原生标签栏与页面配色不一致。
    public void ApplyWebTheme(string? theme)
    {
        ThemeManager.Apply(ThemeManager.IsDarkForTheme(theme));
        UpdateThemeMenuItem();
        ScheduleSessionSave();
    }

    /// 主题切换后同步所有标签页：网站走 prefers-color-scheme 模拟，Aurora 自有页面联动换肤。
    private async Task SyncTabsThemeAsync(bool dark)
    {
        foreach (var tab in tabs)
            await tab.ApplyShellThemeAsync(dark);
    }

    private void UpdateThemeMenuItem()
    {
        if (ThemeMenuItem is not null)
            ThemeMenuItem.Header = ThemeManager.IsDark ? "浅色模式" : "深色模式";
    }

    private static void RecordHistory(BrowserTab tab)
    {
        var url = tab.DisplayUrl;
        if (url.StartsWith("http", StringComparison.OrdinalIgnoreCase))
            HistoryStore.Add(url, tab.Title);
    }

    private void Tab_Click(object sender, MouseButtonEventArgs e)
    {
        if (sender is FrameworkElement { DataContext: BrowserTab tab })
            ActivateTab(tab);
    }

    private void CloseTab_Click(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement { Tag: BrowserTab tab })
        {
            e.Handled = true;
            CloseTab(tab);
        }
    }

    private async void NewTab_Click(object sender, RoutedEventArgs e)
    {
        await CreateTabAsync();
        FocusAddress();
    }

    private void Minimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    private void Maximize_Click(object sender, RoutedEventArgs e) =>
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void CloseWindow_Click(object sender, RoutedEventArgs e) => Close();

    private void Window_StateChanged(object? sender, EventArgs e)
    {
        if (MaximizeGlyph is null)
            return;
        MaximizeGlyph.Text = WindowState == WindowState.Maximized ? "\uE923" : "\uE922";
    }

    private void Back_Click(object sender, RoutedEventArgs e) => activeTab?.GoBack();
    private void Forward_Click(object sender, RoutedEventArgs e) => activeTab?.GoForward();
    private void Reload_Click(object sender, RoutedEventArgs e) => activeTab?.Reload();
    private void Home_Click(object sender, RoutedEventArgs e) => _ = OpenStartPageAsync();

    private async void Kernel_Click(object sender, RoutedEventArgs e)
    {
        await CreateTabAsync(new Uri("aurora://kernel?page=typeset"));
    }

    /// <summary>右侧 AI 助手：网页外壳内切换面板；真实站点由内核页承载，同样可用。</summary>
    private async void AI_Click(object sender, RoutedEventArgs e)
    {
        if (activeTab?.WebView?.CoreWebView2 is null)
            return;
        await activeTab.WebView.CoreWebView2.ExecuteScriptAsync(
            "window.AuroraAI && window.AuroraAI.toggle();");
    }

    /// <summary>打开内置设置页：已经在设置页就只聚焦；否则复用/新建标签，绝不关闭当前网页。</summary>
    private void Settings_Click(object sender, RoutedEventArgs e)
    {
        if (activeTab is { IsSettingsPage: true })
        {
            FocusContent();
            return;
        }
        _ = OpenSettingsAsync(new Uri("aurora://settings"));
    }

    private void Downloads_Click(object sender, RoutedEventArgs e)
    {
        Directory.CreateDirectory(DownloadManager.DownloadsDirectory);
        Process.Start(new ProcessStartInfo(DownloadManager.DownloadsDirectory) { UseShellExecute = true });
    }

    private void DevTools_Click(object sender, RoutedEventArgs e) => activeTab?.OpenDevTools();

    public void FindInPage()
    {
        if (activeTab is null)
            return;
        var dialog = new InputDialog("在页面中查找", "输入要查找的文字") { Owner = this };
        if (dialog.ShowDialog() == true)
            _ = activeTab.FindAsync(dialog.Query);
    }

    private async Task ZoomAsync(double delta)
    {
        if (activeTab is not null)
            await activeTab.SetZoomAsync(Math.Clamp(activeTab.ZoomFactor + delta, 0.3, 3));
    }

    private void Menu_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button button || button.ContextMenu is not { } menu)
            return;
        menu.PlacementTarget = button;
        menu.IsOpen = true;
    }

    /// <summary>
    /// 翻译当前页：对标 iOS 版 WebTranslationURLBuilder，用百度网页翻译 transpage 接口，
    /// 拦截本机/局域网地址与非 HTTPS 地址，结果在当前标签内打开。
    /// </summary>
    private void TranslateThisPage()
    {
        var tab = activeTab;
        if (tab is null)
            return;
        var raw = tab.DisplayUrl;
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var source)
            || source.Scheme is not ("http" or "https")
            || string.IsNullOrEmpty(source.Host))
        {
            ShowToast("当前页面不支持翻译");
            return;
        }
        var host = source.Host.ToLowerInvariant();
        if (host is "localhost" or "127.0.0.1" or "::1" || host.EndsWith(".local", StringComparison.OrdinalIgnoreCase)
            || host == "aurora.local")
        {
            ShowToast("翻译服务无法访问本机或局域网页面");
            return;
        }
        if (source.Scheme == Uri.UriSchemeHttp)
        {
            ShowToast("百度网页翻译仅支持 HTTPS，请打开网页的 HTTPS 版本");
            return;
        }
        var query = Uri.EscapeDataString(source.AbsoluteUri);
        var target = new Uri("https://fanyi.baidu.com/transpage?query=" + query
            + "&source=url&ie=utf8&from=auto&to=zh&render=1");
        tab.Navigate(target);
        ShowToast("正在翻译此页…");
    }

    private void Translate_Click(object sender, RoutedEventArgs e) => TranslateThisPage();

    /// <summary>
    /// 外壳自测：对标 macOS SelfTest。批量创建标签→触发后台休眠→统计活动/挂起数→
    /// 激活一个挂起标签验证恢复→把 JSON 报告写入文件（供 CI/命令行读取）。
    /// 触发：Aurora.exe --selftest；可选环境变量 AURORA_SELFTEST_TABS / AURORA_SELFTEST_URL / AURORA_SELFTEST_OUT。
    /// </summary>
    private async Task RunSelfTestAsync()
    {
        var env = Environment.GetEnvironmentVariables();
        var count = int.TryParse(env["AURORA_SELFTEST_TABS"] as string, out var c) ? Math.Clamp(c, 1, 30) : 10;
        var urlRaw = env["AURORA_SELFTEST_URL"] as string;
        var target = UrlResolver.Resolve(string.IsNullOrWhiteSpace(urlRaw) ? "aurora://kernel?page=typeset" : urlRaw!);
        var outRaw = env["AURORA_SELFTEST_OUT"] as string;
        var outPath = string.IsNullOrWhiteSpace(outRaw)
            ? Path.Combine(Path.GetTempPath(), "aurora-selftest.json")
            : outRaw!;

        var created = new List<BrowserTab>();
        string? error = null;
        try
        {
            for (var i = 0; i < count && target is not null; i++)
                created.Add(await CreateTabAsync(target, false));
            if (created.Count > 0)
                ActivateTab(created[^1]);

            await Task.Delay(2500);
            await EnforceLiveTabLimitAsync();
            await Task.Delay(600);

            var suspended = tabs.Count(t => t.IsSuspended);
            var live = tabs.Count - suspended;

            var victim = tabs.FirstOrDefault(t => t.IsSuspended);
            var restoreOk = true;
            if (victim is not null)
            {
                ActivateTab(victim);
                await Task.Delay(400);
                restoreOk = !victim.IsSuspended;
            }

            // 内核渲染证据：优先检查本次自测创建的标签，避免命中恢复的旧标签。
            var kernelTab = created.LastOrDefault(t => t.IsKernelPage)
                            ?? tabs.FirstOrDefault(t => t.IsKernelPage);
            object? kernel = null;
            if (kernelTab is not null)
            {
                string? engineStats = null;
                try
                {
                    if (kernelTab.WebView.CoreWebView2 is { } core)
                    {
                        engineStats = await core.ExecuteScriptAsync(
                            "(function(){var e=window.AuroraApp&&AuroraApp.engine;if(!e)return null;" +
                            "var s=e.getStats?e.getStats():null;return JSON.stringify({url:e.url||'',title:e.title||''," +
                            "nodes:(s&&s.nodes)||0,boxes:(s&&s.boxes)||0});})()");
                    }
                }
                catch (InvalidOperationException)
                {
                }
                kernel = new
                {
                    displayUrl = kernelTab.DisplayUrl,
                    target = kernelTab.KernelTargetUrl,
                    state = kernelTab.KernelState,
                    engine = engineStats
                };
            }

            var report = new
            {
                ok = error is null && restoreOk,
                requested = count,
                created = created.Count,
                totalTabs = tabs.Count,
                liveTabLimit = LiveTabLimit == int.MaxValue ? "disabled" : LiveTabLimit.ToString(),
                live,
                suspended,
                restoreOk,
                kernel,
                error,
                ts = DateTimeOffset.UtcNow.ToString("o")
            };
            var json = System.Text.Json.JsonSerializer.Serialize(report,
                new System.Text.Json.JsonSerializerOptions { WriteIndented = true });
            File.WriteAllText(outPath, json);
            Trace.WriteLine("[AuroraSelfTest] " + json.Replace('\n', ' '));
            ShowToast($"自测完成：活动 {live} / 挂起 {suspended} / 恢复 {(restoreOk ? "OK" : "FAIL")}");
        }
        catch (Exception ex)
        {
            error = ex.Message;
            try
            {
                File.WriteAllText(outPath, System.Text.Json.JsonSerializer.Serialize(
                    new { ok = false, error, ts = DateTimeOffset.UtcNow.ToString("o") },
                    new System.Text.Json.JsonSerializerOptions { WriteIndented = true }));
            }
            catch (IOException) { }
            ShowToast("自测失败：" + ex.Message);
        }
    }

    public void ShowToast(string message)
    {
        Dispatcher.BeginInvoke(new Action(() =>
        {
            ToastText.Text = message;
            Toast.Opacity = 1;
            toastTimer.Stop();
            toastTimer.Start();
        }));
    }
}
