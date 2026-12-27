import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { AppError } from '../middleware/errorHandler';

const BCRYPT_PREFIX = '$2';

async function verifyPwd(pwd: string, hash: string): Promise<boolean> {
  if (hash.startsWith(BCRYPT_PREFIX)) return bcrypt.compare(pwd, hash);
  // Legacy SHA-256 fallback — upgrade on successful login
  return crypto.createHash('sha256').update(pwd).digest('hex') === hash;
}

export default function authRouter(pool: Pool): Router {
  const router = Router();

  pool
    .query(
      `
    CREATE TABLE IF NOT EXISTS sessions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token VARCHAR(128) UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `,
    )
    .catch(() => {});

  pool
    .query(
      `
    CREATE TABLE IF NOT EXISTS login_attempts (
      id SERIAL PRIMARY KEY,
      client_ip VARCHAR(45) NOT NULL UNIQUE,
      attempt_count INTEGER NOT NULL DEFAULT 1,
      locked_until TIMESTAMPTZ,
      last_attempt_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `,
    )
    .catch(() => {});

  // Clean expired sessions and lockouts periodically
  setInterval(() => {
    pool.query('DELETE FROM sessions WHERE expires_at IS NOT NULL AND expires_at < NOW()').catch(() => {});
    pool
      .query("DELETE FROM login_attempts WHERE locked_until IS NULL AND last_attempt_at < NOW() - INTERVAL '24 hours'")
      .catch(() => {});
  }, 3600000);

  // IP-based rate limiter: max 20 login attempts per 15 min per IP
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (_req: Request, res: Response) => {
      res.status(429).json({
        code: 429,
        message: '登录尝试次数过多，请 15 分钟后再试',
        data: null,
      });
    },
  });

  router.post('/login', loginLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { username, password } = req.body;
      if (!username || !password) throw new AppError(400, 400, '请输入用户名和密码');

      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

      // Check lockout (IP-based, progressive)
      const lockRow = await pool.query('SELECT attempt_count, locked_until FROM login_attempts WHERE client_ip = $1', [
        clientIp,
      ]);
      if (lockRow.rows.length > 0) {
        const { locked_until } = lockRow.rows[0];
        if (locked_until && new Date(locked_until) > new Date()) {
          const remaining = Math.ceil((new Date(locked_until).getTime() - Date.now()) / 60000);
          return res.status(429).json({
            code: 429,
            message: `登录过于频繁，请在 ${remaining} 分钟后重试`,
            data: { lockedUntil: locked_until, remainingMinutes: remaining },
          });
        }
      }

      // Fetch user (use bcrypt compare)
      const userResult = await pool.query(
        'SELECT id, username, password_hash, role, is_active FROM users WHERE username = $1',
        [username],
      );

      const valid = userResult.rows.length > 0 && (await verifyPwd(password, userResult.rows[0].password_hash));

      if (!valid) {
        const attemptCount = lockRow.rows.length > 0 ? lockRow.rows[0].attempt_count + 1 : 1;

        // Progressive lockout: 3→2min, 5→15min, 10→60min
        let lockedUntil: Date | null = null;
        let lockMinutes = 0;
        if (attemptCount >= 10) lockMinutes = 60;
        else if (attemptCount >= 5) lockMinutes = 15;
        else if (attemptCount >= 3) lockMinutes = 2;
        if (lockMinutes > 0) {
          lockedUntil = new Date(Date.now() + lockMinutes * 60000);
        }

        await pool.query(
          `
          INSERT INTO login_attempts (client_ip, attempt_count, locked_until, last_attempt_at)
          VALUES ($1, $2, $3, NOW())
          ON CONFLICT (client_ip)
          DO UPDATE SET attempt_count = $2, locked_until = $3, last_attempt_at = NOW()
        `,
          [clientIp, attemptCount, lockedUntil],
        );

        const remaining = lockedUntil ? Math.ceil((lockedUntil.getTime() - Date.now()) / 60000) : 0;
        const failMsg = lockedUntil
          ? `密码错误 ${attemptCount} 次，账号已锁定 ${remaining} 分钟`
          : `用户名或密码错误（${attemptCount} 次尝试）`;

        return res.status(401).json({
          code: 401,
          message: failMsg,
          data: { attemptCount, lockedUntil, remainingMinutes: remaining },
        });
      }

      const user = userResult.rows[0];
      if (!user.is_active) throw new AppError(403, 403, '账号已被禁用');

      // Upgrade legacy SHA-256 hash to bcrypt on successful login
      if (!user.password_hash.startsWith(BCRYPT_PREFIX)) {
        const upgraded = await bcrypt.hash(password, 12);
        await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [upgraded, user.id]);
      }

      // Reset attempts on success
      await pool.query('DELETE FROM login_attempts WHERE client_ip = $1', [clientIp]);

      const token = 'sess-' + crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 7 * 86400000);

      await pool.query('INSERT INTO sessions (user_id, token, expires_at) VALUES ($1, $2, $3)', [
        user.id,
        token,
        expiresAt,
      ]);

      await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);

      res.json({
        code: 200,
        message: 'success',
        data: {
          token,
          user: { id: user.id, username: user.username, role: user.role },
          expiresAt: expiresAt.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req.headers.authorization;
      if (auth && auth.startsWith('Bearer ')) {
        await pool.query('DELETE FROM sessions WHERE token = $1', [auth.slice(7)]);
      }
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
