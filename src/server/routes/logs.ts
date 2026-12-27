import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler';

export default function logsRouter(pool: Pool): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user;
    if (!user || user.role !== 'sudo') {
      return next(new AppError(403, 403, '仅超级管理员可查看操作日志'));
    }
    try {
      const page = parseInt(req.query.page as string) || 1;
      const pageSize = parseInt(req.query.pageSize as string) || 50;
      const actionType = (req.query.actionType as string) || '';
      const targetType = (req.query.targetType as string) || '';
      const startTime = (req.query.startTime as string) || '';
      const endTime = (req.query.endTime as string) || '';
      const offset = (page - 1) * pageSize;

      let where = 'WHERE 1=1';
      const params: unknown[] = [];
      let idx = 1;

      if (actionType) {
        where += ` AND action_type = $${idx}`;
        params.push(actionType);
        idx++;
      }

      if (targetType) {
        where += ` AND target_type = $${idx}`;
        params.push(targetType);
        idx++;
      }

      if (startTime) {
        where += ` AND created_at >= $${idx}`;
        params.push(startTime);
        idx++;
      }

      if (endTime) {
        where += ` AND created_at <= $${idx}`;
        params.push(endTime);
        idx++;
      }

      const countResult = await pool.query(`SELECT COUNT(*) FROM activity_logs ${where}`, params);
      const total = parseInt(countResult.rows[0].count, 10);

      params.push(pageSize, offset);
      const dataResult = await pool.query(
        `SELECT * FROM activity_logs ${where} ORDER BY created_at DESC LIMIT $${idx} OFFSET $${idx + 1}`,
        params,
      );

      res.json({
        code: 200,
        message: 'success',
        data: dataResult.rows.map(mapLog),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function mapLog(row: Record<string, unknown>) {
  return {
    id: row.id,
    actionType: row.action_type,
    targetType: row.target_type,
    targetId: row.target_id,
    details: row.details,
    userIp: row.user_ip,
    createdAt: row.created_at,
  };
}
