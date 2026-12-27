import type { Readable } from 'stream';
import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import http from 'http';
import https from 'https';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AppError } from '../middleware/errorHandler';
import { extractToken, validateToken } from '../middleware/auth';
import { BaiduNetdisk, NETDISK_UA } from '../lib/baidu_netdisk';

// Lightweight request log (debug aid) — mirrored to /tmp/ipm-baidu.log
function logPan(req: Request, res: Response, label: string, ms: number, extra = '') {
  try {
    const line = `${new Date().toISOString()} ${req.method} ${(req.originalUrl || req.url).slice(0, 80)} ${label} ${ms}ms ${extra}\n`;
    fs.appendFileSync('/tmp/ipm-baidu.log', line);
  } catch {
    /* ignore */
  }
}
function timing(router: Router) {
  router.use((req: Request, res: Response, next: NextFunction) => {
    const t0 = Date.now();
    const origJson = res.json.bind(res);
    (res as any).json = (body: unknown) => {
      const b = body as { code?: number } | null;
      if (b && typeof b === 'object' && b.code !== undefined && b.code !== 200) {
        logPan(req, res, String(b.code), Date.now() - t0, JSON.stringify(b).slice(0, 200));
      }
      (res as any)._panLogged = true;
      return origJson(body);
    };
    res.on('finish', () => {
      if (!(res as any)._panLogged) logPan(req, res, String(res.statusCode), Date.now() - t0);
    });
    next();
  });
}

/**
 * Baidu Netdisk (百度网盘) integration.
 * Personal per-user account: BDUSS/STOKEN cookies are stored per user and
 * every call goes through the server (cookie / netdisk UA never reach the
 * browser). Files inside the pan can be browsed, downloaded (streamed) and
 * shared via pan share links. No preview/edit/encrypt/checksum features.
 */

interface PanRow {
  user_id: string;
  bduss: string;
  stoken: string | null;
  uk: string | null;
  username: string | null;
  updated_at?: string;
}

async function loadAccount(pool: Pool, userId: string): Promise<PanRow | null> {
  const r = await pool.query(`SELECT user_id, bduss, stoken, uk, username FROM baidu_pan_accounts WHERE user_id = $1`, [
    userId,
  ]);
  return r.rows.length > 0 ? (r.rows[0] as PanRow) : null;
}

function makePan(account?: PanRow | null): BaiduNetdisk {
  const cred: Record<string, string> = {};
  if (account) {
    cred.bduss = account.bduss;
    if (account.stoken) cred.stoken = account.stoken;
    if (account.uk) cred.uk = account.uk;
  }
  return new BaiduNetdisk(cred, { timeout: 90000, debug: '/tmp/ipm-baidu.log' });
}

function requireUser(req: Request): string {
  const user = (req as any).user as { user_id?: string } | undefined;
  if (!user?.user_id) throw new AppError(400, 400, '百度网盘仅支持登录账号使用（API Key 不可用）');
  return user.user_id;
}

function parseCookies(cookies: string | undefined, bduss?: string, stoken?: string): PanRow | null {
  if (cookies) {
    const map: Record<string, string> = {};
    for (const pair of cookies.split(';')) {
      const i = pair.indexOf('=');
      if (i > 0) map[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
    if (!map.BDUSS) return null;
    return { user_id: '', bduss: map.BDUSS, stoken: map.STOKEN || null, uk: map.uk || null, username: null };
  }
  if (bduss) return { user_id: '', bduss, stoken: stoken || null, uk: null, username: null };
  return null;
}

function panErrno(e: unknown): { code: number; message: string } {
  const msg = (e as Error).message || '未知错误';
  const m = /errno=(-?\d+)/.exec(msg);
  const errno = m ? Number(m[1]) : null;
  // IMPORTANT: never emit HTTP 401 here — the client treats 401 as "session
  // expired" and force-logs the user out. A stale Baidu cookie must only
  // surface as an in-page error, not a logout.
  if (errno === -6) return { code: 400, message: '百度网盘登录已失效，请重新登录' };
  if (errno !== null) return { code: 400, message: `百度网盘接口错误 (errno=${errno})` };
  return { code: 502, message: msg };
}

// In-memory QR login sessions per sign (each bound to one user).
const qrSessions = new Map<string, { userId: string; startedAt: number }>();
const QR_TTL_MS = 5 * 60 * 1000;

// Per-user quota cache so /status always answers instantly (quota refresh in background).
const quotaCache = new Map<string, { quota: Record<string, number> | null; at: number }>();
const QUOTA_TTL_MS = 60 * 1000;
function getCachedQuota(userId: string): Record<string, number> | null | undefined {
  const hit = quotaCache.get(userId);
  if (!hit) return undefined;
  if (Date.now() - hit.at > QUOTA_TTL_MS) return undefined;
  return hit.quota;
}
async function refreshQuota(pool: Pool, userId: string, account: PanRow): Promise<void> {
  try {
    const pan = makePan(account);
    const q = (await pan.quota()) as { total?: number; used?: number; free?: number };
    quotaCache.set(userId, {
      quota: { total: Number(q.total) || 0, used: Number(q.used) || 0, free: Number(q.free) || 0 },
      at: Date.now(),
    });
  } catch {
    quotaCache.set(userId, { quota: null, at: Date.now() });
  }
}
function invalidateQuota(userId: string): void {
  quotaCache.delete(userId);
}

// In-memory async download tasks. The (slow) Baidu dlink resolution is run in
// the background so the browser never blocks on a navigation that waits for the
// server's first byte. The client prepares a task, polls status, then triggers
// the streamed download once the dlink is cached.
interface DownloadTask {
  status: 'pending' | 'ready' | 'error';
  urls?: string[];
  error?: string;
  at: number;
}
const downloadTasks = new Map<string, DownloadTask>();

export function createBaiduPanRouter(pool: Pool): Router {
  const router = Router();
  timing(router);

  // GET /status — is the current user connected?
  router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const account = await loadAccount(pool, userId);
      if (!account) {
        res.json({ code: 200, message: 'success', data: { connected: false, username: null } });
        return;
      }
      let quota: Record<string, number> | null | undefined = getCachedQuota(userId);
      if (quota === undefined) {
        quota = null;
        void refreshQuota(pool, userId, account);
      }
      res.json({
        code: 200,
        message: 'success',
        data: {
          connected: true,
          username: account.username,
          updatedAt: account.updated_at,
          quota,
        },
      });
    } catch (e) {
      next(e);
    }
  });

  // POST /auth — validate cookies and store the account.
  router.post('/auth', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const body = (req.body || {}) as { cookies?: string; bduss?: string; stoken?: string };
      const parsed = parseCookies(body.cookies, body.bduss, body.stoken);
      if (!parsed) throw new AppError(400, 400, '缺少 BDUSS（请从浏览器复制 Cookie 或 BDUSS 值）');
      const pan = makePan(parsed);
      const quota = (await pan.quota()) as { total?: number; used?: number; free?: number; errno?: number };
      if (quota.errno !== undefined && Number(quota.errno) !== 0) {
        throw new AppError(400, 400, `百度网盘校验失败 (errno=${quota.errno})`);
      }
      await pool.query(
        `INSERT INTO baidu_pan_accounts (user_id, bduss, stoken, uk, username)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id) DO UPDATE SET bduss = EXCLUDED.bduss, stoken = EXCLUDED.stoken, uk = EXCLUDED.uk, updated_at = NOW()`,
        [userId, parsed.bduss, parsed.stoken, parsed.uk, null],
      );
      invalidateQuota(userId);
      res.json({
        code: 200,
        message: 'success',
        data: {
          connected: true,
          quota: { total: Number(quota.total) || 0, used: Number(quota.used) || 0, free: Number(quota.free) || 0 },
        },
      });
    } catch (e) {
      next(e instanceof AppError ? e : new AppError(panErrno(e).code, 400, panErrno(e).message));
    }
  });

  // DELETE /auth — disconnect.
  router.delete('/auth', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      await pool.query('DELETE FROM baidu_pan_accounts WHERE user_id = $1', [userId]);
      invalidateQuota(userId);
      res.json({ code: 200, message: 'success', data: null });
    } catch (e) {
      next(e);
    }
  });

  // GET /list?dir=&page=
  router.get('/list', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const account = await loadAccount(pool, userId);
      if (!account) throw new AppError(400, 400, '尚未连接百度网盘');
      const dir = String(req.query.dir || '/');
      const page = Math.max(1, Number(req.query.page) || 1);
      const pan = makePan(account);
      const list = await pan.list(dir, { num: 100, page });
      res.json({
        code: 200,
        message: 'success',
        data: {
          dir,
          list: (list || []).map((f: Record<string, unknown>) => ({
            name: f.server_filename,
            path: f.path,
            isdir: !!f.isdir,
            size: Number(f.size) || 0,
            mtime: Number(f.mtime) || 0,
            ctime: Number(f.ctime) || 0,
            md5: f.md5 || null,
            fs_id: f.fs_id,
          })),
        },
      });
    } catch (e) {
      if (e instanceof AppError) next(e);
      else {
        const pe = panErrno(e);
        next(new AppError(pe.code, 400, pe.message));
      }
    }
  });

  // Note: GET /download is implemented in createBaiduPanDownloadRouter() and
  // mounted in server.ts before the global auth chain, so <a href> downloads
  // can authenticate via ?t= (plain navigation carries no Authorization header).

  // POST /share — create a pan share link.
  router.post('/share', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const account = await loadAccount(pool, userId);
      if (!account) throw new AppError(400, 400, '尚未连接百度网盘');
      const body = (req.body || {}) as { path?: string; password?: string; period?: number };
      if (!body.path) throw new AppError(400, 400, '缺少分享路径');
      const pan = makePan(account);
      const result = await pan.shareCreate([String(body.path)], {
        password: String(body.password || ''),
        period: Number(body.period) || 7,
      });
      if (Number(result.errno) !== 0) throw new AppError(400, 400, `分享失败 (errno=${result.errno})`);
      res.json({
        code: 200,
        message: 'success',
        data: { shareid: Number(result.shareid), link: result.link || '', pwd: result.pwd || '' },
      });
    } catch (e) {
      if (e instanceof AppError) next(e);
      else {
        const pe = panErrno(e);
        next(new AppError(pe.code, 400, pe.message));
      }
    }
  });

  // GET /share — list the user's share records.
  router.get('/share', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const account = await loadAccount(pool, userId);
      if (!account) throw new AppError(400, 400, '尚未连接百度网盘');
      const pan = makePan(account);
      const result = await pan.listShares({});
      if (Number((result as Record<string, unknown>).errno) !== 0) {
        throw new AppError(400, 400, `获取分享列表失败 (errno=${(result as Record<string, unknown>).errno})`);
      }
      const records = ((result as Record<string, unknown>).list as Record<string, unknown>[]) || [];
      res.json({
        code: 200,
        message: 'success',
        data: {
          list: records.map((r: Record<string, unknown>) => ({
            shareid: r.share_id,
            title: r.shortlink,
            link: r.shortlink,
            pwd: r.pwd || '',
            status: r.status,
            ctime: Number(r.ctime) || 0,
          })),
        },
      });
    } catch (e) {
      if (e instanceof AppError) next(e);
      else {
        const pe = panErrno(e);
        next(new AppError(pe.code, 400, pe.message));
      }
    }
  });

  // DELETE /share?shareid=
  router.delete('/share', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const account = await loadAccount(pool, userId);
      if (!account) throw new AppError(400, 400, '尚未连接百度网盘');
      const shareid = Number(req.query.shareid);
      if (!shareid) throw new AppError(400, 400, '缺少 shareid');
      const pan = makePan(account);
      await pan.shareCancel([shareid]);
      res.json({ code: 200, message: 'success', data: null });
    } catch (e) {
      if (e instanceof AppError) next(e);
      else {
        const pe = panErrno(e);
        next(new AppError(pe.code, 400, pe.message));
      }
    }
  });

  // GET /qr/start — fetch a fresh QR login ticket.
  router.post('/qr/start', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const pan = makePan();
      const qr = await pan.getQrCode();
      qrSessions.set(qr.sign, { userId, startedAt: Date.now() });
      res.json({ code: 200, message: 'success', data: { sign: qr.sign, img: qr.img } });
    } catch (e) {
      next(new AppError(502, 400, `获取二维码失败: ${(e as Error).message}`));
    }
  });

  // GET /qr/status?sign= — poll the QR state; on success persists the account.
  router.get('/qr/status', async (req: Request, res: Response, next: NextFunction) => {
    let userId = '';
    try {
      userId = requireUser(req);
      const sign = String(req.query.sign || '');
      const sess = qrSessions.get(sign);
      if (!sess || sess.userId !== userId) throw new AppError(400, 400, '二维码不存在或不属于当前账号');
      if (Date.now() - sess.startedAt > QR_TTL_MS) {
        qrSessions.delete(sign);
        throw new AppError(400, 400, '二维码已过期，请刷新');
      }
      const pan = makePan();
      const { cookies } = await pan.pollForLogin(sign, {
        intervalMs: 1000,
        timeoutMs: 5000, // one short poll; the client keeps polling
      });
      qrSessions.delete(sign);
      if (!cookies.BDUSS) {
        res.json({ code: 200, message: 'success', data: { state: 'waiting', connected: false } });
        return;
      }
      await pool.query(
        `INSERT INTO baidu_pan_accounts (user_id, bduss, stoken, uk, username)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id) DO UPDATE SET bduss = EXCLUDED.bduss, stoken = EXCLUDED.stoken, uk = EXCLUDED.uk, updated_at = NOW()`,
        [userId, cookies.BDUSS, cookies.STOKEN || null, cookies.uk || null, null],
      );
      invalidateQuota(userId);
      res.json({ code: 200, message: 'success', data: { state: 'ok', connected: true } });
    } catch (e) {
      if (e instanceof AppError) {
        if (e.message.includes('二维码已过期') || e.message.includes('不存在')) {
          // A concurrent poll already consumed this sign; if the login went through,
          // report success so the client stops polling.
          const { rows } = await pool.query('SELECT 1 FROM baidu_pan_accounts WHERE user_id = $1', [userId]);
          if (rows.length > 0) {
            res.json({ code: 200, message: 'success', data: { state: 'ok', connected: true } });
            return;
          }
          next(e);
          return;
        }
        next(e);
        return;
      }
      const msg = (e as Error).message || '';
      if (msg.includes('扫码登录超时')) {
        // still waiting for the user to scan — nothing bad happened
        res.json({ code: 200, message: 'success', data: { state: 'waiting', connected: false } });
        return;
      }
      if (/二维码|qrcode|超时|取消|失效|errno=1|errno=-3/.test(msg)) {
        next(new AppError(400, 400, msg));
      } else {
        next(e);
      }
    }
  });

  // POST /download-prepare — resolve the (slow) Baidu dlink in the background
  // and return a task id immediately. The client polls /download-prepare/status
  // and then hits GET /download?taskId= once the link is cached.
  router.post('/download-prepare', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const account = await loadAccount(pool, userId);
      if (!account) throw new AppError(400, 400, '尚未连接百度网盘');
      const p = String(req.body?.path || '');
      if (!p) throw new AppError(400, 400, '缺少下载路径');
      const taskId = crypto.randomUUID();
      downloadTasks.set(taskId, { status: 'pending', at: Date.now() });
      (async () => {
        try {
          const pan = makePan(account);
          let urls: string[] = [];
          try {
            urls = (await pan.locateDownload(p)) as string[];
          } catch {
            /* fall through to dlink */
          }
          if (!urls.length) {
            const meta = (await pan.meta(p).catch(() => [])) as any[];
            const fi = (Array.isArray(meta) ? meta : []).find((x: any) => !x.isdir);
            if (fi) {
              const dl = (await pan.getDlink([Number(fi.fs_id)]).catch(() => [])) as any[];
              urls = (dl || []).map((d: any) => d.dlink).filter(Boolean);
            }
          }
          if (!urls.length) {
            downloadTasks.set(taskId, { status: 'error', error: '无法解析下载地址', at: Date.now() });
            return;
          }
          downloadTasks.set(taskId, { status: 'ready', urls, at: Date.now() });
        } catch (e: any) {
          downloadTasks.set(taskId, { status: 'error', error: (e && e.message) || '解析失败', at: Date.now() });
        }
      })();
      res.json({ code: 200, message: 'success', data: { taskId } });
    } catch (e) {
      next(e);
    }
  });

  // GET /download-prepare/status?taskId=
  router.get('/download-prepare/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = String(req.query.taskId || '');
      const t = downloadTasks.get(taskId);
      if (!t) {
        res.json({ code: 200, message: 'success', data: { status: 'notfound' } });
        return;
      }
      res.json({ code: 200, message: 'success', data: { status: t.status, error: t.error || null } });
    } catch (e) {
      next(e);
    }
  });

  return router;
}

/**
 * Shared stream implementation for GET /api/v1/baidupan/download.
 */
async function downloadPanFile(pool: Pool, req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = requireUser(req);
    const account = await loadAccount(pool, userId);
    if (!account) throw new AppError(400, 400, '尚未连接百度网盘');
    const p = String(req.query.path || '');
    if (!p) throw new AppError(400, 400, '缺少下载路径');

    const taskId = String(req.query.taskId || '');
    const task = downloadTasks.get(taskId);
    const cachedUrls: string[] | null = task && task.status === 'ready' && Array.isArray(task.urls) ? task.urls : null;

    const name = decodeURIComponent(p.split('/').pop() || 'download');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);

    const pan = makePan(account);

    // The locatedownload (PCS) signature needs the REAL uid; without it the
    // CDN rejects the link with 403. Fetch and persist the account's uk once.
    if (!pan._uid() && typeof (pan as any).getUk === 'function') {
      const uk = await (pan as any).getUk().catch(() => null);
      if (uk) {
        pool.query('UPDATE baidu_pan_accounts SET uk = $1 WHERE user_id = $2', [String(uk), userId]).catch(() => {});
        logPan(req, res, 'DL-UK', 0, `fetched uk=${String(uk).slice(0, 8)}`);
      }
    }

    // Fetch metadata once (used for the file size and the web-dlink fallback).
    const fileMeta = await pan.meta(p).catch(() => []);
    const fileItem = (Array.isArray(fileMeta) ? fileMeta : []).find((x: Record<string, unknown>) => !x.isdir);
    const fileSize = Number(fileItem?.size);

    // Baidu's CDN only serves SMALL bounded Range requests on locatedownload
    // links: no Range, an open-ended "bytes=0-", or a range larger than 4MB
    // all get 403/31326 (verified empirically). Baidu's own client
    // (BaiduPCS-Go 4.0.1) works around this by pulling sequential 4MB blocks
    // over N parallel connections and reassembling in order — mirror that
    // here: prefetch up to MAX_PARALLEL chunks concurrently, pipe them to the
    // client strictly in order, and cycle through candidate CDN nodes.
    const CHUNK_SIZE = 4 * 1024 * 1024;
    // 218's datacenter IP is throttled by Baidu's CDN: >1 concurrent
    // connection stalls (headers 206, body never flows) and HTTP is blocked.
    // Measured ceiling: single connection 54-80KB/s depending on the edge
    // node (best: xafj-cm10-2). More parallelism only adds stall risk.
    const MAX_PARALLEL = 2;

    const clientRange = req.headers.range;
    let offset = 0;
    let endEx = 0;
    let partial = false;
    const m = clientRange && /^bytes=(\d*)-(\d*)$/.exec(String(clientRange));
    if (m) {
      partial = true;
      const a = m[1] === '' ? undefined : Number(m[1]);
      const b = m[2] === '' ? undefined : Number(m[2]);
      if (a !== undefined) offset = a;
      else if (b !== undefined && fileSize > 0) offset = Math.max(0, fileSize - b); // suffix range
      endEx = (b !== undefined ? b : fileSize > 0 ? fileSize - 1 : offset) + 1;
      if (fileSize > 0) endEx = Math.min(endEx, fileSize);
    } else {
      endEx = fileSize > 0 ? fileSize : 0;
    }

    const validWindow = endEx > offset;
    if (validWindow && fileSize > 0) endEx = Math.min(endEx, fileSize);

    const streamUrl = (candidates: string[]): Promise<number> => {
      let started = false;
      let done = false;
      let failed = false;
      let resolveOut!: (v: number) => void;
      const out = new Promise<number>((r) => {
        resolveOut = r;
      });
      const settle = (v: number): void => {
        if (!done) {
          done = true;
          resolveOut(v);
        }
      };

      const ensureHeaders = (): void => {
        if (started) return;
        started = true;
        if (partial) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${offset}-${endEx - 1}/${fileSize || '*'}`);
        } else {
          res.status(200);
        }
        res.setHeader('Content-Length', String(endEx - offset));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Access-Control-Allow-Origin', '*');
      };

      const activeStreams = new Set<Readable>();
      const activeReqs = new Set<http.ClientRequest>();
      const keepAliveAgents = {
        http: new http.Agent({ keepAlive: true, maxSockets: MAX_PARALLEL }),
        https: new https.Agent({ keepAlive: true, maxSockets: MAX_PARALLEL }),
      };
      const abortAll = (): void => {
        failed = true;
        for (const s of activeStreams) s.destroy();
        for (const r of activeReqs) r.destroy();
      };
      res.on('error', abortAll);
      res.on('close', abortAll);

      // Fetch one chunk range from a URL (following redirects); resolves with
      // the final status and, on success, the response stream.
      const fetchChunk = (cu: string, hdrs: Record<string, string>): Promise<{ status: number; stream?: Readable }> =>
        new Promise((ok, fail) => {
          const go = (url: string, redirects: number): void => {
            const t = new URL(url);
            const mod = t.protocol === 'https:' ? https : http;
            const req = mod.get(
              t,
              {
                headers: hdrs,
                timeout: 60000,
                agent: t.protocol === 'https:' ? keepAliveAgents.https : keepAliveAgents.http,
              },
              (ures) => {
                if (
                  ures.statusCode &&
                  ures.statusCode >= 300 &&
                  ures.statusCode < 400 &&
                  ures.headers.location &&
                  redirects < 5
                ) {
                  ures.resume();
                  go(ures.headers.location as string, redirects + 1);
                  return;
                }
                activeReqs.delete(req);
                const status = ures.statusCode || 200;
                if (status >= 400) {
                  ures.resume();
                  ok({ status });
                  return;
                }
                activeStreams.add(ures);
                ures.on('close', () => activeStreams.delete(ures));
                ok({ status, stream: ures });
              },
            );
            activeReqs.add(req);
            req.on('timeout', () => req.destroy(new Error('timeout')));
            req.on('error', (e) => {
              activeReqs.delete(req);
              fail(e);
            });
          };
          go(cu, 0);
        });

      // Fetch chunk seq with CDN rotation: skip candidates that 403/error.
      const fetchChunkAt = async (seq: number): Promise<{ status: number; stream?: Readable }> => {
        const pos = offset + seq * CHUNK_SIZE;
        const chunkEnd = Math.min(pos + CHUNK_SIZE, endEx) - 1;
        const hdrs: Record<string, string> = { 'User-Agent': NETDISK_UA, Range: `bytes=${pos}-${chunkEnd}` };
        for (let ci = 0; ci < candidates.length; ci++) {
          try {
            const r = await fetchChunk(candidates[ci], hdrs);
            if (r.status >= 400 || !r.stream) {
              logPan(req, res, 'DL-RELAY', 0, `skip ${r.status} ${candidates[ci].slice(0, 80)}`);
              continue;
            }
            return r;
          } catch (e) {
            logPan(req, res, 'DL-RELAY', 0, `chunk err ${String((e as Error).message).slice(0, 60)}`);
          }
        }
        return { status: 502 };
      };

      const totalChunks = Math.max(0, Math.ceil((endEx - offset) / CHUNK_SIZE));
      const chunkResults: Array<Promise<{ status: number; stream?: Readable }> | null> = new Array(totalChunks).fill(
        null,
      );
      let nextChunk = 0;
      let inFlight = 0;
      let writeLoopDone = false;

      // Keep up to MAX_PARALLEL chunk fetches running until the window is done.
      const pump = (): void => {
        if (writeLoopDone || failed) return;
        while (inFlight < MAX_PARALLEL && nextChunk < totalChunks) {
          const seq = nextChunk;
          nextChunk++;
          inFlight++;
          chunkResults[seq] = fetchChunkAt(seq).finally(() => {
            inFlight--;
            pump();
          });
        }
      };

      // Deliver chunks strictly in order; each fetched chunk is piped out as
      // it becomes available, so parallel prefetch never reorders bytes.
      const writeLoop = async (): Promise<void> => {
        for (let seq = 0; seq < totalChunks; seq++) {
          const entry = chunkResults[seq];
          if (!entry) {
            writeLoopDone = true;
            abortAll();
            settle(502);
            return;
          }
          const r = await entry;
          chunkResults[seq] = null;
          if (r.status >= 400 || !r.stream) {
            writeLoopDone = true;
            if (started) res.destroy();
            else res.status(502).end();
            abortAll();
            settle(502);
            return;
          }
          ensureHeaders();
          await new Promise<void>((okRes) => {
            const stream = r.stream as Readable;
            let settled = false;
            const settleOnce = (): void => {
              if (!settled) {
                settled = true;
                okRes();
              }
            };
            stream.on('end', settleOnce);
            stream.on('error', () => {
              abortAll();
              res.destroy();
              settle(502);
              settleOnce();
            });
            stream.on('close', settleOnce);
            stream.pipe(res, { end: false });
          });
        }
        writeLoopDone = true;
        if (!failed && started) res.end();
        settle(200);
      };

      if (!validWindow) {
        res.status(416).end();
        settle(416);
      } else {
        pump();
        void writeLoop();
      }
      return out;
    };

    // Use a cached dlink from a prepared async task when available so the
    // streamed response starts immediately without re-resolving.
    let urls: string[] = [];
    let usedCache = false;
    if (cachedUrls && cachedUrls.length) {
      urls = cachedUrls;
      usedCache = true;
      logPan(req, res, 'DL-TASK', 0, `cached n=${urls.length}`);
    } else {
      // 1st try: locatedownload (PCS, works without STOKEN).
      try {
        urls = await pan.locateDownload(p);
        logPan(req, res, 'DL-LOCATE', 0, `ok n=${urls.length}`);
      } catch (e) {
        logPan(req, res, 'DL-LOCATE', 0, `fail: ${(e as Error).message.slice(0, 120)}`);
      }
    }
    let status: number | null = null;
    if (urls.length) {
      status = await streamUrl(urls).catch(() => 502);
      logPan(req, res, 'DL-RELAY', 0, `locate status=${status} url=${urls[0].slice(0, 100)}`);
    }
    // 2nd try: web dlink (browser flow: STOKEN + sign) when locate failed or
    // its CDN rejected the link.
    if (status === null || status >= 400) {
      if (usedCache) {
        throw new AppError(502, 502, '百度网盘下载失败(缓存链接失效)');
      }
      if (!fileItem) throw new AppError(404, 404, '文件不存在');
      const dlinks = await pan.getDlink([Number(fileItem.fs_id)]);
      const webUrls = (dlinks || []).map((d: { dlink: string }) => d.dlink);
      logPan(req, res, 'DL-DLINK', 0, `n=${webUrls.length} host=${webUrls[0] ? new URL(webUrls[0]).host : '-'}`);
      if (!webUrls.length) throw new AppError(502, 502, '无法解析下载地址');
      const st2 = await streamUrl(webUrls).catch(() => 502);
      logPan(req, res, 'DL-RELAY', 0, `web status=${st2} url=${webUrls[0].slice(0, 100)}`);
      if (st2 >= 400) throw new AppError(502, 502, `百度网盘下载失败 (${st2})`);
    }
  } catch (e) {
    if (e instanceof AppError) {
      if (!res.headersSent) next(e);
    } else {
      next(new AppError(panErrno(e).code, 400, panErrno(e).message));
    }
  }
}

/**
 * Standalone download router mounted OUTSIDE the global requireAuth chain so
 * <a href> downloads can authenticate with ?t=<token> (a plain navigation has
 * no Authorization header). Header auth still works for API callers.
 */
export function createBaiduPanDownloadRouter(pool: Pool): Router {
  const router = Router();
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = extractToken(req);
      logPan(req, res, 'DL-AUTH', 0, `token=${token ? token.slice(0, 12) + '...' : '(none)'}`);
      if (!token) throw new AppError(401, 401, '缺少登录令牌');
      const { rows } = await pool.query(
        `SELECT s.user_id FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = $1 AND (s.expires_at IS NULL OR s.expires_at > NOW()) AND u.is_active = true`,
        [token],
      );
      if (rows.length > 0) {
        (req as any).user = { user_id: rows[0].user_id };
      } else if (await validateToken(pool, token)) {
        throw new AppError(400, 400, '百度网盘仅支持登录账号使用（API Key 不可用）');
      } else {
        throw new AppError(401, 401, '缺少登录令牌');
      }
    } catch (e) {
      if (e instanceof AppError && [400, 401].includes(e.statusCode)) return next(e);
      return next(new AppError(401, 401, '缺少登录令牌'));
    }
    await downloadPanFile(pool, req, res, next);
  });
  return router;
}
