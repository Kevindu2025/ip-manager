import express from 'express';
import { authMiddleware, verifyAdminPassword, issueToken } from '../lib/auth.mjs';
import { openDb } from '../lib/db.mjs';
import { listCerts, setCertStatus } from '../lib/cert.mjs';
import { usageSummary } from '../lib/usage.mjs';

const router = express.Router();

router.post('/login', express.json({ limit: '1kb' }), (req, res) => {
  const { username, password } = req.body || {};
  if (!verifyAdminPassword(username || '', password || '')) {
    return res.status(401).json({ error: '账号或密码错误' });
  }
  const token = issueToken(username);
  res.json({ token, username, role: 'admin' });
});

// 其余接口均需登录
router.use(authMiddleware);

router.get('/certs', (req, res) => {
  res.json(listCerts());
});

router.post('/certs/status', express.json({ limit: '1kb' }), (req, res) => {
  const { sid, status } = req.body || {};
  if (!['active', 'disabled', 'revoked'].includes(status)) return res.status(400).json({ error: 'status 取值无效' });
  setCertStatus(sid, status);
  res.json({ ok: true });
});

router.get('/feedback', (req, res) => {
  const rows = openDb().prepare(`SELECT id, source, contact, category, substr(content,1,500) AS content, ip, created_at FROM feedback ORDER BY id DESC LIMIT 200`).all();
  res.json(rows);
});

router.get('/usage', (req, res) => {
  res.json(usageSummary(parseInt(req.query.days || '30', 10)));
});

export default router;