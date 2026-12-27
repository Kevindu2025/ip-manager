import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { Express, Router } from 'express';
import { Pool } from 'pg';
import { requireAuth } from '../middleware/auth';
import { verifyEmbeddedPluginSignature, type SignedManifest } from './codeSigning';

const pluginsDir = path.resolve(__dirname, '..', '..', '..', 'plugins');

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
  publicRoutes?: string[];
  requireAuth?: boolean;
  /** Extensions (e.g. ".stl", "docx") this plugin can preview. Normalized to dotted lowercase. */
  previewExtensions?: string[];
  /** Optional page (relative to plugin dir) loaded in the sandboxed preview window. Defaults to frontendEntry. */
  previewEntry?: string;
}

interface PluginRegistration {
  name: string;
  displayName: string;
  version: string;
  description: string;
  menuLabel: string | null;
  menuIcon: string | null;
  menuPath: string | null;
  enabled: boolean;
  settings: Record<string, unknown>;
  frontendEntry: string | null;
  previewExtensions: string[];
  previewEntry: string | null;
  installedAt: string;
  error?: string | null;
}

const pluginRegistrations: PluginRegistration[] = [];
let _app: Express | null = null;
let _pool: Pool | null = null;

interface RegisteredRoute {
  pluginName: string;
  routePath: string;
  method: string;
}
const _registeredRoutes: RegisteredRoute[] = [];
const _pluginRouters: Map<string, Router> = new Map();

export function validateExtractedFiles(root: string): void {
  const normalizedRoot = path.resolve(root) + path.sep;
  function walk(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`禁止包含符号链接: ${fullPath}`);
      }
      const resolved = path.resolve(fullPath);
      if (!resolved.startsWith(normalizedRoot)) {
        throw new Error(`路径越权: ${fullPath}`);
      }
      if (entry.isDirectory()) walk(fullPath);
    }
  }
  walk(root);
}

function validateBackendPath(pluginDir: string, entry: string): string {
  const resolved = path.resolve(pluginDir, entry);
  const normalizedPluginDir = path.resolve(pluginDir) + path.sep;
  if (!resolved.startsWith(normalizedPluginDir)) {
    throw new Error('backendEntry 必须位于插件目录内');
  }
  return resolved;
}

function loadTimeVerify(pluginDir: string, entry: string): { valid: boolean; error?: string } {
  // Already-installed plugins may still carry a v1 (metadata-only) manifest;
  // installs and updates require the v2 signed hash list.
  const sigCheck = verifyEmbeddedPluginSignature(pluginDir, undefined, { allowLegacy: true });
  if (!sigCheck.valid) {
    return { valid: false, error: `插件签名验证失败: ${sigCheck.error}` };
  }
  if (sigCheck.legacy) {
    console.warn(
      `⚠ 插件 ${path.basename(pluginDir)} 使用旧的 v1 签名清单（文件哈希未被签名），请用 node scripts/sign-plugins-inplace.js 重新签名`,
    );
  }
  try {
    const sigPath = path.join(pluginDir, 'plugin.sig.json');
    const raw = JSON.parse(fs.readFileSync(sigPath, 'utf-8')) as SignedManifest;
    const rel = path.relative(pluginDir, path.join(pluginDir, entry)).replace(/\\/g, '/');
    const expected = (raw.files || {})[rel] || (raw.files || {})[entry];
    if (!expected) return { valid: true };
    const actual = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(pluginDir, entry)))
      .digest('hex');
    if (actual !== expected) {
      return { valid: false, error: `加载时校验失败: ${entry} 哈希不匹配` };
    }
  } catch (err: unknown) {
    return { valid: true, error: `加载时补充校验异常: ${(err as Error).message}` };
  }
  return { valid: true };
}

/** Normalize preview extensions to dotted lowercase ("docx" -> ".docx"), dropping invalid entries. */
function normalizePreviewExtensions(exts: string[] | undefined): string[] {
  if (!Array.isArray(exts)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of exts) {
    if (typeof e !== 'string') continue;
    let ext = e.trim().toLowerCase();
    if (!ext.startsWith('.')) ext = `.${ext}`;
    if (!/^\.[a-z0-9][a-z0-9_\-+]{0,15}$/.test(ext)) continue;
    if (seen.has(ext)) continue;
    seen.add(ext);
    out.push(ext);
  }
  return out;
}

function cleanRequireCache(dir: string): void {
  const normalized = path.resolve(dir) + path.sep;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(normalized)) {
      delete require.cache[key];
    }
  }
}

function removePluginRoutes(app: Express, pluginName: string): void {
  const router = app as any;
  if (!router._router || !Array.isArray(router._router.stack)) return;

  for (let i = router._router.stack.length - 1; i >= 0; i--) {
    const layer = router._router.stack[i];
    if (layer.handle && (layer.handle as any).__pluginName === pluginName) {
      router._router.stack.splice(i, 1);
    }
  }
}

function trackRouter(app: Express, pluginName: string, pluginRouter: Router): Router {
  const wrapper = Router();
  for (const layer of (pluginRouter as any).stack || []) {
    if (layer.route) {
      const routePath = layer.route.path;
      const route = layer.route;
      const methods = Object.keys((route as any).methods || {});
      for (const method of methods) {
        const handlers = (route as any).stack.map((s: any) => s.handle);
        for (const handler of handlers) {
          (handler as any).__pluginName = pluginName;
          (handler as any).__pluginRoutePath = routePath;
        }
        _registeredRoutes.push({ pluginName, routePath, method: method.toUpperCase() });
      }
    }
  }
  pluginRouter.stack.forEach((layer: any) => wrapper.stack.push(layer));
  wrapper.stack.forEach((layer: any) => {
    if (layer.handle) {
      (layer.handle as any).__pluginName = pluginName;
    }
  });
  _pluginRouters.set(pluginName, pluginRouter);
  return pluginRouter;
}

export function initPluginLoader(app: Express, pool: Pool): PluginRegistration[] {
  _app = app;
  _pool = pool;

  if (fs.existsSync(pluginsDir)) {
    cleanRequireCache(pluginsDir);
  }

  if (!fs.existsSync(pluginsDir)) {
    fs.mkdirSync(pluginsDir, { recursive: true });
  }

  for (const [name] of _pluginRouters) {
    removePluginRoutes(app, name);
  }
  _pluginRouters.clear();
  _registeredRoutes.length = 0;

  pluginRegistrations.length = 0;
  if (!fs.existsSync(pluginsDir)) return pluginRegistrations;

  const entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = path.join(pluginsDir, entry.name);
    const manifestPath = path.join(pluginDir, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;

    let manifest: PluginManifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch {
      console.error(`Invalid plugin.json in ${entry.name}`);
      continue;
    }

    const reg: PluginRegistration = {
      name: manifest.name,
      displayName: manifest.displayName,
      version: manifest.version,
      description: manifest.description || '',
      menuLabel: manifest.menuItem?.label || null,
      menuIcon: manifest.menuItem?.icon || null,
      menuPath: manifest.menuItem?.path || null,
      enabled: true,
      settings: {},
      frontendEntry: manifest.frontendEntry || null,
      previewExtensions: normalizePreviewExtensions(manifest.previewExtensions),
      previewEntry: manifest.previewEntry || null,
      installedAt: new Date().toISOString(),
    };

    if (manifest.backendEntry) {
      try {
        const backendPath = validateBackendPath(pluginDir, manifest.backendEntry);
        if (fs.existsSync(backendPath)) {
          cleanRequireCache(pluginDir);

          const verify = loadTimeVerify(pluginDir, manifest.backendEntry);
          if (!verify.valid) {
            reg.error = verify.error || '签名校验失败';
            console.error(`✗ 插件 ${manifest.name} 加载时校验失败: ${verify.error}`);
          } else {
            // 加载 backend 并注册路由 (code unchanged below)

            if (manifest.requireAuth === false) {
              const pluginModule = require(backendPath);
              if (typeof pluginModule === 'function') {
                const pluginRouter = Router();
                const proxiedApp = Object.assign(Router(), {
                  use: (path: string, ...handlers: any[]) => {
                    if (path && typeof path === 'string') {
                      pluginRouter.use(path, ...handlers);
                    } else {
                      pluginRouter.use(...handlers);
                    }
                  },
                  get: (path: string, ...handlers: any[]) => pluginRouter.get(path, ...handlers),
                  post: (path: string, ...handlers: any[]) => pluginRouter.post(path, ...handlers),
                  put: (path: string, ...handlers: any[]) => pluginRouter.put(path, ...handlers),
                  patch: (path: string, ...handlers: any[]) => pluginRouter.patch(path, ...handlers),
                  delete: (path: string, ...handlers: any[]) => pluginRouter.delete(path, ...handlers),
                });
                if (typeof pluginModule === 'function') pluginModule(proxiedApp, pool);
                trackRouter(app, manifest.name, pluginRouter);
                app.use(pluginRouter);
              }
            } else {
              const wrappedApp = Object.assign(Router(), {
                use: (path: string, ...handlers: any[]) => {
                  if (path && typeof path === 'string') {
                    if (typeof path === 'string' && path.startsWith('/')) {
                      const isPublic = (manifest.publicRoutes || []).some((p) => path.startsWith(p));
                      if (isPublic) {
                        handlers.unshift((req: any, res: any, next: any) => {
                          if (req.headers.authorization) requireAuth(pool)(req, res, next);
                          else next();
                        });
                      } else {
                        handlers.unshift(requireAuth(pool));
                      }
                    }
                    app.use(path, ...handlers);
                  } else {
                    handlers.unshift(requireAuth(pool));
                    app.use(...handlers);
                  }
                },
                get: (path: string, ...handlers: any[]) => {
                  const isPublic = (manifest.publicRoutes || []).some((p) => path.startsWith(p));
                  if (isPublic) app.get(path, ...handlers);
                  else app.get(path, requireAuth(pool), ...handlers);
                },
                post: (path: string, ...handlers: any[]) => {
                  const isPublic = (manifest.publicRoutes || []).some((p) => path.startsWith(p));
                  if (isPublic) app.post(path, ...handlers);
                  else app.post(path, requireAuth(pool), ...handlers);
                },
                put: (path: string, ...handlers: any[]) => {
                  app.put(path, requireAuth(pool), ...handlers);
                },
                patch: (path: string, ...handlers: any[]) => {
                  app.patch(path, requireAuth(pool), ...handlers);
                },
                delete: (path: string, ...handlers: any[]) => {
                  app.delete(path, requireAuth(pool), ...handlers);
                },
              });
              const pluginModule = require(backendPath);
              if (typeof pluginModule === 'function') {
                pluginModule(wrappedApp, pool);
              } else if (typeof pluginModule.default === 'function') {
                pluginModule.default(wrappedApp, pool);
              }
              _pluginRouters.set(manifest.name, wrappedApp as any);
            }
          }
        } else {
          reg.error = `后端入口文件不存在: ${manifest.backendEntry}`;
          console.error(`✗ 插件 ${manifest.name} 后端入口缺失: ${manifest.backendEntry}`);
        }
      } catch (err) {
        reg.error = (err as Error).message;
        console.error(`Failed to load plugin backend ${manifest.name}:`, err);
      }
    }

    pluginRegistrations.push(reg);
  }

  return pluginRegistrations;
}

export function getPluginRegistrations(): PluginRegistration[] {
  return pluginRegistrations;
}

export function reloadPlugins(): PluginRegistration[] {
  if (_app && _pool) {
    return initPluginLoader(_app, _pool);
  }
  return [];
}

export function getRegisteredPluginRoutes(): RegisteredRoute[] {
  return [..._registeredRoutes];
}
