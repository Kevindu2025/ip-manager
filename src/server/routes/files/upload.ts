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
  upload,
  encryptFileKey,
  parseVis,
  canWrite,
  requireParentUnlocked,
  mapFile,
} from './helpers';

export function registerUploadRoutes(router: Router, pool: Pool): void {
  router.post(
    '/upload',
    upload.fields([
      { name: 'file', maxCount: 1 },
      { name: 'images', maxCount: 10 },
    ]),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const uploadedFiles = req.files as { [fieldname: string]: Express.Multer.File[] };
        const mainFile = uploadedFiles['file']?.[0];
        if (!mainFile) {
          throw new AppError(400, 400, '请选择要上传的文件');
        }

        const { password, expiresInHours, description, visibility, visibleTo, parentId } = req.body;
        const user = (req as any).user;
        const tmpPath = mainFile.path;
        const finalName = mainFile.filename;
        const encPath = path.resolve(UPLOAD_DIR, finalName + '.enc');

        // Parent folder validation (if uploading into a directory)
        let parentVis: string | null = null;
        let parentVisTo: unknown = null;
        if (parentId) {
          // `folderPassword` (unlock) is distinct from `password` (file encryption)
          await requireParentUnlocked(pool, parentId, req.body.folderPassword as string | undefined);
          const parentResult = await pool.query(
            'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = true',
            [parentId],
          );
          if (parentResult.rows.length === 0) {
            throw new AppError(404, 404, '目标文件夹不存在');
          }
          const parent = parentResult.rows[0];
          if (!canWrite(user, parent)) {
            throw new AppError(403, 403, '没有该文件夹的写入权限');
          }
          parentVis = parent.visibility;
          parentVisTo = parent.visible_to;
        }

        const sha256 = await new Promise<string>((resolve, reject) => {
          const hash = crypto.createHash('sha256');
          const stream = fs.createReadStream(tmpPath);
          stream.on('data', (chunk) => hash.update(chunk));
          stream.on('end', () => resolve(hash.digest('hex')));
          stream.on('error', reject);
        });

        const fileKey = crypto.randomBytes(AES_KEY_LEN);
        const iv = crypto.randomBytes(AES_IV_LEN);
        const fileCipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
        const input = fs.createReadStream(tmpPath);
        const output = fs.createWriteStream(encPath);

        await new Promise<void>((resolve, reject) => {
          input.pipe(fileCipher).pipe(output);
          output.on('finish', resolve);
          output.on('error', reject);
          fileCipher.on('error', reject);
        });

        // Replace original with encrypted
        fs.unlinkSync(tmpPath);
        fs.renameSync(encPath, path.resolve(UPLOAD_DIR, finalName));

        // Node streaming GCM does NOT embed the auth tag in the output — it must
        // be captured after final() and stored, otherwise decryption can never
        // authenticate (historical files simply decrypt unverified).
        const encTag = fileCipher.getAuthTag();

        let encryptedKey: string;
        let salt: string | null = null;

        if (password) {
          const result = encryptFileKey(password, fileKey);
          encryptedKey = result.encryptedKey;
          salt = result.salt;
        } else {
          encryptedKey = fileKey.toString('hex');
        }

        const expiresAt = expiresInHours
          ? new Date(Date.now() + parseInt(expiresInHours, 10) * 3600000)
          : new Date(Date.now() + 72 * 3600000);

        const encMeta = JSON.stringify({
          method: 'aes-256-gcm',
          iv: iv.toString('hex'),
          key: encryptedKey,
          salt,
          hasPassword: !!password,
          tag: encTag.toString('hex'),
        });

        const imageFiles = uploadedFiles['images'] || [];
        const imagePaths = imageFiles.map((f) => f.filename);

        const finalPath = path.resolve(UPLOAD_DIR, finalName);
        const stat = fs.statSync(finalPath);
        // Children inherit the parent folder's visibility unless explicitly overridden
        const finalVis = visibility || parentVis || 'everyone';
        const finalVisTo = visibility ? visibleTo || [] : parseVis(parentVisTo);
        const result = await pool.query(
          `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, false) RETURNING *`,
          [
            mainFile.originalname,
            finalName,
            sha256,
            stat.size,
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
          data: mapFile(result.rows[0], user),
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
