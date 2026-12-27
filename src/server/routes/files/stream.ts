import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import { AppError } from '../../middleware/errorHandler';
import { UPLOAD_DIR, fileKeyFor, decryptStream, detectPreviewType } from './helpers';

export function createStreamRouter(pool: Pool): Router {
  const router = Router();

  // Inline media/text streaming for <img>/<video>/<audio>/<iframe> previews.
  // Token is validated by the tokenGuard middleware (?t= query), matching the
  // file-images endpoint; encrypted files require ?password=.
  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [req.params.id],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持流式访问');

      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        const password = req.query.password as string | undefined;
        if (!password) throw new AppError(403, 403, '预览需要密码');
        try {
          fileKeyFor(row, password);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }

      const { mime } = detectPreviewType(row.original_name);
      const decipher = decryptStream(row, req.query.password as string | undefined);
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
