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
  DiffOp,
  lineDiff,
  buildAttrib,
  fileKeyFor,
  decryptStream,
  canAccess,
  canWrite,
  VERSIONS_DIR,
  readSnapshot,
  requireAuthSafe,
} from './helpers';

// ---------- ONLYOFFICE Docs integration ----------
// Self-hosted ONLYOFFICE Document Server editing/preview.
//   GET  /status            -> { enabled, url } for frontend gating / script load
//   POST /config            -> signed editor config (auth required)
//   GET  /file?t=<jwt>      -> decrypted file stream (token is the credential)
//   POST /callback          -> DS save callback -> versioned save via snapshots
// The DS (separate container) fetches /file and POSTs /callback without our
// auth headers, so those two endpoints are token-protected instead.

const OO_EDITABLE_EXTS = new Set([
  'doc',
  'docx',
  'docm',
  'dot',
  'dotx',
  'odt',
  'ott',
  'rtf',
  'txt',
  'csv',
  'fods',
  'ods',
  'ots',
  'xls',
  'xlsm',
  'xlsx',
  'xlt',
  'xltx',
  'odp',
  'otp',
  'pot',
  'potm',
  'potx',
  'pps',
  'ppsm',
  'ppsx',
  'ppt',
  'pptm',
  'pptx',
]);

function ooDocType(ext: string): 'word' | 'cell' | 'slide' {
  if (['xls', 'xlsm', 'xlsx', 'xlt', 'xltx', 'csv', 'fods', 'ods', 'ots'].includes(ext)) return 'cell';
  if (['ppt', 'pptm', 'pptx', 'pot', 'potm', 'potx', 'pps', 'ppsm', 'ppsx', 'odp', 'otp'].includes(ext)) return 'slide';
  return 'word';
}

function ooSecret(): string {
  return process.env.ONLYOFFICE_SECRET || 'onlyoffice-dev-secret';
}
function ooUrl(): string {
  return process.env.ONLYOFFICE_URL || 'http://192.168.31.218:8081';
}
function ooPublicBase(req: Request): string {
  return (process.env.ONLYOFFICE_PUBLIC_URL || `http://${req.headers.host}`).replace(/\/$/, '');
}

function signJwt(payload: Record<string, unknown>, ttlSec: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSec }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', ooSecret()).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyJwt(token: string): Record<string, unknown> | null {
  try {
    const [h, b, s] = token.split('.');
    if (!h || !b || !s) return null;
    const expect = crypto.createHmac('sha256', ooSecret()).update(`${h}.${b}`).digest('base64url');
    const a = Buffer.from(expect, 'base64url');
    const c = Buffer.from(s, 'base64url');
    if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) return null;
    const payload = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
    if (!payload.exp || Number(payload.exp) < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

const OO_DOWNLOAD_CAP = 128 * 1024 * 1024;

export function createOnlyOfficeRouter(pool: Pool): Router {
  const router = Router();

  router.use((req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();
    res.on('finish', () => {
      const line = `[onlyoffice] ${req.method} ${req.originalUrl.split('?')[0]} -> ${res.statusCode} ${Date.now() - start}ms`;
      console.log(line);
      try {
        fs.appendFileSync('/tmp/oo-ipm.log', `${new Date().toISOString()} ${line}\n`);
      } catch {
        /* ignore */
      }
    });
    next();
  });

  // GET /api/v1/onlyoffice/status
  router.get('/status', (_req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: { enabled: true, url: ooUrl() } });
  });

  // POST /api/v1/onlyoffice/config — build the signed editor config.
  router.post('/config', async (req: Request, res: Response, next: NextFunction) => {
    try {
      await new Promise<void>((resolve, reject) => {
        requireAuthSafe(pool)(req, res, (err: unknown) => (err ? reject(err) : resolve()));
      });
      const { fileId, password } = req.body || {};
      if (!fileId || typeof fileId !== 'string') throw new AppError(400, 400, '缺少文件 ID');

      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [fileId],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持在线编辑');

      const user = (req as any).user;
      if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');

      const ext = (String(row.original_name).split('.').pop() || '').toLowerCase();
      if (!OO_EDITABLE_EXTS.has(ext)) throw new AppError(400, 400, '该文件类型不支持 ONLYOFFICE 编辑');

      // Password-protected files cannot be re-wrapped during save (no password
      // on the callback), so they open in read-only mode.
      const writable = canWrite(user, row) && !row.has_password;
      if (row.has_password) {
        try {
          fileKeyFor(row, password);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }

      const key = `${String(row.id).replace(/-/g, '')}_v${Number(row.edit_version) || 0}`;
      const base = ooPublicBase(req);
      const fileToken = signJwt(
        { fid: String(row.id), pwd: row.has_password ? password || undefined : undefined },
        600,
      );

      const config = {
        document: {
          fileType: ext,
          key,
          title: String(row.original_name),
          url: `${base}/api/v1/onlyoffice/file?t=${fileToken}`,
          permissions: { edit: writable },
        },
        documentType: ooDocType(ext),
        editorConfig: {
          callbackUrl: `${base}/api/v1/onlyoffice/callback`,
          lang: 'zh-CN',
          mode: writable ? 'edit' : 'view',
          user: {
            id: user?.user_id || 'api-key',
            name: user?.username ? String(user.username) : process.env.API_KEY_NAME || 'API',
          },
        },
      };

      res.json({
        code: 200,
        message: 'success',
        data: {
          dsUrl: ooUrl(),
          mode: writable ? 'edit' : 'view',
          config,
          token: signJwt(config as unknown as Record<string, unknown>, 3600),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/onlyoffice/file?t=<jwt> — decrypted document for the DS.
  router.get('/file', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const payload = verifyJwt(String(req.query.t || ''));
      if (!payload || !payload.fid) throw new AppError(403, 403, '令牌无效或已过期');
      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [payload.fid],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.has_password) {
        try {
          fileKeyFor(row, payload.pwd as string | undefined);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }
      const decipher = decryptStream(row, payload.pwd as string | undefined);
      const readStream = fs.createReadStream(path.resolve(UPLOAD_DIR, row.stored_path));
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.original_name)}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      readStream.on('error', (e) => {
        if (!res.headersSent) next(e);
        else res.end();
      });
      decipher.on('error', (e) => {
        if (!res.headersSent) next(e);
        else res.end();
      });
      res.on('error', () => {});
      readStream.pipe(decipher).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/onlyoffice/callback — DS reports save status; store new version.
  router.post('/callback', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body || {}) as Record<string, any>;
      const auth = req.headers.authorization || '';
      if (auth.startsWith('Bearer ')) {
        if (!verifyJwt(auth.slice(7))) throw new AppError(403, 403, '回调签名无效');
      } else if (typeof body.token === 'string' && body.token) {
        if (!verifyJwt(body.token)) throw new AppError(403, 403, '回调签名无效');
      }

      const status = Number(body.status);
      if (status === 2 || status === 6) {
        const dlUrl = String(body.url || '');
        if (!dlUrl) throw new AppError(400, 400, '回调缺少下载地址');
        const userIds: unknown[] = Array.isArray(body.users) ? body.users : [];

        const rowResult = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [
          String(body.key || '').split('_v')[0],
        ]);
        if (rowResult.rows.length === 0) throw new AppError(404, 404, '文件不存在');
        const row = rowResult.rows[0];

        const download = await fetch(dlUrl, {
          signal: AbortSignal.timeout(120000),
          headers: { 'user-agent': 'Mozilla/5.0 (ip-manager onlyoffice callback)' },
        });
        if (!download.ok) throw new AppError(502, 502, `ONLYOFFICE 下载失败 (${download.status})`);
        const buf = Buffer.from(await download.arrayBuffer());
        if (buf.length > OO_DOWNLOAD_CAP) throw new AppError(413, 413, '文档过大');

        const editorIdRaw = String(userIds[0] || '');
        const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        let editorId: string | null = uuidRe.test(editorIdRaw) ? editorIdRaw : null;
        let editorName = editorIdRaw || 'ONLYOFFICE';
        if (editorId) {
          const editorCheck = await pool.query('SELECT username FROM users WHERE id = $1 AND is_active = true', [
            editorId,
          ]);
          if (editorCheck.rows.length === 0) {
            editorId = null;
          } else {
            editorName = String(editorCheck.rows[0].username);
          }
        }

        const nextVersion = (Number(row.edit_version) || 0) + 1;
        const vdir = path.join(VERSIONS_DIR(), String(row.id));
        fs.mkdirSync(vdir, { recursive: true });
        fs.writeFileSync(path.join(vdir, `${nextVersion}.content`), buf);

        // Attribution: diff against the latest snapshot when both sides are text,
        // otherwise stamp every line as changed by this editor.
        let attribArr: { lineNo: number; editorId: string | null; editorName: string; version: number }[] = [];
        let changeLines = 0;
        try {
          const latestMeta = await pool.query(
            'SELECT version FROM file_versions WHERE file_id = $1 ORDER BY version DESC LIMIT 1',
            [String(row.id)],
          );
          if (latestMeta.rows.length > 0) {
            const prev = readSnapshot(String(row.id), Number(latestMeta.rows[0].version));
            const oldLines = prev.split('\n');
            const newLines = buf.toString('utf8').split('\n');
            const oldAttrib = new Map<number, { editorId: string | null; editorName: string; version: number }>();
            const attribRows = await pool.query(
              'SELECT line_no, editor_id, editor_name, version FROM file_line_attrib WHERE file_id = $1',
              [String(row.id)],
            );
            for (const r of attribRows.rows) {
              oldAttrib.set(Number(r.line_no), {
                editorId: r.editor_id,
                editorName: r.editor_name,
                version: Number(r.version),
              });
            }
            const ops = lineDiff(oldLines, newLines);
            changeLines = ops.filter((o: DiffOp) => o.type !== 'keep').length;
            attribArr = buildAttrib(ops, oldAttrib).map((a) => ({
              ...a,
              editorId: a.editorName === '' ? editorId : a.editorId,
              editorName: a.editorName === '' ? editorName : a.editorName,
              version: a.editorName === '' ? nextVersion : a.version,
            }));
          }
        } catch {
          attribArr = [];
        }
        if (attribArr.length === 0) {
          const lines = buf.toString('utf8').split('\n');
          attribArr = lines.map((_l, idx) => ({ lineNo: idx, editorId, editorName, version: nextVersion }));
          changeLines = lines.length;
        }

        // Fresh random key (these files have no password by construction).
        const fileKey = crypto.randomBytes(AES_KEY_LEN);
        const iv = crypto.randomBytes(AES_IV_LEN);
        const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
        const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
        const tag = cipher.getAuthTag();
        const encMeta = JSON.stringify({
          method: 'aes-256-gcm',
          iv: iv.toString('hex'),
          key: fileKey.toString('hex'),
          salt: null,
          hasPassword: false,
          tag: tag.toString('hex'),
        });
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

        await pool.query(
          'UPDATE files SET sha256 = $1, size = $2, has_password = false, encrypted_key = $3, edit_version = $4, created_at = created_at WHERE id = $5',
          [sha256, buf.length, encMeta, nextVersion, String(row.id)],
        );
        fs.writeFileSync(path.resolve(UPLOAD_DIR, row.stored_path), enc);
        await pool.query(
          `INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
           VALUES ($1, $2, $3, $4, 'edit', $5, $6, $7, $8::jsonb)`,
          [
            String(row.id),
            nextVersion,
            editorId,
            editorName,
            changeLines,
            Number(row.edit_version) || 0,
            sha256,
            JSON.stringify(attribArr),
          ],
        );
        await pool.query('DELETE FROM file_line_attrib WHERE file_id = $1', [String(row.id)]);
        if (attribArr.length > 0) {
          await pool.query(
            `INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
            SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
            [String(row.id), JSON.stringify(attribArr)],
          );
        }
      }

      res.json({ error: 0 });
    } catch (err) {
      console.error('ONLYOFFICE callback error:', (err as Error).message);
      res.status(500).json({ error: 1 });
    }
  });

  return router;
}
