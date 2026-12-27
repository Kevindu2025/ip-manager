import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { AppError } from '../../middleware/errorHandler';
import {
  UPLOAD_DIR,
  AES_IV_LEN,
  AES_KEY_LEN,
  DiffOp,
  lineDiff,
  diffHunks,
  buildAttrib,
  encryptFileKey,
  decryptFileKey,
  parseVis,
  canAccess,
  canWrite,
  readSnapshot,
  isEditableKind,
  readWholeDecrypted,
  mapFile,
} from './helpers';

export function registerVersionRoutes(router: Router, pool: Pool): void {
  router.put('/:id/content', async (req: Request, res: Response, next: NextFunction) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const file = await client.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false FOR UPDATE', [
        req.params.id,
      ]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = file.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持编辑');
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件所有者、指定协作者或管理员可以编辑');
      if (!isEditableKind(row.original_name)) throw new AppError(400, 400, '该文件类型不支持在线编辑');

      const user = (req as any).user;
      const editorId = user?.user_id || null;
      const editorName = user?.username ? String(user.username) : process.env.API_KEY_NAME || 'API';

      const { content, password, saveAsName, newPassword, baseVersion } = req.body;
      if (typeof content !== 'string') throw new AppError(400, 400, '内容无效');
      if (
        baseVersion != null &&
        (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion) || baseVersion < 0)
      ) {
        throw new AppError(400, 400, '版本号无效');
      }

      if (row.has_password) {
        const meta = JSON.parse(row.encrypted_key);
        try {
          decryptFileKey(String(password || ''), meta.key, meta.salt);
        } catch {
          throw new AppError(403, 403, '文件密码错误');
        }
      }

      // optimistic concurrency: baseVersion is the version the editor loaded.
      // A mismatch means someone saved meanwhile -> conflict for the client.
      const currentVersion = Number(row.edit_version) || 0;
      const base = baseVersion == null ? currentVersion : Number(baseVersion);
      if (base < currentVersion) {
        await client.query('COMMIT');
        res.status(409).json({
          code: 409,
          message: `文件已被他人修改（当前为 v${currentVersion}，你基于 v${base}）`,
          data: { currentVersion, baseVersion: base, canForce: true },
        });
        return;
      }

      const cap = Math.max(64 * 1024 * 1024, Number(row.size) * 2 + 1024 * 1024);
      let oldBuf: Buffer;
      try {
        oldBuf = await readWholeDecrypted(row, password, cap);
      } catch (err) {
        if ((err as AppError).statusCode === 404) throw err;
        oldBuf = Buffer.from('');
      }
      const oldLines = oldBuf.toString('utf8').split('\n');

      const buf = Buffer.from(content, 'utf8');
      const newLines = buf.toString('utf8').split('\n');
      const ops = lineDiff(oldLines, newLines);
      const changeLines = ops.filter((o: DiffOp) => o.type !== 'keep').length;

      const fileKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
      const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
      const tag = cipher.getAuthTag();

      const keepEncryption = row.has_password && !newPassword;
      let encryptedKey: string;
      let salt: string | null = null;
      if (keepEncryption) {
        const meta = JSON.parse(row.encrypted_key);
        const wrap = encryptFileKey(password, fileKey);
        encryptedKey = wrap.encryptedKey;
        salt = wrap.salt;
      } else if (newPassword) {
        const wrap = encryptFileKey(newPassword, fileKey);
        encryptedKey = wrap.encryptedKey;
        salt = wrap.salt;
      } else {
        encryptedKey = fileKey.toString('hex');
      }
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm',
        iv: iv.toString('hex'),
        key: encryptedKey,
        salt,
        hasPassword: keepEncryption || !!newPassword,
        tag: tag.toString('hex'),
      });

      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

      if (saveAsName) {
        // save-as: new row, same visibility/owner, fresh 72h expiry, v1 history
        const finalName = `${uuidv4()}${path.extname(row.original_name).toLowerCase()}`;
        fs.writeFileSync(path.resolve(UPLOAD_DIR, finalName), enc);
        const saved = await client.query(
          `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder, edit_version)
           VALUES ($1, $2, $3, $4, $5, $6, NOW() + INTERVAL '72 hours', $7, '[]', $8, $9, $10, $11, false, 1) RETURNING *`,
          [
            String(saveAsName).slice(0, 255),
            finalName,
            sha256,
            buf.length,
            keepEncryption || !!newPassword,
            encMeta,
            row.description || null,
            row.owner_id,
            row.visibility,
            JSON.stringify(parseVis(row.visible_to)),
            row.parent_id,
          ],
        );
        const newId = saved.rows[0].id;
        const vdir = path.resolve(UPLOAD_DIR, 'file_versions', newId);
        fs.mkdirSync(vdir, { recursive: true });
        fs.writeFileSync(path.join(vdir, '1.content'), content, 'utf8');
        const attribArr = newLines.map((_l, idx) => ({ lineNo: idx, editorId, editorName, version: 1 }));
        await client.query(
          `INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
          VALUES ($1, 1, $2, $3, 'save-as', $4, $5, $6, $7)`,
          [newId, editorId, editorName, newLines.length, currentVersion, sha256, JSON.stringify(attribArr)],
        );
        await client.query(
          `INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
          SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
          [newId, JSON.stringify(attribArr)],
        );
        await client.query('COMMIT');
        res.status(201).json({ code: 200, message: 'success', data: mapFile(saved.rows[0], user) });
        return;
      }

      const nextVersion = currentVersion + 1;
      const vdir = path.resolve(UPLOAD_DIR, 'file_versions', req.params.id);
      fs.mkdirSync(vdir, { recursive: true });
      fs.writeFileSync(path.join(vdir, `${nextVersion}.content`), content, 'utf8');

      // attribution: carry over kept lines, stamp inserted ones
      const attribRows = await client.query(
        `SELECT line_no, editor_id, editor_name, version FROM file_line_attrib WHERE file_id = $1`,
        [req.params.id],
      );
      const oldAttrib = new Map<number, { editorId: string | null; editorName: string; version: number }>();
      for (const r of attribRows.rows) {
        oldAttrib.set(Number(r.line_no), {
          editorId: r.editor_id,
          editorName: r.editor_name,
          version: Number(r.version),
        });
      }
      const attribArr = buildAttrib(ops, oldAttrib).map((a) => ({
        ...a,
        editorId: a.editorName === '' ? editorId : a.editorId,
        editorName: a.editorName === '' ? editorName : a.editorName,
        version: a.editorName === '' ? nextVersion : a.version,
      }));
      // keep lines whose text is identical may still drift if We delete+reinsert
      // identical lines elsewhere: attribution binds by position from the diff,
      // so positions are consistent.

      const finalPath = path.resolve(UPLOAD_DIR, row.stored_path);
      fs.writeFileSync(finalPath, enc);
      await client.query(
        'UPDATE files SET sha256 = $1, size = $2, has_password = $3, encrypted_key = $4, edit_version = $5, created_at = created_at WHERE id = $6',
        [sha256, buf.length, keepEncryption || !!newPassword, encMeta, nextVersion, req.params.id],
      );
      await client.query(
        `INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
         VALUES ($1, $2, $3, $4, 'edit', $5, $6, $7, $8::jsonb)`,
        [req.params.id, nextVersion, editorId, editorName, changeLines, base, sha256, JSON.stringify(attribArr)],
      );
      await client.query('DELETE FROM file_line_attrib WHERE file_id = $1', [req.params.id]);
      await client.query(
        `INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
        SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
        [req.params.id, JSON.stringify(attribArr)],
      );
      await client.query('COMMIT');
      res.json({ code: 200, message: 'success', data: { version: nextVersion, changeLines } });
    } catch (err) {
      await client.query('ROLLBACK');
      next(err);
    } finally {
      client.release();
    }
  });

  // ---------- version history: list / single / diff / blame / status / revert ----------

  // GET /api/v1/files/:id/version-status — current edit version + last editor

  router.get('/:id/version-status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = result.rows[0];
      const vuser = (req as any).user;
      if (vuser && !canAccess(vuser, row)) throw new AppError(403, 403, '没有查看权限');
      const last = await pool.query(
        'SELECT version, editor_name, edit_type, change_lines, created_at FROM file_versions WHERE file_id = $1 ORDER BY version DESC LIMIT 1',
        [req.params.id],
      );
      res.json({
        code: 200,
        message: 'success',
        data: {
          editVersion: Number(row.edit_version) || 0,
          last: last.rows[0]
            ? {
                version: Number(last.rows[0].version),
                editorName: last.rows[0].editor_name,
                editType: last.rows[0].edit_type,
                changeLines: Number(last.rows[0].change_lines),
                createdAt: last.rows[0].created_at,
              }
            : null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/files/:id/versions — metadata list (no contents)

  router.get('/:id/versions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v2user = (req as any).user;
      if (v2user && !canAccess(v2user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const result = await pool.query(
        `SELECT v.version, v.editor_id, v.editor_name, v.edit_type, v.change_lines, v.base_version, v.content_hash, v.created_at,
                u.username AS editor_username
         FROM file_versions v LEFT JOIN users u ON u.id = v.editor_id
         WHERE v.file_id = $1 ORDER BY v.version DESC`,
        [req.params.id],
      );
      res.json({
        code: 200,
        message: 'success',
        data: result.rows.map((r) => ({
          version: Number(r.version),
          editorId: r.editor_id,
          editorName: r.editor_name,
          editorUsername: r.editor_username || null,
          editType: r.edit_type,
          changeLines: Number(r.change_lines),
          baseVersion: r.base_version == null ? null : Number(r.base_version),
          contentHash: r.content_hash,
          createdAt: r.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/files/:id/versions/:v — full snapshot content (read-only)

  router.get('/:id/versions/:v', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const v = Number(req.params.v);
      if (!Number.isInteger(v) || v < 1) throw new AppError(400, 400, '版本号无效');
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v3user = (req as any).user;
      if (v3user && !canAccess(v3user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const meta = await pool.query(
        `SELECT version, editor_name, edit_type, change_lines, created_at FROM file_versions WHERE file_id = $1 AND version = $2`,
        [req.params.id, v],
      );
      if (meta.rows.length === 0) throw new AppError(404, 404, '版本不存在');
      let content = '';
      try {
        content = readSnapshot(req.params.id, v);
      } catch {
        throw new AppError(404, 404, '版本快照丢失');
      }
      res.json({ code: 200, message: 'success', data: { ...meta.rows[0], content } });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/files/:id/diff?from=&to= — hunks between two snapshot versions

  router.get('/:id/diff', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const from = Number(req.query.from);
      const to = Number(req.query.to);
      if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1 || from === to) {
        throw new AppError(400, 400, 'diff 参数需为两个不同的正整数版本号');
      }
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v4user = (req as any).user;
      if (v4user && !canAccess(v4user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const metas = await pool.query('SELECT version FROM file_versions WHERE file_id = $1 AND version IN ($2, $3)', [
        req.params.id,
        from,
        to,
      ]);
      if (metas.rows.length !== 2) throw new AppError(404, 404, '版本不存在');
      // normalize: from must be the older side
      const [older, newer] = from < to ? [from, to] : [to, from];
      const fromContent = readSnapshot(req.params.id, older);
      const toContent = readSnapshot(req.params.id, newer);
      res.json({
        code: 200,
        message: 'success',
        data: { from: older, to: newer, hunks: diffHunks(fromContent.split('\n'), toContent.split('\n')) },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/files/:id/blame — per-line last editor

  router.get('/:id/blame', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v5user = (req as any).user;
      if (v5user && !canAccess(v5user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const result = await pool.query(
        'SELECT line_no, editor_id, editor_name, version FROM file_line_attrib WHERE file_id = $1 ORDER BY line_no',
        [req.params.id],
      );
      res.json({
        code: 200,
        message: 'success',
        data: {
          editVersion: Number(file.rows[0].edit_version) || 0,
          lines: result.rows.map((r) => ({
            lineNo: Number(r.line_no) + 1,
            editorId: r.editor_id,
            editorName: r.editor_name,
            version: Number(r.version),
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/files/:id/revert — restore a snapshot as a new version

  router.post('/:id/revert', async (req: Request, res: Response, next: NextFunction) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const file = await client.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false FOR UPDATE', [
        req.params.id,
      ]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = file.rows[0];
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件所有者、指定协作者或管理员可以编辑');
      const { toVersion } = req.body;
      if (!Number.isInteger(toVersion) || toVersion < 1) throw new AppError(400, 400, '版本号无效');
      const meta = await client.query(
        'SELECT version, attrib_json FROM file_versions WHERE file_id = $1 AND version = $2',
        [req.params.id, toVersion],
      );
      if (meta.rows.length === 0) throw new AppError(404, 404, '目标版本不存在');

      const content = readSnapshot(req.params.id, toVersion);
      const buf = Buffer.from(content, 'utf8');
      const oldBuf = await readWholeDecrypted(
        row,
        undefined,
        Math.max(64 * 1024 * 1024, Number(row.size) * 2 + 1024 * 1024),
      );
      const ops = lineDiff(oldBuf.toString('utf8').split('\n'), buf.toString('utf8').split('\n'));
      const changeLines = ops.filter((o: DiffOp) => o.type !== 'keep').length;

      const fileKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
      const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
      const tag = cipher.getAuthTag();
      // Revert to snapshot: the file is re-encrypted with a fresh random key.
      // Password protection cannot survive without the user's password here,
      // so reverted files become password-less (noted in the UI).
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm',
        iv: iv.toString('hex'),
        key: fileKey.toString('hex'),
        salt: null,
        hasPassword: false,
        tag: tag.toString('hex'),
      });

      let attribArr: { lineNo: number; editorId: string | null; editorName: string; version: number }[];
      const snapshotAttrib = meta.rows[0].attrib_json;
      if (snapshotAttrib && Array.isArray(snapshotAttrib)) {
        attribArr = snapshotAttrib.map((a: any) => ({
          lineNo: a.lineNo,
          editorId: a.editorId,
          editorName: a.editorName,
          version: a.version,
        }));
      } else {
        const user = (req as any).user;
        attribArr = buf
          .toString('utf8')
          .split('\n')
          .map((_l, idx) => ({
            lineNo: idx,
            editorId: user?.user_id || null,
            editorName: user?.username ? String(user.username) : process.env.API_KEY_NAME || 'API',
            version: 0,
          }));
      }

      const currentVersion = Number(row.edit_version) || 0;
      const nextVersion = currentVersion + 1;
      const vdir = path.resolve(UPLOAD_DIR, 'file_versions', req.params.id);
      fs.mkdirSync(vdir, { recursive: true });
      fs.writeFileSync(path.join(vdir, `${nextVersion}.content`), content, 'utf8');

      const user = (req as any).user;
      const editorName = user?.username ? String(user.username) : process.env.API_KEY_NAME || 'API';
      fs.writeFileSync(path.resolve(UPLOAD_DIR, row.stored_path), enc);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      await client.query(
        'UPDATE files SET sha256 = $1, size = $2, has_password = false, encrypted_key = $3, edit_version = $4, created_at = created_at WHERE id = $5',
        [sha256, buf.length, encMeta, nextVersion, req.params.id],
      );
      await client.query(
        `INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
         VALUES ($1, $2, $3, $4, 'revert', $5, $6, $7, $8::jsonb)`,
        [
          req.params.id,
          nextVersion,
          user?.user_id || null,
          editorName,
          changeLines,
          toVersion,
          sha256,
          JSON.stringify(attribArr),
        ],
      );
      await client.query('DELETE FROM file_line_attrib WHERE file_id = $1', [req.params.id]);
      await client.query(
        `INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
        SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
        [req.params.id, JSON.stringify(attribArr)],
      );
      await client.query('COMMIT');
      res.json({ code: 200, message: 'success', data: { version: nextVersion, changeLines } });
    } catch (err) {
      await client.query('ROLLBACK');
      next(err);
    } finally {
      client.release();
    }
  });
}
