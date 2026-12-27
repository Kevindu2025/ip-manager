import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { AppError } from '../../middleware/errorHandler';
import { decryptFileKey, canAccess, canWrite } from './helpers';

export function registerFileMutationRoutes(router: Router, pool: Pool): void {
  router.post('/:id/download-token', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const fileResult = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [req.params.id],
      );
      if (fileResult.rows.length === 0) {
        throw new AppError(404, 404, '文件不存在或已过期');
      }

      const file = fileResult.rows[0];
      if (file.has_password) {
        if (!req.body.password) {
          throw new AppError(403, 403, '请输入密码');
        }
        try {
          const meta = JSON.parse(file.encrypted_key);
          decryptFileKey(req.body.password, meta.key, meta.salt);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }

      const token = uuidv4().replace(/-/g, '');
      const expiresAt = new Date(Date.now() + 12 * 3600000);

      await pool.query('INSERT INTO download_tokens (file_id, token, expires_at) VALUES ($1, $2, $3)', [
        file.id,
        token,
        expiresAt,
      ]);

      const qs = file.has_password && req.body.password ? `?password=${encodeURIComponent(req.body.password)}` : '';

      res.json({
        code: 200,
        message: 'success',
        data: {
          token,
          expiresAt: expiresAt.toISOString(),
          downloadUrl: `/api/v1/files/download/${token}${qs}`,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id/visibility', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      if (!canWrite((req as any).user, file.rows[0]))
        throw new AppError(403, 403, '只有文件所有者或管理员可以修改权限');

      const { visibility, visibleTo } = req.body;
      if (!['everyone', 'specific_users', 'self'].includes(visibility)) throw new AppError(400, 400, '可见性取值无效');

      await pool.query(`UPDATE files SET visibility = $1, visible_to = $2 WHERE id = $3`, [
        visibility,
        JSON.stringify(visibleTo || []),
        req.params.id,
      ]);

      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const actor = (req as any).user;
      if (actor && !canAccess(actor, file.rows[0], true))
        throw new AppError(403, 403, '只有文件所有者或管理员可以删除');

      if (file.rows[0].is_folder) {
        // Hide the folder and everything beneath it
        await pool.query(
          `WITH RECURSIVE tree AS (
             SELECT id FROM files WHERE id = $1
             UNION ALL
             SELECT f.id FROM files f JOIN tree t ON f.parent_id = t.id
           )
           UPDATE files SET is_hidden = true, hidden_at = NOW() WHERE id IN (SELECT id FROM tree)`,
          [req.params.id],
        );
      } else {
        await pool.query('UPDATE files SET is_hidden = true, hidden_at = NOW() WHERE id = $1', [req.params.id]);
      }
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });
}
