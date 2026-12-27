import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { Pool } from 'pg';
import { config } from './db';
import { errorHandler } from './middleware/errorHandler';
import hostsRouter from './routes/hosts';
import filesRouter, {
  createDownloadRouter,
  createStreamRouter,
  createPluginPreviewTokenRouter,
  createPluginPreviewFileRouter,
  createOnlyOfficeRouter,
} from './routes/files';
import { createBaiduPanRouter, createBaiduPanDownloadRouter } from './routes/baiduPan';
import logsRouter from './routes/logs';
import metricsRouter from './routes/metrics';
import { collectLiveMetrics } from './services/metricsCollector';
import pluginsRouter from './routes/plugins';
import updateRouter from './routes/update';
import tokensRouter, { ensureApiTokensSchema } from './routes/tokens';
import usersRouter from './routes/users';
import dependenciesRouter from './routes/dependencies';
import authRouter from './routes/auth';
import signingRouter from './routes/signing';
import { setupSshWs } from './routes/ssh';
import { setupVncWs } from './routes/vnc';
import { initPluginLoader } from './services/pluginLoader';
import { startUpdateScheduler } from './services/updateService';
import aiRouter from './routes/ai';
import { ensureConversationTables } from './services/aiConversations';
import { ensureSettingsTable } from './services/aiSettings';
import { ensureWikiTables } from './services/aiWiki';
import { requireAuth, requireSudo, setDefaultApiKey, validateToken, extractToken } from './middleware/auth';
import { headerFilter } from './middleware/headerFilter';
import { selfVerify, loadOrGenerateKeys } from './services/codeSigning';
import { startupSelfVerify, verifyCriticalFile, periodicSelfCheck } from './services/integrity';
import { getState as vmpState, assertIntegrity as vmpGuard } from './services/vmp';
import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

const app = express();
const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer });

const pool = new Pool(config);

// Seed default API key (persisted in .api-key file)
const apiKeyFile = path.resolve(__dirname, '..', '..', '.api-key');
let apiKey: string;
if (fs.existsSync(apiKeyFile)) {
  apiKey = fs.readFileSync(apiKeyFile, 'utf-8').trim();
} else {
  apiKey = process.env.DEFAULT_API_KEY || 'ipm-' + crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(apiKeyFile, apiKey, 'utf-8');
}
setDefaultApiKey(apiKey);
console.log(`Web UI API key: ${apiKey.slice(0, 8)}****`);

// Code signing — load or generate keys, then self-verify
loadOrGenerateKeys();
const check = selfVerify();
if (!check.passed) {
  console.warn('⚠ 代码签名自校验警告:', check.errors.join('; '));
  console.warn('  已装载公钥用于验证，本地私钥不匹配不影响功能（需要重新签名插件时请更新密钥）');
}

// Multi-layer integrity — main-program-verifies-itself
startupSelfVerify({ strict: process.env.IPM_INTEGRITY_STRICT === 'true' });

// VMP — virtual machine protection checks
vmpGuard('server-boot', () => {
  const s = vmpState();
  if (s.flagged) {
    console.warn('⚠ VMP: 检测到调试器/性能异常 — 仅警告，不中断（生产环境建议 IPM_INTEGRITY_STRICT=true）');
  }
});

// Verify self-critical file integrity before opening the network
const selfCheck = verifyCriticalFile('server/server.js');
if (!selfCheck.valid) {
  console.warn('⚠ 完整性自检警告:', selfCheck.error);
}

// Security middleware
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'same-origin');
  // No CORS headers are emitted: browser access is same-origin only.
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(headerFilter);
app.use(express.json({ limit: '10mb' }));

// Token guard for asset endpoints that <img>/iframe cannot authenticate via
// headers (they pass the token as ?t= query).
const tokenGuard = async (req: Request, res: Response, next: NextFunction) => {
  const valid = await validateToken(pool, extractToken(req));
  if (!valid) {
    return res.status(401).json({ code: 401, message: '未登录', data: null });
  }
  next();
};

// Uploaded files are private — require auth before serving them.
app.use('/uploads', requireAuth(pool));
app.use('/uploads', express.static(path.resolve(process.env.UPLOAD_DIR || './uploads')));

// File images — needed by <img> tags: token via header OR ?t= query.
const IMAGES_DIR = path.resolve(process.env.UPLOAD_DIR || './uploads', 'file_images');
app.use(
  '/api/v1/files/file-images',
  (req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  },
  tokenGuard,
  express.static(IMAGES_DIR),
);

// Inline media streaming for <img>/<video>/<audio>/<iframe> previews (token via ?t= query).
app.use('/api/v1/files/stream', tokenGuard, createStreamRouter(pool));

// Plugin preview file access — the sandboxed preview iframe holds only a
// one-time, short-TTL scoped token (no auth header possible from an opaque origin).
app.use('/plugin-preview-files', createPluginPreviewFileRouter(pool));

// Auth login must bypass the requireAuth middleware
app.use('/api/v1/auth', authRouter(pool));
app.use('/api/v1/signing', requireAuth(pool), signingRouter());

// File download uses its own token, bypass requireAuth
app.use('/api/v1/files/download', createDownloadRouter(pool));
// ONLYOFFICE Docs: /file and /callback are token-protected (DS has no auth
// headers), /config does its own auth check — all bypass global requireAuth.
app.use('/api/v1/onlyoffice', createOnlyOfficeRouter(pool));
// Baidu Pan download: <a href> navigation carries no Authorization header, so
// authenticate via header OR ?t= token (extractToken), then stream the file.
app.use('/api/v1/baidupan/download', createBaiduPanDownloadRouter(pool));
// Session/token-authed endpoint to retrieve the default API key (no __API_KEY__ in HTML).
app.get('/api/v1/auth/default-key', requireAuth(pool), requireSudo, async (req, res) => {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ code: 401, message: '未登录', data: null });
  }
  const valid = await validateToken(pool, auth.slice(7));
  if (valid) {
    return res.json({ code: 200, message: 'success', data: { apiKey } });
  }
  return res.status(401).json({ code: 401, message: '令牌无效', data: null });
});

// Apply auth to all other API routes
app.use('/api/v1', requireAuth(pool));
app.use('/api/v1/hosts', hostsRouter(pool));
app.use('/api/v1/files', filesRouter(pool));
app.use('/api/v1/logs', logsRouter(pool));
app.use('/api/v1/metrics', metricsRouter(pool));
app.use('/api/v1/plugins', pluginsRouter(pool));
app.use('/api/v1/plugin-preview', createPluginPreviewTokenRouter(pool));
app.use('/api/v1/update', updateRouter(pool));
app.use('/api/v1/tokens', tokensRouter(pool));
app.use('/api/v1/users', usersRouter(pool));
app.use('/api/v1/dependencies', dependenciesRouter(pool));
app.use('/api/v1/ai', aiRouter(pool));
ensureConversationTables(pool).catch((e) => console.error('AI conversations table warning:', e.message));
ensureSettingsTable(pool).catch((e) => console.error('AI settings table warning:', e.message));
ensureWikiTables(pool).catch((e) => console.error('AI wiki table warning:', e.message));
app.use('/api/v1/baidupan', createBaiduPanRouter(pool));

setupSshWs(wss, pool);
setupVncWs(wss, pool);

// Create required tables
pool
  .query(
    `
  CREATE TABLE IF NOT EXISTS host_metrics_cache (
    host_id UUID PRIMARY KEY REFERENCES hosts(id) ON DELETE CASCADE,
    live_cpu TEXT NOT NULL DEFAULT '0',
    live_ram TEXT NOT NULL DEFAULT '0',
    live_collected_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`,
  )
  .catch(() => {});

pool
  .query(
    `
  CREATE TABLE IF NOT EXISTS host_metrics_samples (
    id BIGSERIAL PRIMARY KEY,
    host_id UUID NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    cpu NUMERIC NOT NULL,
    ram NUMERIC NOT NULL,
    collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`,
  )
  .then(() => pool.query('CREATE INDEX IF NOT EXISTS idx_host_metrics_samples_host_time ON host_metrics_samples (host_id, collected_at DESC)'))
  .catch(() => {});

// Sample every reachable host every 10 minutes so the history chart is real data.
setInterval(async () => {
  try {
    const hosts = await pool.query(
      'SELECT id, ip, ssh_port, ssh_username, ssh_password FROM hosts WHERE deleted_at IS NULL AND ssh_password IS NOT NULL',
    );
    for (const host of hosts.rows) {
      if (!host.ssh_password) continue;
      const live = await collectLiveMetrics(host.ip, host.ssh_port, host.ssh_username, host.ssh_password || undefined).catch(
        () => null,
      );
      if (!live || live.cpuPercent < 0 || live.ramPercent < 0) continue;
      await pool
        .query(
          `INSERT INTO host_metrics_cache (host_id, live_cpu, live_ram, live_collected_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (host_id)
           DO UPDATE SET live_cpu = EXCLUDED.live_cpu, live_ram = EXCLUDED.live_ram, live_collected_at = NOW()`,
          [host.id, String(live.cpuPercent), String(live.ramPercent)],
        )
        .catch(() => {});
      await pool
        .query('INSERT INTO host_metrics_samples (host_id, cpu, ram, collected_at) VALUES ($1, $2, $3, NOW())', [
          host.id,
          live.cpuPercent,
          live.ramPercent,
        ])
        .catch(() => {});
    }
  } catch {
    /* ignore sampling errors */
  }
}, 10 * 60 * 1000).unref?.();

pool
  .query(
    `
  CREATE TABLE IF NOT EXISTS plugins (
    name TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    version TEXT NOT NULL,
    description TEXT,
    menu_label TEXT,
    menu_icon TEXT,
    menu_path TEXT,
    menu_order INTEGER DEFAULT 100,
    enabled BOOLEAN DEFAULT true,
    settings JSONB DEFAULT '{}',
    installed_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`,
  )
  .catch(() => {});

// Permission & visibility migrations
Promise.all([
  pool.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id)`),
  pool.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'everyone'`),
  pool.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS visible_to JSONB NOT NULL DEFAULT '[]'::jsonb`),
  pool.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES files(id)`),
  pool.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS is_folder BOOLEAN NOT NULL DEFAULT false`),
  pool.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS folder_password_hash TEXT`),
  pool.query(`CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent_id)`),
  pool.query(`ALTER TABLE hosts ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id)`),
  pool.query(`ALTER TABLE hosts ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'everyone'`),
  pool.query(`ALTER TABLE hosts ADD COLUMN IF NOT EXISTS visible_to JSONB NOT NULL DEFAULT '[]'::jsonb`),
  pool.query(`ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_password_mode VARCHAR(20) NOT NULL DEFAULT 'save'`),
  pool.query(`ALTER TABLE hosts ADD COLUMN IF NOT EXISTS ssh_auth_mode JSONB NOT NULL DEFAULT '{}'::jsonb`),
]).catch((e) => console.error('Migration warning:', e.message));

// Versioning & collaboration migrations (sequential: indexes depend on tables)
(async () => {
  try {
    await pool.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS edit_version INTEGER NOT NULL DEFAULT 0`);
    await pool.query(`CREATE TABLE IF NOT EXISTS file_versions (
      id BIGSERIAL PRIMARY KEY,
      file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      editor_id UUID REFERENCES users(id),
      editor_name TEXT NOT NULL,
      edit_type TEXT NOT NULL DEFAULT 'edit',
      change_lines INTEGER NOT NULL DEFAULT 0,
      base_version INTEGER,
      content_hash TEXT NOT NULL,
      attrib_json JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (file_id, version)
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_file_versions_file ON file_versions(file_id, version)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS file_line_attrib (
      file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      editor_id UUID,
      editor_name TEXT NOT NULL,
      version INTEGER NOT NULL,
      PRIMARY KEY (file_id, line_no)
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_line_attrib_file ON file_line_attrib(file_id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS baidu_pan_accounts (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      bduss TEXT NOT NULL,
      stoken TEXT,
      uk TEXT,
      username TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  } catch (e) {
    console.error('Versioning migration warning:', (e as Error).message);
  }
})();

// Ensure plugins directory exists
const pluginsDir = path.resolve(__dirname, '..', '..', 'plugins');
if (!fs.existsSync(pluginsDir)) fs.mkdirSync(pluginsDir, { recursive: true });

// Initialize plugin system — scan plugins dir and register routes
initPluginLoader(app, pool);

// Poll the GitHub release feed for signed updates (first check runs now)
startUpdateScheduler();

// Serve plugin static assets — ONLY the frontend/ subtree is exposed.
// Plugin backend sources (backend/*.js) are never served over HTTP.
app.use(
  '/plugins',
  (req, res, next) => {
    const seg = req.path.split('/').filter(Boolean);
    if (seg.length < 2 || !/^[\w\-]+$/.test(seg[0]) || seg[1] !== 'frontend') {
      return res.status(404).send('Not found');
    }
    next();
  },
  express.static(pluginsDir),
);

// Plugin frontends — token-guarded (token via header or ?t= query).
// Optional ?view=<rel/path> serves a sub-entry (e.g. the sandboxed preview
// page); it must stay inside the plugin directory.
app.get('/plugins-content/:name', tokenGuard, (req, res) => {
  const { name } = req.params;
  // Prevent path traversal
  if (!/^[\w\-]+$/.test(name)) {
    res.status(400).send('Invalid plugin name');
    return;
  }
  const manifestPath = path.join(pluginsDir, name, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    res.status(404).send('Plugin not found');
    return;
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    res.status(500).send('Invalid plugin manifest');
    return;
  }

  const view = req.query.view as string | undefined;
  let entryRel: string;
  if (view != null) {
    if (typeof view !== 'string' || !view.startsWith('/') || !/^[\w\-/.]+$/.test(view) || view.includes('..')) {
      res.status(400).send('Invalid view path');
      return;
    }
    entryRel = view.replace(/^\/+/, '');
  } else {
    if (!manifest.hasFrontend || !manifest.frontendEntry) {
      res.status(404).send('Plugin has no frontend');
      return;
    }
    entryRel = manifest.frontendEntry;
  }

  const pluginRoot = path.resolve(pluginsDir, name);
  const frontendPath = path.resolve(pluginRoot, entryRel);
  if (!frontendPath.startsWith(pluginRoot + path.sep) && frontendPath !== pluginRoot) {
    res.status(400).send('Path escape blocked');
    return;
  }
  if (!fs.existsSync(frontendPath)) {
    res.status(404).send('Plugin frontend not found');
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(frontendPath);
});

// Serve built frontend – cache-bust HTML, long-cache assets
const clientDist = fs.existsSync(path.resolve(__dirname, '..', '..', 'dist', 'client'))
  ? path.resolve(__dirname, '..', '..', 'dist', 'client')
  : path.resolve(__dirname, '..', 'client');
const BUILD_TS = Date.now();
if (fs.existsSync(clientDist)) {
  let indexHtml = fs
    .readFileSync(path.join(clientDist, 'index.html'), 'utf-8')
    .replace(/(src|href)="([^"]+\.(js|css))"/g, `$1="$2?v=${BUILD_TS}"`)
    .replace(
      '</head>',
      `<script>try{var d=localStorage.getItem('ipm-dark');if(d==='true'){document.documentElement.setAttribute('data-theme','dark');document.write('<style>body{background:#1b1b1f!important;color:#e0e0e0!important}</style>')}}catch(e){}
</script>
<meta name="color-scheme" content="light dark">
<style>body{background:#fff;color:#1a1a1a;transition:background .2s,color .2s}@media(prefers-color-scheme:dark){body{background:#1b1b1f;color:#e0e0e0}}</style></head>`,
    );

  app.use(
    express.static(clientDist, {
      etag: false,
      lastModified: false,
      index: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('.woff2') || filePath.endsWith('.woff') || filePath.endsWith('.ttf')) {
          res.setHeader('Access-Control-Allow-Origin', '*');
        }
        // ipm-token-safe.js must never be long-cached: plugins and the SPA
        // reference it without a hash, so stale copies break auth across
        // plugin iframes after an update.
        if (filePath.endsWith('ipm-token-safe.js')) {
          res.setHeader('Cache-Control', 'no-store');
          return;
        }
        if (!filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );

  // API 404 — return JSON (with path & method) instead of falling into the SPA catch-all
  app.use('/api', (req, res) => {
    res.status(404).json({
      code: 404,
      message: `接口不存在: ${req.method} ${req.originalUrl}`,
      data: null,
    });
  });

  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.send(indexHtml);
  });
}

app.use(errorHandler);

const PORT = parseInt(process.env.SERVER_PORT || '3000', 10);

// Ensure core auth tables exist BEFORE accepting requests.
// auth middleware (requireAuth) queries api_tokens on every request, so this
// must complete before listen() to avoid "column never_expires does not exist".
ensureApiTokensSchema(pool)
  .catch((err) => {
    console.error('✗ api_tokens schema migration failed:', (err as Error).message);
    console.error('  → API 认证将不可用，请检查数据库连接与权限');
  })
  .finally(() => {
    httpServer.listen(PORT, () => {
      // Write PID file for console monitoring
      const pidFile = path.resolve(__dirname, '..', '..', '.main.pid');
      fs.writeFileSync(pidFile, String(process.pid));
      console.log(`Server running on http://localhost:${PORT}`);
      if (fs.existsSync(clientDist)) {
        console.log(`Frontend served at http://localhost:${PORT}`);
      } else {
        console.log(`Frontend build not found at ${clientDist}, run "npm run build" first`);
      }

      if (process.env.IPM_PERIODIC_INTEGRITY === 'true') {
        const interval = parseInt(process.env.IPM_INTEGRITY_INTERVAL_MS || '300000', 10);
        setInterval(() => {
          const r = periodicSelfCheck();
          if (!r.passed) {
            console.error('✗ 周期完整性校验失败，疑似运行时篡改');
          }
        }, interval);
      }
    });
  });

export { pool };
