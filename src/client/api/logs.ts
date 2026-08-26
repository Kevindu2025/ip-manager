import { getPaginated } from './client';
import type { ActivityLog } from '../../shared/types';

export function fetchLogs(params?: Record<string, string | number>) {
  return getPaginated<ActivityLog>('/logs', params);
}
