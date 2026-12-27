using System.IO;
using System.Formats.Tar;
using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace SignTool;

internal class _P : EventArgs
{
    internal string _m { get; }
    internal bool _e { get; }
    internal _P(string m, bool e) { _m = m; _e = e; }
}

internal static class _Q
{
    internal static event EventHandler<_P>? _h;
    internal static void _(string m, bool e = false) => _h?.Invoke(null, new _P(m, e));
}

internal struct _B
{
    internal bool _ok;
    internal string? _out;
    internal string? _err;
}

internal static class _S
{
    private static readonly HttpClient _http = new();
    private static string _baseUrl = "https://square-pond-d248.kevindu2025.workers.dev";

    internal static void _SetBaseUrl(string url) => _baseUrl = url.TrimEnd('/');

    private static string? _FindUpwards(string dir, string file)
    {
        var d = AppDomain.CurrentDomain.BaseDirectory;
        for (int i = 0; i < 8; i++)
        {
            var candidate = Path.Combine(d, dir, file);
            if (File.Exists(candidate)) return candidate;
            var parent = Directory.GetParent(d);
            if (parent == null) break;
            d = parent.FullName;
        }
        return null;
    }

    private static string _F(string path)
    {
        using var s = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(s)).ToLowerInvariant();
    }

    private static List<string> _W(string dir)
    {
        var r = new List<string>();
        var stack = new Stack<string>();
        stack.Push(dir);
        while (stack.Count > 0)
        {
            var d = stack.Pop();
            foreach (var e in Directory.EnumerateFileSystemEntries(d))
            {
                if (Directory.Exists(e)) stack.Push(e);
                else r.Add(e);
            }
        }
        return r;
    }

    internal static _B _Sign(string ap, string lv, string apiKey)
    {
        try
        {
            string tmpDir = Path.Combine(Path.GetTempPath(), "_st_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tmpDir);
            _Q._("解压: " + Path.GetFileName(ap));

            var ext = Path.GetExtension(ap).ToLowerInvariant();
            if (ext == ".tgz" || ap.EndsWith(".tar.gz", StringComparison.OrdinalIgnoreCase))
                { using var gz = File.OpenRead(ap); using var dc = new GZipStream(gz, CompressionMode.Decompress); TarFile.ExtractToDirectory(dc, tmpDir, true); }
            else if (ext == ".tar")
                { using var s = File.OpenRead(ap); TarFile.ExtractToDirectory(s, tmpDir, true); }
            else if (ext == ".zip")
                ZipFile.ExtractToDirectory(ap, tmpDir, true);
            else
                { return new _B { _ok = false, _err = "不支持的格式: " + ext }; }

            var items = Directory.GetFileSystemEntries(tmpDir);
            var extractRoot = (items.Length == 1 && Directory.Exists(items[0])) ? items[0] : tmpDir;

            _Q._("计算哈希...");
            var all = _W(extractRoot);
            var files = new Dictionary<string, string>();
            foreach (var f in all)
            {
                var rel = Path.GetRelativePath(extractRoot, f).Replace('\\', '/');
                if (rel == "plugin.sig.json") continue;
                files[rel] = _F(f);
            }

            _Q._("验证密钥...");
            var authBody = JsonSerializer.Serialize(new { key = apiKey, level = lv });
            var authRes = _http.PostAsync(_baseUrl + "/auth", new StringContent(authBody, Encoding.UTF8, "application/json")).Result;
            if (!authRes.IsSuccessStatusCode)
            {
                var err = JsonSerializer.Deserialize<JsonElement>(authRes.Content.ReadAsStringAsync().Result);
                return new _B { _ok = false, _err = err.TryGetProperty("error", out var e) ? e.GetString() : "auth failed" };
            }
            var authJson = JsonSerializer.Deserialize<JsonElement>(authRes.Content.ReadAsStringAsync().Result);
            var ticket = _X0._DecryptTicket(apiKey,
                authJson.GetProperty("iv").GetString()!,
                authJson.GetProperty("ct").GetString()!,
                authJson.GetProperty("tag").GetString()!);

            _Q._("签名 (" + lv + ")...");
            var signBody = JsonSerializer.Serialize(new { key = apiKey, level = lv, files });
            var signRes = _http.PostAsync(_baseUrl + "/sign", new StringContent(signBody, Encoding.UTF8, "application/json")).Result;
            if (!signRes.IsSuccessStatusCode)
            {
                var err = JsonSerializer.Deserialize<JsonElement>(signRes.Content.ReadAsStringAsync().Result);
                return new _B { _ok = false, _err = err.TryGetProperty("error", out var e) ? e.GetString() : "sign failed" };
            }
            var manifest = JsonSerializer.Deserialize<JsonElement>(signRes.Content.ReadAsStringAsync().Result);

            _Q._("写入 plugin.sig.json...");
            File.WriteAllText(Path.Combine(extractRoot, "plugin.sig.json"),
                JsonSerializer.Serialize(manifest, new JsonSerializerOptions { WriteIndented = true }));

            _Q._("自验证...");
            var vk = ECDsa.Create();
            var pubKeyPath = _FindUpwards(".keys", "signing-key.pub");
            if (pubKeyPath == null) return new _B { _ok = false, _err = "未找到 signing-key.pub" };
            vk.ImportFromPem(File.ReadAllText(pubKeyPath));
            var sig = manifest.GetProperty("signature").GetString()!;
            var ts = manifest.GetProperty("timestamp").GetString()!;
            var ro = new Dictionary<string, object?> { ["version"] = 1, ["files"] = files, ["archiveHash"] = "", ["level"] = lv, ["timestamp"] = ts, ["signer"] = "ipm-signing-key" };
            if (!vk.VerifyData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(ro)), Convert.FromBase64String(sig), HashAlgorithmName.SHA384))
                return new _B { _ok = false, _err = "自验证失败" };
            _Q._("自验证通过");

            _Q._("打包...");
            var outDir = Path.GetDirectoryName(ap)!;
            var outName = Path.GetFileNameWithoutExtension(ap) + (lv == "L3" ? "-L3-signed" : "-signed") + ".tgz";
            var outPath = Path.Combine(outDir, outName);
            if (File.Exists(outPath)) File.Delete(outPath);
            using (var os = File.Create(outPath))
            using (var gs = new GZipStream(os, CompressionMode.Compress))
                TarFile.CreateFromDirectory(extractRoot == tmpDir ? tmpDir : Path.GetDirectoryName(extractRoot)!, gs, false);

            try { Directory.Delete(tmpDir, true); } catch { }

            _Q._("完成: " + outPath);
            return new _B { _ok = true, _out = outPath };
        }
        catch (Exception ex)
        {
            return new _B { _ok = false, _err = ex.Message };
        }
    }
}
