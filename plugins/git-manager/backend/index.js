// Git Manager plugin: GitLab EE relay & version control + deb builder + signing tool.
// Backend entry: (app, pool) => mount routes under /api/v1/git.
//
// Features:
//   1. GitLab relay (projects/branches/commits/tree/raw/clone/pull/push/import)
//   2. Embedded GitLab UI via iframe with auto-login (SSO) - same-host cookie
//   3. Deb quick packaging: upload files + visual metadata -> system dpkg-deb -> download
//   4. Signing tool: built-in AES-256-GCM encrypted signing key (key = sha256(password)),
//      every signing requires the password; outputs canonical .sig.json identical to
//      scripts/sign-file.js (data + signature + algorithm + level + signer + certExpiry + timestamp);
//      verification uses the bundled public key (signing-key.pub), no password needed

const express = require('express');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WORKSPACE = '/var/lib/git-manager/ws';
const DEB_DIR = '/var/lib/git-manager/deb';
const SIG_DIR = '/var/lib/git-manager/sig';
const IPM_SRC = '/var/lib/git-manager/ipm-src';
const IPM_LOG_DIR = '/var/lib/git-manager/ipm-build';
const NAME = 'git-manager';
const VERSION = '2.1.4';
const KEY_ENC_PATH = path.join(__dirname, 'signing-key.enc');
const ipmJobs = new Map(); // id -> { id, logPath, startedAt, done, success, debFile, debUrl }

function ok(res, data) {
  res.json({ code: 200, message: 'success', data });
}

function fail(res, status, message) {
  res.status(status).json({ code: status, message, data: null });
}

function run(cmd, args, timeoutMs = 120000, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, cwd }, (err, stdout, stderr) => {
      resolve({
        code: err ? (err.code != null ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

// ---- settings (plugins.settings) ----
async function getSettings(pool) {
  try {
    const r = await pool.query('SELECT settings FROM plugins WHERE name = $1', [NAME]);
    if (!r.rows.length) return {};
    const s = r.rows[0].settings;
    return typeof s === 'string' ? JSON.parse(s) : s || {};
  } catch {
    return {};
  }
}

async function saveSettings(pool, patch) {
  await pool.query("UPDATE plugins SET settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb WHERE name = $2", [
    JSON.stringify(patch),
    NAME,
  ]);
}

// ---- GitLab API relay ----
async function gl(pool, method, urlPath, body, query) {
  const s = await getSettings(pool);
  const base = String(s.baseUrl || 'http://127.0.0.1:9000').replace(/\/+$/, '');
  const token = String(s.token || '');
  if (!base || !token) {
    return { code: 0, httpStatus: 0, err: '未配置 GitLab 地址或令牌(设置 → 保存)' };
  }
  const qs = query ? '?' + new URLSearchParams(query).toString() : '';
  const headers = { 'PRIVATE-TOKEN': token };
  let bodyObj = null;
  if (body) {
    headers['Content-Type'] = 'application/json';
    bodyObj = JSON.stringify(body);
  }
  try {
    const resp = await fetch(base + urlPath + qs, {
      method,
      headers,
      body: bodyObj,
      signal: AbortSignal.timeout(60000),
    });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { code: 0, httpStatus: resp.status, json, text };
  } catch (e) {
    return { code: 0, httpStatus: 0, err: String(e.message || e) };
  }
}

// ---- embedded GitLab SSO ----
// Browser cannot share cookies across ports, but ip-manager and GitLab share the
// same host (192.168.31.218). Cookies are host-scoped (not port-scoped), so we
// sign in to GitLab here with root credentials, get the session cookie, and
// return it as Set-Cookie to the browser. The iframe then loads GitLab with the
// cookie -> auto login.
let ssoSession = { cookie: null, expiresAt: 0 };

async function gitlabSignIn(pool) {
  const s = await getSettings(pool);
  const base = String((s && s.baseUrl) || 'http://127.0.0.1:9000').replace(/\/+$/, '');
  // Step 1: GET sign-in page -> extract CSRF token + session cookie
  let resp = await fetch(base + '/users/sign_in', { redirect: 'manual', signal: AbortSignal.timeout(30000) });
  const page = await resp.text();
  let csrf = '';
  const m = page.match(/name="authenticity_token" value="([^"]+)"/);
  if (m) csrf = m[1];
  const setCookies = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [];
  const jar = new Map();
  for (const c of setCookies) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
  const cookieStr = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  // Step 2: POST credentials
  const form = new URLSearchParams();
  form.set('authenticity_token', csrf);
  form.set('user[login]', 'root');
  form.set('user[password]', '1a2s3d@f');
  form.set('user[remember_me]', '1');
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Cookie: cookieStr,
    'User-Agent': 'Mozilla/5.0 ipm-gitman-sso',
    Referer: base + '/users/sign_in',
  };
  let resp2 = await fetch(base + '/users/sign_in', {
    method: 'POST',
    headers,
    body: form.toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  });
  const setCookies2 = resp2.headers.getSetCookie ? resp2.headers.getSetCookie() : [];
  let sessionCookie = null;
  for (const c of setCookies2) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    const name = pair.slice(0, idx).trim();
    if (name === 'gitlab_session' || name === '_gitlab_session') {
      sessionCookie = c.split(';')[0];
      break;
    }
  }
  if (!sessionCookie) return { ok: false, error: '登录失败: 未获取到会话 cookie' };
  return { ok: true, cookie: sessionCookie, status: resp2.status };
}

async function ensureSSO(pool) {
  if (ssoSession.cookie && ssoSession.expiresAt > Date.now()) return { ok: true, cookie: ssoSession.cookie };
  const r = await gitlabSignIn(pool);
  if (r.ok) {
    ssoSession = { cookie: r.cookie, expiresAt: Date.now() + 12 * 60 * 60 * 1000 };
  }
  return r;
}

// ---- local git (relay workspace) ----
function wsPath(projPath) {
  const parts = String(projPath || '')
    .split('/')
    .filter((p) => /^[a-zA-Z0-9_.-]+$/.test(p));
  if (!parts.length) return null;
  return path.join(WORKSPACE, ...parts);
}

async function gitRun(args, cwd, timeoutMs = 300000) {
  return run('git', args, timeoutMs, cwd || undefined);
}

function repoHttpUrl(s, projPath) {
  const base = String(s.baseUrl || 'http://127.0.0.1:9000').replace(/\/+$/, '');
  const hostPart = base.replace(/^https?:\/\//, '');
  const token = encodeURIComponent(String(s.token || ''));
  return `http://oauth2:${token}@${hostPart}/${projPath}.git`;
}

async function ensureDir(p) {
  try {
    fs.mkdirSync(p, { recursive: true });
  } catch {}
}

async function repoState(dir, remoteBranch) {
  const [sb, last] = await Promise.all([
    gitRun(['status', '-sb'], dir, 30000),
    gitRun(['log', '-1', '--pretty=%h %s (%cr)'], dir, 30000),
  ]);
  const m = sb.stdout.match(/^## ([^\s.]+)\.\.\.([^\s]+)( \[([^\]]+)\])?/m);
  return {
    present: true,
    branch: m ? m[1] : null,
    remoteBranch: m ? m[2] : remoteBranch || null,
    sync: m && m[4] ? m[4] : m ? 'up to date' : null,
    head: last.code === 0 ? last.stdout.trim() : null,
    dirty: /^ M|^\?\?/m.test(sb.stdout),
  };
}

async function listWorkspace() {
  await ensureDir(WORKSPACE);
  const out = [];
  if (!fs.existsSync(WORKSPACE)) return out;
  const walk = (dir, prefix) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.git') continue;
      if (e.isDirectory()) {
        const full = path.join(dir, e.name);
        if (fs.existsSync(path.join(full, '.git'))) {
          out.push({ path: (prefix + e.name).replace(/\\/g, '/'), dir: full });
        } else {
          walk(full, prefix + e.name + '/');
        }
      }
    }
  };
  walk(WORKSPACE, '');
  return out;
}

// ---- deb packaging helpers ----
function sanitizeField(v, max = 255) {
  return String(v == null ? '' : v)
    .replace(/[\r\n]/g, ' ')
    .trim()
    .slice(0, max);
}
function sanitizeName(v) {
  return String(v == null ? '' : v)
    .replace(/[^a-zA-Z0-9._+-]/g, '')
    .slice(0, 63);
}
function safeAbs(dest) {
  // dest must be absolute, no traversal
  const p = path.resolve(String(dest || ''));
  if (!p.startsWith('/')) return null;
  return p.replace(/\.\./g, '');
}
function manglePackageName(pkg) {
  return String(pkg || '')
    .replace(/[^a-zA-Z0-9._+-]/g, '-')
    .slice(0, 63);
}

// ---- signing helpers (ip-manager compatible, matches scripts/sign-file.js) ----
const PUB_KEY_PATH = path.join(__dirname, 'signing-key.pub');
const VALID_ALGORITHMS = ['sha256', 'sha384', 'sha512'];

function decryptKey(password) {
  const key = crypto
    .createHash('sha256')
    .update(String(password || ''))
    .digest();
  try {
    const buf = Buffer.from(fs.readFileSync(KEY_ENC_PATH, 'utf8'), 'base64');
    if (buf.length < 28) throw new Error('密钥文件格式错误');
    const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
  } catch (e) {
    return null;
  }
}

function signWithKey(data, privateKeyPem, level = 'L2', algorithm = 'sha384') {
  const priv = crypto.createPrivateKey(privateKeyPem);
  const sign = crypto.createSign(algorithm);
  sign.update(data);
  sign.end();
  return {
    signature: sign.sign(priv, 'base64'),
    algorithm,
    level,
    signer: 'ipm-signing-key',
  };
}

// Canonical .sig.json payload — identical to scripts/sign-file.js output
function buildSigPayload(data, privateKeyPem, level) {
  const signed = signWithKey(data, privateKeyPem, level);
  return {
    data: data.toString('base64'),
    signature: signed.signature,
    algorithm: signed.algorithm,
    level: signed.level,
    signer: signed.signer,
    certExpiry: new Date(Date.now() + 365 * 86400000).toISOString(),
    timestamp: new Date().toISOString(),
  };
}

// Verify a canonical .sig.json against raw file bytes using the bundled public key.
// Mirrors codeSigning.verifyFileSignature: signature over file bytes + certExpiry/timestamp checks.
function verifySigPayload(sig, data) {
  if (!sig || typeof sig !== 'object') return { valid: false, error: '签名文件格式错误' };
  if (!sig.signature) return { valid: false, error: '签名文件缺少 signature 字段' };
  const algorithm = String(sig.algorithm || 'sha384');
  if (!VALID_ALGORITHMS.includes(algorithm)) return { valid: false, error: `不支持的签名算法: ${algorithm}` };

  let pubPem;
  try {
    pubPem = fs.readFileSync(PUB_KEY_PATH, 'utf8');
  } catch (e) {
    return { valid: false, error: '公钥文件缺失: signing-key.pub' };
  }
  try {
    const verifier = crypto.createVerify(algorithm);
    verifier.update(data);
    verifier.end();
    const sigBuf =
      String(sig.signature).length > 100 ? Buffer.from(sig.signature, 'base64') : Buffer.from(sig.signature, 'hex');
    if (!verifier.verify(pubPem, sigBuf)) return { valid: false, error: '签名不匹配' };
  } catch (e) {
    return { valid: false, error: '签名验证异常: ' + e.message };
  }

  if (sig.certExpiry) {
    const expiry = new Date(sig.certExpiry);
    if (isNaN(expiry.getTime())) return { valid: false, error: 'certExpiry 无效' };
    if (expiry < new Date()) return { valid: false, error: `证书已过期 (${sig.certExpiry})` };
  }
  if (sig.timestamp) {
    const ts = new Date(sig.timestamp);
    if (isNaN(ts.getTime())) return { valid: false, error: 'timestamp 无效' };
    if (ts > new Date(Date.now() + 60000)) return { valid: false, error: '时间戳无效（未来时间）' };
  }
  if (sig.data !== undefined && typeof sig.data === 'string') {
    if (sig.data !== data.toString('base64')) return { valid: false, error: '文件内容与签名内嵌 data 不一致' };
  }
  return { valid: true };
}

// ---- archive embedded-signature helpers (mirror scripts/sign-gui.js + src/server/services/codeSigning.ts) ----

function sha256File(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

function walkFiles(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isFile()) out.push(p);
      else if (e.isDirectory()) walk(p);
    }
  })(dir);
  return out;
}

// Extract .tgz / .tar.gz / .zip into destDir (tar handles tgz; zip falls back to unzip)
async function extractArchive(archivePath, destDir) {
  const lower = archivePath.toLowerCase();
  if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) {
    const r = await run('tar', ['-xzf', archivePath, '-C', destDir], 60000);
    if (r.code !== 0) throw new Error('解压失败: ' + (r.stderr || r.stdout || 'tar 错误'));
    return;
  }
  if (lower.endsWith('.zip')) {
    const r1 = await run('unzip', ['-q', archivePath, '-d', destDir], 60000);
    if (r1.code === 0) return;
    const r2 = await run('python3', ['-m', 'zipfile', '-e', archivePath, destDir], 60000);
    if (r2.code !== 0) throw new Error('解压失败: unzip/python3 均不可用');
    return;
  }
  throw new Error('仅支持 .tgz / .tar.gz / .zip 压缩包');
}

// Locate the plugin root: dir containing plugin.sig.json (walk entries one level deep)
function findSigRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, 'plugin.sig.json'))) return extractDir;
  for (const e of fs.readdirSync(extractDir, { withFileTypes: true })) {
    if (e.isDirectory() && fs.existsSync(path.join(extractDir, e.name, 'plugin.sig.json'))) {
      return path.join(extractDir, e.name);
    }
  }
  return null;
}

// Canonical signed bytes for a v2 manifest (the per-file hash map is signed).
// Mirrors codeSigning.buildManifestPayload / scripts/lib/signed-manifest.js.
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

// Verify an embedded plugin.sig.json inside an extracted archive.
// Mirrors codeSigning.verifyEmbeddedPluginSignature: v2 signs the manifest
// (hash list included); v1 signed metadata only and is reported as legacy.
function verifyEmbeddedSig(extractDir) {
  try {
    const sigPath = path.join(extractDir, 'plugin.sig.json');
    if (!fs.existsSync(sigPath)) return { valid: false, error: '未找到 plugin.sig.json（包内无内嵌签名）' };

    let pubPem;
    try {
      pubPem = fs.readFileSync(PUB_KEY_PATH, 'utf8');
    } catch {
      return { valid: false, error: '公钥文件缺失' };
    }

    const raw = JSON.parse(fs.readFileSync(sigPath, 'utf-8'));
    if (!raw || typeof raw !== 'object') return { valid: false, error: 'plugin.sig.json 格式错误' };
    const { signature, algorithm, files, ...rest } = raw;

    if (!signature) return { valid: false, error: 'plugin.sig.json 缺少 signature' };
    const alg = String(algorithm || 'sha384');
    if (!VALID_ALGORITHMS.includes(alg)) return { valid: false, error: `不支持的签名算法: ${alg}` };

    const legacy = (Number(raw.version) || 1) < 2;
    const manifestBytes = legacy
      ? Buffer.from(
          JSON.stringify({
            version: raw.version,
            archiveHash: raw.archiveHash,
            level: raw.level,
            timestamp: raw.timestamp,
            signer: raw.signer,
          }),
        )
      : buildManifestPayload(raw, files);
    const verifier = crypto.createVerify(alg);
    verifier.update(manifestBytes);
    verifier.end();
    const sigBuf = String(signature).length > 100 ? Buffer.from(signature, 'base64') : Buffer.from(signature, 'hex');
    if (!verifier.verify(pubPem, sigBuf)) return { valid: false, error: '清单签名不匹配' };

    const allFiles = walkFiles(extractDir);
    for (const f of allFiles) {
      const rel = path.relative(extractDir, f).replace(/\\/g, '/');
      if (rel === 'plugin.sig.json') continue;
      const expected = files[rel];
      if (!expected) return { valid: false, error: `文件 ${rel} 不在签名清单中` };
      if (sha256File(f) !== expected) return { valid: false, error: `文件 ${rel} 哈希不匹配` };
    }
    for (const mf of Object.keys(files || {})) {
      if (!fs.existsSync(path.join(extractDir, mf))) {
        return { valid: false, error: `签名清单中的文件 ${mf} 未在包中找到` };
      }
    }

    return {
      valid: true,
      legacy,
      version: Number(raw.version) || 1,
      level: raw.level || null,
      timestamp: raw.timestamp || null,
      signer: raw.signer || null,
      algorithm: alg,
      fileCount: Object.keys(files || {}).length,
    };
  } catch (e) {
    return { valid: false, error: '校验异常: ' + e.message };
  }
}

// Re-sign an archive in place: extract -> hash all files -> write plugin.sig.json -> repack.
// Mirrors scripts/sign-gui.js signArchive() exactly (field order matters for manifest signature).
async function resignArchive(archivePath, level, password) {
  const keyData = null;
  const privPem = decryptKey(password);
  if (!privPem) throw new Error('密码错误：无法解密签名密钥');
  const privateKey = crypto.createPrivateKey(privPem);

  const os = require('os');
  const tmpDir = path.join(os.tmpdir(), '_gitman_sign_' + Date.now());
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    await extractArchive(archivePath, tmpDir);
    const root = findSigRoot(tmpDir);
    if (!root) throw new Error('包内未找到 plugin.sig.json（只支持带内嵌签名的插件包重签名）');

    const sigPath = path.join(root, 'plugin.sig.json');
    if (fs.existsSync(sigPath)) fs.unlinkSync(sigPath);

    const files = {};
    for (const f of walkFiles(root)) {
      const rel = path.relative(root, f).replace(/\\/g, '/');
      if (rel === 'plugin.sig.json') continue;
      files[rel] = sha256File(f);
    }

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
    fs.writeFileSync(sigPath, JSON.stringify(sigFile, null, 2));

    // Self-verify with bundled public key before repacking
    const check = verifyEmbeddedSig(root);
    if (!check.valid) throw new Error('重签名自校验失败: ' + check.error);

    // Repack: preserve top-level dir name if single root folder, else flat
    const entries = fs.readdirSync(tmpDir);
    const onlyOneDir = entries.length === 1 && fs.statSync(path.join(tmpDir, entries[0])).isDirectory();
    const outBase = path.basename(archivePath, path.extname(archivePath)).replace(/\.tar$/, '');
    const outName = outBase + (level === 'L3' ? '-L3-signed' : '-signed') + '.tgz';
    const outPath = path.join(SIG_DIR, outName);
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    const packRoot = onlyOneDir ? tmpDir : tmpDir;
    const packItem = onlyOneDir ? entries[0] : '.';
    const r = await run('tar', ['-czf', outPath, '-C', packRoot, packItem], 60000);
    if (r.code !== 0) throw new Error('重新打包失败: ' + (r.stderr || r.stdout));

    return { outPath, outName };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {}
  }
}

module.exports = function (app, pool) {
  const router = express.Router();

  // ---- meta ----
  router.get('/about', (_req, res) => {
    ok(res, {
      name: NAME,
      version: VERSION,
      description: 'GitLab EE 中转与版本管理 · 内嵌 GitLab · ip-manager 源码打包(可视化编辑+构建) · 代码签名',
      workspace: WORKSPACE,
      debDir: DEB_DIR,
      sigDir: SIG_DIR,
      hasEncryptedKey: fs.existsSync(KEY_ENC_PATH),
    });
  });

  // ---- settings ----
  router.get('/settings', async (_req, res) => {
    const s = await getSettings(pool);
    ok(res, {
      baseUrl: s.baseUrl || 'http://127.0.0.1:9000',
      externalUrl: s.externalUrl || '',
      tokenConfigured: !!s.token,
      hasToken: !!s.token,
      ipmRepo: s.ipmRepo || 'root/ip-manager',
      ipmBranch: s.ipmBranch || 'main',
    });
  });

  router.post('/settings', async (req, res) => {
    const baseUrl = String(req.body.baseUrl || '')
      .trim()
      .replace(/\/+$/, '');
    if (!/^https?:\/\/[\w.:-]+$/.test(baseUrl)) return fail(res, 400, '非法 GitLab 地址');
    const patch = { baseUrl };
    if (typeof req.body.externalUrl === 'string' && req.body.externalUrl.trim()) {
      const ext = String(req.body.externalUrl).trim().replace(/\/+$/, '');
      if (!/^https?:\/\/[\w.:-]+$/.test(ext)) return fail(res, 400, '非法外部地址');
      patch.externalUrl = ext;
    } else if (req.body.externalUrl !== undefined) {
      patch.externalUrl = '';
    }
    if (typeof req.body.token === 'string' && req.body.token.trim()) {
      patch.token = req.body.token.trim();
    }
    if (typeof req.body.ipmRepo === 'string' && /^[a-zA-Z0-9_.-]+(\/[a-zA-Z0-9_.-]+)+$/.test(req.body.ipmRepo.trim())) {
      patch.ipmRepo = req.body.ipmRepo.trim();
    }
    if (typeof req.body.ipmBranch === 'string' && /^[a-zA-Z0-9_.\/-]+$/.test(req.body.ipmBranch.trim())) {
      patch.ipmBranch = req.body.ipmBranch.trim();
    }
    await saveSettings(pool, patch);
    ok(res, { saved: true, baseUrl });
  });

  // ---- connection check ----
  router.get('/status', async (_req, res) => {
    const s = await getSettings(pool);
    const r = await gl(pool, 'GET', '/api/v4/version');
    if (r.err) return ok(res, { connected: false, error: r.err });
    if (r.httpStatus !== 200)
      return ok(res, { connected: false, error: 'GitLab 返回 HTTP ' + r.httpStatus, detail: r.json && r.json.message });
    const u = await gl(pool, 'GET', '/api/v4/user');
    const lic = await gl(pool, 'GET', '/api/v4/license');
    ok(res, {
      connected: true,
      version: r.json.version,
      edition: r.json.edition,
      user: u.json ? u.json.username : null,
      name: u.json ? u.json.name : null,
      license: lic.json && lic.json.plan ? { plan: lic.json.plan, expiresAt: lic.json.expires_at } : null,
    });
  });

  // ---- embedded GitLab SSO (auto login for iframe) ----
  router.get('/sso', async (_req, res) => {
    const r = await ensureSSO(pool);
    if (!r.ok) return fail(res, 502, r.error || '自动登录失败');
    res.setHeader('Set-Cookie', [r.cookie + '; Path=/; HttpOnly; SameSite=Lax']);
    ok(res, { loggedIn: true, note: '已种入 GitLab 会话 Cookie，可直接内嵌' });
  });

  router.post('/sso/refresh', async (_req, res) => {
    ssoSession = { cookie: null, expiresAt: 0 };
    const r = await gitlabSignIn(pool);
    if (!r.ok) return fail(res, 502, r.error || '重新登录失败');
    ssoSession = { cookie: r.cookie, expiresAt: Date.now() + 12 * 60 * 60 * 1000 };
    res.setHeader('Set-Cookie', [r.cookie + '; Path=/; HttpOnly; SameSite=Lax']);
    ok(res, { loggedIn: true });
  });

  // ---- projects ----
  router.get('/projects', async (req, res) => {
    const search = String(req.query.search || '');
    const q = { membership: 'true', simple: 'true', per_page: '100', order_by: 'last_activity_at' };
    if (search) q.search = search;
    const r = await gl(pool, 'GET', '/api/v4/projects', null, q);
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 200)
      return fail(res, 502, (r.json && (r.json.message || r.json.error)) || 'HTTP ' + r.httpStatus);
    const projects = (r.json || []).map((p) => ({
      id: p.id,
      name: p.name,
      path: p.path_with_namespace,
      defaultBranch: p.default_branch,
      visibility: p.visibility,
      webUrl: p.web_url,
      httpUrl: p.http_url_to_repo,
      sshUrl: p.ssh_url_to_repo,
      description: p.description,
      starCount: p.star_count,
      forkCount: p.forks_count,
      lastActivityAt: p.last_activity_at,
      readme: p.readme_url ? true : false,
    }));
    ok(res, { total: projects.length, projects });
  });

  router.post('/projects', async (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!/^[a-zA-Z0-9_.-]{1,255}$/.test(name)) return fail(res, 400, '项目名非法(字母数字._-，≤255)');
    const namespaceId = parseInt(req.body.namespaceId, 10) || null;
    const visibility = ['private', 'internal', 'public'].includes(req.body.visibility)
      ? req.body.visibility
      : 'private';
    const body = {
      name,
      visibility,
      initialize_with_readme: !!req.body.initReadme,
    };
    if (namespaceId) body.namespace_id = namespaceId;
    if (req.body.description) body.description = String(req.body.description).slice(0, 255);
    const r = await gl(pool, 'POST', '/api/v4/projects', body);
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 201)
      return fail(res, 502, (r.json && (r.json.message || r.json.error)) || 'HTTP ' + r.httpStatus);
    ok(res, { id: r.json.id, path: r.json.path_with_namespace, webUrl: r.json.web_url });
  });

  router.delete('/projects/:id', async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return fail(res, 400, '非法项目 ID');
    const r = await gl(pool, 'DELETE', `/api/v4/projects/${id}`);
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 202 && r.httpStatus !== 204)
      return fail(res, 502, (r.json && (r.json.message || r.json.error)) || 'HTTP ' + r.httpStatus);
    ok(res, { deleted: true });
  });

  // ---- project detail ----
  router.get('/projects/:id', async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return fail(res, 400, '非法项目 ID');
    const r = await gl(pool, 'GET', `/api/v4/projects/${id}`);
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 200) return fail(res, 404, (r.json && r.json.message) || '项目不存在');
    const p = r.json;
    ok(res, {
      id: p.id,
      name: p.name,
      path: p.path_with_namespace,
      namespace: p.namespace && p.namespace.full_path,
      defaultBranch: p.default_branch,
      visibility: p.visibility,
      webUrl: p.web_url,
      httpUrl: p.http_url_to_repo,
      sshUrl: p.ssh_url_to_repo,
      description: p.description,
      starCount: p.star_count,
      size: p.repository_storage_size || null,
      lastActivityAt: p.last_activity_at,
      createdAt: p.created_at,
      archived: p.archived,
    });
  });

  router.get('/projects/:id/branches', async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return fail(res, 400, '非法项目 ID');
    const r = await gl(pool, 'GET', `/api/v4/projects/${id}/repository/branches`, null, { per_page: '100' });
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 200) return fail(res, 502, (r.json && r.json.message) || 'HTTP ' + r.httpStatus);
    ok(res, {
      branches: (r.json || []).map((b) => ({
        name: b.name,
        protected: b.protected,
        default: b.default,
        commit: b.commit ? b.commit.id.slice(0, 8) : null,
        commitMsg: b.commit ? b.commit.title : null,
        committedAt: b.commit ? b.commit.committed_date : null,
      })),
    });
  });

  router.get('/projects/:id/commits', async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return fail(res, 400, '非法项目 ID');
    const q = { per_page: '30' };
    if (req.query.ref) q.ref_name = String(req.query.ref);
    const r = await gl(pool, 'GET', `/api/v4/projects/${id}/repository/commits`, null, q);
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 200) return fail(res, 502, (r.json && r.json.message) || 'HTTP ' + r.httpStatus);
    ok(res, {
      commits: (r.json || []).map((c) => ({
        id: c.id,
        shortId: c.short_id,
        title: c.title,
        message: c.message,
        author: c.author_name,
        createdAt: c.created_at,
        webUrl: c.web_url,
      })),
    });
  });

  router.get('/projects/:id/tree', async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return fail(res, 400, '非法项目 ID');
    const q = { per_page: '100', recursive: req.query.recursive === '1' ? 'true' : 'false' };
    if (req.query.ref) q.ref = String(req.query.ref);
    if (req.query.path) q.path = String(req.query.path);
    const r = await gl(pool, 'GET', `/api/v4/projects/${id}/repository/tree`, null, q);
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 200) return fail(res, 502, (r.json && r.json.message) || 'HTTP ' + r.httpStatus);
    ok(res, {
      entries: (r.json || []).map((e) => ({
        name: e.name,
        type: e.type,
        path: e.path,
        mode: e.mode,
        webUrl: e.web_url,
      })),
    });
  });

  router.get('/projects/:id/raw', async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const filePath = String(req.query.file || '');
    if (!id || !filePath) return fail(res, 400, '非法参数');
    const q = { ref: String(req.query.ref || 'HEAD') };
    const r = await gl(
      pool,
      'GET',
      `/api/v4/projects/${id}/repository/files/${encodeURIComponent(filePath)}/raw`,
      null,
      q,
    );
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 200) return fail(res, 404, '文件不存在');
    ok(res, { content: r.text });
  });

  // ---- relay workspace ----
  router.get('/workspace', async (_req, res) => {
    const items = await listWorkspace();
    const out = [];
    for (const it of items) {
      out.push(await repoState(it.dir, null));
      Object.assign(out[out.length - 1], { path: it.path });
    }
    ok(res, { base: WORKSPACE, repos: out });
  });

  router.post('/workspace/clone', async (req, res) => {
    const projPath = String(req.body.path || '');
    if (!/^[a-zA-Z0-9_.-]+(\/[a-zA-Z0-9_.-]+)+$/.test(projPath)) return fail(res, 400, '非法仓库路径');
    await ensureDir(WORKSPACE);
    const s = await getSettings(pool);
    const url = repoHttpUrl(s, projPath);
    const dest = wsPath(projPath);
    if (fs.existsSync(path.join(dest, '.git'))) return fail(res, 409, '工作区已存在该仓库');
    const r = await gitRun(['clone', '--', url, dest], WORKSPACE, 600000);
    if (r.code !== 0) return fail(res, 502, r.stderr || r.stdout || 'clone 失败');
    ok(res, await repoState(dest, null));
  });

  router.post('/workspace/pull', async (req, res) => {
    const projPath = String(req.body.path || '');
    const dest = wsPath(projPath);
    if (!dest || !fs.existsSync(path.join(dest, '.git'))) return fail(res, 404, '工作区不存在该仓库，请先克隆');
    const r = await gitRun(['pull', '--ff-only'], dest, 600000);
    if (r.code !== 0) return fail(res, 502, r.stderr || r.stdout || 'pull 失败');
    ok(res, { output: (r.stdout || r.stderr).trim(), ...(await repoState(dest, null)) });
  });

  router.post('/workspace/push', async (req, res) => {
    const projPath = String(req.body.path || '');
    const dest = wsPath(projPath);
    if (!dest || !fs.existsSync(path.join(dest, '.git'))) return fail(res, 404, '工作区不存在该仓库，请先克隆');
    const message = String(req.body.message || 'chore: update from ip-manager').slice(0, 200);
    const st = await gitRun(['status', '--porcelain'], dest, 30000);
    const changes = st.stdout.trim().split('\n').filter(Boolean);
    if (!changes.length) return fail(res, 400, '没有本地改动可推送');
    const add = await gitRun(['add', '-A'], dest, 120000);
    if (add.code !== 0) return fail(res, 502, add.stderr || 'git add 失败');
    const commit = await gitRun(
      ['-c', 'user.name=ip-manager', '-c', 'user.email=ip-manager@localhost', 'commit', '-m', message],
      dest,
      120000,
    );
    if (commit.code !== 0) return fail(res, 502, commit.stderr || commit.stdout || 'git commit 失败');
    const push = await gitRun(['push'], dest, 600000);
    if (push.code !== 0) return fail(res, 502, push.stderr || push.stdout || 'git push 失败');
    ok(res, { pushed: true, message, output: (push.stdout || push.stderr).trim(), ...(await repoState(dest, null)) });
  });

  router.post('/workspace/import', async (req, res) => {
    const srcDir = String(req.body.dir || '').trim();
    const projPath = String(req.body.path || '');
    if (!/^[a-zA-Z0-9_.-]+(\/[a-zA-Z0-9_.-]+)+$/.test(projPath)) return fail(res, 400, '非法仓库路径(需含分组)');
    if (!/^\/[^\0]+$/.test(srcDir) || !fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
      return fail(res, 400, '源目录不存在或非法');
    }
    const s = await getSettings(pool);
    const url = repoHttpUrl(s, projPath);
    const gitInit = await run('git', ['init'], 60000, srcDir);
    if (gitInit.code !== 0) return fail(res, 502, gitInit.stderr || 'git init 失败');
    await run('git', ['checkout', '-b', 'main'], 60000, srcDir);
    await run('git', ['add', '-A'], 300000, srcDir);
    const commit = await run(
      'git',
      ['-c', 'user.name=ip-manager', '-c', 'user.email=ip-manager@localhost', 'commit', '-m', 'import from server'],
      300000,
      srcDir,
    );
    if (commit.code !== 0) {
      if (/nothing to commit/i.test(commit.stdout + commit.stderr)) {
        // empty repo is fine, keep going
      } else {
        return fail(res, 502, commit.stderr || 'git commit 失败');
      }
    }
    await run('git', ['remote', 'remove', 'origin'], 30000, srcDir);
    const rr = await run('git', ['remote', 'add', 'origin', url], 30000, srcDir);
    if (rr.code !== 0) return fail(res, 502, rr.stderr || 'remote add 失败');
    const push = await run('git', ['push', '-u', 'origin', 'main'], 600000, srcDir);
    if (push.code !== 0) return fail(res, 502, push.stderr || push.stdout || 'push 失败');
    ok(res, { imported: true, path: projPath, output: (push.stdout || push.stderr).trim() });
  });

  // ================================================================
  //  ip-manager 源码打包：git clone 最新源码 + GitLab API 文件编辑 + 可视化构建
  // ================================================================
  async function resolveProjectId(projPath) {
    const r = await gl(pool, 'GET', '/api/v4/projects/' + encodeURIComponent(projPath));
    if (r.err || r.httpStatus !== 200) return null;
    return r.json.id;
  }

  async function ipmTreeAll(id, ref) {
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const q = { per_page: '100', page: String(page), ref, recursive: 'true' };
      const r = await gl(pool, 'GET', `/api/v4/projects/${id}/repository/tree`, null, q);
      if (r.err || r.httpStatus !== 200) break;
      out.push(...r.json);
      if (r.json.length < 100) break;
    }
    return out;
  }

  function ipmWorkDir() {
    return path.join(IPM_SRC, 'work');
  }

  async function ipmSyncDir() {
    const s = await getSettings(pool);
    const repo = String(s.ipmRepo || 'root/ip-manager');
    const branch = String(s.ipmBranch || 'main');
    const url = repoHttpUrl(s, repo);
    const dest = ipmWorkDir();
    await ensureDir(IPM_SRC);
    if (fs.existsSync(path.join(dest, '.git'))) {
      const st = await gitRun(['status', '--porcelain'], dest, 30000);
      if (st.stdout.trim()) return { repo, branch, error: '本地有未提交修改，请先「提交并推送」或撤销修改，再同步' };
      await gitRun(['checkout', branch], dest, 60000);
      const pull = await gitRun(['pull', '--ff-only', 'origin', branch], dest, 600000);
      if (pull.code !== 0) return { repo, branch, error: '同步失败: ' + (pull.stderr || pull.stdout || '').trim() };
      return { repo, branch, synced: true, output: (pull.stdout || pull.stderr).trim() };
    }
    const cl = await gitRun(['clone', '--branch', branch, '--', url, dest], IPM_SRC, 600000);
    if (cl.code !== 0) return { repo, branch, error: '克隆失败: ' + (cl.stderr || cl.stdout || '').trim() };
    return { repo, branch, synced: true, cloned: true };
  }

  function tailFile(p, max = 8000) {
    try {
      const stat = fs.statSync(p);
      if (stat.size <= max) return fs.readFileSync(p, 'utf8');
      const fd = fs.openSync(p, 'r');
      const buf = Buffer.alloc(max);
      fs.readSync(fd, buf, 0, max, stat.size - max);
      fs.closeSync(fd);
      return '(日志已截断，只显示末尾 ' + max + ' 字节)\n' + buf.toString('utf8');
    } catch {
      return '';
    }
  }

  router.get('/ipm/state', async (_req, res) => {
    const s = await getSettings(pool);
    const repo = String(s.ipmRepo || 'root/ip-manager');
    const branch = String(s.ipmBranch || 'main');
    const dest = ipmWorkDir();
    if (!fs.existsSync(path.join(dest, '.git'))) {
      return ok(res, { repo, branch, present: false, head: null, dirty: false });
    }
    const st = await repoState(dest, branch);
    ok(res, { repo, branch, present: true, ...st });
  });

  router.post('/ipm/sync', async (_req, res) => {
    const r = await ipmSyncDir();
    if (r.error) return fail(res, 409, r.error);
    ok(res, r);
  });

  // 文件列表 / 内容一律来自 GitLab API（与远端一致）
  router.get('/ipm/tree', async (req, res) => {
    const s = await getSettings(pool);
    const repo = String(s.ipmRepo || 'root/ip-manager');
    const id = await resolveProjectId(repo);
    if (!id) return fail(res, 404, '无法在 GitLab 找到仓库 ' + repo);
    const ref = String(req.query.ref || s.ipmBranch || 'main');
    const entries = await ipmTreeAll(id, ref);
    ok(res, {
      entries: entries.map((e) => ({ name: e.name, type: e.type, path: e.path })),
    });
  });

  router.get('/ipm/raw', async (req, res) => {
    const s = await getSettings(pool);
    const repo = String(s.ipmRepo || 'root/ip-manager');
    const filePath = String(req.query.file || '');
    if (!filePath || filePath.includes('..')) return fail(res, 400, '非法文件路径');
    const id = await resolveProjectId(repo);
    if (!id) return fail(res, 404, '无法在 GitLab 找到仓库 ' + repo);
    const ref = String(req.query.ref || s.ipmBranch || 'main');
    const r = await gl(
      pool,
      'GET',
      `/api/v4/projects/${id}/repository/files/${encodeURIComponent(filePath)}/raw`,
      null,
      { ref },
    );
    if (r.err) return fail(res, 502, r.err);
    if (r.httpStatus !== 200) return fail(res, 404, '文件不存在: ' + filePath);
    if (r.text.length > 512 * 1024) return fail(res, 413, '文件超过 512KB，不支持在线编辑（可通过 GitLab 直接改）');
    ok(res, { path: filePath, content: r.text });
  });

  // 保存编辑 → 写本地工作副本（构建时以本地副本为准）
  router.post('/ipm/save', async (req, res) => {
    const dest = path.resolve(ipmWorkDir());
    if (!fs.existsSync(path.join(dest, '.git'))) return fail(res, 409, '请先「同步最新源码」');
    const rel = String(req.body.path || '').replace(/\\/g, '/');
    if (!/^[a-zA-Z0-9_.\-/]+$/.test(rel) || rel.split('/').includes('..')) return fail(res, 400, '非法文件路径');
    if (rel.endsWith('.pem') || rel.endsWith('.enc') || rel === 'package-lock.json') {
      return fail(res, 403, '该文件不允许在线修改');
    }
    const abs = path.resolve(dest, rel);
    if (!abs.startsWith(dest + path.sep)) return fail(res, 400, '非法文件路径');
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return fail(res, 404, '工作副本中不存在该文件');
    const content = String(req.body.content == null ? '' : req.body.content);
    fs.writeFileSync(abs, content, 'utf8');
    ok(res, { saved: rel });
  });

  router.post('/ipm/commit', async (req, res) => {
    const dest = ipmWorkDir();
    if (!fs.existsSync(path.join(dest, '.git'))) return fail(res, 409, '请先「同步最新源码」');
    const message = String(req.body.message || 'chore: update from ip-manager web editor').slice(0, 200);
    const st = await gitRun(['status', '--porcelain'], dest, 30000);
    if (!st.stdout.trim()) return fail(res, 400, '没有本地修改可提交');
    const add = await gitRun(['add', '-A'], dest, 120000);
    if (add.code !== 0) return fail(res, 502, add.stderr || 'git add 失败');
    const commit = await gitRun(
      ['-c', 'user.name=ip-manager', '-c', 'user.email=ip-manager@localhost', 'commit', '-m', message],
      dest,
      120000,
    );
    if (commit.code !== 0) return fail(res, 502, commit.stderr || commit.stdout || 'git commit 失败');
    ok(res, { committed: true, message, output: (commit.stdout || '').trim() });
  });

  router.post('/ipm/push', async (req, res) => {
    const dest = ipmWorkDir();
    if (!fs.existsSync(path.join(dest, '.git'))) return fail(res, 409, '请先「同步最新源码」');
    const s = await getSettings(pool);
    const branch = String(s.ipmBranch || 'main');
    const push = await gitRun(['push', 'origin', branch], dest, 600000);
    if (push.code !== 0) return fail(res, 502, push.stderr || push.stdout || 'git push 失败');
    ok(res, { pushed: true, output: (push.stdout || push.stderr).trim() });
  });

  // 可视化构建 deb：npm ci → build → 完整性清单 → build-deb.js（后台任务 + 日志轮询）
  router.post('/ipm/build', async (req, res) => {
    const s = await getSettings(pool);
    const branch = String(s.ipmBranch || 'main');
    const dest = ipmWorkDir();
    if (!fs.existsSync(path.join(dest, '.git'))) return fail(res, 409, '请先「同步最新源码」');
    const st = await gitRun(['status', '--porcelain'], dest, 30000);
    if (st.stdout.trim()) return fail(res, 409, '本地有未提交修改，请先提交或撤销后再打包');

    const password = String(req.body.password || '');
    let keyB64 = '';
    if (password) {
      const pem = decryptKey(password);
      if (!pem) return fail(res, 403, '签名密码错误：无法解密签名密钥（用于生成完整性清单）');
      keyB64 = pem.toString('base64');
    }
    const version = String(req.body.version || '')
      .trim()
      .replace(/[^a-zA-Z0-9.+~-]/g, '');
    const depends = String(req.body.depends || '').trim();

    const id = 'ipm-' + Date.now();
    const logPath = path.join(IPM_LOG_DIR, id + '.log');
    await ensureDir(IPM_LOG_DIR);
    fs.writeFileSync(logPath, '');
    const job = {
      id,
      logPath,
      startedAt: new Date().toISOString(),
      done: false,
      success: false,
      debFile: null,
      debUrl: null,
    };
    ipmJobs.set(id, job);

    const script = `#!/bin/bash
set -x
cd ${JSON.stringify(dest)} || exit 1
echo "=== [1/6] 同步最新源码 ==="
git checkout ${JSON.stringify(branch)} 2>&1 || true
if [ -n "$(git status --porcelain)" ]; then echo "ERROR: 本地有未提交修改"; exit 1; fi
git pull --ff-only origin ${JSON.stringify(branch)} 2>&1 || { echo "ERROR: pull 失败"; exit 1; }
echo "=== [2/6] 安装依赖 (npm ci) ==="
npm ci --legacy-peer-deps --no-audit --no-fund 2>&1 || { echo "ERROR: npm ci 失败"; exit 1; }
echo "=== [3/6] 编译构建 (npm run build) ==="
npm run build 2>&1 || { echo "ERROR: build 失败"; exit 1; }
echo "=== [4/6] 生成完整性清单 ==="
if [ -n "$IPM_KEY_B64" ]; then
  mkdir -p .keys
  echo "$IPM_KEY_B64" | base64 -d > .keys/signing-key.pem
  chmod 600 .keys/signing-key.pem
  trap 'rm -f .keys/signing-key.pem' EXIT
fi
if [ -f .keys/signing-key.pem ] && [ -f scripts/sign-dist.js ]; then
  node scripts/sign-dist.js 2>&1 || { echo "ERROR: sign-dist 失败"; exit 1; }
  echo "  -> INTEGRITY-MANIFEST.json 已生成"
else
  echo "  -> 未提供签名密码，跳过清单生成（构建产物将无法通过严格完整性校验）"
fi
echo "=== [5/6] 打包 deb ==="
IPM_DEB_VERSION="$IPM_DEB_VERSION" IPM_DEB_DEPENDS="$IPM_DEB_DEPENDS" node scripts/build-deb.js 2>&1 || { echo "ERROR: build-deb 失败"; exit 1; }
echo "=== [6/6] 输出 ==="
ls -la pkg/*.deb 2>&1
echo "BUILD_DONE";
`;
    const scriptPath = path.join(IPM_LOG_DIR, id + '.sh');
    fs.writeFileSync(scriptPath, script);
    const child = require('child_process').spawn('bash', [scriptPath], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        IPM_KEY_B64: keyB64,
        IPM_DEB_VERSION: version,
        IPM_DEB_DEPENDS: depends,
      },
      stdio: ['ignore', fs.openSync(logPath, 'a'), fs.openSync(logPath, 'a')],
      detached: true,
    });
    child.unref();
    child.on('error', (e) => {
      fs.appendFileSync(logPath, 'spawn error: ' + e.message + '\n');
      job.done = true;
      job.success = false;
    });
    child.on('exit', async (code) => {
      job.done = true;
      job.success = code === 0;
      if (code === 0) {
        try {
          const files = fs.readdirSync(path.join(dest, 'pkg')).filter((f) => f.endsWith('.deb'));
          if (files.length) {
            const debSrc = path.join(dest, 'pkg', files[0]);
            const name = path.basename(debSrc);
            const debDst = path.join(DEB_DIR, name);
            await ensureDir(DEB_DIR);
            fs.copyFileSync(debSrc, debDst);
            job.debFile = name;
            job.debUrl = '/api/v1/git/deb/download/' + encodeURIComponent(name);
          }
        } catch (e) {
          fs.appendFileSync(logPath, 'copy deb error: ' + e.message + '\n');
          job.success = false;
        }
      }
      try {
        fs.rmSync(scriptPath, { force: true });
      } catch {}
    });
    ok(res, { jobId: id, started: true });
  });

  router.get('/ipm/build/status/:id', (req, res) => {
    const job = ipmJobs.get(String(req.params.id || ''));
    if (!job) return fail(res, 404, '任务不存在');
    ok(res, {
      done: job.done,
      success: job.success,
      startedAt: job.startedAt,
      debFile: job.debFile,
      debUrl: job.debUrl,
      log: tailFile(job.logPath),
    });
  });

  // ================================================================
  //  Deb quick packaging (uses system dpkg-deb)
  // ================================================================
  router.post('/deb/build', async (req, res) => {
    const body = req.body || {};
    const pkgName = sanitizeName(body.package || '');
    const version = sanitizeField(body.version, 64) || '1.0.0';
    const arch = sanitizeField(body.architecture || 'amd64', 32) || 'amd64';
    const maintainer = sanitizeField(body.maintainer, 255);
    const description = sanitizeField(body.description, 255);
    const section = sanitizeField(body.section || 'admin', 64);
    const priority = sanitizeField(body.priority || 'optional', 32);
    const depends = sanitizeField(body.depends, 255);
    const files = Array.isArray(body.files) ? body.files : [];
    if (!pkgName) return fail(res, 400, '包名不能为空');
    if (!files.length) return fail(res, 400, '请至少添加一个文件');
    const totalBase64 = files.reduce((a, f) => a + String(f.data || '').length, 0);
    if (totalBase64 > 80 * 1024 * 1024) return fail(res, 400, '文件总大小超过 80MB 限制');

    await ensureDir(DEB_DIR);
    const buildDir = path.join(DEB_DIR, 'build-' + Date.now());
    await ensureDir(path.join(buildDir, 'DEBIAN'));

    try {
      // write files
      for (const f of files) {
        const rel = String(f.dest || '').replace(/^\/+/, '');
        if (!rel || /\.\./.test(rel) || rel.includes(':')) continue;
        const abs = path.join(buildDir, rel);
        await ensureDir(path.dirname(abs));
        fs.writeFileSync(abs, Buffer.from(String(f.data || ''), 'base64'));
        try {
          fs.chmodSync(abs, parseInt(String(f.mode || '644'), 8) || 0o644);
        } catch {}
      }
      // control file
      const controlLines = [
        'Package: ' + pkgName,
        'Version: ' + version,
        'Section: ' + section,
        'Priority: ' + priority,
        'Architecture: ' + arch,
      ];
      if (maintainer) controlLines.push('Maintainer: ' + maintainer);
      if (depends) controlLines.push('Depends: ' + depends);
      controlLines.push('Description: ' + description || pkgName);
      controlLines.push(' ' + (description || 'ip-manager deb quick build'));
      fs.writeFileSync(path.join(buildDir, 'DEBIAN', 'control'), controlLines.join('\n') + '\n');
      // optional scripts
      for (const scriptName of ['postinst', 'prerm', 'postrm']) {
        const content = String(body[scriptName] || '').trim();
        if (content) {
          const p = path.join(buildDir, 'DEBIAN', scriptName);
          fs.writeFileSync(p, content.replace(/^\s+/, '').replace(/\s+$/, '') + '\n');
          try {
            fs.chmodSync(p, 0o755);
          } catch {}
        }
      }
      const debFile = path.join(DEB_DIR, `${pkgName}_${version}_${arch}.deb`);
      if (fs.existsSync(debFile)) fs.rmSync(debFile, { force: true });
      const r = await run('dpkg-deb', ['--build', '--root-owner-group', buildDir, debFile], 120000);
      if (r.code !== 0) return fail(res, 502, r.stderr || r.stdout || 'dpkg-deb 打包失败');
      const stat = fs.statSync(debFile);
      ok(res, {
        package: pkgName,
        version,
        architecture: arch,
        size: stat.size,
        fileName: path.basename(debFile),
        downloadUrl: '/api/v1/git/deb/download/' + encodeURIComponent(path.basename(debFile)),
      });
    } finally {
      try {
        fs.rmSync(buildDir, { recursive: true, force: true });
      } catch {}
    }
  });

  router.get('/deb/list', async (_req, res) => {
    await ensureDir(DEB_DIR);
    const files = fs
      .readdirSync(DEB_DIR)
      .filter((f) => f.endsWith('.deb'))
      .map((f) => {
        const stat = fs.statSync(path.join(DEB_DIR, f));
        return {
          fileName: f,
          size: stat.size,
          mtime: stat.mtime.toISOString(),
          downloadUrl: '/api/v1/git/deb/download/' + encodeURIComponent(f),
        };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
    ok(res, { dir: DEB_DIR, files });
  });

  router.get('/deb/download/:file', (req, res) => {
    const name = path.basename(String(req.params.file || ''));
    const p = path.join(DEB_DIR, name);
    if (!name || !p.startsWith(DEB_DIR) || !fs.existsSync(p) || !p.endsWith('.deb')) {
      return fail(res, 404, '文件不存在');
    }
    res.download(p, name);
  });

  router.delete('/deb/:file', async (req, res) => {
    const name = path.basename(String(req.params.file || ''));
    const p = path.join(DEB_DIR, name);
    if (!name || !p.startsWith(DEB_DIR) || !fs.existsSync(p)) return fail(res, 404, '文件不存在');
    try {
      fs.rmSync(p, { force: true });
    } catch (e) {
      return fail(res, 500, e.message);
    }
    ok(res, { deleted: name });
  });

  // ================================================================
  //  Signing tool (encrypted key, password required every time)
  // ================================================================
  router.post('/sign', async (req, res) => {
    const password = String(req.body.password || '');
    const fileName = String(req.body.fileName || '').slice(0, 255);
    const dataB64 = String(req.body.data || '');
    const level = String(req.body.level || 'L2').toUpperCase();
    if (!['L1', 'L2', 'L3'].includes(level)) return fail(res, 400, '签名等级非法');
    if (!password) return fail(res, 400, '请输入签名密码');
    if (!dataB64) return fail(res, 400, '请上传要签名的文件');
    if (dataB64.length > 80 * 1024 * 1024) return fail(res, 400, '文件超过 80MB 限制');
    const data = Buffer.from(dataB64, 'base64');
    const privPem = decryptKey(password);
    if (!privPem) return fail(res, 403, '密码错误：无法解密签名密钥');
    try {
      await ensureDir(SIG_DIR);
      const baseName = manglePackageName(fileName || 'file') || 'file';
      const sigFile = path.join(SIG_DIR, baseName + '.sig.json');
      // Canonical payload identical to scripts/sign-file.js: data + signature +
      // algorithm + level + signer + certExpiry + timestamp
      const sigPayload = buildSigPayload(data, privPem, level);
      fs.writeFileSync(sigFile, JSON.stringify(sigPayload, null, 2));
      ok(res, {
        ...sigPayload,
        fileName: path.basename(sigFile),
        downloadUrl: '/api/v1/git/sign/download/' + encodeURIComponent(path.basename(sigFile)),
      });
    } catch (e) {
      return fail(res, 500, '签名失败: ' + e.message);
    }
  });

  router.get('/sign/list', async (_req, res) => {
    await ensureDir(SIG_DIR);
    const files = fs
      .readdirSync(SIG_DIR)
      .filter((f) => f.endsWith('.sig.json'))
      .map((f) => {
        const stat = fs.statSync(path.join(SIG_DIR, f));
        return {
          fileName: f,
          size: stat.size,
          mtime: stat.mtime.toISOString(),
          downloadUrl: '/api/v1/git/sign/download/' + encodeURIComponent(f),
        };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
    ok(res, { dir: SIG_DIR, files });
  });

  router.get('/sign/download/:file', (req, res) => {
    const name = path.basename(String(req.params.file || ''));
    const p = path.join(SIG_DIR, name);
    if (!name || !p.startsWith(SIG_DIR) || !fs.existsSync(p) || !(p.endsWith('.sig.json') || p.endsWith('.tgz'))) {
      return fail(res, 404, '文件不存在');
    }
    res.download(p, name);
  });

  router.delete('/sign/:file', async (req, res) => {
    const name = path.basename(String(req.params.file || ''));
    const p = path.join(SIG_DIR, name);
    if (!name || !p.startsWith(SIG_DIR) || !fs.existsSync(p)) return fail(res, 404, '文件不存在');
    try {
      fs.rmSync(p, { force: true });
    } catch (e) {
      return fail(res, 500, e.message);
    }
    ok(res, { deleted: name });
  });

  // verify a canonical .sig.json against the original file (public-key verify, no password needed)
  router.post('/sign/verify', async (req, res) => {
    const sigJson = req.body.sig;
    const dataB64 = String(req.body.data || '');
    if (!sigJson || !dataB64) return fail(res, 400, '请上传签名文件与原始文件');
    try {
      const sig = typeof sigJson === 'string' ? JSON.parse(sigJson) : sigJson;
      const data = Buffer.from(dataB64, 'base64');
      const result = verifySigPayload(sig, data);
      if (result.valid) {
        ok(res, {
          valid: true,
          signer: sig.signer || 'ipm-signing-key',
          level: sig.level || null,
          algorithm: sig.algorithm || 'sha384',
          timestamp: sig.timestamp || null,
          certExpiry: sig.certExpiry || null,
        });
      } else {
        ok(res, { valid: false, error: result.error });
      }
    } catch (e) {
      return fail(res, 500, '验证失败: ' + e.message);
    }
  });

  // ================================================================
  //  Archive embedded-signature check (updates / plugin packages)
  //  Upload .tgz/.tar.gz/.zip -> extract -> verify plugin.sig.json
  // ================================================================
  router.post('/sign/archive/verify', async (req, res) => {
    const dataB64 = String(req.body.data || '');
    const fileName = String(req.body.fileName || 'archive.tgz').slice(0, 255);
    if (!dataB64) return fail(res, 400, '请上传压缩包');
    if (dataB64.length > 200 * 1024 * 1024) return fail(res, 400, '压缩包超过 200MB 限制');
    const os = require('os');
    const tmpDir = path.join(os.tmpdir(), '_gitman_verify_' + Date.now());
    const tmpFile = path.join(tmpDir, path.basename(fileName));
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      fs.writeFileSync(tmpFile, Buffer.from(dataB64, 'base64'));
      await extractArchive(tmpFile, tmpDir);
      const root = findSigRoot(tmpDir);
      if (!root) {
        ok(res, { valid: false, error: '包内未找到 plugin.sig.json（无内嵌签名）' });
        return;
      }
      const check = verifyEmbeddedSig(root);
      ok(res, {
        valid: check.valid,
        error: check.error || null,
        ...(check.valid
          ? {
              level: check.level,
              timestamp: check.timestamp,
              signer: check.signer,
              algorithm: check.algorithm,
              fileCount: check.fileCount,
            }
          : {}),
      });
    } catch (e) {
      return fail(res, 500, '校验失败: ' + e.message);
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch (e) {}
    }
  });

  // Re-sign an archive with the encrypted key (password required)
  router.post('/sign/archive/resign', async (req, res) => {
    const password = String(req.body.password || '');
    const dataB64 = String(req.body.data || '');
    const fileName = String(req.body.fileName || 'archive.tgz').slice(0, 255);
    const level = String(req.body.level || 'L2').toUpperCase();
    if (!['L1', 'L2', 'L3'].includes(level)) return fail(res, 400, '签名等级非法');
    if (!password) return fail(res, 400, '请输入签名密码');
    if (!dataB64) return fail(res, 400, '请上传压缩包');
    if (dataB64.length > 200 * 1024 * 1024) return fail(res, 400, '压缩包超过 200MB 限制');
    const os = require('os');
    const tmpDir = path.join(os.tmpdir(), '_gitman_resign_' + Date.now());
    const tmpFile = path.join(tmpDir, path.basename(fileName));
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      fs.writeFileSync(tmpFile, Buffer.from(dataB64, 'base64'));
      await ensureDir(SIG_DIR);
      const result = await resignArchive(tmpFile, level, password);
      ok(res, {
        fileName: result.outName,
        downloadUrl: '/api/v1/git/sign/download/' + encodeURIComponent(result.outName),
      });
    } catch (e) {
      return fail(res, 500, '重签名失败: ' + e.message);
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch (e) {}
    }
  });

  app.use('/api/v1/git', router);
};
