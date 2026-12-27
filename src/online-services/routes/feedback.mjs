import express from 'express';
import { openDb } from '../lib/db.mjs';
import { recordUsage } from '../lib/usage.mjs';

const router = express.Router();

router.post('/', express.json({ limit: '8kb' }), (req, res) => {
  const { source = 'anon', contact = '', category = 'general', content = '', meta = '' } = req.body || {};
  if (!content || content.length < 1) return res.status(400).json({ error: 'content 不能为空' });
  const db = openDb();
  db.prepare(`INSERT INTO feedback (source, contact, category, content, meta, ip) VALUES (?,?,?,?,?,?)`)
    .run(source, contact, category, content, JSON.stringify(meta).slice(0, 1000), req.ip);
  recordUsage('feedback.submit', category, 200, source, req.ip);
  res.json({ ok: true });
});

export default router;