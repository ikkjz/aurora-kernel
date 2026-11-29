namespace Aurora.Windows;

/// <summary>WPF-independent geometry so placement can be tested on any platform.</summary>
public readonly record struct WindowRect(double Left, double Top, double Width, double Height)
{
    public double Right => Left + Width;
    public double Bottom => Top + Height;
    public bool IsValid => Width > 0 && Height > 0
        && double.IsFinite(Left) && double.IsFinite(Top)
        && double.IsFinite(Width) && double.IsFinite(Height);
}

public sealed record WindowPlacementPlan(WindowRect Bounds, bool Center, bool Maximized);

public static class WindowPlacement
{
    public static WindowPlacementPlan ToPlan(bool hasSession, int placementVersion,
        WindowRect saved, WindowRect workArea, double minW, double minH, bool maximized,
        WindowRect? visibleArea = null)
    {
        // A work area smaller than the minimum must still produce a usable window.
        var floorW = Math.Min(minW, workArea.Width);
        var floorH = Math.Min(minH, workArea.Height);
        var size = new WindowRect(workArea.Left, workArea.Top,
            Math.Max(floorW, workArea.Width * 0.75), Math.Max(floorH, workArea.Height * 0.75));
        var shouldCenter = true;
        var visibility = visibleArea ?? workArea;

        if (hasSession && placementVersion >= 1 && saved.IsValid)
        {
            size = new WindowRect(0, 0,
                Math.Clamp(saved.Width, floorW, workArea.Width * 0.98),
                Math.Clamp(saved.Height, floorH, workArea.Height * 0.98));
            var intersectionW = Math.Max(0, Math.Min(saved.Right, visibility.Right) - Math.Max(saved.Left, visibility.Left));
            var intersectionH = Math.Max(0, Math.Min(saved.Bottom, visibility.Bottom) - Math.Max(saved.Top, visibility.Top));
            shouldCenter = intersectionW < 80 || intersectionH < 40;
        }

        var left = shouldCenter ? workArea.Left + (workArea.Width - size.Width) / 2 : saved.Left;
        var top = shouldCenter ? workArea.Top + (workArea.Height - size.Height) / 2 : saved.Top;
        if (!shouldCenter)
        {
            // A small sliver can satisfy the intersection threshold while leaving the
            // title bar or most of the window outside every monitor. Keep secondary
            // monitor placements, but pull mostly off-screen bounds fully into view.
            var maxLeft = Math.Max(visibility.Left, visibility.Right - size.Width);
            var maxTop = Math.Max(visibility.Top, visibility.Bottom - size.Height);
            left = Math.Clamp(left, visibility.Left, maxLeft);
            top = Math.Clamp(top, visibility.Top, maxTop);
        }
        return new WindowPlacementPlan(new WindowRect(left, top, size.Width, size.Height), shouldCenter, maximized);
    }
}
