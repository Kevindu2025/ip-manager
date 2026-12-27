import { Pool } from 'pg';
import { ActionType, TargetType } from '../../shared/types';

export function createLogService(pool: Pool) {
  return {
    async log(
      actionType: ActionType,
      targetType: TargetType | null,
      targetId: string | null,
      details: Record<string, unknown> = {},
      userIp: string = '',
    ): Promise<void> {
      await pool.query(
        `INSERT INTO activity_logs (action_type, target_type, target_id, details, user_ip)
         VALUES ($1, $2, $3, $4, $5)`,
        [actionType, targetType, targetId, JSON.stringify(details), userIp],
      );
    },
  };
}
