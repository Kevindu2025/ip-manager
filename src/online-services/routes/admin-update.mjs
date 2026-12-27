import express from 'express';
import { authMiddleware } from '../lib/auth.mjs';
import { openDb } from '../lib/db.mjs';

const router = express.Router();

router.use(authMiddleware);

// 发布新版本(后台)
router.post('/', express.json({ limit: '64kb' }), (req, res) => {
  const { id, channel = 'stable', version, platform = 'any', arch = 'any', url, sha256 = '', notes = '' } = req.body || {};
  if (!id || !version || !url) return res.status(400).json({ error: 'id, version, url 必填' });
  const db = openDb();
  db.prepare(`INSERT OR REPLACE INTO updates (id, channel, version, platform, arch, url, sha256, notes) VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, channel, version, platform, arch, url, sha256, notes);
  res.json({ ok: true });
});

router.get('/', (req, res) => {
  const db = openDb();
  const rows = db.prepare(`SELECT id, channel, version, platform, arch, url, sha256, notes, created_at FROM updates ORDER BY created_at DESC LIMIT 200`).all();
  res.json(rows);
});

router.delete('/:id', (req, res) => {
  openDb().prepare(`DELETE FROM updates WHERE id=?`).run(req.params.id);
  res.json({ ok: true });
});

export default router;