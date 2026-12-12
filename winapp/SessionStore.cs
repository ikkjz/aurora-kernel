using System.IO;
using System.Text.Json;

namespace Aurora.Windows;

public sealed class SessionSnapshot
{
    public List<string> Urls { get; set; } = [];
    public int ActiveIndex { get; set; }
    public double Left { get; set; }
    public double Top { get; set; }
    public double Width { get; set; }
    public double Height { get; set; }
    public int PlacementVersion { get; set; }
    public bool Maximized { get; set; }
    public bool DarkMode { get; set; }
    /// <summary>设置项：下次启动是否恢复上次的标签页（默认不恢复，只打开起始页）。</summary>
    public bool RestoreTabs { get; set; }
}

public static class SessionStore
{
    private static readonly string DirectoryPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Aurora");
    private static readonly string FilePath = Path.Combine(DirectoryPath, "session.json");

    public static SessionSnapshot? Load()
    {
        try
        {
            if (!File.Exists(FilePath))
                return null;
            var snapshot = JsonSerializer.Deserialize<SessionSnapshot>(File.ReadAllText(FilePath));
            return snapshot is { Urls.Count: > 0 } ? snapshot : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    public static void Save(SessionSnapshot snapshot)
    {
        Directory.CreateDirectory(DirectoryPath);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(snapshot));
    }
}
