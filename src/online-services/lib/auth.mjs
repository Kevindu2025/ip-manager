// 管理后台 token(简单的 HMAC-SHA256 + bcrypt 管理员密码)
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { openDb } from './db.mjs';

const SECRET = process.env.OS_SECRET || crypto.randomBytes(32).toString('hex');

export async function ensureAdmin(username, password) {
  const db = openDb();
  const existing = db.prepare(`SELECT [username] FROM admins WHERE [username]=?`).get(username);
  if (existing) return;
  const hash = await bcrypt.hash(password, 12);
  db.prepare(`INSERT OR IGNORE INTO admins ([username], pwd_hash, role) VALUES (?,?,?)`)
    .run(username, hash, 'admin');
}

export function verifyAdminPassword(username, password) {
  const db = openDb();
  const row = db.prepare(`SELECT pwd_hash FROM admins WHERE [username]=?`).get(username);
  if (!row) return false;
  return bcrypt.compareSync(password || '', row.pwd_hash);
}

export function issueToken(username, ttlSec = 8 * 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `${username}.${exp}`;
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `${Buffer.from(payload).toString('base64url')}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [b64, sig] = token.split('.');
  if (!b64 || !sig) return null;
  let payload;
  try { payload = Buffer.from(b64, 'base64url').toString('utf-8'); } catch { return null; }
  const exp = parseInt(payload.split('.')[1] || '0', 10);
  if (!exp || exp < Math.floor(Date.now() / 1000)) return null;
  const expect = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  if (sig.length !== expect.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  return payload.split('.')[0];
}

export function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query.token || '');
  const user = verifyToken(token);
  if (!user) return res.status(401).json({ error: '需要管理员登录' });
  req.user = user;
  next();
}

// 代理 token(给用户, 受限额与过期约束)
export function issueProxyToken(label = '', owner = '', ttlSec = 7 * 24 * 3600, maxCalls = 1000) {
  const db = openDb();
  const token = crypto.randomBytes(24).toString('base64url');
  const exp = new Date(Date.now() + ttlSec * 1000).toISOString();
  db.prepare(`INSERT INTO proxy_tokens (token, label, owner, expires_at, max_calls) VALUES (?,?,?,?,?)`)
    .run(token, label, owner, exp, maxCalls);
  return { token, expiresAt: exp, maxCalls };
}

export function verifyProxyToken(token) {
  const db = openDb();
  const row = db.prepare(`SELECT * FROM proxy_tokens WHERE token=?`).get(token);
  if (!row) return { error: '令牌无效' };
  if (row.disabled) return { error: '令牌已停用' };
  if (Date.parse(row.expires_at) < Date.now()) return { error: '令牌已过期' };
  if (row.used_calls >= row.max_calls) return { error: '令牌配额耗尽' };
  return { row };
}

export function consumeProxyToken(token) {
  const db = openDb();
  db.prepare(`UPDATE proxy_tokens SET used_calls=used_calls+1 WHERE token=?`).run(token);
}