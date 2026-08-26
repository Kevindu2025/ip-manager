import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { execSync, spawn, fork } from 'child_process';
import { v4 as uuidv4 } from 'uuid';
import multer from 'multer';
import { AppError } from '../middleware/errorHandler';
import { validateExtractedFiles } from '../services/pluginLoader';
import { verifyEmbeddedPluginSignature } from '../services/codeSigning';
import { extractTarGz } from '../services/platform';

const upload = multer({ dest: path.resolve(__dirname, '..', '..', '..', 'uploads') });

interface UpdateManifest {
  version: string;
  changelog: string;
  migrationScript?: string;
}

const PROTECTED_FILES = new Set([
  'package.json', 'package-lock.json', '.env', '.api-key', 'server.js', 'server.ts',
  'node_modules', '.git',
]);

export default function updateRouter(pool: Pool): Router {
  const router = Router();

  // GET /api/v1/update/version — Current version
  router.get('/version', (req: Request, res: Response) => {
    const pkgPath = path.resolve(__dirname, '..', '..', '..', 'package.json');
    let version = '1.0.0';
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      version = pkg.version || version;
    } catch {}
    res.json({ code: 200, message: 'success', data: { version } });
  });

  // POST /api/v1/update/upload — Upload and apply update
  router.post('/upload', upload.single('update'), async (req: Request, res: Response, next: NextFunction) => {
    let tempDir = '';
    try {
      if (!req.file) {
        throw new AppError(400, 400, '请上传更新包');
      }

      const filePath = req.file.path;
      const appRoot = path.resolve(__dirname, '..', '..', '..');
      const tempBase = path.join(appRoot, 'uploads', 'update-tmp');
      tempDir = path.join(tempBase, uuidv4());
      fs.mkdirSync(tempDir, { recursive: true });

      // Pre-flight integrity check — catch truncated uploads early with a clear error
      const uploadedSize = fs.statSync(filePath).size;
      if (uploadedSize === 0) {
        throw new AppError(400, 400, '上传的更新包为空（0 字节），上传可能被中断');
      }
      const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
      const headerBuf = Buffer.alloc(2);
      try {
        const fd = fs.openSync(filePath, 'r');
        fs.readSync(fd, headerBuf, 0, 2, 0);
        fs.closeSync(fd);
      } catch {
        throw new AppError(400, 400, '无法读取上传的更新包');
      }
      if (!headerBuf.equals(GZIP_MAGIC)) {
        throw new AppError(400, 400, `上传的文件不是有效的 gzip 更新包（大小 ${uploadedSize} 字节，魔数 ${headerBuf.toString('hex')}）`);
      }
      try {
        const inflated = zlib.gunzipSync(fs.readFileSync(filePath));
        if (inflated.length === 0) {
          throw new AppError(400, 400, '更新包内容为空，包已损坏');
        }
      } catch (e) {
        const msg = (e as Error).message;
        throw new AppError(400, 400, `上传的更新包不完整或已损坏（${uploadedSize} 字节，gzip 校验失败: ${msg}）。请检查网络/代理上传大小限制（如 nginx client_max_body_size）后重新上传`);
      }

      // Extract update tgz (cross-platform)
      extractTarGz(filePath, tempDir);

      // Validate extracted files (no symlinks, no path traversal)
      validateExtractedFiles(tempDir);

      // Verify embedded signature — system updates require level L2
      const sigCheck = verifyEmbeddedPluginSignature(tempDir, 'L2');
      if (!sigCheck.valid) {
        throw new AppError(400, 400, `更新包签名验证失败: ${sigCheck.error}`);
      }

      // Validate update.json
      const updateJsonPath = path.join(tempDir, 'update.json');
      if (!fs.existsSync(updateJsonPath)) {
        throw new AppError(400, 400, '更新包中未找到 update.json');
      }

      let manifest: UpdateManifest;
      try {
        manifest = JSON.parse(fs.readFileSync(updateJsonPath, 'utf-8'));
      } catch {
        throw new AppError(400, 400, 'update.json 格式无效');
      }

      if (!manifest.version) {
        throw new AppError(400, 400, 'update.json 缺少 version');
      }

      // Run migration script if present
      if (manifest.migrationScript) {
        const normalizedTempDir = path.resolve(tempDir) + path.sep;
        const migrationPath = path.resolve(tempDir, manifest.migrationScript);

        // Path traversal check
        if (!migrationPath.startsWith(normalizedTempDir)) {
          throw new AppError(400, 400, '迁移脚本路径非法');
        }
        if (!fs.existsSync(migrationPath)) {
          throw new AppError(400, 400, `迁移脚本 ${manifest.migrationScript} 不存在`);
        }

        // Restrict env vars, set timeout
        await new Promise<void>((resolve, reject) => {
          const child = fork(migrationPath, [], {
            cwd: appRoot,
            stdio: 'inherit',
            env: {
              PATH: process.env.PATH,
              DB_HOST: process.env.DB_HOST,
              DB_PORT: process.env.DB_PORT,
              DB_NAME: process.env.DB_NAME,
              DB_USER: process.env.DB_USER,
              DB_PASSWORD: process.env.DB_PASSWORD,
              SERVER_PORT: process.env.SERVER_PORT,
              UPLOAD_DIR: process.env.UPLOAD_DIR,
            },
          });
          const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new AppError(500, 500, '迁移脚本执行超时')); }, 60000);
          child.on('exit', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve();
            else reject(new AppError(500, 500, `迁移脚本执行失败，退出码: ${code}`));
          });
          child.on('error', (err) => {
            clearTimeout(timer);
            reject(new AppError(500, 500, `迁移脚本执行失败: ${err.message}`));
          });
        });
      }

      // Copy files/ directory to app root (protect critical files)
      const filesDir = path.join(tempDir, 'files');
      if (fs.existsSync(filesDir)) {
        copyDirSync(filesDir, appRoot, true);
      }

      // Update package.json version
      const pkgPath = path.join(appRoot, 'package.json');
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
        pkg.version = manifest.version;
        fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
      } catch {}

      // Schedule restart
      res.json({
        code: 200,
        message: 'success',
        data: {
          version: manifest.version,
          changelog: manifest.changelog || '',
          restarting: true,
        },
      });

      // Restart after sending response
      setTimeout(() => {
        spawn(process.argv[0], process.argv.slice(1), {
          cwd: process.cwd(),
          stdio: 'inherit',
          detached: true,
        });
        process.exit(0);
      }, 1000);
    } catch (err) {
      next(err);
    } finally {
      if (tempDir && fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
      if (req.file && req.file.path && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
    }
  });

  return router;
}

function copyDirSync(src: string, dest: string, checkProtected = false): void {
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    if (checkProtected && PROTECTED_FILES.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      if (!fs.existsSync(destPath)) {
        fs.mkdirSync(destPath, { recursive: true });
      }
      copyDirSync(srcPath, destPath, checkProtected);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}
