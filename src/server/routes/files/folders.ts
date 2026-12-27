import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import {
  UPLOAD_DIR,
  AES_IV_LEN,
  AES_KEY_LEN,
  encryptFileKey,
  parseVis,
  canWrite,
  hashFolderPwd,
  requireParentUnlocked,
  mapFile,
} from './helpers';

export function registerFolderRoutes(router: Router, pool: Pool): void {
  router.post('/folder', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name, parentId, visibility, visibleTo } = req.body;
      const user = (req as any).user;
      const cleanName = String(name || '')
        .trim()
        .replace(/[/\\]/g, '')
        .slice(0, 255);
      if (!cleanName) throw new AppError(400, 400, '文件夹名称无效');

      let parentVis: string | null = null;
      let parentVisTo: unknown = null;
      if (parentId) {
        await requireParentUnlocked(pool, parentId, req.body.folderPassword as string | undefined);
        const parentResult = await pool.query(
          'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = true',
          [parentId],
        );
        if (parentResult.rows.length === 0) throw new AppError(404, 404, '目标文件夹不存在');
        if (!canWrite(user, parentResult.rows[0])) throw new AppError(403, 403, '没有该文件夹的写入权限');
        parentVis = parentResult.rows[0].visibility;
        parentVisTo = parentResult.rows[0].visible_to;
      }

      // Idempotent: return the existing folder if a same-named one already exists here
      const exists = await pool.query(
        'SELECT * FROM files WHERE is_hidden = false AND is_folder = true AND original_name = $1 AND parent_id IS NOT DISTINCT FROM $2',
        [cleanName, parentId || null],
      );
      if (exists.rows.length > 0) {
        return res.json({ code: 200, message: 'success', data: mapFile({ ...exists.rows[0], child_count: 0 }, user) });
      }

      const finalVis = visibility || parentVis || 'everyone';
      const finalVisTo = visibility ? visibleTo || [] : parseVis(parentVisTo);
      const result = await pool.query(
        `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder)
         VALUES ($1, '', '', 0, false, '{}', NULL, NULL, '[]', $2, $3, $4, $5, true) RETURNING *`,
        [cleanName, user?.user_id || null, finalVis, JSON.stringify(finalVisTo), parentId || null],
      );

      res
        .status(201)
        .json({ code: 200, message: 'success', data: mapFile({ ...result.rows[0], child_count: 0 }, user) });
    } catch (err) {
      next(err);
    }
  });

  // ---------- folder access password (set / change / clear) ----------

  router.post('/:id/folder-password', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件夹不存在');
      const row = file.rows[0];
      if (!row.is_folder) throw new AppError(400, 400, '仅文件夹支持设置访问密码');
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件夹所有者或管理员可以设置密码');

      const { password } = req.body;
      if (password && String(password).length < 4) throw new AppError(400, 400, '密码至少 4 位');
      const newHash = password ? hashFolderPwd(String(password)) : null;
      await pool.query('UPDATE files SET folder_password_hash = $1, created_at = created_at WHERE id = $2', [
        newHash,
        req.params.id,
      ]);
      res.json({ code: 200, message: password ? '文件夹访问密码已设置' : '文件夹访问密码已清除', data: null });
    } catch (err) {
      next(err);
    }
  });

  // ---------- encrypt an existing plaintext file ----------

  router.post('/:id/encrypt', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = file.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不能加密');
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件所有者或管理员可以加密');
      if (row.has_password) throw new AppError(400, 400, '文件已加密，无需重复加密');

      const { password, confirmPassword } = req.body;
      if (!password || password.length < 6) throw new AppError(400, 400, '加密密码至少 6 位');
      if (password !== confirmPassword) throw new AppError(400, 400, '两次输入的密码不一致');

      const srcPath = path.resolve(UPLOAD_DIR, row.stored_path);
      if (!fs.existsSync(srcPath)) throw new AppError(404, 404, '存储文件不存在');
      const meta = JSON.parse(row.encrypted_key);
      const oldKey = Buffer.from(meta.key, 'hex');
      const newKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const decipher = crypto.createDecipheriv('aes-256-gcm', oldKey, Buffer.from(meta.iv, 'hex'));
      if (meta.tag) decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
      const cipher = crypto.createCipheriv('aes-256-gcm', newKey, iv);
      const tmpPath = srcPath + '.encx';
      await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(tmpPath);
        fs.createReadStream(srcPath).pipe(decipher).pipe(cipher).pipe(out);
        out.on('finish', resolve);
        out.on('error', reject);
        cipher.on('error', reject);
        decipher.on('error', reject);
      });
      const tag = cipher.getAuthTag();
      fs.renameSync(tmpPath, srcPath);

      const wrap = encryptFileKey(password, newKey);
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm',
        iv: iv.toString('hex'),
        key: wrap.encryptedKey,
        salt: wrap.salt,
        hasPassword: true,
        tag: tag.toString('hex'),
      });
      await pool.query(
        'UPDATE files SET has_password = true, encrypted_key = $1, created_at = created_at WHERE id = $2',
        [encMeta, req.params.id],
      );
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  // ---------- edit text content (save / save-as) ----------
}
