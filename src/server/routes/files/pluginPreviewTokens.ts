import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import crypto from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { fileKeyFor } from './helpers';
import { PREVIEW_TOKEN_TTL_MS, prunePreviewTokens, previewTokenStore } from './previewTokens';

// ---------- plugin preview: one-time scoped file access tokens ----------
// The plugin preview window runs in a sandboxed iframe (opaque origin) and
// must never receive real paths or file ids. The main app exchanges a short
// TTL, single-use token for a streamed file; the plugin page only ever holds
// the token, so even a compromised plugin can only read the exact file the
// user chose to preview.

export function createPluginPreviewTokenRouter(pool: Pool): Router {
  const router = Router();

  // POST /api/v1/plugin-preview — issue a one-time token for { fileId, password? }.
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { fileId, password } = req.body || {};
      if (!fileId || typeof fileId !== 'string') throw new AppError(400, 400, '缺少文件 ID');
      if (password != null && typeof password !== 'string') throw new AppError(400, 400, '密码格式无效');

      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [fileId],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持预览');

      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        try {
          fileKeyFor(row, password);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }

      prunePreviewTokens();
      const token = crypto.randomBytes(32).toString('hex');
      previewTokenStore.set(token, {
        fileId,
        password: meta.hasPassword ? password : undefined,
        expiresAt: Date.now() + PREVIEW_TOKEN_TTL_MS,
        consumed: false,
      });
      res.json({ code: 200, message: 'success', data: { token, expiresIn: Math.floor(PREVIEW_TOKEN_TTL_MS / 1000) } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
