// 用量日志
import { openDb } from './db.mjs';

export function recordUsage(event, detail = '', status = 0, source = '', ip = '') {
  const db = openDb();
  db.prepare(`INSERT INTO usage (event, source, detail, status, ip) VALUES (?,?,?,?,?)`)
    .run(event, source, detail.slice(0, 1000), status, ip);
}

export function usageSummary(days = 30) {
  const db = openDb();
  const total = db.prepare(`SELECT COUNT(*) AS n FROM usage WHERE created_at >= datetime('now','-${days} day')`).get();
  const byEvent = db.prepare(`SELECT event, COUNT(*) AS n FROM usage WHERE created_at >= datetime('now','-${days} day') GROUP BY event ORDER BY n DESC`).all();
  const byDay = db.prepare(`SELECT substr(created_at,1,10) AS d, COUNT(*) AS n FROM usage WHERE created_at >= datetime('now','-${days} day') GROUP BY d ORDER BY d`).all();
  return { total: total.n, byEvent, byDay };
}