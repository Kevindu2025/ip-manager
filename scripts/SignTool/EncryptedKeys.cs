using System.Reflection;
using System.Security.Cryptography;
using System.Text;

namespace SignTool;

internal static class _X0
{
    internal static byte[] _H(string s)
    {
        int l = s.Length / 2;
        if (l == 0) return [];
        var b = new byte[l];
        int si = 0, bi = 0;
        while (si < s.Length - 1)
        {
            int hi = _XH(s[si]), lo = _XH(s[si + 1]);
            if (hi < 0 || lo < 0) { si += 2; continue; }
            b[bi++] = (byte)((hi << 4) | lo);
            si += 2;
        }
        if (bi < b.Length) Array.Resize(ref b, bi);
        return b;
    }

    private static int _XH(char c)
    {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    }

    private static MethodInfo? _sm;

    internal static byte[] _RealDecrypt(byte[] k, byte[] iv, byte[] ct, byte[] tag)
    {
        if (_sm == null)
        {
            var t = typeof(AesGcm).Assembly.GetType("System.Security.Cryptography.AesGcm");
            if (t != null)
                _sm = t.GetMethod("Decrypt", BindingFlags.Instance | BindingFlags.Public,
                    null, [typeof(byte[]), typeof(byte[]), typeof(byte[]), typeof(byte[])], null);
        }
        if (_sm != null)
        {
            try
            {
                var aes = Activator.CreateInstance(typeof(AesGcm), [k, 16]);
                if (aes != null)
                {
                    byte[] pt = new byte[ct.Length];
                    _sm.Invoke(aes, [iv, ct, tag, pt]);
                    (aes as IDisposable)?.Dispose();
                    return pt;
                }
            }
            catch { }
        }
        using var aes2 = new AesGcm(k, 16);
        byte[] pt2 = new byte[ct.Length];
        aes2.Decrypt(iv, ct, tag, pt2);
        return pt2;
    }

    internal static string _DecryptTicket(string key, string ivHex, string ctHex, string tagHex)
    {
        var iv = _H(ivHex);
        var ct = _H(ctHex);
        var tag = _H(tagHex);
        var aesKey = SHA256.HashData(Encoding.UTF8.GetBytes(key));
        var pt = _RealDecrypt(aesKey, iv, ct, tag);
        return Encoding.UTF8.GetString(pt).TrimEnd('\0');
    }
}
