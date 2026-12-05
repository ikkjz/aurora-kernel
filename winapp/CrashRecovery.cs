namespace Aurora.Windows;

public enum CrashDecisionKind
{
    Recover,
    GiveUp
}

public readonly record struct CrashDecision(CrashDecisionKind Kind, int Attempt, TimeSpan Delay);

/// <summary>
/// 标签渲染进程崩溃的退避与熔断决策。纯逻辑，便于单元测试；
/// 行为对齐 macOS <c>M5Health</c>：连续崩溃按指数退避恢复，达到阈值后不再自动重载。
/// </summary>
public sealed class CrashRecoveryTracker
{
    public const int MaxConsecutiveCrashes = 3;

    private readonly object gate = new();
    private readonly Dictionary<string, CrashRecord> records = new(StringComparer.Ordinal);

    public CrashDecision Record(string tabId, DateTimeOffset now)
    {
        lock (gate)
        {
            if (!records.TryGetValue(tabId, out var record))
            {
                record = new CrashRecord();
                records[tabId] = record;
            }
            // 距上次崩溃超过 10 分钟视为新的故障序列，避免偶发崩溃累积成熔断。
            if (record.LastCrash is { } last && now - last > TimeSpan.FromMinutes(10))
                record.Consecutive = 0;
            record.LastCrash = now;
            record.Consecutive++;
            if (record.Consecutive >= MaxConsecutiveCrashes)
            {
                record.GiveUps++;
                return new CrashDecision(CrashDecisionKind.GiveUp, record.Consecutive, TimeSpan.Zero);
            }
            var delay = TimeSpan.FromMilliseconds(500 * (record.Consecutive - 1));
            return new CrashDecision(CrashDecisionKind.Recover, record.Consecutive, delay);
        }
    }

    public void Reset(string tabId)
    {
        lock (gate)
        {
            records.Remove(tabId);
        }
    }

    public int GiveUps
    {
        get
        {
            lock (gate)
            {
                return records.Values.Sum(record => record.GiveUps);
            }
        }
    }

    private sealed class CrashRecord
    {
        public int Consecutive;
        public int GiveUps;
        public DateTimeOffset? LastCrash;
    }
}
