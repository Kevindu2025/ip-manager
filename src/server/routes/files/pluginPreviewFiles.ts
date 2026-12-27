import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import { AppError } from '../../middleware/errorHandler';
import { UPLOAD_DIR, decryptStream, detectPreviewType } from './helpers';
import { previewTokenStore } from './previewTokens';

export function createPluginPreviewFileRouter(pool: Pool): Router {
  const router = Router();

  // GET /plugin-preview-files/:token — no auth; the token itself is the
  // credential. Consumed exactly once and expires after 5 minutes.
  router.get('/:token', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token } = req.params;
      if (!/^[0-9a-f]{64}$/.test(token)) throw new AppError(400, 400, '令牌无效');

      const entry = previewTokenStore.get(token);
      if (!entry) throw new AppError(404, 404, '令牌不存在或已使用');
      if (entry.consumed) throw new AppError(410, 410, '令牌已使用，请重新打开预览');
      if (entry.expiresAt < Date.now()) {
        previewTokenStore.delete(token);
        throw new AppError(401, 401, '令牌已过期');
      }

      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [entry.fileId],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持预览');

      entry.consumed = true;

      const { mime } = detectPreviewType(row.original_name);
      const decipher = decryptStream(row, entry.password);
      const readStream = fs.createReadStream(path.resolve(UPLOAD_DIR, row.stored_path));

      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.original_name)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');

      readStream.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      decipher.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      res.on('error', () => {});

      readStream.pipe(decipher).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
