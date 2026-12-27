import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import { AppError } from '../../middleware/errorHandler';
import { rarList, rarReadEntry, withTempArchive } from '../../services/rar';
import {
  UPLOAD_DIR,
  PREVIEW_TEXT_LIMIT,
  ARCHIVE_LIST_LIMIT,
  ARCHIVE_ENTRY_LIMIT,
  ARCHIVE_MAX_ENTRIES,
  TAR_MAX_FILE,
  fileKeyFor,
  decryptStream,
  canAccess,
  requireParentUnlocked,
  readWholeDecrypted,
  tarHeader,
  ArchiveEntry,
  zipListEntries,
  zipReadEntry,
  tarListEntries,
  tarReadEntry,
  isArchiveName,
  isTextContent,
  loadArchiveRow,
} from './helpers';

export function registerArchiveRoutes(router: Router, pool: Pool): void {
  router.get('/:id/download-folder', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件夹不存在');
      const row = file.rows[0];
      if (!row.is_folder) throw new AppError(400, 400, '仅文件夹支持打包下载');
      const user = (req as any).user;
      if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');
      await requireParentUnlocked(pool, row.id, req.query.password as string | undefined);

      const tree = await pool.query(
        `WITH RECURSIVE tree AS (
           SELECT f.*, f.original_name::varchar AS rel_path
           FROM files f WHERE f.id = $1 AND f.is_hidden = false
           UNION ALL
           SELECT f.*, (t.rel_path || '/' || f.original_name)::varchar
           FROM files f JOIN tree t ON f.parent_id = t.id AND f.is_hidden = false
         )
         SELECT id, original_name, parent_id, stored_path, size, has_password, encrypted_key, is_folder, rel_path
         FROM tree WHERE id <> $1 ORDER BY is_folder DESC, rel_path`,
        [req.params.id],
      );
      const rootName = row.original_name.replace(/[/\\]/g, '_').slice(0, 80) || 'folder';
      const skipped = tree.rows.filter(
        (c: any) => !c.is_folder && (c.has_password || Number(c.size) > TAR_MAX_FILE),
      ).length;
      if (skipped > 0) {
        res.setHeader('X-Skipped-Encrypted', String(skipped));
      }

      res.setHeader('Content-Type', 'application/x-tar');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(rootName + '.tar')}`);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');

      const writeHeader = (name: string, size: number, typeFlag: '0' | '5') =>
        new Promise<void>((resolve, reject) => {
          res.write(tarHeader(name, size, Date.now() / 1000, typeFlag), (err?: Error | null) =>
            err ? reject(err) : resolve(),
          );
        });

      const streamDecrypted = (child: any) =>
        new Promise<void>((resolve, reject) => {
          const filePath = path.resolve(UPLOAD_DIR, child.stored_path);
          if (!fs.existsSync(filePath)) {
            resolve();
            return;
          }
          const decipher = decryptStream(child, undefined);
          const readStream = fs.createReadStream(filePath);
          const size = Number(child.size);
          res.on('error', reject);
          readStream.on('error', () => {
            resolve();
          });
          decipher.on('error', () => {
            resolve();
          });
          readStream.pipe(decipher).pipe(res, { end: false });
          decipher.on('end', () => {
            const pad = (512 - (size % 512)) % 512;
            if (pad > 0) {
              res.write(Buffer.alloc(pad), (err?: Error | null) => (err ? reject(err) : resolve()));
            } else {
              resolve();
            }
          });
        });

      let err: unknown = null;
      for (const child of tree.rows) {
        if (err) break;
        if (child.is_folder) {
          await writeHeader(`${rootName}/${child.rel_path}/`, 0, '5').catch((e) => {
            err = e;
          });
        } else {
          if (child.has_password) continue;
          if (Number(child.size) > TAR_MAX_FILE) continue;
          await writeHeader(`${rootName}/${child.rel_path}`, Number(child.size), '0').catch((e) => {
            err = e;
          });
          await streamDecrypted(child).catch((e) => {
            err = e;
          });
        }
      }
      // two zero blocks terminate the archive
      res.write(Buffer.alloc(1024));
      res.end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/archive', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await loadArchiveRow(pool, req.params.id, req);
      const format = isArchiveName(row.original_name);
      if (!format) throw new AppError(400, 400, '仅支持 ZIP / TAR / TGZ / RAR 预览');
      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        try {
          fileKeyFor(row, req.query.password as string | undefined);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }
      const buf = await readWholeDecrypted(row, req.query.password as string | undefined, ARCHIVE_LIST_LIMIT);

      let entries: ArchiveEntry[];
      if (format === 'zip') {
        const { entries: es } = zipListEntries(buf);
        entries = es;
      } else if (format === 'rar') {
        const password = req.query.password as string | undefined;
        entries = withTempArchive(buf, row.original_name, (tmp) =>
          rarList(buf, tmp, password, ARCHIVE_MAX_ENTRIES).map((e, idx) => ({ ...e, idx })),
        );
      } else {
        entries = tarListEntries(path.resolve(UPLOAD_DIR, row.stored_path), ARCHIVE_ENTRY_LIMIT);
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.json({ code: 200, message: 'success', data: { format, entries } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/archive/entry', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await loadArchiveRow(pool, req.params.id, req);
      const format = isArchiveName(row.original_name);
      if (!format) throw new AppError(400, 400, '仅支持 ZIP / TAR / TGZ / RAR 预览');
      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        try {
          fileKeyFor(row, req.query.password as string | undefined);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }
      const target = String(req.query.path || '');
      if (!target || target.length > 2048) throw new AppError(400, 400, '条目路径无效');

      let data: Buffer;
      if (format === 'zip') {
        const buf = await readWholeDecrypted(row, req.query.password as string | undefined, ARCHIVE_LIST_LIMIT);
        const { entries, meta: em } = zipListEntries(buf);
        const idx = entries.findIndex((e) => e.path === target);
        if (idx < 0) throw new AppError(404, 404, '压缩条目不存在');
        data = zipReadEntry(buf, em, idx, ARCHIVE_ENTRY_LIMIT);
      } else if (format === 'rar') {
        const buf = await readWholeDecrypted(row, req.query.password as string | undefined, ARCHIVE_LIST_LIMIT);
        data = withTempArchive(buf, row.original_name, (tmp) =>
          rarReadEntry(tmp, target, req.query.password as string | undefined, ARCHIVE_ENTRY_LIMIT),
        );
      } else {
        data = tarReadEntry(path.resolve(UPLOAD_DIR, row.stored_path), target, ARCHIVE_ENTRY_LIMIT);
      }

      const isText = isTextContent(data);
      let content = '';
      let truncated = false;
      if (isText && data.length > PREVIEW_TEXT_LIMIT) {
        content = data.subarray(0, PREVIEW_TEXT_LIMIT).toString('utf8');
        truncated = true;
      } else if (isText) {
        content = data.toString('utf8');
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.json({
        code: 200,
        message: 'success',
        data: { path: target, size: data.length, binary: !isText, content, truncated },
      });
    } catch (err) {
      next(err);
    }
  });
}
