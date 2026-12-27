// RAGFlow management plugin.
// Backend entry: (app, pool) => mount routes under /api/v1/ragflow.
// requireAuth runs upstream for /api/v1/* so req.user is populated.
//
// Responsibilities:
//   - status / start / stop the RAGFlow docker compose stack
//   - auto-login to the RAGFlow REST API and proxy it so the embedded UI can
//     manage datasets / documents / chats without exposing 9380 or asking the
//     user for credentials:
//       * if an API key is stored in the plugin settings -> Bearer auth
//       * otherwise auto-login with the RAGFlow account stored in settings
//         (defaults to the local admin account) and keep the session fresh
//
// RAGFlow runs from /home/admin1/ragflow/docker (docker compose project).
// API base: http://127.0.0.1:9380  (SVR_HTTP_PORT)
// Web:      http://127.0.0.1:8380  (SVR_WEB_HTTP_PORT)
//
// RAGFlow encrypts client passwords with RSA (PKCS#1 v1.5) using its public
// key: crypt(password) = base64( RSA_encrypt( base64(password) ) ).

const express = require('express');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');

const API_BASE = process.env.RAGFLOW_API_BASE || 'http://127.0.0.1:9380';
const COMPOSE_DIR = process.env.RAGFLOW_COMPOSE_DIR || '/home/admin1/ragflow/docker';
const PUBLIC_KEY_FILE = process.env.RAGFLOW_PUBLIC_KEY || '/usr/share/ip-manager/ragflow-keys/public.pem';
const API_TIMEOUT = parseInt(process.env.RAGFLOW_API_TIMEOUT || '30000', 10);
const SESSION_TTL_MS = 30 * 60 * 1000; // refresh login after 30 min

const DEFAULT_CREDENTIALS = { email: 'admin@ragflow.local', password: 'Admin@123456' };

// --- RSA password encryption (RAGFlow login) ---
function encryptPassword(password) {
  let pem;
  try {
    pem = fs.readFileSync(PUBLIC_KEY_FILE, 'utf8');
  } catch {
    throw new Error('RAGFlow 公钥不可读: ' + PUBLIC_KEY_FILE);
  }
  const key = crypto.createPublicKey(pem);
  const b64 = Buffer.from(String(password), 'utf8').toString('base64');
  const encrypted = crypto.publicEncrypt(
    { key, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(b64, 'utf8'),
  );
  return encrypted.toString('base64');
}

async function ragLogin(email, password) {
  const encPassword = encryptPassword(password);
  const loginRes = await fetch(API_BASE + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: encPassword }),
    redirect: 'manual',
    signal: AbortSignal.timeout(API_TIMEOUT),
  });
  const cookie = loginRes.headers.get('set-cookie') || '';
  const body = await loginRes.json().catch(() => null);
  if (loginRes.status === 200 && body && body.code === 0) {
    return { ok: true, cookie };
  }
  const msg = body && body.message ? body.message : '登录失败(HTTP ' + loginRes.status + ')';
  return { ok: false, error: msg };
}

function ok(res, data) {
  res.json({ code: 200, message: 'success', data });
}

function fail(res, status, message) {
  res.status(status).json({ code: status, message, data: null });
}

// Run a command with a timeout; returns { code, stdout, stderr }.
function run(cmd, args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (err.code != null ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function getPluginSettings(pool) {
  try {
    const r = await pool.query("SELECT settings FROM plugins WHERE name = 'ragflow'");
    if (!r.rows.length) return {};
    const s = r.rows[0].settings;
    return typeof s === 'string' ? JSON.parse(s) : s || {};
  } catch {
    return {};
  }
}

// --- auto session management ---
let sessionCache = null; // { cookie, expireAt } for account login
let loginPromise = null;

async function accountLogin(settings) {
  const email = settings.email || DEFAULT_CREDENTIALS.email;
  const password = settings.password || DEFAULT_CREDENTIALS.password;
  const res = await ragLogin(email, password);
  if (!res.ok) throw new Error(res.error);
  sessionCache = { cookie: res.cookie, expireAt: Date.now() + SESSION_TTL_MS };
  return sessionCache;
}

// Returns an auth spec for proxying: { type: 'bearer', token } or { type: 'cookie', cookie }.
async function resolveAuth(pool) {
  const settings = await getPluginSettings(pool);
  if (settings.apiKey) return { type: 'bearer', token: settings.apiKey };

  if (sessionCache && sessionCache.expireAt > Date.now()) {
    return { type: 'cookie', cookie: sessionCache.cookie };
  }
  if (loginPromise) await loginPromise;
  if (sessionCache && sessionCache.expireAt > Date.now()) {
    return { type: 'cookie', cookie: sessionCache.cookie };
  }
  loginPromise = accountLogin(settings).finally(() => {
    loginPromise = null;
  });
  const s = await loginPromise;
  return { type: 'cookie', cookie: s.cookie };
}

// Probe connectivity + who we are, given an auth spec.
async function probeAuth(auth) {
  const headers = { Accept: 'application/json' };
  if (auth.type === 'bearer') headers['Authorization'] = 'Bearer ' + auth.token;
  else headers['Cookie'] = auth.cookie;
  const r = await fetch(API_BASE + '/api/v1/users/me', {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(API_TIMEOUT),
  });
  const body = await r.json().catch(() => null);
  if (r.status === 200 && body && body.code === 0) {
    return { connected: true, email: (body.data && (body.data.email || body.data.name)) || '' };
  }
  return { connected: false, email: '', error: (body && body.message) || 'HTTP ' + r.status };
}

// --- docker compose state ---
async function composePs() {
  const r = await run(
    'docker',
    [
      'compose',
      '-f',
      COMPOSE_DIR + '/docker-compose.yml',
      'ps',
      '-a',
      '--format',
      '{{.Name}}\t{{.Service}}\t{{.Status}}',
    ],
    30000,
  );
  if (r.code !== 0) return { code: r.code, stderr: r.stderr, services: [] };
  const services = r.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, service, status] = line.split('\t');
      return { name, service, status };
    });
  return { code: 0, services };
}

async function composeAction(action) {
  const args = ['compose', '-f', COMPOSE_DIR + '/docker-compose.yml'];
  if (action === 'start') args.push('up', '-d');
  else if (action === 'stop') args.push('stop');
  else if (action === 'restart') args.push('restart');
  else args.push(action);
  return run('docker', args, 300000);
}

module.exports = function (app, pool) {
  const router = express.Router();

  // --- meta ---
  router.get('/about', (_req, res) => {
    ok(res, {
      name: 'ragflow',
      version: '0.3.0',
      description: 'RAGFlow 知识库管理(状态/启停/数据集/文档,自动登录)',
      apiBase: API_BASE,
      composeDir: COMPOSE_DIR,
    });
  });

  // --- docker compose state ---
  router.get('/status', async (_req, res) => {
    try {
      const st = await composePs();
      let apiUp = false;
      let webUp = false;
      try {
        const a = await fetch(API_BASE + '/api/v1/system/status', { method: 'GET', signal: AbortSignal.timeout(5000) });
        apiUp = a.status < 500;
      } catch {
        apiUp = false;
      }
      try {
        const w = await fetch('http://127.0.0.1:8380/', { method: 'HEAD', signal: AbortSignal.timeout(5000) });
        webUp = w.status < 500;
      } catch {
        webUp = false;
      }
      ok(res, { compose: st, apiUp, webUp });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  // start / stop / restart the compose stack (runs detached from request)
  router.post('/compose/:action', async (req, res) => {
    const action = req.params.action;
    if (!['start', 'stop', 'restart'].includes(action)) {
      return fail(res, 400, 'Invalid action: ' + action);
    }
    // Fire-and-forget: docker compose up can take a while; client polls status.
    composeAction(action)
      .then((r) => {
        if (r.code !== 0)
          console.warn('[ragflow] compose ' + action + ' failed: ' + r.stderr.split('\n').slice(0, 3).join(' | '));
      })
      .catch((e) => console.warn('[ragflow] compose ' + action + ' error:', e.message));
    ok(res, { action, started: true });
  });

  // --- connection state (auto-login) ---
  router.get('/connection', async (_req, res) => {
    try {
      const settings = await getPluginSettings(pool);
      let auth;
      try {
        auth = await resolveAuth(pool);
      } catch (e) {
        return ok(res, {
          mode: settings.apiKey ? 'apiKey' : 'auto',
          connected: false,
          error: e.message,
        });
      }
      const probe = await probeAuth(auth);
      ok(res, {
        mode: settings.apiKey ? 'apiKey' : 'auto',
        connected: probe.connected,
        email: probe.email,
        error: probe.error || '',
      });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  // --- credentials (optional advanced config; auto-login works out of the box) ---
  // Accept either { apiKey } (RAGFlow API key, preferred) or { email, password }.
  router.post('/credentials', async (req, res) => {
    const apiKey = String(req.body.apiKey || '').trim();
    const email = String(req.body.email || '').trim();
    const password = String(req.body.password || '').trim();
    try {
      if (apiKey) {
        if (!apiKey.startsWith('ragflow-')) return fail(res, 400, '密钥格式不正确,应以 ragflow- 开头');
        const v = await probeAuth({ type: 'bearer', token: apiKey });
        if (!v.connected) return fail(res, 401, v.error || '密钥验证失败');
        await pool.query(
          "UPDATE plugins SET settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb WHERE name = 'ragflow'",
          [JSON.stringify({ apiKey, ragflowEmail: v.email })],
        );
        return ok(res, { saved: true, mode: 'apiKey', email: v.email });
      }
      if (email && password) {
        const login = await ragLogin(email, password);
        if (!login.ok) return fail(res, 401, login.error);
        sessionCache = { cookie: login.cookie, expireAt: Date.now() + SESSION_TTL_MS };
        await pool.query(
          "UPDATE plugins SET settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb WHERE name = 'ragflow'",
          [JSON.stringify({ email, password })],
        );
        return ok(res, { saved: true, mode: 'auto', email });
      }
      fail(res, 400, '请提供 apiKey 或 email+password');
    } catch (e) {
      fail(res, 500, '保存凭据失败: ' + e.message);
    }
  });

  // Clear saved credentials and fall back to auto-login defaults.
  router.post('/credentials/reset', async (_req, res) => {
    try {
      await pool.query(
        "UPDATE plugins SET settings = COALESCE(settings, '{}'::jsonb) - 'apiKey' - 'email' - 'password' - 'ragflowEmail' WHERE name = 'ragflow'",
      );
      sessionCache = null;
      ok(res, { reset: true });
    } catch (e) {
      fail(res, 500, '清除凭据失败: ' + e.message);
    }
  });

  // --- RAGFlow API proxy (auto-login) ---
  router.all('/api/*', async (req, res) => {
    let auth;
    try {
      auth = await resolveAuth(pool);
    } catch (e) {
      return fail(res, 502, 'RAGFlow 自动登录失败: ' + e.message);
    }

    const target = API_BASE + req.originalUrl.replace('/api/v1/ragflow/api', '/api/v1');
    // Whitelist: read-only GETs plus a few safe JSON POSTs.
    const pathKey = req.path.replace(/^\/api\//, '').split('?')[0];
    const method = req.method;
    const READ_GET = [
      'datasets',
      'documents',
      'chunks',
      'chats',
      'sessions',
      'messages',
      'agents',
      'files',
      'tenants',
      'users/me',
      'system/status',
    ];
    const SAFE_POST = ['datasets', 'documents/upload', 'documents/parse', 'documents/stop'];

    let allowed = method === 'GET' && READ_GET.some((p) => pathKey === p || pathKey.startsWith(p + '/'));
    if (!allowed && method === 'POST' && SAFE_POST.some((p) => pathKey.startsWith(p))) allowed = true;
    if (!allowed) return fail(res, 403, '该路径/方法未在插件白名单中');

    try {
      const headers = { Accept: 'application/json' };
      if (auth.type === 'bearer') headers['Authorization'] = 'Bearer ' + auth.token;
      else headers['Cookie'] = auth.cookie;
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.body && Object.keys(req.body).length > 0;
      let body = undefined;
      if (hasBody) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(req.body);
      }
      const opts = {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(API_TIMEOUT),
      };
      const targetUrl = new URL(target);
      if (
        !['http:', 'https:'].includes(targetUrl.protocol) ||
        !['127.0.0.1', 'localhost', '::1'].includes(targetUrl.hostname)
      ) {
        return fail(res, 403, '非法目标地址');
      }
      const upstream = await fetch(target, opts);
      const text = await upstream.text();
      // Session may have expired -> force a fresh login next time.
      if (auth.type === 'cookie' && upstream.status === 401) {
        sessionCache = null;
      }
      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
      res.send(text);
    } catch (e) {
      fail(res, 502, 'RAGFlow 请求失败: ' + e.message);
    }
  });

  app.use('/api/v1/ragflow', router);
};
