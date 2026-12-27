import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { AppError } from '../middleware/errorHandler';

async function hashPwd(pwd: string): Promise<string> {
  return bcrypt.hash(pwd, 12);
}

async function verifyPwd(pwd: string, hash: string): Promise<boolean> {
  if (hash.startsWith('$2')) return bcrypt.compare(pwd, hash);
  // Legacy SHA-256 fallback
  return crypto.createHash('sha256').update(pwd).digest('hex') === hash;
}

const BCRYPT_PREFIX = '$2';

// ── 用户个性化主题(JSON)校验 ──
// 配置结构: { version, light: SideTheme, dark: SideTheme }
// 每个 SideTheme 可覆盖 Fluent 配色键、背景图(+模糊)、字体、蒙版、Logo
const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const DATA_URI_RE = /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const MAX_BG = 3 * 1024 * 1024; // base64 长度上限
const MAX_LOGO = 1 * 1024 * 1024;

// 可编辑的 Fluent 配色键(全面覆盖常用语义色)
const COLOR_KEYS = [
  'colorNeutralBackground1',
  'colorNeutralBackground2',
  'colorNeutralForeground1',
  'colorNeutralForeground2',
  'colorNeutralForegroundDisabled',
  'colorNeutralStroke1',
  'colorBrandForeground1',
  'colorBrandBackground1',
  'colorBrandBackground2',
  'colorSubtleBackground',
];

function pickColor(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' && HEX_RE.test(v)) return v;
  throw new Error('颜色必须是 #RRGGBB 或 #RGB 格式');
}
function pickDataUri(v: unknown, max: number): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' && DATA_URI_RE.test(v) && v.length <= max) return v;
  throw new Error('图片必须是 data:image/...;base64,... 格式且大小受限');
}
function pickStr(v: unknown, allowed?: string[]): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new Error('字段必须为字符串');
  if (allowed && !allowed.includes(v)) throw new Error(`取值必须是: ${allowed.join(', ')}`);
  return v;
}
function pickNum(v: unknown, min: number, max: number): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`数值需在 ${min}~${max} 之间`);
  return n;
}

// 校验单个面(明/暗)的配置
function validateSide(input: any): { ok: boolean; side?: any; error?: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: '配置必须是对象' };
  try {
    const side: any = {};
    if (input.colors) {
      const c = input.colors;
      if (typeof c !== 'object') throw new Error('colors 必须是对象');
      side.colors = {};
      for (const [k, v] of Object.entries(c)) {
        if (!COLOR_KEYS.includes(k)) throw new Error(`不支持的颜色键: ${k}`);
        side.colors[k] = pickColor(v);
      }
    }
    if ('backgroundImage' in input) side.backgroundImage = pickDataUri(input.backgroundImage, MAX_BG);
    if (input.backgroundImageProps) {
      const p = input.backgroundImageProps;
      if (typeof p !== 'object') throw new Error('backgroundImageProps 必须是对象');
      side.backgroundImageProps = {
        size: pickStr(p.size, ['cover', 'contain', 'auto']) ?? 'cover',
        position: pickStr(p.position) ?? 'center',
        repeat: pickStr(p.repeat, ['no-repeat', 'repeat', 'repeat-x', 'repeat-y']) ?? 'no-repeat',
        opacity: pickNum(p.opacity, 0, 1) ?? 1,
        blur: pickNum(p.blur, 0, 40) ?? 0,
      };
    }
    if ('logo' in input) side.logo = pickDataUri(input.logo, MAX_LOGO);
    if (input.logoProps) {
      const p = input.logoProps;
      if (typeof p !== 'object') throw new Error('logoProps 必须是对象');
      side.logoProps = {
        width: pickNum(p.width, 8, 512) ?? 120,
        height: pickNum(p.height, 8, 512) ?? 40,
        position:
          pickStr(p.position, ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center', 'hidden']) ??
          'top-left',
      };
    }
    if (input.font) {
      const f = input.font;
      if (typeof f !== 'object') throw new Error('font 必须是对象');
      side.font = {
        family: pickStr(f.family) ?? 'Segoe UI, system-ui, sans-serif',
        size: pickNum(f.size, 8, 72) ?? 14,
      };
    }
    if (input.mask) {
      const m = input.mask;
      if (typeof m !== 'object') throw new Error('mask 必须是对象');
      side.mask = {
        type: pickStr(m.type, ['none', 'overlay', 'watermark']) ?? 'none',
        color: pickColor(m.color) ?? '#000000',
        opacity: pickNum(m.opacity, 0, 1) ?? 0.2,
        watermarkText: pickStr(m.watermarkText) ?? '',
        watermarkImage: pickDataUri(m.watermarkImage, MAX_LOGO),
      };
    }
    return { ok: true, side };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
}

// 校验完整主题(light/dark 两套)
function validateTheme(input: any): { ok: boolean; theme?: any; error?: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: '主题必须是 JSON 对象' };
  try {
    const theme: any = {};
    if (input.version !== undefined) theme.version = pickNum(input.version, 1, 1) ?? 1;
    if (input.light) {
      const v = validateSide(input.light);
      if (!v.ok) throw new Error('明色配置: ' + v.error);
      theme.light = v.side;
    }
    if (input.dark) {
      const v = validateSide(input.dark);
      if (!v.ok) throw new Error('暗色配置: ' + v.error);
      theme.dark = v.side;
    }
    if (!theme.light && !theme.dark) throw new Error('至少需要提供 light 或 dark 配置之一');
    return { ok: true, theme };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
}

const uploadThemeJson = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024 } });

export default function usersRouter(pool: Pool): Router {
  const router = Router();

  pool
    .query(
      `
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      username VARCHAR(100) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      display_name VARCHAR(200),
      email VARCHAR(200),
      is_active BOOLEAN DEFAULT true,
      last_login_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `,
    )
    .then(async () => {
      const existing = await pool.query('SELECT COUNT(*) FROM users');
      if (parseInt(existing.rows[0].count, 10) === 0) {
        const adminPwd = crypto.randomBytes(6).toString('hex');
        const hash = await hashPwd(adminPwd);
        await pool.query(`INSERT INTO users (username, password_hash, role, display_name) VALUES ($1, $2, $3, $4)`, [
          'admin',
          hash,
          'sudo',
          'Administrator',
        ]);
        console.warn('============================================');
        console.warn('⚠️  默认管理员账号已创建');
        console.warn(`   用户名: admin`);
        console.warn(`   密  码: ${adminPwd}`);
        console.warn(`   请立即保存此密码并删除本输出记录！`);
        console.warn('============================================');
      }
    })
    .catch(() => {});

  // 用户个性化主题(及未来其他设置)存放于 settings JSONB
  pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS settings JSONB DEFAULT '{}'::jsonb`).catch(() => {});

  // GET /users/me — current user info
  router.get('/me', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;
      if (!user) throw new AppError(401, 401, '未登录');
      const result = await pool.query(
        `SELECT id, username, role, display_name, email, is_active, last_login_at, created_at
         FROM users WHERE id = $1`,
        [user.user_id],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '用户不存在');
      res.json({ code: 200, message: 'success', data: mapUser(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  // GET /users/me/theme — 读取当前用户的个性化主题(仅本人)
  router.get('/me/theme', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;
      if (!user) throw new AppError(401, 401, '未登录');
      const result = await pool.query(`SELECT settings->'theme' AS theme FROM users WHERE id = $1`, [user.user_id]);
      res.json({ code: 200, message: 'success', data: result.rows[0]?.theme ?? null });
    } catch (err) {
      next(err);
    }
  });

  // PUT /users/me/theme — 保存(覆盖)当前用户的个性化主题
  router.put('/me/theme', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;
      if (!user) throw new AppError(401, 401, '未登录');
      const v = validateTheme(req.body);
      if (!v.ok) throw new AppError(400, 400, v.error || '主题格式非法');
      await pool.query(
        `UPDATE users SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{theme}', $1::jsonb, true), updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(v.theme), user.user_id],
      );
      res.json({ code: 200, message: 'success', data: v.theme });
    } catch (err) {
      next(err);
    }
  });

  // POST /users/me/theme/import — 通过上传 JSON 文件导入主题
  router.post(
    '/me/theme/import',
    uploadThemeJson.single('file'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const user = (req as any).user;
        if (!user) throw new AppError(401, 401, '未登录');
        if (!req.file) throw new AppError(400, 400, '请上传 JSON 文件');
        let parsed: any;
        try {
          parsed = JSON.parse(req.file.buffer.toString('utf-8'));
        } catch {
          throw new AppError(400, 400, 'JSON 解析失败');
        }
        const v = validateTheme(parsed);
        if (!v.ok) throw new AppError(400, 400, v.error || '主题格式非法');
        await pool.query(
          `UPDATE users SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{theme}', $1::jsonb, true), updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(v.theme), user.user_id],
        );
        res.json({ code: 200, message: '导入成功', data: v.theme });
      } catch (err) {
        next(err);
      }
    },
  );

  // DELETE /users/me/theme — 清除当前用户的个性化主题
  router.delete('/me/theme', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;
      if (!user) throw new AppError(401, 401, '未登录');
      await pool.query(`UPDATE users SET settings = settings - 'theme', updated_at = NOW() WHERE id = $1`, [
        user.user_id,
      ]);
      res.json({ code: 200, message: '已重置为默认主题', data: null });
    } catch (err) {
      next(err);
    }
  });

  // PUT /users/me/password — change own password
  router.put('/me/password', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;
      if (!user) throw new AppError(401, 401, '未登录');
      const { oldPassword, newPassword } = req.body;
      if (!oldPassword || !newPassword) throw new AppError(400, 400, '请填写旧密码和新密码');
      if (newPassword.length < 6) throw new AppError(400, 400, '新密码至少 6 位');
      const userRow = await pool.query('SELECT id, password_hash FROM users WHERE id = $1', [user.user_id]);
      if (userRow.rows.length === 0) throw new AppError(404, 404, '用户不存在');
      if (!(await verifyPwd(oldPassword, userRow.rows[0].password_hash))) throw new AppError(403, 403, '旧密码错误');
      const newHash = await hashPwd(newPassword);
      await pool.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [
        newHash,
        user.user_id,
      ]);
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  // GET /users — list with search & pagination
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const search = ((req.query.search as string) || '').trim();
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize as string) || 20));
      const offset = (page - 1) * pageSize;

      let where = '';
      const params: unknown[] = [];
      if (search) {
        where = 'WHERE username ILIKE $1 OR display_name ILIKE $1 OR email ILIKE $1';
        params.push(`%${search}%`);
      }

      const countResult = await pool.query(`SELECT COUNT(*) FROM users ${where}`, params);
      const total = parseInt(countResult.rows[0].count, 10);

      params.push(pageSize, offset);
      const result = await pool.query(
        `SELECT id, username, role, display_name, email, is_active, last_login_at, created_at
         FROM users ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );

      res.json({
        code: 200,
        message: 'success',
        data: result.rows.map(mapUser),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const currentUser = (req as any).user;
      if (!currentUser || currentUser.role !== 'sudo') throw new AppError(403, 403, '只有超级用户能创建用户');
      const { username, password, role, displayName, email } = req.body;
      if (!username || !password) throw new AppError(400, 400, '用户名和密码不能为空');
      if (password.length < 6) throw new AppError(400, 400, '密码至少 6 位');
      if (!/^[\w\u4e00-\u9fff\-]+$/.test(username)) throw new AppError(400, 400, '用户名包含非法字符');
      const hash = await hashPwd(password);
      const result = await pool.query(
        `INSERT INTO users (username, password_hash, role, display_name, email)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, username, role, display_name, email, is_active, created_at`,
        [username, hash, role || 'user', displayName || null, email || null],
      );
      res.status(201).json({ code: 200, message: 'success', data: mapUser(result.rows[0]) });
    } catch (err: unknown) {
      if ((err as { code?: string }).code === '23505') return next(new AppError(409, 409, '用户名已存在'));
      next(err);
    }
  });

  // PUT /users/me — update own profile (display name / email only)
  router.put('/me', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;
      if (!user) throw new AppError(401, 401, '未登录');
      const { displayName, email } = req.body;
      const sets: string[] = [];
      const params: unknown[] = [];
      let idx = 1;
      if (displayName !== undefined) {
        sets.push(`display_name = $${idx}`);
        params.push(displayName);
        idx++;
      }
      if (email !== undefined) {
        sets.push(`email = $${idx}`);
        params.push(email);
        idx++;
      }
      if (sets.length === 0) throw new AppError(400, 400, '没有要更新的字段');
      sets.push(`updated_at = NOW()`);
      params.push(user.user_id);
      const result = await pool.query(
        `UPDATE users SET ${sets.join(', ')} WHERE id = $${idx} RETURNING id, username, role, display_name, email, is_active, created_at`,
        params,
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '用户不存在');
      res.json({ code: 200, message: 'success', data: mapUser(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  // PUT /users/:id — edit user. Only sudo may change roles / other users;
  // non-sudo can only update their own display name / email (no role).
  router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const currentUser = (req as any).user;
      const { password, role, displayName, email, isActive } = req.body;
      const isSelf = currentUser && currentUser.user_id === id;
      const isSudo = currentUser && currentUser.role === 'sudo';

      if (!isSudo) {
        if (!isSelf) throw new AppError(403, 403, '只有超级用户能修改其他用户');
        if (role !== undefined || password !== undefined || isActive !== undefined) {
          throw new AppError(403, 403, '只有超级用户能修改权限/密码/状态');
        }
      }

      // Prevent demoting yourself
      if (isSudo && role !== undefined && isSelf) {
        const old = await pool.query('SELECT role FROM users WHERE id = $1', [id]);
        if (old.rows.length > 0 && old.rows[0].role !== role) {
          throw new AppError(403, 403, '不能修改自己的角色');
        }
      }

      const sets: string[] = [];
      const params: unknown[] = [];
      let idx = 1;
      if (password) {
        if (password.length < 6) throw new AppError(400, 400, '密码至少 6 位');
        sets.push(`password_hash = $${idx}`);
        params.push(await hashPwd(password));
        idx++;
      }
      if (role !== undefined) {
        sets.push(`role = $${idx}`);
        params.push(role);
        idx++;
      }
      if (displayName !== undefined) {
        sets.push(`display_name = $${idx}`);
        params.push(displayName);
        idx++;
      }
      if (email !== undefined) {
        sets.push(`email = $${idx}`);
        params.push(email);
        idx++;
      }
      if (isActive !== undefined) {
        sets.push(`is_active = $${idx}`);
        params.push(isActive);
        idx++;
      }
      if (sets.length === 0) throw new AppError(400, 400, '没有要更新的字段');
      sets.push(`updated_at = NOW()`);
      params.push(id);
      const result = await pool.query(
        `UPDATE users SET ${sets.join(', ')} WHERE id = $${idx} RETURNING id, username, role, display_name, email, is_active, created_at`,
        params,
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '用户不存在');
      res.json({ code: 200, message: 'success', data: mapUser(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  // PUT /users/:id/toggle-active — enable/disable user (sudo only)
  router.put('/:id/toggle-active', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const currentUser = (req as any).user;
      if (!currentUser || currentUser.role !== 'sudo') throw new AppError(403, 403, '只有超级用户能禁用/启用用户');
      if (currentUser.user_id === id) throw new AppError(403, 403, '不能禁用自己');

      const result = await pool.query(
        `UPDATE users SET is_active = NOT is_active, updated_at = NOW()
         WHERE id = $1 RETURNING id, username, role, display_name, email, is_active, created_at`,
        [id],
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '用户不存在');
      res.json({ code: 200, message: 'success', data: mapUser(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const currentUser = (req as any).user;
      if (!currentUser || currentUser.role !== 'sudo') throw new AppError(403, 403, '只有超级用户能删除用户');

      // Prevent self-deletion
      if (currentUser.user_id === id) throw new AppError(403, 403, '不能删除自己');

      // Prevent deleting the last sudo user
      const target = await pool.query('SELECT role FROM users WHERE id = $1', [id]);
      if (target.rows.length === 0) throw new AppError(404, 404, '用户不存在');
      if (target.rows[0].role === 'sudo') {
        const sudoCount = await pool.query('SELECT COUNT(*) FROM users WHERE role = $1', ['sudo']);
        if (parseInt(sudoCount.rows[0].count, 10) <= 1) throw new AppError(403, 403, '至少保留一个超级用户');
      }

      await pool.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      await pool.query('DELETE FROM users WHERE id = $1', [id]);
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function mapUser(row: Record<string, unknown>) {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    displayName: row.display_name || null,
    email: row.email || null,
    isActive: row.is_active,
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at,
  };
}
