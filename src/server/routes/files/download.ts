import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { UPLOAD_DIR, decryptFileKey } from './helpers';

export function createDownloadRouter(pool: Pool): Router {
  const router = Router();

  router.get('/:token', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tokenResult = await pool.query(
        'SELECT * FROM download_tokens WHERE token = $1 AND used = false AND expires_at > NOW()',
        [req.params.token],
      );
      if (tokenResult.rows.length === 0) {
        throw new AppError(404, 404, '下载链接无效或已过期');
      }

      const tokenRow = tokenResult.rows[0];
      const fileResult = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [
        tokenRow.file_id,
      ]);
      if (fileResult.rows.length === 0) {
        throw new AppError(404, 404, '文件不存在');
      }

      await pool.query('UPDATE download_tokens SET used = true WHERE id = $1', [tokenRow.id]);
      await pool.query('UPDATE files SET download_count = download_count + 1 WHERE id = $1', [tokenRow.file_id]);

      const file = fileResult.rows[0];
      let filePath = path.resolve(UPLOAD_DIR, file.stored_path);

      if (!fs.existsSync(filePath)) {
        const altPath = path.resolve('./uploads', file.stored_path);
        if (!fs.existsSync(altPath)) {
          throw new AppError(404, 404, '存储文件不存在，请重新上传');
        }
        filePath = altPath;
      }

      const meta = JSON.parse(file.encrypted_key);
      const iv = Buffer.from(meta.iv, 'hex');
      let fileKey: Buffer;

      if (meta.hasPassword) {
        const { password } = req.query;
        if (!password) {
          throw new AppError(403, 403, '下载需要密码');
        }
        fileKey = decryptFileKey(password as string, meta.key, meta.salt);
      } else {
        fileKey = Buffer.from(meta.key, 'hex');
      }

      const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, iv);
      if (meta.tag) decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
      const readStream = fs.createReadStream(filePath);

      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.original_name)}"`);
      res.setHeader('Content-Type', 'application/octet-stream');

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
