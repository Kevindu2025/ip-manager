using System.Runtime.InteropServices;
using System.Text;

namespace SignTool;

internal static class _C
{
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CredWriteW(ref CREDENTIALW credential, uint flags);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CredDeleteW(string target, uint type, uint flags);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern void CredFree(IntPtr buffer);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIALW
    {
        public uint Flags;
        public uint Type;
        public IntPtr TargetName;
        public IntPtr Comment;
        public long LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public IntPtr TargetAlias;
        public IntPtr UserName;
    }

    private static string _T(string level) => "ipm-api-key-" + level;
    private static string _U() => "signing-tool";

    internal static string? _Get(string level)
    {
        var target = _T(level);
        if (!CredReadW(target, 1, 0, out var ptr)) return null;
        try
        {
            var cred = Marshal.PtrToStructure<CREDENTIALW>(ptr);
            var blob = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, blob, 0, (int)cred.CredentialBlobSize);
            return Encoding.Unicode.GetString(blob).TrimEnd('\0');
        }
        finally { CredFree(ptr); }
    }

    internal static void _Save(string level, string apiKey)
    {
        _Delete(level);
        var target = _T(level);
        var tName = Marshal.StringToCoTaskMemUni(target);
        var uName = Marshal.StringToCoTaskMemUni(_U());
        var pBlob = Marshal.StringToCoTaskMemUni(apiKey);

        try
        {
            var cred = new CREDENTIALW
            {
                Type = 1,
                TargetName = tName,
                UserName = uName,
                CredentialBlob = pBlob,
                CredentialBlobSize = (uint)(apiKey.Length * 2),
                Persist = 2
            };
            CredWriteW(ref cred, 0);
        }
        finally
        {
            Marshal.FreeCoTaskMem(tName);
            Marshal.FreeCoTaskMem(uName);
            Marshal.FreeCoTaskMem(pBlob);
        }
    }

    internal static void _Delete(string level)
    {
        try { CredDeleteW(_T(level), 1, 0); } catch { }
    }
}
