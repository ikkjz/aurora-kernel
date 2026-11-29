using Aurora.Windows;
using Xunit;

namespace Aurora.Windows.Tests;

public class WindowPlacementTests
{
    private static readonly WindowRect Screen = new(0, 0, 1920, 1040);

    [Fact]
    public void FirstLaunchUsesSeventyFivePercent()
    {
        var plan = WindowPlacement.ToPlan(false, 0, default, Screen, 900, 600, false);
        Assert.Equal(1440, plan.Bounds.Width);
        Assert.Equal(780, plan.Bounds.Height);
        Assert.Equal(240, plan.Bounds.Left);
        Assert.Equal(130, plan.Bounds.Top);
        Assert.True(plan.Center);
    }

    [Fact]
    public void TinyScreenUsesMinimumOrSmallerWorkArea()
    {
        var plan = WindowPlacement.ToPlan(false, 0, default, new WindowRect(0, 0, 640, 480), 900, 600, false);
        Assert.Equal(640, plan.Bounds.Width);
        Assert.Equal(480, plan.Bounds.Height);
    }

    [Fact]
    public void OldSessionMigratesToSeventyFivePercent()
    {
        var plan = WindowPlacement.ToPlan(true, 0, new WindowRect(20, 20, 1380, 920), Screen, 900, 600, false);
        Assert.Equal((1440.0, 780.0), (plan.Bounds.Width, plan.Bounds.Height));
    }

    [Fact]
    public void OversizedSavedWindowIsClamped()
    {
        var plan = WindowPlacement.ToPlan(true, 1, new WindowRect(0, 0, 3000, 2000), Screen, 900, 600, false);
        Assert.Equal(1920 * 0.98, plan.Bounds.Width, 6);
        Assert.Equal(1040 * 0.98, plan.Bounds.Height, 6);
        Assert.False(plan.Center);
    }

    [Fact]
    public void OffscreenSavedWindowIsCentered()
    {
        var plan = WindowPlacement.ToPlan(true, 1, new WindowRect(-2000, -2000, 1000, 700), Screen, 900, 600, false);
        Assert.True(plan.Center);
        Assert.Equal((460.0, 170.0), (plan.Bounds.Left, plan.Bounds.Top));
    }

    [Fact]
    public void MaximizedStillHasValidNormalBounds()
    {
        var plan = WindowPlacement.ToPlan(false, 0, default, Screen, 900, 600, true);
        Assert.True(plan.Maximized);
        Assert.Equal(1440, plan.Bounds.Width);
    }

    [Fact]
    public void ZeroSavedDimensionsUseFirstLaunchGeometry()
    {
        var plan = WindowPlacement.ToPlan(true, 1, new WindowRect(100, 100, 0, 0), Screen, 900, 600, false);
        Assert.Equal((1440.0, 780.0), (plan.Bounds.Width, plan.Bounds.Height));
        Assert.True(plan.Center);
    }

    [Fact]
    public void SavedWindowOnSecondaryMonitorIsRemembered()
    {
        var saved = new WindowRect(2000, 20, 1100, 750);
        var plan = WindowPlacement.ToPlan(true, 1, saved, Screen, 900, 600, false,
            new WindowRect(0, 0, 3840, 1080));
        Assert.Equal(saved, plan.Bounds);
        Assert.False(plan.Center);
    }

    [Theory]
    [InlineData(-900, 100, 0, 100)]
    [InlineData(1820, 100, 920, 100)]
    [InlineData(100, -620, 100, 0)]
    [InlineData(100, 980, 100, 340)]
    public void PartiallyVisibleSavedWindowIsClampedIntoVisibleArea(
        double left, double top, double expectedLeft, double expectedTop)
    {
        var saved = new WindowRect(left, top, 1000, 700);
        var plan = WindowPlacement.ToPlan(true, 1, saved, Screen, 900, 600, false);

        Assert.False(plan.Center);
        Assert.Equal((expectedLeft, expectedTop), (plan.Bounds.Left, plan.Bounds.Top));
        Assert.True(plan.Bounds.Left >= Screen.Left);
        Assert.True(plan.Bounds.Top >= Screen.Top);
        Assert.True(plan.Bounds.Right <= Screen.Right);
        Assert.True(plan.Bounds.Bottom <= Screen.Bottom);
    }

    [Fact]
    public void ValidSavedWindowIsRemembered()
    {
        var saved = new WindowRect(70, 80, 1100, 750);
        var plan = WindowPlacement.ToPlan(true, 1, saved, Screen, 900, 600, false);
        Assert.Equal(saved, plan.Bounds);
        Assert.False(plan.Center);
        Assert.False(plan.Maximized);
    }
}
