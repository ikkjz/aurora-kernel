using System;
using System.IO;
using System.Security;
using System.Windows;
using System.Windows.Media;
using Microsoft.Win32;

namespace Aurora.Windows;

/// 主题管理：把成组的画刷键写入应用资源，XAML 侧全部用 DynamicResource 引用，切换即时生效。
public static class ThemeManager
{
    public static bool IsDark { get; private set; }

    /// 主题切换事件：MainWindow 订阅后同步所有标签页。
    public static event Action<bool>? Changed;

    private static readonly (string Key, Color Light, Color Dark)[] Palette =
    [
        ("WindowBackgroundBrush", FromHex("#F8F9FB"), FromHex("#171B22")),
        ("ChromeBrush", FromHex("#ECEFF5"), FromHex("#1B2029")),
        ("ToolbarBrush", FromHex("#F1F3F8"), FromHex("#20252F")),
        ("AccentBrush", FromHex("#2E6EE0"), FromHex("#5B8DEF")),
        ("TextBrush", FromHex("#242A35"), FromHex("#E6EAF2")),
        ("MutedBrush", FromHex("#7C8594"), FromHex("#98A1B0")),
        ("IconBrush", FromHex("#47505F"), FromHex("#C3CAD6")),
        ("HoverBrush", FromHex("#E2E6ED"), FromHex("#2A313D")),
        ("PressedBrush", FromHex("#D5DBE5"), FromHex("#343C4A")),
        ("TabIdleBrush", FromHex("#66FFFFFF"), FromHex("#14FFFFFF")),
        ("TabActiveBrush", FromHex("#FFFFFF"), FromHex("#2B313C")),
        ("CardBrush", FromHex("#FFFFFF"), FromHex("#232935")),
        ("LineBrush", FromHex("#DDE1E8"), FromHex("#3A4250")),
        ("ContentBrush", FromHex("#FFFFFF"), FromHex("#171B22"))
    ];

    public static void Apply(bool dark)
    {
        IsDark = dark;
        var app = Application.Current;
        if (app is null)
            return;
        foreach (var (key, light, darkColor) in Palette)
            app.Resources[key] = new SolidColorBrush(dark ? darkColor : light);
        Changed?.Invoke(dark);
    }

    /// 把 Web 起始页的主题偏好映射到外壳深浅色；system 或未知值跟随系统。
    public static bool IsDarkForTheme(string? theme) => theme switch
    {
        "light" or "glass-light" => false,
        "dark" or "glass-dark" or "aurora" => true,
        _ => SystemPrefersDark()
    };

    /// 读取系统设置里的"深色应用模式"，作为首次启动的默认值。
    public static bool SystemPrefersDark()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return key?.GetValue("AppsUseLightTheme") is int value && value == 0;
        }
        catch (Exception ex) when (ex is SecurityException or IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static Color FromHex(string hex) => (Color)ColorConverter.ConvertFromString(hex);
}
