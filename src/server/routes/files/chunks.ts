import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { AppError } from '../../middleware/errorHandler';
import {
  UPLOAD_DIR,
  MAX_FILE_SIZE,
  AES_IV_LEN,
  AES_KEY_LEN,
  CHUNK_DIR,
  storage,
  upload,
  saveIntroImages,
  encryptFileKey,
  parseVis,
  canWrite,
  requireParentUnlocked,
  mapFile,
} from './helpers';

export function registerChunkRoutes(router: Router, pool: Pool): void {
  const chunkStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(CHUNK_DIR, { recursive: true });
      cb(null, CHUNK_DIR);
    },
    filename: (_req, file, cb) => cb(null, `${uuidv4()}.part`),
  });
  const chunkUpload = multer({ storage: chunkStorage, limits: { fileSize: MAX_FILE_SIZE } });

  router.post('/upload-chunk', chunkUpload.single('chunk'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = (req as any).file?.path as string | undefined;
      const uploadId = String(req.body.uploadId || '');
      const index = parseInt(String(req.body.index), 10);
      if (!q) throw new AppError(400, 400, '分片缺失');
      if (!/^[0-9a-f-]{8,64}$/i.test(uploadId)) {
        fs.unlinkSync(q);
        throw new AppError(400, 400, 'uploadId 无效');
      }
      if (!Number.isInteger(index) || index < 0) {
        fs.unlinkSync(q);
        throw new AppError(400, 400, '分片序号无效');
      }
      const dir = path.join(CHUNK_DIR, uploadId);
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `${String(index).padStart(6, '0')}.part`);
      // allow overwrite: resuming with a damaged chunk replaces it
      fs.renameSync(q, target);
      res.status(201).json({ code: 200, message: 'success', data: { uploadId, index } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/upload-chunk/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const uploadId = String(req.query.uploadId || '');
      if (!/^[0-9a-f-]{8,64}$/i.test(uploadId)) throw new AppError(400, 400, 'uploadId 无效');
      const dir = path.join(CHUNK_DIR, uploadId);
      if (!fs.existsSync(dir)) return res.json({ code: 200, message: 'success', data: { received: [] } });
      const received = fs
        .readdirSync(dir)
        .filter((f) => /^\d{6}\.part$/.test(f))
        .map((f) => parseInt(f.slice(0, 6), 10))
        .sort((a, b) => a - b);
      res.json({ code: 200, message: 'success', data: { received } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/upload-chunk/complete', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const {
        uploadId,
        name,
        totalChunks,
        password,
        expiresInHours,
        description,
        visibility,
        visibleTo,
        parentId,
        folderPassword,
        images,
      } = req.body;
      if (!/^[0-9a-f-]{8,64}$/i.test(String(uploadId))) throw new AppError(400, 400, 'uploadId 无效');
      const n = parseInt(String(totalChunks), 10);
      if (!Number.isInteger(n) || n < 1 || n > 100000) throw new AppError(400, 400, '分片数无效');
      if (!name || String(name).length > 255) throw new AppError(400, 400, '文件名无效');

      const user = (req as any).user;
      let parentVis: string | null = null;
      let parentVisTo: unknown = null;
      if (parentId) {
        await requireParentUnlocked(pool, parentId, folderPassword as string | undefined);
        const parentResult = await pool.query(
          'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = true',
          [parentId],
        );
        if (parentResult.rows.length === 0) throw new AppError(404, 404, '目标文件夹不存在');
        if (!canWrite(user, parentResult.rows[0])) throw new AppError(403, 403, '没有该文件夹的写入权限');
        parentVis = parentResult.rows[0].visibility;
        parentVisTo = parentResult.rows[0].visible_to;
      }

      const dir = path.join(CHUNK_DIR, String(uploadId));
      if (!fs.existsSync(dir)) throw new AppError(400, 400, '上传会话不存在');

      // validate all chunks present
      const present = new Set<number>();
      for (const f of fs.readdirSync(dir)) {
        const m = /^(\d{6})\.part$/.exec(f);
        if (m) present.add(parseInt(m[1], 10));
      }
      const missing: number[] = [];
      for (let i = 0; i < n; i++) if (!present.has(i)) missing.push(i);
      if (missing.length > 0)
        throw new AppError(
          400,
          400,
          `缺少分片: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '...' : ''}（请续传后重试）`,
        );

      const finalName = `${uuidv4()}${path.extname(String(name)).toLowerCase()}`;
      const encPath = path.resolve(UPLOAD_DIR, finalName + '.enc');
      const fileKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
      const sha = crypto.createHash('sha256');
      let total = 0;

      await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(encPath);
        out.on('error', reject);
        cipher.on('error', reject);
        const pipeNext = (i: number): void => {
          if (i >= n) {
            cipher.end();
            return;
          }
          const partPath = path.join(dir, `${String(i).padStart(6, '0')}.part`);
          const rs = fs.createReadStream(partPath);
          rs.on('data', (c) => {
            sha.update(c);
            total += c.length;
          });
          rs.on('error', reject);
          rs.on('end', () => setImmediate(() => pipeNext(i + 1)));
          rs.pipe(cipher, { end: false });
        };
        cipher.pipe(out);
        cipher.on('end', () => out.end(() => resolve()));
        pipeNext(0);
      });
      const tag = cipher.getAuthTag();
      const shaHex = sha.digest('hex');
      fs.renameSync(encPath, path.resolve(UPLOAD_DIR, finalName));
      fs.rmSync(dir, { recursive: true, force: true });

      let encryptedKey: string;
      let salt: string | null = null;
      if (password) {
        const r = encryptFileKey(password, fileKey);
        encryptedKey = r.encryptedKey;
        salt = r.salt;
      } else {
        encryptedKey = fileKey.toString('hex');
      }
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm',
        iv: iv.toString('hex'),
        key: encryptedKey,
        salt,
        hasPassword: !!password,
        tag: tag.toString('hex'),
      });
      const expiresAt = expiresInHours
        ? new Date(Date.now() + parseInt(expiresInHours, 10) * 3600000)
        : new Date(Date.now() + 72 * 3600000);
      const finalVis = visibility || parentVis || 'everyone';
      const finalVisTo = visibility ? visibleTo || [] : parseVis(parentVisTo);

      const imagePaths = await saveIntroImages(images);
      const result = await pool.query(
        `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, false) RETURNING *`,
        [
          String(name),
          finalName,
          shaHex,
          total,
          !!password,
          encMeta,
          expiresAt,
          description || null,
          JSON.stringify(imagePaths),
          user?.user_id || null,
          finalVis,
          JSON.stringify(finalVisTo),
          parentId || null,
        ],
      );
      res.status(201).json({
        code: 200,
        message: 'success',
        data: { ...mapFile(result.rows[0], user), sha256: shaHex },
      });
    } catch (err) {
      next(err);
    }
  });
}
