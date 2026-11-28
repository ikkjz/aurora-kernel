using System.Text;
using System.Windows;

namespace Aurora.Windows;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        ThemeManager.Apply(ThemeManager.SystemPrefersDark());
        base.OnStartup(e);
    }
}
