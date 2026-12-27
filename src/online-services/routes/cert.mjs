import express from 'express';
import { authMiddleware } from '../lib/auth.mjs';
import { createCert, listCerts, unlockCert, signPayload, verifyPayload, getCertPublic, setCertStatus } from '../lib/cert.mjs';
import { recordUsage } from '../lib/usage.mjs';

const router = express.Router();

// 公钥查询(对外, 不需登录)
router.get('/:sid/public', (req, res) => {
  const c = getCertPublic(req.params.sid);
  if (!c) return res.status(404).json({ error: '证书不存在' });
  res.json({ sid: c.sid, label: c.label, algo: c.algo, scopes: c.scopes, publicJwk: c.publicJwk, status: c.status });
});

// 验证签名(公开端点: 传入 sid + payload + signature)
router.post('/verify', express.json({ limit: '1mb' }), (req, res) => {
  const { sid, payload, signature, algo } = req.body || {};
  const c = getCertPublic(sid || '');
  if (!c) return res.status(404).json({ error: '证书不存在' });
  if (c.status !== 'active') return res.status(400).json({ error: '证书已停用' });
  let ok = false;
  try { ok = verifyPayload(c.publicJwk, c.algo || algo, payload, signature); }
  catch (e) { ok = false; }
  recordUsage('cert.verify', sid, ok ? 200 : 400, '', req.ip);
  res.json({ ok });
});

// 签名(需 SID + 强密码双因素 — 后台授权)
router.post('/sign', express.json({ limit: '1mb' }), async (req, res) => {
  const { sid, password, payload } = req.body || {};
  if (!sid || !password) return res.status(400).json({ error: 'sid + password 必填' });
  try {
    const cert = await unlockCert(sid, password);
    const signature = signPayload(cert.privatePem, cert.algo, payload || '');
    recordUsage('cert.sign', sid, 200, '', req.ip);
    res.json({ sid, algo: cert.algo, signature, payload: payload || '' });
  } catch (e) {
    recordUsage('cert.sign.fail', sid, 401, '', req.ip);
    res.status(401).json({ error: e.message });
  }
});

// 创建/列表(后台)
router.post('/', authMiddleware, express.json({ limit: '1kb' }), async (req, res) => {
  const { label, password, algo = 'RSA-PSS-SHA384', scopes = 'sign,verify' } = req.body || {};
  try {
    const r = await createCert({ label, password, algo, scopes, createdBy: req.user });
    res.status(201).json(r);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.get('/', authMiddleware, (req, res) => res.json(listCerts()));

router.post('/status', authMiddleware, express.json({ limit: '1kb' }), (req, res) => {
  const { sid, status } = req.body || {};
  if (!['active', 'disabled', 'revoked'].includes(status)) return res.status(400).json({ error: 'status 取值无效' });
  setCertStatus(sid, status);
  res.json({ ok: true });
});

export default router;