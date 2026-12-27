import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './lib/db.mjs';
import { ensureAdmin } from './lib/auth.mjs';
import { recordUsage } from './lib/usage.mjs';

import certRoutes from './routes/cert.mjs';
import updateRoutes from './routes/update.mjs';
import feedbackRoutes from './routes/feedback.mjs';
import proxyRoutes from './routes/proxy.mjs';
import adminRoutes from './routes/admin.mjs';
import adminUpdateRoutes from './routes/admin-update.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const PORT = parseInt(process.env.OS_PORT || '8095', 10);

const app = express();
app.disable('x-powered-by');
app.use((req, _res, next) => { recordUsage(req.method + ' ' + req.path, '', 0, '', req.ip); next(); });

app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: true, limit: '64kb' }));

// 静态站(项目官网 + 控制台)
app.use(express.static(PUBLIC_DIR, { extensions: ['html'], index: 'index.html' }));

// API 路由
app.use('/api/cert', certRoutes);
app.use('/api/update', updateRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/proxy', proxyRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/update', adminUpdateRoutes);

// 健康检查 + 元数据
app.get('/healthz', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.get('/api/info', (_req, res) => res.json({
  service: 'online-services',
  version: '1.0.0',
  features: ['cert-multi', 'update-channel', 'feedback', 'usage', 'proxy-network-relay'],
}));

// SPA fallback (非 /api 走 index.html)
app.get(/^\/(?!api\/|healthz).*/, (req, res, next) => {
  if (req.method !== 'GET') return next();
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'), (err) => { if (err) next(); });
});

// 启动时确保数据库存在
openDb();
const seedUser = process.env.OS_ADMIN_USER || 'admin';
const seedPwd = process.env.OS_ADMIN_PASSWORD || 'ChangeMe123!Admin';
await ensureAdmin(seedUser, seedPwd);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`online-services serving http://0.0.0.0:${PORT}`);
  console.log(`  default admin: ${seedUser} (set OS_ADMIN_PASSWORD to change before first start)`);
});