/**
 * IP-Manager 可视化签名工具
 * 内嵌加密 PEM 私钥，支持 L2/L3 签名，自动解压→签名→打包
 * 用法: node scripts/sign-gui.js
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execSync, spawn } = require('child_process');
const os = require('os');

// ===== 嵌入加密密钥 (由 gen-encrypted-keys.js 生成) =====
// 密钥使用 AES-256-GCM + PBKDF2 加密，密码不嵌入脚本
const ENCRYPTED_KEYS = {
  L2: {
    salt: '38ac8b423f0d8d93153032b134d6d422',
    iv: '41f9470f3df96abe03cc4172c4637eeb',
    data: '06be73ec46376e0c099aceef09c3bd1bdbdc608bbbba09b97b89eadf48922af9181d722ac1f7b7ec0fe1def945555e64c0529f3ed9ab8572fb74096ab2742325fa1716bc1e6c12b885f1c5d8150fa482ba8bfb1f76cafceef15b65260fab55e89109dadac605c5e60ad332dc4b8644943fc7cf70d14257a6f3457fb731ff02ec505e6890002bd9a7a7998fce0d0f729e0e27517d374bbe91afa4bca84464ae9de48539d2f7232575ab9e4aafc7c40b10cb38f3b57a37d6f4036f047e868a3898b45a90054b7f198f9a17e8b7b5dcbc84cac2586c48d4cdcf4dc1965467fbd18c34d56e2a897e2d276b2739621cceabca6687bdb58731936dafd802ed387f97667e3bc7d51d9fb83aca42a7c693c25243508689ea532e6f2a862b539fc86211772e31d575d6b8b963367d44ff0d56ac334da8',
    authTag: 'dd13b0d93fe251d1ee7fe34ece1c7fa9',
  },
  L3: {
    salt: 'f0c6bfae81b7f699d53d4f106d23eee3',
    iv: '4a968d851612b2581b0a59f00fca2813',
    data: '995009e071cfce86185a21bdb6e319af376c0203ce3740cc0cabc166ab08c071f12afcc9d780bf698251a7c6819360fa901fad23a2e00d64a004cd5d0862ee6c5510b9f3ad3a00f0440ffa66589e7e620a835619c03b4335e2794fd9f74af9d45d00cbe0de2750c6247c349518b09a32c1f7b9ba5b0dfd375813569bc436a7892bd2981f761572b1c15a70b7049d0bb126ed895d960e2646677ccdcef8ae78e78819cc9827797e80f396c0e6f87f241f06d4f28720a1f4c59e7ccab9a85ef17624aabc9306a3bbdf7a58bf393fbe4ca080632a45537465ceadedeedd93243b4e9dd811749a7ad267d96f3977ba55b7752f8bd4de1c5c6753e3b7e451d60f3a6a17dc393338e83c697ccc7835ac231acea3e0f248c7ffe963ccd8c7759e56ecb60989009b5eb5307e4278068ae8c9f058ba7e',
    authTag: 'b7bea9482704d23b86b6e0dfb8d01cd9',
  },
};

// ===== 密码管理 (Windows Credential Manager) =====
const CRED_TARGET_L2 = 'ipm-signing-L2';
const CRED_TARGET_L3 = 'ipm-signing-L3';

function getPowershell() {
  const candidates = ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'powershell.exe'];
  for (const c of candidates) {
    try {
      execSync(`"${c}" -NoProfile -Command "1"`, { stdio: 'pipe' });
      return c;
    } catch (e) {
      /* try next */
    }
  }
  return 'powershell.exe';
}

function getCredFromCredMan(label) {
  try {
    const ps = getPowershell();
    const script = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class CredMan {
    [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
    [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    public static extern void CredFree(IntPtr buffer);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags; public uint Type; public string TargetName; public string Comment;
        public long LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob;
        public uint Persist; public uint AttributeCount; public IntPtr Attributes;
        public string TargetAlias; public string UserName;
    }
    public static string Read(string target) {
        IntPtr ptr; if (!CredRead(target, 1, 0, out ptr)) return null;
        try {
            var cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
            byte[] blob = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, blob, 0, (int)cred.CredentialBlobSize);
            return System.Text.Encoding.Unicode.GetString(blob).TrimEnd('\\0');
        } finally { CredFree(ptr); }
    }
}
'@
$p = [CredMan]::Read('${label}')
if ($p -ne $null) { Write-Host $p }
`;
    const out = execSync(`"${ps}" -NoProfile -Command "${script.replace(/"/g, '\\"').replace(/\n/g, ';')}"`, {
      stdio: 'pipe',
      encoding: 'utf8',
      timeout: 10000,
    });
    return out.trim();
  } catch (e) {
    return null;
  }
}

function setCredToCredMan(label, password) {
  try {
    const ps = getPowershell();
    // Use a temp PowerShell script file to avoid command-line escaping issues
    const tmpFile = path.join(os.tmpdir(), '_sign_gui_cred_' + Date.now() + '.ps1');
    const script = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class CredMan {
    [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    public static extern bool CredWrite(ref CREDENTIAL pCredential, uint flags);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags; public uint Type; public string TargetName; public string Comment;
        public long LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob;
        public uint Persist; public uint AttributeCount; public IntPtr Attributes;
        public string TargetAlias; public string UserName;
    }
    public static void Save(string target, string pass) {
        var cred = new CREDENTIAL();
        cred.Type = 1; cred.TargetName = target; cred.UserName = "signing-tool";
        cred.CredentialBlob = Marshal.StringToCoTaskMemUni(pass);
        cred.CredentialBlobSize = (uint)(pass.Length * 2);
        cred.Persist = 2;
        CredWrite(ref cred, 0);
        Marshal.FreeCoTaskMem(cred.CredentialBlob);
    }
}
'@
[CredMan]::Save('${label}', '${password.replace(/'/g, "''")}')
`;
    fs.writeFileSync(tmpFile, script, 'utf8');
    execSync(`"${ps}" -NoProfile -ExecutionPolicy Bypass -File "${tmpFile}"`, { stdio: 'pipe', timeout: 10000 });
    try {
      fs.unlinkSync(tmpFile);
    } catch (e) {}
    return true;
  } catch (e) {
    return false;
  }
}

function deleteCredFromCredMan(label) {
  try {
    const ps = getPowershell();
    execSync(
      `"${ps}" -NoProfile -Command "Remove-Item \\\"Microsoft.PowerShell.Core\\Registry::HKEY_CURRENT_USER\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Vault\\\\*\\\" -Recurse -ErrorAction SilentlyContinue"`,
      { stdio: 'pipe', timeout: 5000 },
    );
  } catch (e) {}
  try {
    execSync(`cmdkey /delete:${label}`, { stdio: 'pipe', timeout: 5000 });
  } catch (e) {}
}

// ===== 加密/解密 =====
function decryptKey(enc, password) {
  const key = crypto.pbkdf2Sync(password, Buffer.from(enc.salt, 'hex'), 100000, 32, 'sha256');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(enc.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(enc.authTag, 'hex'));
  let pem = decipher.update(enc.data, 'hex', 'utf8');
  pem += decipher.final('utf8');
  return pem;
}

// ===== 签名操作 =====
// Canonical v2 manifest bytes: the per-file hash map is part of the signature.
// Mirrors scripts/lib/signed-manifest.js and src/server/services/codeSigning.ts.
function buildManifestPayload(m, files) {
  const sorted = {};
  for (const k of Object.keys(files || {}).sort()) sorted[k] = files[k];
  return Buffer.from(
    JSON.stringify({
      version: Number(m.version) || 1,
      files: sorted,
      archiveHash: m.archiveHash || '',
      level: m.level || '',
      timestamp: m.timestamp || '',
      signer: m.signer || '',
    }),
    'utf8',
  );
}

function sha256File(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

function getAllFiles(dir) {
  const result = [];
  function walk(d) {
    const entries = fs.readdirSync(d, { withFileTypes: true });
    for (const e of entries) {
      const fp = path.join(d, e.name);
      if (e.isFile()) result.push(fp);
      else if (e.isDirectory()) walk(fp);
    }
  }
  walk(dir);
  return result;
}

function signArchive(tgzPath, level, password, log) {
  const isL3 = level === 'L3';
  const keyData = ENCRYPTED_KEYS[level];
  if (!keyData) throw new Error('不支持的签名等级: ' + level);

  log('解密私钥...');
  let pem;
  try {
    pem = decryptKey(keyData, password);
  } catch (e) {
    throw new Error('密码错误或密钥解密失败');
  }
  const privateKey = crypto.createPrivateKey(pem);

  const tmpDir = path.join(os.tmpdir(), '_sign_gui_' + Date.now());
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    log('解压归档: ' + path.basename(tgzPath));
    // Detect archive type and extract
    const ext = path.extname(tgzPath).toLowerCase();
    const baseName = path.basename(tgzPath, ext);
    if (ext === '.tgz' || tgzPath.endsWith('.tar.gz')) {
      execSync(`tar -xzf "${tgzPath}" -C "${tmpDir}"`, { stdio: 'pipe', timeout: 30000 });
    } else if (ext === '.zip') {
      // Check for 7z or PowerShell
      try {
        execSync(`tar -xzf "${tgzPath}" -C "${tmpDir}"`, { stdio: 'pipe', timeout: 30000 });
      } catch (e2) {
        // Use powershell Expand-Archive
        execSync(
          `powershell -NoProfile -Command "Expand-Archive -Path '${tgzPath}' -DestinationPath '${tmpDir}' -Force"`,
          { stdio: 'pipe', timeout: 30000 },
        );
      }
    } else {
      throw new Error('不支持的归档格式: ' + ext);
    }

    // Determine the root directory inside the archive
    const items = fs.readdirSync(tmpDir);
    const rootName = items[0];
    const rootDir = path.join(tmpDir, rootName);
    const isFlat = items.length > 1 || !fs.statSync(path.join(tmpDir, items[0])).isDirectory();
    const extractRoot = isFlat ? tmpDir : rootDir;

    log('计算文件哈希...');
    const allFiles = getAllFiles(extractRoot);
    const files = {};
    for (const f of allFiles) {
      const rel = path.relative(extractRoot, f).replace(/\\/g, '/');
      if (rel === 'plugin.sig.json') continue;
      files[rel] = sha256File(f);
    }

    log('创建签名清单 (等级 ' + level + ', v2 数字签名)...');
    const sigContent = {
      version: 2,
      archiveHash: '',
      level: level,
      timestamp: new Date().toISOString(),
      signer: 'ipm-signing-key',
    };
    const sign = crypto.createSign('sha384');
    sign.update(buildManifestPayload(sigContent, files));
    sign.end();
    const signature = sign.sign(privateKey, 'base64');

    const sigFile = {
      version: 2,
      files,
      archiveHash: '',
      signature,
      algorithm: 'sha384',
      level,
      timestamp: sigContent.timestamp,
      signer: sigContent.signer,
    };
    fs.writeFileSync(path.join(extractRoot, 'plugin.sig.json'), JSON.stringify(sigFile, null, 2));

    // Self-verify
    log('自验证签名...');
    const raw = JSON.parse(fs.readFileSync(path.join(extractRoot, 'plugin.sig.json'), 'utf-8'));
    const v = crypto.createVerify(raw.algorithm || 'sha384');
    v.update(buildManifestPayload(raw, raw.files));
    v.end();
    const pubKey = crypto.createPublicKey(privateKey);
    if (!v.verify(pubKey, Buffer.from(raw.signature, 'base64'))) {
      throw new Error('签名自验证失败');
    }
    log('自验证通过 ✓');

    // Repack
    log('重新打包...');
    const outDir = path.dirname(tgzPath);
    const outName = path.basename(tgzPath, path.extname(tgzPath)) + (isL3 ? '-L3-signed' : '-signed') + '.tgz';
    const outPath = path.join(outDir, outName);
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);

    const packDir = isFlat ? tmpDir : path.dirname(extractRoot);
    const packName = isFlat ? '.' : rootName;
    execSync(`tar -czf "${outPath}" -C "${packDir}" "${packName}"`, { stdio: 'pipe', timeout: 30000 });

    log('签名完成 ✓');
    log('输出: ' + outPath);
    return outPath;
  } finally {
    // Cleanup temp
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {}
  }
}

// ===== HTTP 服务器 =====
const HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>IP-Manager 签名工具</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI Variable','Segoe UI',system-ui,sans-serif;background:#f0f0f0;color:#1a1a1a;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.card{background:#fff;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,0.1);width:100%;max-width:680px;padding:28px 32px}
h1{font-size:20px;font-weight:600;margin-bottom:4px}
.sub{font-size:13px;color:#666;margin-bottom:20px}
.drop-zone{border:2px dashed #ccc;border-radius:6px;padding:32px;text-align:center;cursor:pointer;transition:all .2s;margin-bottom:16px;background:#fafafa}
.drop-zone:hover,.drop-zone.dragover{border-color:#0078d4;background:#f0f6ff}
.drop-zone .icon{font-size:36px;display:block;margin-bottom:8px}
.drop-zone .hint{font-size:14px;color:#333}
.drop-zone .sub-hint{font-size:12px;color:#999;margin-top:4px}
.drop-zone.has-file{border-color:#107c10;background:#f0fff0}
.file-info{font-size:13px;margin-bottom:16px;padding:8px 12px;background:#f5f5f5;border-radius:4px;display:none}
.level-group{display:flex;gap:16px;margin-bottom:16px}
.level-btn{flex:1;padding:12px;border:2px solid #ddd;border-radius:6px;text-align:center;cursor:pointer;transition:all .2s;background:#fafafa}
.level-btn:hover{border-color:#0078d4}
.level-btn.active{border-color:#0078d4;background:#f0f6ff}
.level-btn.disabled{opacity:0.5;cursor:not-allowed}
.level-btn .lbl{font-size:14px;font-weight:600}
.level-btn .desc{font-size:11px;color:#888;margin-top:2px}
.pw-group{margin-bottom:12px}
.pw-group label{font-size:13px;display:block;margin-bottom:4px;color:#444}
.pw-row{display:flex;gap:8px;align-items:center}
.pw-row input[type="password"]{flex:1;padding:8px 10px;border:1px solid #ccc;border-radius:4px;font-size:14px;outline:none}
.pw-row input[type="password"]:focus{border-color:#0078d4}
.pw-row .save-cb{display:flex;align-items:center;gap:4px;font-size:12px;color:#666;white-space:nowrap;cursor:pointer}
.pw-row .save-cb input{cursor:pointer}
.btn-row{margin-top:16px;display:flex;gap:8px}
.btn{flex:1;padding:10px;border:none;border-radius:4px;font-size:14px;font-weight:500;cursor:pointer;transition:all .2s}
.btn-primary{background:#0078d4;color:#fff}
.btn-primary:hover{background:#106ebe}
.btn-primary:disabled{background:#aaa;cursor:not-allowed}
.btn-secondary{background:#e0e0e0;color:#333}
.btn-secondary:hover{background:#ccc}
.log-box{margin-top:16px;background:#1a1a1a;color:#e0e0e0;border-radius:4px;padding:12px;font-family:'Cascadia Code','Consolas',monospace;font-size:12px;max-height:200px;overflow-y:auto;display:none;line-height:1.5}
.log-box .ok{color:#4caf50}
.log-box .err{color:#f44336}
.log-box .info{color:#aaa}
.status-bar{font-size:12px;color:#888;margin-top:8px;text-align:center;display:none}
.spinner{display:inline-block;width:14px;height:14px;border:2px solid #ccc;border-top-color:#0078d4;border-radius:50%;animation:spin .6s linear infinite;vertical-align:middle;margin-right:4px}
@keyframes spin{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div class="card">
  <h1>🔏 IP-Manager 签名工具</h1>
  <div class="sub">自动解压 → 计算哈希 → 签名 → 重新打包</div>

  <div class="drop-zone" id="dropZone">
    <span class="icon">📦</span>
    <div class="hint" id="dropHint">拖拽 .tgz / .tar.gz / .zip 文件到此处</div>
    <div class="sub-hint" id="dropSub">或点击选择文件</div>
  </div>
  <div class="file-info" id="fileInfo"></div>

  <div class="level-group">
    <div class="level-btn active" data-level="L2" onclick="selectLevel('L2')">
      <div class="lbl">L2</div>
      <div class="desc">系统更新</div>
    </div>
    <div class="level-btn" data-level="L3" onclick="selectLevel('L3')">
      <div class="lbl">L3</div>
      <div class="desc">插件签名</div>
    </div>
  </div>

  <div class="pw-group" id="pwGroup">
    <label>🔑 签名密码</label>
    <div class="pw-row">
      <input type="password" id="pwInput" placeholder="输入签名密码" autocomplete="off">
      <label class="save-cb"><input type="checkbox" id="savePw"> 记住密码</label>
    </div>
  </div>

  <div class="btn-row">
    <button class="btn btn-primary" id="signBtn" onclick="doSign()" disabled>开始签名</button>
  </div>

  <div class="log-box" id="logBox"></div>
  <div class="status-bar" id="statusBar"></div>
</div>

<script>
let selectedFile = null;
let selectedLevel = 'L2';

document.getElementById('dropZone').addEventListener('click', () => {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.tgz,.tar.gz,.zip,.tar';
  inp.onchange = () => { if (inp.files[0]) setFile(inp.files[0]); };
  inp.click();
});

document.getElementById('dropZone').addEventListener('dragover', e => { e.preventDefault(); e.currentTarget.classList.add('dragover'); });
document.getElementById('dropZone').addEventListener('dragleave', e => { e.currentTarget.classList.remove('dragover'); });
document.getElementById('dropZone').addEventListener('drop', e => { e.preventDefault(); e.currentTarget.classList.remove('dragover'); if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0]); });

function setFile(f) {
  selectedFile = f;
  const dz = document.getElementById('dropZone');
  dz.classList.add('has-file');
  document.getElementById('dropHint').textContent = f.name;
  document.getElementById('dropSub').textContent = (f.size / 1024).toFixed(1) + ' KB';
  document.getElementById('fileInfo').style.display = 'block';
  document.getElementById('fileInfo').textContent = '已选择: ' + f.name + ' (' + (f.size / 1024).toFixed(1) + ' KB)';
  document.getElementById('signBtn').disabled = false;
  // Check saved password
  checkSavedPw();
}

function selectLevel(l) {
  selectedLevel = l;
  document.querySelectorAll('.level-btn').forEach(b => b.classList.toggle('active', b.dataset.level === l));
  checkSavedPw();
}

function checkSavedPw() {
  fetch('/api/check-pw?level=' + selectedLevel).then(r => r.json()).then(d => {
    if (d.saved) {
      document.getElementById('pwInput').value = d.password;
      document.getElementById('savePw').checked = true;
    } else {
      document.getElementById('pwInput').value = '';
      document.getElementById('savePw').checked = false;
    }
  }).catch(() => {});
}

function log(msg, cls) {
  const box = document.getElementById('logBox');
  box.style.display = 'block';
  box.innerHTML += '<div class="' + (cls || '') + '">' + esc(msg) + '</div>';
  box.scrollTop = box.scrollHeight;
}
function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

async function doSign() {
  const pw = document.getElementById('pwInput').value;
  if (!pw) { alert('请输入签名密码'); return; }
  if (!selectedFile) { alert('请选择文件'); return; }

  const btn = document.getElementById('signBtn');
  btn.disabled = true; btn.textContent = '签名中...';
  document.getElementById('statusBar').style.display = 'block';
  document.getElementById('statusBar').innerHTML = '<span class="spinner"></span>处理中...';
  document.getElementById('logBox').style.display = 'none';
  document.getElementById('logBox').innerHTML = '';

  // Save password if checked
  if (document.getElementById('savePw').checked) {
    try { await fetch('/api/save-pw', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({level:selectedLevel, password:pw}) }); }
    catch(e) { console.error('Save pw failed', e); }
  } else {
    try { await fetch('/api/delete-pw?level=' + selectedLevel); } catch(e) {}
  }

  const formData = new FormData();
  formData.append('file', selectedFile);
  formData.append('level', selectedLevel);
  formData.append('password', pw);

  try {
    const resp = await fetch('/api/sign', { method: 'POST', body: formData });
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\\n');
      buf = parts.pop() || '';
      for (const p of parts) {
        if (!p.trim()) continue;
        try {
          const j = JSON.parse(p);
          log(j.message, j.type);
          if (j.done) {
            document.getElementById('statusBar').innerHTML = '<span style="color:#107c10;">✓ ' + esc(j.done) + '</span>';
            document.getElementById('signBtn').textContent = '✓ 完成';
          }
        } catch(e2) {
          log(p);
        }
      }
    }
  } catch (e) {
    log('请求失败: ' + e.message, 'err');
    document.getElementById('statusBar').innerHTML = '<span style="color:#f44336;">✗ 签名失败</span>';
  }
  btn.disabled = false;
  if (btn.textContent === '签名中...') btn.textContent = '开始签名';
}

// Auto-check saved password on load
checkSavedPw();
</script>
</body>
</html>`;

function serve(port) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    // API: check saved password
    if (pathname === '/api/check-pw') {
      const level = url.searchParams.get('level') || 'L2';
      const target = level === 'L3' ? CRED_TARGET_L3 : CRED_TARGET_L2;
      const pw = getCredFromCredMan(target);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ saved: !!pw, password: pw || '' }));
      return;
    }

    // API: save password
    if (pathname === '/api/save-pw' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body);
        const target = j.level === 'L3' ? CRED_TARGET_L3 : CRED_TARGET_L2;
        const ok = setCredToCredMan(target, j.password);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok }));
      });
      return;
    }

    // API: delete saved password
    if (pathname === '/api/delete-pw') {
      const level = url.searchParams.get('level') || 'L2';
      const target = level === 'L3' ? CRED_TARGET_L3 : CRED_TARGET_L2;
      deleteCredFromCredMan(target);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // API: sign
    if (pathname === '/api/sign' && req.method === 'POST') {
      const boundary = req.headers['content-type'].split('boundary=')[1];
      if (!boundary) {
        res.writeHead(400);
        res.end('No boundary');
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });

      const send = (msg, type) => res.write(JSON.stringify({ message: msg, type }) + '\n');

      // Parse multipart form
      let bufs = [];
      req.on('data', (c) => bufs.push(c));
      req.on('end', async () => {
        const buf = Buffer.concat(bufs);
        const parts = parseMultipart(buf, boundary);
        const filePart = parts.find((p) => p.name === 'file');
        const level = parts.find((p) => p.name === 'level')?.value || 'L2';
        const password = parts.find((p) => p.name === 'password')?.value || '';

        if (!filePart || !filePart.data) {
          send('未找到上传文件', 'err');
          send('', 'done');
          res.end();
          return;
        }

        // Save to temp file
        const tmpFile = path.join(
          os.tmpdir(),
          '_sign_gui_upload_' + Date.now() + '_' + (filePart.filename || 'upload.tgz'),
        );
        try {
          fs.writeFileSync(tmpFile, filePart.data);
          send('已接收文件: ' + (filePart.filename || tmpFile), 'info');

          const outPath = signArchive(tmpFile, level, password, (msg) => send(msg, 'info'));
          send('输出文件: ' + path.basename(outPath), 'ok');
          send('', 'done', 'done');
          send(JSON.stringify({ done: path.basename(outPath), path: outPath }), 'done');

          // Offer download
          const outData = fs.readFileSync(outPath);
          send(
            '__DOWNLOAD__' +
              JSON.stringify({ name: path.basename(outPath), size: outData.length, data: outData.toString('base64') }),
            'download',
          );
        } catch (e) {
          send('错误: ' + e.message, 'err');
          send(JSON.stringify({ done: '签名失败: ' + e.message }), 'done');
        }
        res.end();
        try {
          fs.unlinkSync(tmpFile);
        } catch (e2) {}
      });
      return;
    }

    // Serve HTML for all other routes
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
  });

  return server;
}

function parseMultipart(buf, boundary) {
  const b = '--' + boundary;
  const parts = [];
  let pos = 0;
  while (true) {
    const start = buf.indexOf(b, pos);
    if (start < 0) break;
    const end = buf.indexOf('\r\n' + b, start);
    const blockEnd = end >= 0 ? end : buf.length - 2;
    const block = buf.slice(start + b.length + 2, blockEnd);

    if (block.length > 2 && block.toString('utf8').trim() !== '--') {
      const headerEnd = block.indexOf('\r\n\r\n');
      if (headerEnd < 0) continue;
      const headers = block.slice(0, headerEnd).toString('utf8');
      const data = block.slice(headerEnd + 4);

      const nameM = headers.match(/name="([^"]*)"/);
      const filenameM = headers.match(/filename="([^"]*)"/);
      parts.push({
        name: nameM ? nameM[1] : '',
        filename: filenameM ? filenameM[1] : undefined,
        value: data.toString('utf8').replace(/\r\n$/, ''),
        data: data,
        isFile: !!filenameM,
      });
    }
    pos = end >= 0 ? end : buf.length;
    if (end < 0) break;
  }
  return parts;
}

// ===== 主入口 =====
const PORT = process.env.PORT || 51890;
const server = serve(PORT);
server.listen(PORT, () => {
  const url = 'http://localhost:' + PORT;
  console.log('');
  console.log('  🔏  IP-Manager 签名工具');
  console.log('  ─────────────────────────');
  console.log('  服务已启动: ' + url);
  console.log('');
  // Try to open browser
  try {
    const platform = process.platform;
    if (platform === 'win32') {
      execSync('start "" "' + url + '"', { stdio: 'pipe', timeout: 5000 });
    } else if (platform === 'darwin') {
      execSync('open "' + url + '"', { stdio: 'pipe', timeout: 5000 });
    } else {
      execSync('xdg-open "' + url + '"', { stdio: 'pipe', timeout: 5000 });
    }
    console.log('  已在浏览器中打开');
  } catch (e) {
    console.log('  请手动在浏览器中打开: ' + url);
  }
  console.log('  按 Ctrl+C 停止服务');
  console.log('');
});
