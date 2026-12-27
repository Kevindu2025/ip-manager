import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import net from 'net';
import { exec } from 'child_process';
import { validate } from '../middleware/validate';
import { AppError } from '../middleware/errorHandler';

function canAccess(user: any, row: any, requireWrite = false): boolean {
  if (user?.role === 'sudo') return true;
  if (!user) return false;
  if (row.owner_id === user.user_id) return true;
  if (requireWrite) return false;
  if (row.visibility === 'everyone') return true;
  if (row.visibility === 'specific_users') {
    const vt: string[] = typeof row.visible_to === 'string' ? JSON.parse(row.visible_to) : row.visible_to || [];
    return vt.includes(user.user_id);
  }
  return false;
}

function visibilityWhere(user: any, params: unknown[], startIdx: number): { clause: string; idx: number } {
  if (user?.role === 'sudo') return { clause: '', idx: startIdx };
  let idx = startIdx;
  const uid = user?.user_id;
  if (uid) {
    const parts: string[] = [];
    parts.push(`(owner_id = $${idx}::uuid)`);
    params.push(uid);
    idx++;
    parts.push(`(visibility = 'everyone')`);
    parts.push(`(visibility = 'specific_users' AND visible_to @> to_jsonb($${idx}::text)::jsonb)`);
    params.push(uid);
    idx++;
    return { clause: ` AND (${parts.join(' OR ')})`, idx };
  }
  return { clause: ` AND (visibility = 'everyone')`, idx };
}

export default function hostsRouter(pool: Pool): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = parseInt(req.query.page as string) || 1;
      const pageSize = parseInt(req.query.pageSize as string) || 20;
      const search = (req.query.search as string) || '';
      const status = (req.query.status as string) || '';
      const offset = (page - 1) * pageSize;
      const user = (req as any).user;

      let where = 'WHERE deleted_at IS NULL';
      const params: unknown[] = [];
      let paramIndex = 1;

      if (search) {
        where += ` AND (ip ILIKE $${paramIndex} OR name ILIKE $${paramIndex})`;
        params.push(`%${search}%`);
        paramIndex++;
      }

      if (status) {
        where += ` AND status = $${paramIndex}`;
        params.push(status);
        paramIndex++;
      }

      const tagFilter = (req.query.tags as string) || '';
      if (tagFilter) {
        const tagArr = tagFilter
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        if (tagArr.length > 0) {
          where += ` AND tags @> $${paramIndex}::jsonb`;
          params.push(JSON.stringify(tagArr));
          paramIndex++;
        }
      }

      // Visibility filter
      const vis = visibilityWhere(user, params, paramIndex);
      where += vis.clause;
      paramIndex = vis.idx;

      const countResult = await pool.query(`SELECT COUNT(*) FROM hosts ${where}`, params);
      const total = parseInt(countResult.rows[0].count, 10);

      params.push(pageSize);
      params.push(offset);
      const dataResult = await pool.query(
        `SELECT * FROM hosts ${where} ORDER BY created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
        params,
      );

      res.json({
        code: 200,
        message: 'success',
        data: dataResult.rows.map(mapHost),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query('SELECT * FROM hosts WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
      if (result.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      if (!canAccess((req as any).user, result.rows[0])) throw new AppError(403, 403, '没有权限查看此主机');
      res.json({ code: 200, message: 'success', data: mapHost(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/',
    validate([
      { field: 'ip', type: 'ip', required: true },
      { field: 'name', type: 'string', required: true },
    ]),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {
          name,
          ip,
          webuis,
          vms,
          hasVnc,
          sshPort,
          sshUsername,
          sshPassword,
          tags,
          visibility,
          visibleTo,
          sshPasswordMode,
        } = req.body;
        const user = (req as any).user;

        const result = await pool.query(
          `INSERT INTO hosts (name, ip, webuis, vms, has_vnc, ssh_port, ssh_username, ssh_password, tags, owner_id, visibility, visible_to, ssh_password_mode)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING *`,
          [
            name,
            ip,
            JSON.stringify(webuis || []),
            JSON.stringify(vms || []),
            hasVnc || false,
            sshPort || 22,
            sshUsername || 'root',
            sshPassword || null,
            JSON.stringify(tags || []),
            user?.user_id || null,
            visibility || 'everyone',
            JSON.stringify(visibleTo || []),
            sshPasswordMode || 'save',
          ],
        );

        res.status(201).json({ code: 200, message: 'success', data: mapHost(result.rows[0]) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const existing = await pool.query('SELECT * FROM hosts WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
      if (existing.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      if (!canAccess((req as any).user, existing.rows[0], true))
        throw new AppError(403, 403, '只有主机所有者或管理员可以修改');

      const fieldMap: Record<string, string> = {
        name: 'name',
        ip: 'ip',
        webuis: 'webuis',
        vms: 'vms',
        hasVnc: 'has_vnc',
        sshPort: 'ssh_port',
        sshUsername: 'ssh_username',
        sshPassword: 'ssh_password',
        tags: 'tags',
        visibility: 'visibility',
        sshPasswordMode: 'ssh_password_mode',
      };
      const jsonFields = new Set(['webuis', 'vms', 'tags', 'visible_to']);
      const sets: string[] = [];
      const params: unknown[] = [];
      let idx = 1;

      for (const [bodyKey, dbCol] of Object.entries(fieldMap)) {
        if (req.body[bodyKey] !== undefined) {
          sets.push(`${dbCol} = $${idx}`);
          params.push(jsonFields.has(bodyKey) ? JSON.stringify(req.body[bodyKey]) : req.body[bodyKey]);
          idx++;
        }
      }

      if (req.body.visibleTo !== undefined) {
        sets.push(`visible_to = $${idx}`);
        params.push(JSON.stringify(req.body.visibleTo));
        idx++;
      }

      if (sets.length === 0) {
        throw new AppError(400, 400, '没有要更新的字段');
      }

      sets.push(`updated_at = NOW()`);
      params.push(req.params.id);

      const result = await pool.query(
        `UPDATE hosts SET ${sets.join(', ')} WHERE id = $${idx} AND deleted_at IS NULL RETURNING *`,
        params,
      );

      res.json({ code: 200, message: 'success', data: mapHost(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id/ssh-auth', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const existing = await pool.query('SELECT * FROM hosts WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
      if (existing.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      if (!canAccess((req as any).user, existing.rows[0], true)) throw new AppError(403, 403, '没有权限');

      const { userId, mode } = req.body;
      if (!['prompt', 'auto'].includes(mode)) throw new AppError(400, 400, '模式取值无效');

      const currentMode: Record<string, string> =
        typeof existing.rows[0].ssh_auth_mode === 'string'
          ? JSON.parse(existing.rows[0].ssh_auth_mode)
          : existing.rows[0].ssh_auth_mode || {};

      if (mode === 'auto') {
        delete currentMode[userId];
      } else {
        currentMode[userId] = mode;
      }

      await pool.query('UPDATE hosts SET ssh_auth_mode = $1 WHERE id = $2', [
        JSON.stringify(currentMode),
        req.params.id,
      ]);
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const existing = await pool.query('SELECT * FROM hosts WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
      if (existing.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      if (!canAccess((req as any).user, existing.rows[0], true))
        throw new AppError(403, 403, '只有主机所有者或管理员可以删除');

      await pool.query('UPDATE hosts SET deleted_at = NOW() WHERE id = $1', [req.params.id]);
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/check', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query('SELECT * FROM hosts WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
      if (result.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      if (!canAccess((req as any).user, result.rows[0])) throw new AppError(403, 403, '没有权限');
      const host = result.rows[0];
      const ip: string = host.ip;
      const sshPort: number = host.ssh_port || 22;
      const webuis: { name: string; port: number }[] =
        typeof host.webuis === 'string' ? JSON.parse(host.webuis) : host.webuis || [];
      const vms: { name: string; ip: string; hasVnc?: boolean; vncPort?: number }[] =
        typeof host.vms === 'string' ? JSON.parse(host.vms) : host.vms || [];

      const pingCheck = (targetIp: string, timeoutMs = 3000): Promise<number> =>
        new Promise((resolve) => {
          const start = Date.now();
          exec(`ping -n 1 -w ${timeoutMs} ${targetIp}`, (err, stdout) => {
            if (
              err ||
              stdout.includes('无法访问') ||
              stdout.includes('Request timed out') ||
              stdout.includes('找不到主机')
            ) {
              resolve(-1);
              return;
            }
            const m = stdout.match(/时间[=<]\s*(\d+)/) || stdout.match(/time[=<]\s*(\d+)/i);
            if (m) {
              resolve(parseInt(m[1], 10));
            } else if (stdout.includes('TTL=') || stdout.includes('bytes=')) {
              resolve(Math.max(1, Date.now() - start));
            } else {
              resolve(-1);
            }
          });
        });

      const tcpCheck = (hostname: string, port: number, timeout = 3000): Promise<number> =>
        new Promise((resolve) => {
          const start = Date.now();
          const sock = new net.Socket();
          sock.setTimeout(timeout);
          sock.on('connect', () => {
            resolve(Date.now() - start);
            sock.destroy();
          });
          sock.on('error', () => {
            resolve(-1);
          });
          sock.on('timeout', () => {
            resolve(-1);
            sock.destroy();
          });
          sock.connect(port, hostname);
        });

      const [pingMs, sshMs, ...portResults] = await Promise.all([
        pingCheck(ip),
        tcpCheck(ip, sshPort),
        ...webuis.map((w) => tcpCheck(ip, w.port)),
        ...vms.filter((v) => v.hasVnc).map((v) => tcpCheck(v.ip, v.vncPort || 5900)),
      ]);

      const pingOk = pingMs >= 0;
      const sshOk = sshMs >= 0;
      const newStatus = pingOk ? 'online' : 'offline';
      await pool.query('UPDATE hosts SET status = $1, last_checked_at = NOW() WHERE id = $2', [newStatus, host.id]);

      const webuiPorts = webuis.map((_, i) => ({ name: webuis[i].name, reachable: portResults[i] >= 0 }));
      const vmOffset = webuis.length;
      const vmReachable = vms.map((v, i) => ({
        name: v.name,
        reachable: v.hasVnc ? portResults[vmOffset + i] >= 0 : false,
      }));

      await pool.query(
        `INSERT INTO activity_logs (action_type, target_type, target_id, details)
         VALUES ('host_check', 'host', $1, $2)`,
        [host.id, JSON.stringify({ status: newStatus, pingMs, sshMs, totalPorts: webuis.length + vms.length })],
      );

      res.json({
        code: 200,
        message: 'success',
        data: {
          hostId: host.id,
          ping: pingOk,
          sshPort: sshOk,
          webuiPorts,
          vmReachable,
          latencyMs: pingMs > 0 ? pingMs : 0,
          checkedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/webui-url', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query('SELECT * FROM hosts WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
      if (result.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      if (!canAccess((req as any).user, result.rows[0])) throw new AppError(403, 403, '没有权限');
      const host = result.rows[0];
      const webuis: { name: string; port: number; domain?: string }[] =
        typeof host.webuis === 'string' ? JSON.parse(host.webuis) : host.webuis || [];

      res.json({
        code: 200,
        message: 'success',
        data: {
          items: webuis.map((w) => ({
            name: w.name,
            url: w.domain ? `http://${w.domain}:${w.port}` : `http://${host.ip}:${w.port}`,
            ipUrl: `http://${host.ip}:${w.port}`,
            domainUrl: w.domain ? `http://${w.domain}:${w.port}` : null,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function mapHost(row: Record<string, unknown>) {
  const parseJson = (v: unknown) => {
    if (!v) return [];
    if (typeof v === 'string') return JSON.parse(v);
    return v;
  };
  const vt = row.visible_to;
  const sam = row.ssh_auth_mode;
  return {
    id: row.id,
    name: row.name,
    ip: row.ip,
    webuis: parseJson(row.webuis),
    vms: parseJson(row.vms),
    hasVnc: row.has_vnc,
    sshPort: row.ssh_port,
    sshUsername: row.ssh_username,
    status: row.status,
    tags: parseJson(row.tags),
    lastCheckedAt: row.last_checked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ownerId: row.owner_id || null,
    visibility: row.visibility || 'everyone',
    visibleTo: vt ? (typeof vt === 'string' ? JSON.parse(vt) : vt) : [],
    sshPasswordMode: row.ssh_password_mode || 'save',
    sshAuthMode: sam ? (typeof sam === 'string' ? JSON.parse(sam) : sam) : {},
  };
}
