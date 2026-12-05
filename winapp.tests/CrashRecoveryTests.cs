using Aurora.Windows;
using Xunit;

namespace Aurora.Windows.Tests;

public class CrashRecoveryTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 4, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public void FirstCrashRecoversImmediately()
    {
        var tracker = new CrashRecoveryTracker();
        var decision = tracker.Record("tab", Now);
        Assert.Equal(CrashDecisionKind.Recover, decision.Kind);
        Assert.Equal(1, decision.Attempt);
        Assert.Equal(TimeSpan.Zero, decision.Delay);
    }

    [Fact]
    public void ConsecutiveCrashesBackOff()
    {
        var tracker = new CrashRecoveryTracker();
        tracker.Record("tab", Now);
        var second = tracker.Record("tab", Now.AddSeconds(1));
        var third = tracker.Record("tab", Now.AddSeconds(2));
        Assert.Equal(TimeSpan.FromMilliseconds(500), second.Delay);
        Assert.Equal(CrashDecisionKind.GiveUp, third.Kind);
        Assert.Equal(1, tracker.GiveUps);
    }

    [Fact]
    public void GiveUpPersistsUntilReset()
    {
        var tracker = new CrashRecoveryTracker();
        tracker.Record("tab", Now);
        tracker.Record("tab", Now.AddSeconds(1));
        tracker.Record("tab", Now.AddSeconds(2));
        var again = tracker.Record("tab", Now.AddSeconds(3));
        Assert.Equal(CrashDecisionKind.GiveUp, again.Kind);
        tracker.Reset("tab");
        Assert.Equal(CrashDecisionKind.Recover, tracker.Record("tab", Now.AddSeconds(4)).Kind);
    }

    [Fact]
    public void SuccessfulNavigationResetsCounter()
    {
        var tracker = new CrashRecoveryTracker();
        tracker.Record("tab", Now);
        tracker.Record("tab", Now.AddSeconds(1));
        tracker.Reset("tab");
        Assert.Equal(1, tracker.Record("tab", Now.AddSeconds(2)).Attempt);
    }

    [Fact]
    public void OldCrashDoesNotAccumulate()
    {
        var tracker = new CrashRecoveryTracker();
        tracker.Record("tab", Now);
        var later = tracker.Record("tab", Now.AddMinutes(11));
        Assert.Equal(CrashDecisionKind.Recover, later.Kind);
        Assert.Equal(1, later.Attempt);
    }

    [Fact]
    public void TabsAreCountedIndependently()
    {
        var tracker = new CrashRecoveryTracker();
        tracker.Record("a", Now);
        tracker.Record("a", Now.AddSeconds(1));
        var other = tracker.Record("b", Now.AddSeconds(2));
        Assert.Equal(CrashDecisionKind.Recover, other.Kind);
        Assert.Equal(1, other.Attempt);
    }
}
