import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { AppError } from '../../middleware/errorHandler';
import { PREVIEW_TEXT_LIMIT, fileKeyFor, readDecryptedTextAsync, detectPreviewType, canAccess, UPLOAD_DIR, decryptStream } from './helpers';
import { officeToMarkdown } from '../../services/officeText';
import fs from 'fs';
import path from 'path';

export function registerFileInfoRoutes(router: Router, pool: Pool): void {
  router.get('/:id/path', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const chain: { id: string; name: string }[] = [];
      let cur: string | null = req.params.id;
      let first = true;
      while (cur) {
        const result: { rows: { id: string; original_name: string; parent_id: string | null; is_hidden: boolean }[] } =
          await pool.query('SELECT id, original_name, parent_id, is_hidden FROM files WHERE id = $1', [cur]);
        if (result.rows.length === 0) break;
        const row = result.rows[0];
        if (row.is_hidden) {
          chain.length = 0;
          break;
        }
        // Only ancestors are returned; the requested node itself is excluded
        if (!first) chain.unshift({ id: row.id, name: row.original_name });
        first = false;
        cur = row.parent_id;
      }
      res.json({ code: 200, message: 'success', data: { path: chain } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/preview', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [req.params.id],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      const user = (req as any).user;
      if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持预览');

      const meta = JSON.parse(row.encrypted_key);
      const password = req.query.password as string | undefined;
      if (meta.hasPassword) {
        try {
          fileKeyFor(row, password);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }

      const { kind, mime } = detectPreviewType(row.original_name);
      if (/\.(docx|xlsx|pptx|odt|ods|odp)$/i.test(String(row.original_name))) {
        try {
          const decipher = decryptStream(row, password);
          const encrypted = fs.readFileSync(path.resolve(UPLOAD_DIR, row.stored_path));
          const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
          const markdown = officeToMarkdown(plain, String(row.original_name));
          if (markdown) {
            return res.json({
              code: 200,
              message: 'success',
              data: {
                name: row.original_name,
                size: Number(row.size),
                type: 'markdown',
                mime: 'text/markdown',
                content: markdown,
                truncated: false,
              },
            });
          }
        } catch {
          /* fall through to the generic preview */
        }
      }
      if (kind === 'text' || kind === 'markdown' || kind === 'json' || kind === 'hls') {
        const { content, truncated } = await readDecryptedTextAsync(row, password, PREVIEW_TEXT_LIMIT);
        return res.json({
          code: 200,
          message: 'success',
          data: {
            name: row.original_name,
            size: Number(row.size),
            type: kind,
            mime,
            content,
            truncated,
            limit: PREVIEW_TEXT_LIMIT,
          },
        });
      }

      res.json({
        code: 200,
        message: 'success',
        data: {
          name: row.original_name,
          size: Number(row.size),
          type: kind,
          mime,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/sha256', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query(
        'SELECT id, original_name, sha256 FROM files WHERE id = $1 AND is_hidden = false',
        [req.params.id],
      );
      if (result.rows.length === 0) {
        throw new AppError(404, 404, '文件不存在');
      }
      res.json({
        code: 200,
        message: 'success',
        data: {
          id: result.rows[0].id,
          originalName: result.rows[0].original_name,
          sha256: result.rows[0].sha256,
        },
      });
    } catch (err) {
      next(err);
    }
  });
}
