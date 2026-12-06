using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace Aurora.Windows;

/// <summary>
/// 密码库载荷的本地存储。载荷本身已由 <c>js/passwords.js</c> 用 PBKDF2 + AES-GCM 加密，
/// 这里再用 Windows DPAPI（当前用户作用域）包一层，明文账户信息不以可读形式落盘。
/// </summary>
public static class PasswordVaultStore
{
    private const int CryptProtectUiForbidden = 0x1;
    private const int MaxPayloadBytes = 4 * 1024 * 1024;
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("Aurora.Passwords.v1");
    private static readonly string DefaultFilePath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Aurora", "vault.dat");

    /// <summary>允许测试通过 AURORA_VAULT_PATH 指向临时文件，避免触碰真实密码库。</summary>
    private static string FilePath
    {
        get
        {
            var overridden = Environment.GetEnvironmentVariable("AURORA_VAULT_PATH");
            return string.IsNullOrWhiteSpace(overridden) ? DefaultFilePath : Path.GetFullPath(overridden);
        }
    }

    private static string DirectoryPath => Path.GetDirectoryName(FilePath) ?? ".";

    public static string? LoadJson()
    {
        try
        {
            if (!File.Exists(FilePath))
                return null;
            var protectedBytes = File.ReadAllBytes(FilePath);
            if (protectedBytes.Length is 0 or > MaxPayloadBytes)
                return null;
            var plain = Unprotect(protectedBytes);
            if (plain is null || plain.Length is 0 or > MaxPayloadBytes)
                return null;
            using var document = JsonDocument.Parse(plain);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
                return null;
            return Encoding.UTF8.GetString(plain);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    public static bool SaveJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return false;
        var bytes = Encoding.UTF8.GetBytes(json);
        if (bytes.Length > MaxPayloadBytes)
            return false;
        try
        {
            // 先做一次结构校验，避免把无效内容写进唯一的密码库文件。
            using var document = JsonDocument.Parse(bytes);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
                return false;
            var protectedBytes = Protect(bytes);
            if (protectedBytes is null)
                return false;
            Directory.CreateDirectory(DirectoryPath);
            var temp = FilePath + ".tmp";
            File.WriteAllBytes(temp, protectedBytes);
            File.Move(temp, FilePath, true);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return false;
        }
    }

    /// <summary>文档创建前注入外壳保存的载荷，供 passwords.js 同步读取。</summary>
    public static string BuildInjectionScript()
    {
        var json = LoadJson();
        var body = json is null
            ? "window.__AURORA_VAULT_PAYLOAD__=null;"
            : "window.__AURORA_VAULT_PAYLOAD__=" + json + ";";
        // 只对 Aurora 虚拟主机注入：即使未来标签误载远程文档，也不会把设备密钥交给页面。
        return "(function(){if(window.top!==window||location.protocol!=='https:'||" +
               "location.hostname!=='aurora.local')return;" + body + "})();";
    }

    private static byte[]? Protect(byte[] data) => Transform(data, protect: true);
    private static byte[]? Unprotect(byte[] data) => Transform(data, protect: false);

    private static byte[]? Transform(byte[] data, bool protect)
    {
        var input = ToBlob(data);
        var entropy = ToBlob(Entropy);
        var output = default(DataBlob);
        try
        {
            var ok = protect
                ? CryptProtectData(ref input, "Aurora password vault", ref entropy, IntPtr.Zero, IntPtr.Zero,
                    CryptProtectUiForbidden, out output)
                : CryptUnprotectData(ref input, IntPtr.Zero, ref entropy, IntPtr.Zero, IntPtr.Zero,
                    CryptProtectUiForbidden, out output);
            if (!ok || output.Data == IntPtr.Zero || output.Size <= 0)
                return null;
            var result = new byte[output.Size];
            Marshal.Copy(output.Data, result, 0, result.Length);
            return result;
        }
        finally
        {
            // 输入缓冲由 AllocHGlobal 分配；DPAPI 输出由 LocalAlloc 分配，需分别释放。
            Marshal.FreeHGlobal(input.Data);
            Marshal.FreeHGlobal(entropy.Data);
            if (output.Data != IntPtr.Zero)
                LocalFree(output.Data);
        }
    }

    private static DataBlob ToBlob(byte[] data)
    {
        var blob = new DataBlob { Size = data.Length, Data = Marshal.AllocHGlobal(Math.Max(1, data.Length)) };
        if (data.Length > 0)
            Marshal.Copy(data, 0, blob.Data, data.Length);
        return blob;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int Size;
        public IntPtr Data;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptProtectData(ref DataBlob dataIn, string? description, ref DataBlob entropy,
        IntPtr reserved, IntPtr prompt, int flags, out DataBlob dataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptUnprotectData(ref DataBlob dataIn, IntPtr description, ref DataBlob entropy,
        IntPtr reserved, IntPtr prompt, int flags, out DataBlob dataOut);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr handle);
}
