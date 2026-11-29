using System.Text;
using System.Windows;

namespace Aurora.Windows;

public partial class App : Application
{
    /// <summary>命令行 --selftest 触发外壳自测（对标 macOS SelfTest）。</summary>
    public static bool SelfTest { get; private set; }

    protected override void OnStartup(StartupEventArgs e)
    {
        SelfTest = e.Args.Any(a => a.Equals("--selftest", StringComparison.OrdinalIgnoreCase));
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        ThemeManager.Apply(ThemeManager.SystemPrefersDark());
        base.OnStartup(e);
    }
}
