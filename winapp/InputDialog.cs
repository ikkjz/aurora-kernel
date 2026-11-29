using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace Aurora.Windows;

public sealed class InputDialog : Window
{
    private readonly TextBox input = new() { Margin = new Thickness(0, 10, 0, 0), Padding = new Thickness(6, 5, 6, 5) };

    public InputDialog(string title, string prompt)
    {
        Title = title;
        Width = 420;
        SizeToContent = SizeToContent.Height;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        ResizeMode = ResizeMode.NoResize;
        Background = (Brush)Application.Current.Resources["CardBrush"]!;
        Foreground = (Brush)Application.Current.Resources["TextBrush"]!;
        var panel = new StackPanel { Margin = new Thickness(20) };
        panel.Children.Add(new TextBlock { Text = prompt, TextWrapping = TextWrapping.Wrap });
        panel.Children.Add(input);
        var buttons = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 16, 0, 0)
        };
        var cancel = new Button { Content = "取消", Width = 76, Margin = new Thickness(0, 0, 8, 0) };
        cancel.Click += (_, _) => DialogResult = false;
        var ok = new Button { Content = "确定", Width = 76, IsDefault = true };
        ok.Click += (_, _) =>
        {
            if (!string.IsNullOrWhiteSpace(input.Text))
                DialogResult = true;
        };
        buttons.Children.Add(cancel);
        buttons.Children.Add(ok);
        panel.Children.Add(buttons);
        Content = panel;
        Loaded += (_, _) => input.Focus();
    }

    public string Query => input.Text.Trim();
}
