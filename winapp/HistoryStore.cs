using System.IO;
using System.Text.Json;

namespace Aurora.Windows;

public sealed class HistoryEntry
{
    public string Url { get; set; } = "";
    public string Title { get; set; } = "";
    public DateTime LastVisit { get; set; }
    public int Visits { get; set; } = 1;
}

/// 轻量访问历史：按 URL 去重、最近优先，供地址栏输入联想使用。
public static class HistoryStore
{
    private const int Capacity = 300;
    private static readonly string DirectoryPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Aurora");
    private static readonly string FilePath = Path.Combine(DirectoryPath, "history.json");
    private static readonly object Gate = new();
    private static List<HistoryEntry>? cache;

    public static void Add(string url, string title)
    {
        lock (Gate)
        {
            var list = Load();
            var visits = 1;
            var index = list.FindIndex(item => item.Url == url);
            if (index >= 0)
            {
                visits = Math.Max(1, list[index].Visits) + 1;
                list.RemoveAt(index);
            }
            list.Insert(0, new HistoryEntry { Url = url, Title = title, LastVisit = DateTime.Now, Visits = visits });
            if (list.Count > Capacity)
                list.RemoveRange(Capacity, list.Count - Capacity);
            try
            {
                Directory.CreateDirectory(DirectoryPath);
                File.WriteAllText(FilePath, JsonSerializer.Serialize(list));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
            }
        }
    }

    public static List<HistoryEntry> Query(string text, int take)
    {
        lock (Gate)
        {
            if (string.IsNullOrWhiteSpace(text))
                return [];
            return Load()
                .Where(item => item.Url.Contains(text, StringComparison.OrdinalIgnoreCase)
                               || item.Title.Contains(text, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(item => item.LastVisit)
                .Take(take)
                .ToList();
        }
    }

    /// 按最近访问倒序取前 take 条，供地址栏联想排序参考。
    public static List<HistoryEntry> Recent(int take)
    {
        lock (Gate)
        {
            return Load()
                .OrderByDescending(item => item.LastVisit)
                .Take(take)
                .ToList();
        }
    }

    /// 访问次数榜前 take 名（同次数按最近时间），供起始页"最近访问"卡片使用。
    public static List<HistoryEntry> TopByVisits(int take)
    {
        lock (Gate)
        {
            return Load()
                .OrderByDescending(item => Math.Max(1, item.Visits))
                .ThenByDescending(item => item.LastVisit)
                .Take(take)
                .ToList();
        }
    }

    private static List<HistoryEntry> Load()
    {
        if (cache is not null)
            return cache;
        try
        {
            if (File.Exists(FilePath))
            {
                cache = JsonSerializer.Deserialize<List<HistoryEntry>>(File.ReadAllText(FilePath)) ?? [];
                return cache;
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
        }
        cache = [];
        return cache;
    }
}
