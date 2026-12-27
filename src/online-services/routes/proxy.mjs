import express from 'express';
import { issueProxyToken, verifyProxyToken, consumeProxyToken, authMiddleware } from '../lib/auth.mjs';
import { proxyFetch } from '../lib/proxy.mjs';
import { recordUsage } from '../lib/usage.mjs';

const router = express.Router();

// 管理端: 签发代理令牌
router.post('/admin/token', authMiddleware, (req, res) => {
  const { label, owner, ttlDays = 7, maxCalls = 1000 } = req.body || {};
  const tok = issueProxyToken(label || '', owner || req.user, ttlDays * 24 * 3600, maxCalls);
  recordUsage('admin/token.issue', JSON.stringify({ label, owner }), 200, req.user, req.ip);
  res.json(tok);
});

router.get('/admin/token', authMiddleware, (req, res) => {
  // 简单列表(不含令牌明文)
  res.json('see /admin endpoint for listing');
});

// 公开代理端点: POST { token, url, method?, headers?, body? }
router.post('/', express.json({ limit: '64kb' }), async (req, res) => {
  const { token, url, method, headers, body } = req.body || {};
  if (!token || !url) return res.status(400).json({ error: 'token 与 url 必填' });
  const v = verifyProxyToken(token);
  if (v.error) return res.status(401).json({ error: v.error });
  const result = await proxyFetch(url, { method, headers, body });
  if (result.error) {
    recordUsage('proxy.fail', `${method || 'GET'} ${url}: ${result.error}`, 0, '', req.ip);
    return res.status(502).json({ error: result.error });
  }
  consumeProxyToken(token);
  recordUsage('proxy.ok', `${method || 'GET'} ${url} ${result.status}`, result.status, '', req.ip);
  res.json(result);
});

export default router;