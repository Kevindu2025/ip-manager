import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import { spawn, fork } from 'child_process';
import { v4 as uuidv4 } from 'uuid';
import multer from 'multer';
import { AppError } from '../middleware/errorHandler';
import { requireSudo } from '../middleware/auth';
import { validateExtractedFiles } from '../services/pluginLoader';
import { verifyEmbeddedPluginSignature } from '../services/codeSigning';
import { extractTarGz } from '../services/platform';
import {
  checkForUpdates,
  currentVersion,
  downloadReleaseAsset,
  lastCheck,
  UPDATE_CHANNEL,
  CHECK_INTERVAL_HOURS,
  RELEASE_REPO,
} from '../services/updateService';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');

const upload = multer({
  dest: path.resolve(APP_ROOT, 'uploads'),
  limits: { fileSize: 128 * 1024 * 1024, files: 1 },
});

interface UpdateManifest {
  version: string;
  changelog: string;
  migrationScript?: string;
}

interface AppliedUpdate {
  version: string;
  changelog: string;
}

const PROTECTED_FILES = new Set([
  'package.json',
  'package-lock.json',
  '.env',
  '.api-key',
  'server.js',
  'server.ts',
  'node_modules',
  '.git',
]);

/**
 * Validate and apply a signed update package at `filePath`.
 * Verification order: gzip header → extraction safety → v2 signature → update.json
 * → migration script → file copy → version bump. Nothing is written before the
 * signature check passes.
 */
async function applyUpdatePackage(filePath: string): Promise<AppliedUpdate> {
  const tempBase = path.join(APP_ROOT, 'uploads', 'update-tmp');
  const tempDir = path.join(tempBase, uuidv4());
  fs.mkdirSync(tempDir, { recursive: true });

  try {
    const uploadedSize = fs.statSync(filePath).size;
    if (uploadedSize === 0) {
      throw new AppError(400, 400, '上传的更新包为空（0 字节），上传可能被中断');
    }
    const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
    const headerBuf = Buffer.alloc(2);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, headerBuf, 0, 2, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!headerBuf.equals(GZIP_MAGIC)) {
      throw new AppError(
        400,
        400,
        `更新包不是有效的 gzip 文件（大小 ${uploadedSize} 字节，魔数 ${headerBuf.toString('hex')}）`,
      );
    }

    extractTarGz(filePath, tempDir);
    validateExtractedFiles(tempDir);

    const sigCheck = verifyEmbeddedPluginSignature(tempDir, 'L2');
    if (!sigCheck.valid) {
      throw new AppError(400, 400, `更新包签名验证失败: ${sigCheck.error}`);
    }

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

    if (manifest.migrationScript) {
      await runMigration(manifest.migrationScript, tempDir);
    }

    const filesDir = path.join(tempDir, 'files');
    if (fs.existsSync(filesDir)) {
      copyDirSync(filesDir, APP_ROOT, true);
    }

    try {
      const pkgPath = path.join(APP_ROOT, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      pkg.version = manifest.version;
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    } catch {
      /* version bump is best effort */
    }

    return { version: manifest.version, changelog: manifest.changelog || '' };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function runMigration(scriptRelPath: string, tempDir: string): Promise<void> {
  const normalizedTempDir = path.resolve(tempDir) + path.sep;
  const migrationPath = path.resolve(tempDir, scriptRelPath);
  if (!migrationPath.startsWith(normalizedTempDir)) {
    throw new AppError(400, 400, '迁移脚本路径非法');
  }
  if (!fs.existsSync(migrationPath)) {
    throw new AppError(400, 400, `迁移脚本 ${scriptRelPath} 不存在`);
  }
  return new Promise<void>((resolve, reject) => {
    const child = fork(migrationPath, [], {
      cwd: APP_ROOT,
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
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new AppError(500, 500, '迁移脚本执行超时'));
    }, 60000);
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

function scheduleRestart(): void {
  setTimeout(() => {
    spawn(process.argv[0], process.argv.slice(1), {
      cwd: process.cwd(),
      stdio: 'inherit',
      detached: true,
    });
    process.exit(0);
  }, 1000);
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

export default function updateRouter(pool: Pool): Router {
  const router = Router();

  // GET /api/v1/update/version — current version
  router.get('/version', (_req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: { version: currentVersion() } });
  });

  // GET /api/v1/update/github — last known GitHub release state (no network call)
  router.get('/github', (_req: Request, res: Response) => {
    const state = lastCheck();
    res.json({
      code: 200,
      message: 'success',
      data: {
        ...state,
        repo: RELEASE_REPO,
        channel: UPDATE_CHANNEL,
        intervalHours: CHECK_INTERVAL_HOURS,
      },
    });
  });

  // POST /api/v1/update/github/check — force a GitHub release check
  router.post('/github/check', requireSudo, async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await checkForUpdates({ force: true });
      res.json({
        code: 200,
        message: 'success',
        data: { ...result, repo: RELEASE_REPO, channel: UPDATE_CHANNEL, intervalHours: CHECK_INTERVAL_HOURS },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/update/github/apply — download the newest signed release asset and apply it
  router.post('/github/apply', requireSudo, async (_req: Request, res: Response, next: NextFunction) => {
    const tempDir = path.join(APP_ROOT, 'uploads', 'github-update', uuidv4());
    try {
      const state = lastCheck();
      const release = state.latest || (await checkForUpdates({ force: true })).latest;
      if (!release) throw new AppError(400, 400, '尚未找到可用的 GitHub 发布版本');
      if (currentVersion() && release.version && release.version === currentVersion()) {
        throw new AppError(400, 400, `当前已是 v${currentVersion()}，无需更新`);
      }
      const asset = release.updateAsset;
      if (!asset) {
        throw new AppError(
          400,
          400,
          `发布 v${release.version} 未附带签名更新包（ip-manager-update-*-signed.tgz），请改用系统包更新`,
        );
      }

      const filePath = await downloadReleaseAsset(asset, tempDir);
      const applied = await applyUpdatePackage(filePath);
      res.json({
        code: 200,
        message: 'success',
        data: { version: applied.version, changelog: applied.changelog, asset: asset.name, restarting: true },
      });
      scheduleRestart();
    } catch (err) {
      next(err);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // POST /api/v1/update/upload — upload and apply a signed update package
  router.post(
    '/upload',
    requireSudo,
    upload.single('update'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.file) {
          throw new AppError(400, 400, '请上传更新包');
        }
        const applied = await applyUpdatePackage(req.file.path);
        res.json({
          code: 200,
          message: 'success',
          data: { version: applied.version, changelog: applied.changelog, restarting: true },
        });
        scheduleRestart();
      } catch (err) {
        next(err);
      } finally {
        if (req.file && req.file.path && fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
      }
    },
  );

  return router;
}
