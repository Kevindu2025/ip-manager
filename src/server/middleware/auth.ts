import { Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { AppError } from './errorHandler';

let _defaultApiKey: string | null = null;

export function getDefaultApiKey(): string {
  return _defaultApiKey || '';
}

export function setDefaultApiKey(key: string) {
  _defaultApiKey = key;
}

export function requireAuth(pool: Pool) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') return next();

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next(new AppError(401, 401, '缺少登录令牌'));
    }

    const token = authHeader.slice(7);

    // 1. Check default API key
    if (_defaultApiKey && token === _defaultApiKey) {
      (req as any).user = { user_id: null, username: 'default-api-key', role: 'sudo', auth_type: 'default-key' };
      return next();
    }

    try {
      // 2. Check session (user login)
      const sessionResult = await pool.query(
        `SELECT s.id, s.user_id, u.username, u.role FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = $1 AND (s.expires_at IS NULL OR s.expires_at > NOW()) AND u.is_active = true`,
        [token],
      );
      if (sessionResult.rows.length > 0) {
        (req as any).user = sessionResult.rows[0];
        return next();
      }

      // 3. Check API token — API tokens are considered non-sudo
      const tokenResult = await pool.query(
        `SELECT id, is_active, expires_at, never_expires, permissions FROM api_tokens
         WHERE token = $1 AND is_active = true
         AND (never_expires = true OR expires_at IS NULL OR expires_at > NOW())`,
        [token],
      );
      if (tokenResult.rows.length > 0) {
        const row = tokenResult.rows[0];
        const permissions: string[] = Array.isArray(row.permissions)
          ? row.permissions
          : JSON.parse(row.permissions || '[]');
        const isRead = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
        const allowed = isRead
          ? permissions.some((p: string) => ['read', 'write', 'admin'].includes(p))
          : permissions.includes('write') || permissions.includes('admin');
        if (!allowed) return next(new AppError(403, 403, 'API 令牌权限不足'));
        (req as any).user = {
          user_id: null,
          username: `api-token:${row.id}`,
          role: permissions.includes('admin') ? 'sudo' : 'token',
          permissions,
          auth_type: 'api-token',
        };
        await pool.query('UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1', [row.id]);
        return next();
      }

      return next(new AppError(401, 401, '令牌无效或已过期'));
    } catch (err) {
      next(err);
    }
  };
}

/** Require the user to have role === 'sudo' */
export function requireSudo(req: Request, _res: Response, next: NextFunction) {
  const user = (req as any).user;
  if (!user || user.role !== 'sudo') {
    return next(new AppError(403, 403, '需要超级管理员权限'));
  }
  next();
}

/**
 * Extract a bearer token from the Authorization header or the `?t=` query
 * parameter (query is used for <img> / iframe URLs that cannot set headers).
 */
export function extractToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7);
  const q = (req as any).query && (req as any).query.t;
  return typeof q === 'string' && q.length > 0 ? q : undefined;
}

/**
 * Validate a token against sessions (web login) or api_tokens (API keys).
 * Used by token-guarded endpoints that serve assets to <img>/iframe, which
 * cannot attach Authorization headers.
 */
export async function validateToken(pool: Pool, token: string | undefined | null): Promise<boolean> {
  if (!token) return false;
  // Default API key (same as requireAuth step 1)
  if (_defaultApiKey && token === _defaultApiKey) return true;
  try {
    const sessionResult = await pool.query(
      `SELECT 1 FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = $1 AND (s.expires_at IS NULL OR s.expires_at > NOW())
       AND u.is_active = true`,
      [token],
    );
    if (sessionResult.rows.length > 0) return true;
    const tokenResult = await pool.query(
      `SELECT 1 FROM api_tokens WHERE token = $1 AND is_active = true
       AND (never_expires = true OR expires_at IS NULL OR expires_at > NOW())`,
      [token],
    );
    return tokenResult.rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Require the user to either be 'sudo' or the owner of the resource.
 * Caller must provide the owner_id (UUID string).
 */
export function requireOwnerOrSudo(ownerId: string | null | undefined) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = (req as any).user;
    if (!user) return next(new AppError(401, 401, '未登录'));
    if (user.role === 'sudo') return next();
    if (ownerId && user.user_id === ownerId) return next();
    return next(new AppError(403, 403, '没有权限'));
  };
}
