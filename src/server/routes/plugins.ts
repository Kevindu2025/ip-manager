import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import { execSync } from 'child_process';
import { v4 as uuidv4 } from 'uuid';
import multer from 'multer';
import { AppError } from '../middleware/errorHandler';
import { requireSudo } from '../middleware/auth';
import { reloadPlugins, getPluginRegistrations, validateExtractedFiles } from '../services/pluginLoader';
import { verifyEmbeddedPluginSignature } from '../services/codeSigning';
import { extractTarGz } from '../services/platform';

const pluginsDir = path.resolve(__dirname, '..', '..', '..', 'plugins');
const upload = multer({
  dest: path.resolve(__dirname, '..', '..', '..', 'uploads'),
  limits: { fileSize: 128 * 1024 * 1024, files: 1 },
});

interface PluginManifest {
  name: string;
  version: string;
  displayName: string;
  description: string;
  menuItem?: {
    label: string;
    icon: string;
    path: string;
  };
  backendEntry?: string;
  frontendEntry?: string;
  hasFrontend?: boolean;
}

// Compare dotted version strings ("0.2.0" > "0.1.1"). Returns 1 / 0 / -1.
function compareVersions(a: string, b: string): number {
  const pa = String(a || '0')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export default function pluginsRouter(pool: Pool): Router {
  const router = Router();

  // GET /api/v1/plugins — List all installed plugins
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query('SELECT * FROM plugins ORDER BY menu_order, name');
      const regs = getPluginRegistrations();
      const rows = result.rows.map((row) => {
        const mapped = mapPlugin(row);
        const reg = regs.find((r) => r.name === mapped.name);
        if (reg?.error) {
          mapped.error = reg.error;
          mapped.backendLoaded = false;
        } else {
          mapped.backendLoaded = reg != null;
        }
        if (reg) {
          mapped.previewExtensions = reg.previewExtensions;
          mapped.previewEntry = reg.previewEntry;
        }
        return mapped;
      });
      res.json({ code: 200, message: 'success', data: rows });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/plugins/install — Install plugin from tar.gz
  router.post(
    '/install',
    requireSudo,
    upload.fields([{ name: 'plugin', maxCount: 1 }]),
    async (req: Request, res: Response, next: NextFunction) => {
      let tempDir = '';
      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      let pluginFile: Express.Multer.File | undefined;
      try {
        pluginFile = files?.['plugin']?.[0];
        if (!pluginFile) throw new AppError(400, 400, '请上传插件包');

        const filePath = pluginFile.path;

        // Pre-flight integrity check — catch truncated uploads early with a clear error
        const uploadedSize = fs.statSync(filePath).size;
        const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
        const headerBuf = Buffer.alloc(2);
        try {
          const fd = fs.openSync(filePath, 'r');
          fs.readSync(fd, headerBuf, 0, 2, 0);
          fs.closeSync(fd);
        } catch {
          throw new AppError(400, 400, '无法读取上传的插件包');
        }
        if (!headerBuf.equals(GZIP_MAGIC)) {
          throw new AppError(400, 400, `上传的文件不是有效的 gzip 插件包（大小 ${uploadedSize} 字节）`);
        }

        const tempBase = path.resolve(__dirname, '..', '..', '..', 'uploads', 'plugin-tmp');
        tempDir = path.join(tempBase, uuidv4());
        fs.mkdirSync(tempDir, { recursive: true });

        // Extract tar.gz safely (cross-platform)
        extractTarGz(filePath, tempDir);

        // Find plugin.json first to determine plugin root dir
        const manifestPath = findFile(tempDir, 'plugin.json');
        if (!manifestPath) {
          throw new AppError(400, 400, '插件包中未找到 plugin.json');
        }

        const pluginRoot = path.dirname(manifestPath);

        // Verify embedded signature in the plugin root directory
        const sigCheck = verifyEmbeddedPluginSignature(pluginRoot, 'L3');
        if (!sigCheck.valid) {
          throw new AppError(400, 400, `插件签名验证失败: ${sigCheck.error}`);
        }

        // Filter out symlinks and prevent path traversal
        validateExtractedFiles(pluginRoot);

        let manifest: PluginManifest;
        try {
          manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        } catch {
          throw new AppError(400, 400, 'plugin.json 格式无效');
        }

        if (!manifest.name || !manifest.version) {
          throw new AppError(400, 400, 'plugin.json 缺少 name 或 version');
        }

        // Uniqueness: a same-name plugin may be re-installed only with a
        // higher version (in-place upgrade); equal/lower versions are rejected.
        const existing = await pool.query('SELECT * FROM plugins WHERE name = $1', [manifest.name]);
        if (existing.rows.length > 0) {
          const installed = existing.rows[0];
          if (compareVersions(manifest.version, installed.version) <= 0) {
            throw new AppError(
              409,
              409,
              `插件 ${manifest.name} 已安装(版本 ${installed.version}),上传版本 ${manifest.version} 不高于已装版本。请先卸载或提供更高版本。`,
            );
          }
        }

        // Move to plugins/{name}/ (replacing the previous installation)
        const targetDir = path.join(pluginsDir, manifest.name);
        if (fs.existsSync(targetDir)) {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
        fs.renameSync(pluginRoot, targetDir);

        // Reload plugin to register routes
        reloadPlugins();

        // Insert into DB (or update version metadata on an upgrade)
        if (existing.rows.length > 0) {
          await pool.query(
            `UPDATE plugins
           SET version = $1, display_name = $2, description = $3,
               menu_label = $4, menu_icon = $5, menu_path = $6
           WHERE name = $7`,
            [
              manifest.version,
              manifest.displayName || manifest.name,
              manifest.description || '',
              manifest.menuItem?.label || null,
              manifest.menuItem?.icon || null,
              manifest.menuItem?.path || null,
              manifest.name,
            ],
          );
          const updated = await pool.query('SELECT * FROM plugins WHERE name = $1', [manifest.name]);
          res.status(200).json({
            code: 200,
            message: `插件 ${manifest.name} 已升级到 ${manifest.version}`,
            data: mapPlugin(updated.rows[0]),
          });
          return;
        }

        const insertResult = await pool.query(
          `INSERT INTO plugins (name, display_name, version, description, menu_label, menu_icon, menu_path, enabled, settings)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, '{}')
         RETURNING *`,
          [
            manifest.name,
            manifest.displayName || manifest.name,
            manifest.version,
            manifest.description || '',
            manifest.menuItem?.label || null,
            manifest.menuItem?.icon || null,
            manifest.menuItem?.path || null,
          ],
        );

        res.status(201).json({
          code: 200,
          message: 'success',
          data: mapPlugin(insertResult.rows[0]),
        });
      } catch (err) {
        next(err);
      } finally {
        // Cleanup temp
        if (tempDir && fs.existsSync(tempDir)) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
        // Cleanup uploaded files
        if (pluginFile?.path && fs.existsSync(pluginFile.path)) {
          fs.unlinkSync(pluginFile.path);
        }
      }
    },
  );

  // POST /api/v1/plugins/:name/uninstall
  router.post('/:name/uninstall', requireSudo, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name } = req.params;

      const existing = await pool.query('SELECT * FROM plugins WHERE name = $1', [name]);
      if (existing.rows.length === 0) {
        throw new AppError(404, 404, '插件不存在');
      }

      // Remove plugin directory
      const pluginDir = path.join(pluginsDir, name);
      if (fs.existsSync(pluginDir)) {
        fs.rmSync(pluginDir, { recursive: true, force: true });
      }

      // Remove from DB
      await pool.query('DELETE FROM plugins WHERE name = $1', [name]);

      // Reload to clear routes
      reloadPlugins();

      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/plugins/reload — Hot reload all plugins from disk
  router.post('/reload', requireSudo, async (_req: Request, res: Response, next: NextFunction) => {
    try {
      reloadPlugins();
      const regs = getPluginRegistrations();
      res.json({
        code: 200,
        message: 'success',
        data: regs.map((r) => ({ name: r.name, displayName: r.displayName, version: r.version })),
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/plugins/:name/toggle — Enable/disable plugin
  router.post('/:name/toggle', requireSudo, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name } = req.params;
      const { enabled } = req.body;
      const result = await pool.query(
        'UPDATE plugins SET enabled = $1, updated_at = NOW() WHERE name = $2 RETURNING *',
        [!!enabled, name],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '插件不存在');
      res.json({ code: 200, message: 'success', data: mapPlugin(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/plugins/:name/update — Update (reinstall) plugin from tar.gz
  router.post(
    '/:name/update',
    requireSudo,
    upload.fields([{ name: 'plugin', maxCount: 1 }]),
    async (req: Request, res: Response, next: NextFunction) => {
      let tempDir = '';
      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      let pluginFile: Express.Multer.File | undefined;
      try {
        pluginFile = files?.['plugin']?.[0];
        if (!pluginFile) throw new AppError(400, 400, '请上传插件包');
        const { name } = req.params;
        const filePath = pluginFile.path;
        const tempBase = path.resolve(__dirname, '..', '..', '..', 'uploads', 'plugin-tmp');
        tempDir = path.join(tempBase, uuidv4());
        fs.mkdirSync(tempDir, { recursive: true });
        extractTarGz(filePath, tempDir);
        const manifestPath = findFile(tempDir, 'plugin.json');
        if (!manifestPath) throw new AppError(400, 400, '插件包中未找到 plugin.json');
        const pluginRoot = path.dirname(manifestPath);
        const sigCheck = verifyEmbeddedPluginSignature(pluginRoot, 'L3');
        if (!sigCheck.valid) {
          throw new AppError(400, 400, `插件签名验证失败: ${sigCheck.error}`);
        }
        validateExtractedFiles(pluginRoot);
        let manifest: PluginManifest;
        try {
          manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        } catch {
          throw new AppError(400, 400, 'plugin.json 格式无效');
        }
        if (manifest.name !== name) throw new AppError(400, 400, '插件名称不匹配');
        const targetDir = path.join(pluginsDir, name);
        if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true });
        fs.renameSync(pluginRoot, targetDir);
        reloadPlugins();
        const insertResult = await pool.query(
          `UPDATE plugins SET version = $1, display_name = $2, description = $3, menu_label = $4, menu_icon = $5, menu_path = $6, updated_at = NOW() WHERE name = $7 RETURNING *`,
          [
            manifest.version,
            manifest.displayName || manifest.name,
            manifest.description || '',
            manifest.menuItem?.label || null,
            manifest.menuItem?.icon || null,
            manifest.menuItem?.path || null,
            name,
          ],
        );
        if (insertResult.rows.length === 0) throw new AppError(404, 404, '插件不存在');
        res.json({ code: 200, message: 'success', data: mapPlugin(insertResult.rows[0]) });
      } catch (err) {
        next(err);
      } finally {
        if (tempDir && fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
        if (pluginFile?.path && fs.existsSync(pluginFile.path)) fs.unlinkSync(pluginFile.path);
      }
    },
  );

  // GET /api/v1/plugins/:name/settings
  router.get('/:name/settings', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name } = req.params;
      const result = await pool.query('SELECT settings FROM plugins WHERE name = $1', [name]);
      if (result.rows.length === 0) {
        throw new AppError(404, 404, '插件不存在');
      }
      const settings =
        typeof result.rows[0].settings === 'string'
          ? JSON.parse(result.rows[0].settings)
          : result.rows[0].settings || {};
      res.json({ code: 200, message: 'success', data: settings });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/plugins/:name/settings
  router.post('/:name/settings', requireSudo, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name } = req.params;
      const { settings } = req.body;
      if (settings === undefined) {
        throw new AppError(400, 400, '缺少 settings 字段');
      }
      const result = await pool.query(
        `UPDATE plugins SET settings = $1, updated_at = NOW() WHERE name = $2 RETURNING *`,
        [JSON.stringify(settings), name],
      );
      if (result.rows.length === 0) {
        throw new AppError(404, 404, '插件不存在');
      }
      res.json({ code: 200, message: 'success', data: mapPlugin(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function findFile(dir: string, filename: string): string | null {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === filename) {
      return fullPath;
    }
    if (entry.isDirectory()) {
      const result = findFile(fullPath, filename);
      if (result) return result;
    }
  }
  return null;
}

function mapPlugin(row: Record<string, unknown>) {
  const parseJson = (v: unknown) => {
    if (!v) return {};
    if (typeof v === 'string') return JSON.parse(v);
    return v;
  };
  return {
    name: row.name,
    displayName: row.display_name,
    version: row.version,
    description: row.description,
    menuLabel: row.menu_label,
    menuIcon: row.menu_icon,
    menuPath: row.menu_path,
    menuOrder: row.menu_order,
    enabled: row.enabled,
    settings: parseJson(row.settings),
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
    error: null as string | null,
    backendLoaded: false as boolean,
    previewExtensions: [] as string[],
    previewEntry: null as string | null,
  };
}
