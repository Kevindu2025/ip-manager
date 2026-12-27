import express from 'express';
import { openDb } from '../lib/db.mjs';
import { recordUsage } from '../lib/usage.mjs';

const router = express.Router();

// 系统更新元数据 — 用于客户端 check-for-update
router.get('/check', express.json(), (req, res) => {
  const channel = (req.query.channel || 'stable').toString();
  const platform = (req.query.platform || 'any').toString();
  const arch = (req.query.arch || 'any').toString();
  const db = openDb();
  // 最新一条匹配记录
  const row = db.prepare(
    `SELECT id, version, url, sha256, notes, created_at FROM updates
     WHERE channel=? AND (platform='any' OR platform=?) AND (arch='any' OR arch=?)
     ORDER BY created_at DESC LIMIT 1`,
  ).get(channel, platform, arch);
  recordUsage('update.check', `${channel}/${platform}/${arch}`, row ? 200 : 404, '', req.ip);
  if (!row) return res.status(404).json({ error: 'no update for channel' });
  res.json(row);
});

export default router;