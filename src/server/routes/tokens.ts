import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import crypto from 'crypto';
import { AppError } from '../middleware/errorHandler';
import { requireSudo } from '../middleware/auth';

/**
 * Ensure the api_tokens table matches the schema the rest of the app expects.
 * Handles legacy tables created by older versions (is_revoked column,
 * VARCHAR(64) token, missing never_expires/description/token_prefix/is_active).
 * Idempotent — safe to call on every startup.
 */
export async function ensureApiTokensSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS api_tokens (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      name VARCHAR(100) UNIQUE NOT NULL,
      description TEXT,
      token VARCHAR(128) UNIQUE NOT NULL,
      token_prefix VARCHAR(20),
      permissions JSONB DEFAULT '["read"]',
      last_used_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      never_expires BOOLEAN DEFAULT false,
      is_active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Additive migrations for tables created by older versions
  await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS description TEXT`);
  await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS never_expires BOOLEAN DEFAULT false`);
  await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`);
  await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS token_prefix VARCHAR(20)`);
  await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE`);

  // Legacy schema used is_revoked; migrate it to is_active
  const legacy = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'api_tokens' AND column_name = 'is_revoked'`,
  );
  if (legacy.rows.length > 0) {
    await pool.query(`UPDATE api_tokens SET is_active = NOT is_revoked WHERE is_revoked IS NOT NULL`);
  }

  // New tokens are 67 chars ('sk-' + 64 hex); legacy column was VARCHAR(64)
  await pool.query(`ALTER TABLE api_tokens ALTER COLUMN token TYPE VARCHAR(128)`);

  // Backfill token_prefix for existing rows
  await pool.query(`UPDATE api_tokens SET token_prefix = LEFT(token, 12) WHERE token_prefix IS NULL`);
}

export default function tokensRouter(pool: Pool): Router {
  const router = Router();
  router.use(requireSudo);

  router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query(
        `SELECT id, name, description, token_prefix, permissions, last_used_at,
                expires_at, never_expires, is_active, created_at, updated_at
         FROM api_tokens ORDER BY created_at DESC`,
      );
      res.json({ code: 200, message: 'success', data: result.rows.map(mapToken) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name, description, permissions, expiresInDays, neverExpires } = req.body;
      if (!name || !name.trim()) throw new AppError(400, 400, '请输入令牌名称');

      const validPermissions = ['read', 'write', 'admin'];
      const requestedPermissions =
        Array.isArray(permissions) && permissions.length > 0
          ? permissions.filter((p: string) => validPermissions.includes(p))
          : ['read'];
      if (requestedPermissions.length === 0) {
        throw new AppError(400, 400, '权限无效，可选值: read, write, admin');
      }

      const token = 'sk-' + crypto.randomBytes(32).toString('hex');
      const tokenPrefix = token.slice(0, 12);
      const isPermanent = neverExpires === true || (!expiresInDays && neverExpires !== false);
      const expiresAt = isPermanent ? null : new Date(Date.now() + (parseInt(expiresInDays, 10) || 90) * 86400000);

      const result = await pool.query(
        `INSERT INTO api_tokens (name, description, token, token_prefix, permissions, expires_at, never_expires)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [
          name.trim(),
          description?.trim() || null,
          token,
          tokenPrefix,
          JSON.stringify(requestedPermissions),
          expiresAt,
          isPermanent,
        ],
      );

      res.status(201).json({
        code: 200,
        message: 'success',
        data: { ...mapToken(result.rows[0]), token },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { name, description, permissions, isActive } = req.body;

      const updates: string[] = [];
      const params: unknown[] = [];
      let idx = 1;

      if (typeof name === 'string' && name.trim()) {
        updates.push(`name = $${idx++}`);
        params.push(name.trim());
      }
      if (typeof description === 'string') {
        updates.push(`description = $${idx++}`);
        params.push(description.trim() || null);
      }
      if (Array.isArray(permissions)) {
        const valid = ['read', 'write', 'admin'];
        const filtered = permissions.filter((p: string) => valid.includes(p));
        if (filtered.length === 0) throw new AppError(400, 400, '权限无效');
        updates.push(`permissions = $${idx++}`);
        params.push(JSON.stringify(filtered));
      }
      if (typeof isActive === 'boolean') {
        updates.push(`is_active = $${idx++}`);
        params.push(isActive);
      }

      if (updates.length === 0) throw new AppError(400, 400, '没有可更新的字段');

      updates.push(`updated_at = NOW()`);
      params.push(id);

      const result = await pool.query(
        `UPDATE api_tokens SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`,
        params,
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '令牌不存在');
      res.json({ code: 200, message: 'success', data: mapToken(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { confirm } = req.body || {};
      if (confirm !== true && req.query.hard !== 'true') {
        const r = await pool.query(
          'UPDATE api_tokens SET is_active = false, updated_at = NOW() WHERE id = $1 RETURNING id',
          [id],
        );
        if (r.rows.length === 0) throw new AppError(404, 404, '令牌不存在');
        return res.json({ code: 200, message: 'success', data: { revoked: true, deleted: false } });
      }
      const result = await pool.query('DELETE FROM api_tokens WHERE id = $1 RETURNING id', [id]);
      if (result.rows.length === 0) throw new AppError(404, 404, '令牌不存在');
      res.json({ code: 200, message: 'success', data: { revoked: false, deleted: true } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function mapToken(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    tokenPrefix: row.token_prefix || (row.token ? String(row.token).slice(0, 12) : ''),
    permissions: typeof row.permissions === 'string' ? JSON.parse(row.permissions as string) : row.permissions || [],
    lastUsedAt: row.last_used_at || null,
    expiresAt: row.expires_at || null,
    neverExpires: row.never_expires === true,
    isActive: row.is_active !== false,
    createdAt: row.created_at,
    updatedAt: row.updated_at || null,
  };
}
