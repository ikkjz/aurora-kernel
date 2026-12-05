using System.IO;
using System.Text;
using Aurora.Windows;
using Xunit;

namespace Aurora.Windows.Tests;

public class PasswordVaultStoreTests : IDisposable
{
    private readonly string directory;
    private readonly string? previousOverride;

    public PasswordVaultStoreTests()
    {
        directory = Path.Combine(Path.GetTempPath(), "aurora-vault-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        previousOverride = Environment.GetEnvironmentVariable("AURORA_VAULT_PATH");
        Environment.SetEnvironmentVariable("AURORA_VAULT_PATH", Path.Combine(directory, "vault.dat"));
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("AURORA_VAULT_PATH", previousOverride);
        try { Directory.Delete(directory, true); } catch (IOException) { }
    }

    [Fact]
    public void MissingVaultLoadsAsNull()
    {
        Assert.Null(PasswordVaultStore.LoadJson());
    }

    [Fact]
    public void SaveThenLoadRoundTrips()
    {
        const string json = "{\"version\":1,\"salt\":\"abc\",\"data\":\"xyz\"}";
        Assert.True(PasswordVaultStore.SaveJson(json));
        Assert.Equal(json, PasswordVaultStore.LoadJson());
    }

    [Fact]
    public void VaultFileDoesNotContainPlaintext()
    {
        const string secret = "very-secret-password-value";
        Assert.True(PasswordVaultStore.SaveJson("{\"entry\":\"" + secret + "\"}"));
        var bytes = File.ReadAllBytes(Path.Combine(directory, "vault.dat"));
        Assert.DoesNotContain(secret, Encoding.UTF8.GetString(bytes));
        Assert.True(bytes.Length > 16);
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("[1,2,3]")]
    [InlineData("")]
    public void InvalidPayloadIsRejected(string json)
    {
        Assert.False(PasswordVaultStore.SaveJson(json));
        Assert.Null(PasswordVaultStore.LoadJson());
    }

    [Fact]
    public void InjectionScriptEmbedsSavedVault()
    {
        const string json = "{\"version\":1}";
        Assert.True(PasswordVaultStore.SaveJson(json));
        var script = PasswordVaultStore.BuildInjectionScript();
        Assert.Contains("__AURORA_VAULT_PAYLOAD__", script);
        Assert.Contains(json, script);
    }
}
