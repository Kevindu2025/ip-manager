import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { AppError } from '../../middleware/errorHandler';
import { requireParentUnlocked, visibilityWhereClause, mapFile } from './helpers';

export function registerListingRoutes(router: Router, pool: Pool): void {
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize as string) || 20));
      const search = (req.query.search as string) || '';
      const parentId = (req.query.parentId as string) || '';
      const offset = (page - 1) * pageSize;
      const user = (req as any).user;

      if (parentId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parentId)) {
        throw new AppError(400, 400, '父目录 ID 无效');
      }

      if (parentId) {
        await requireParentUnlocked(pool, parentId, req.query.password as string | undefined);
      }

      let where = 'WHERE is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())';
      const params: unknown[] = [];
      let idx = 1;

      if (parentId) {
        where += ` AND parent_id = $${idx} `;
        params.push(parentId);
        idx++;
      } else {
        where += ' AND parent_id IS NULL ';
      }

      if (search) {
        where += ` AND original_name ILIKE $${idx} `;
        params.push(`%${search}%`);
        idx++;
      }

      // Visibility filter
      const vis = visibilityWhereClause(user, params, idx);
      where += vis.clause;
      idx = vis.idx;

      const countResult = await pool.query(`SELECT COUNT(*) FROM files ${where}`, params);
      const total = parseInt(countResult.rows[0].count, 10);

      params.push(pageSize, offset);
      const dataResult = await pool.query(
        `SELECT f.*, (SELECT COUNT(*) FROM files c WHERE c.parent_id = f.id AND c.is_hidden = false) AS child_count
         FROM files f ${where} ORDER BY f.is_folder DESC, f.created_at DESC LIMIT $${idx} OFFSET $${idx + 1}`,
        params,
      );

      res.json({
        code: 200,
        message: 'success',
        data: dataResult.rows.map((r) => mapFile(r, user)),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      });
    } catch (err) {
      next(err);
    }
  });
}
