import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { collectLiveMetrics } from '../services/metricsCollector';
import { AppError } from '../middleware/errorHandler';

interface CpuPoint {
  time: string;
  cpu: number;
}

interface RamPoint {
  time: string;
  ram: number;
}

interface MetricsResult {
  cpu: CpuPoint[];
  ram: RamPoint[];
  live?: {
    cpuPercent: number;
    ramPercent: number;
    collectedAt: string;
  };
}

/** Hourly averages of the samples recorded in the last 24 hours. */
async function historyFromSamples(pool: Pool, hostId: string): Promise<MetricsResult> {
  const result = await pool.query(
    `SELECT to_char(date_trunc('hour', collected_at), 'HH24:MI') AS time,
            ROUND(AVG(cpu)::numeric, 1) AS cpu,
            ROUND(AVG(ram)::numeric, 1) AS ram
       FROM host_metrics_samples
      WHERE host_id = $1 AND collected_at > NOW() - INTERVAL '24 hours'
      GROUP BY 1
      ORDER BY 1`,
    [hostId],
  );
  const cpu: CpuPoint[] = [];
  const ram: RamPoint[] = [];
  for (const row of result.rows) {
    cpu.push({ time: row.time, cpu: Number(row.cpu) });
    ram.push({ time: row.time, ram: Number(row.ram) });
  }
  return { cpu, ram };
}

export default function metricsRouter(pool: Pool): Router {
  const router = Router();

  router.get('/:hostId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const history = await historyFromSamples(pool, req.params.hostId);
      const cache = await pool.query(
        'SELECT live_cpu, live_ram, live_collected_at FROM host_metrics_cache WHERE host_id = $1',
        [req.params.hostId],
      );
      const row = cache.rows[0];
      const live = row?.live_collected_at
        ? {
            cpuPercent: parseFloat(row.live_cpu),
            ramPercent: parseFloat(row.live_ram),
            collectedAt: row.live_collected_at,
          }
        : undefined;
      res.json({ code: 200, message: 'success', data: { ...history, live } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:hostId/collect', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const dbResult = await pool.query(
        'SELECT ip, ssh_port, ssh_username, ssh_password FROM hosts WHERE id = $1 AND deleted_at IS NULL',
        [req.params.hostId],
      );
      if (dbResult.rows.length === 0) {
        throw new AppError(404, 404, '主机不存在');
      }

      const { ip, ssh_port, ssh_username, ssh_password } = dbResult.rows[0];
      const live = await collectLiveMetrics(ip, ssh_port, ssh_username, ssh_password || undefined);

      if (!live || live.cpuPercent < 0 || live.ramPercent < 0) {
        const history = await historyFromSamples(pool, req.params.hostId);
        const msg = live ? 'SSH 连接成功但数据解析失败' : 'SSH 连接失败（可能未开启 SSH 或密码错误）';
        res.json({ code: 200, message: msg, data: history });
        return;
      }

      await pool
        .query(
          `INSERT INTO host_metrics_cache (host_id, live_cpu, live_ram, live_collected_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (host_id)
           DO UPDATE SET live_cpu = EXCLUDED.live_cpu, live_ram = EXCLUDED.live_ram, live_collected_at = NOW()`,
          [req.params.hostId, String(live.cpuPercent), String(live.ramPercent)],
        )
        .catch(() => {});
      await pool
        .query('INSERT INTO host_metrics_samples (host_id, cpu, ram, collected_at) VALUES ($1, $2, $3, NOW())', [
          req.params.hostId,
          live.cpuPercent,
          live.ramPercent,
        ])
        .catch(() => {});

      const history = await historyFromSamples(pool, req.params.hostId);
      res.json({ code: 200, message: 'success', data: { ...history, live } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
