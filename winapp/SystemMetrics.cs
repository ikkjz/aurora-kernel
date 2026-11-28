using System.Runtime.InteropServices;

namespace Aurora.Windows;

/// <summary>Read-only process-wide system pressure. Deltas are local to this instance.</summary>
public sealed class SystemMetrics
{
    private long previousIdle;
    private long previousTotal;
    private readonly object gate = new();
    private MemoryStatusEx memory = new() { Length = (uint)Marshal.SizeOf<MemoryStatusEx>() };

    public double CpuPercent { get; private set; }
    public double MemoryAvailablePercent { get; private set; } = 100;

    [StructLayout(LayoutKind.Sequential)]
    private struct FileTime
    {
        public uint Low;
        public uint High;
        public static long ToTicks(FileTime value) => ((long)value.High << 32) | value.Low;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetSystemTimes(out FileTime idle, out FileTime kernel, out FileTime user);

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatusEx
    {
        public uint Length;
        public uint MemoryLoad;
        public ulong TotalPhysical;
        public ulong AvailablePhysical;
        public ulong TotalPageFile;
        public ulong AvailablePageFile;
        public ulong TotalVirtual;
        public ulong AvailableVirtual;
        public ulong AvailableExtendedVirtual;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx status);

    public SystemMetrics()
    {
        lock (gate)
        {
            if (GlobalMemoryStatusEx(ref memory) && memory.TotalPhysical > 0)
                MemoryAvailablePercent = Math.Clamp(memory.AvailablePhysical * 100.0 / memory.TotalPhysical, 0, 100);
            if (GetSystemTimes(out var idle, out var kernel, out var user))
            {
                previousIdle = FileTime.ToTicks(idle);
                previousTotal = FileTime.ToTicks(kernel) + FileTime.ToTicks(user);
            }
        }
    }

    public SystemMetricsSnapshot Next()
    {
        lock (gate)
        {
            if (GlobalMemoryStatusEx(ref memory) && memory.TotalPhysical > 0)
                MemoryAvailablePercent = Math.Clamp(memory.AvailablePhysical * 100.0 / memory.TotalPhysical, 0, 100);
            if (GetSystemTimes(out var idle, out var kernel, out var user))
            {
                var idleNow = FileTime.ToTicks(idle);
                var totalNow = FileTime.ToTicks(kernel) + FileTime.ToTicks(user);
                var totalDelta = totalNow - previousTotal;
                if (totalDelta > 0)
                    CpuPercent = Math.Clamp((1.0 - (idleNow - previousIdle) / (double)totalDelta) * 100, 0, 100);
                previousIdle = idleNow;
                previousTotal = totalNow;
            }
            return new SystemMetricsSnapshot(CpuPercent, MemoryAvailablePercent);
        }
    }
}

public readonly record struct SystemMetricsSnapshot(double CpuPercent, double MemoryAvailablePercent);
