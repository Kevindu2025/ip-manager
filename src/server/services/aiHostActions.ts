import crypto from 'crypto';
import { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler';
import { guardCommand, execOnHost, type ExecResult } from './aiTools';

export interface HostAction {
  id: string;
  owner: string;
  hostId: string;
  hostName: string;
  hostIp: string;
  command: string;
  purpose: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'denied' | 'done' | 'failed';
  result?: ExecResult;
  error?: string;
}

const ACTION_TTL_MS = 10 * 60 * 1000;
const actions = new Map<string, HostAction>();

function prune(): void {
  const now = Date.now();
  for (const [id, action] of actions) {
    if (action.status === 'pending' && action.expiresAt < now) actions.delete(id);
  }
}

export function createHostAction(
  owner: string,
  host: { id: string; name: string; ip: string },
  command: string,
  purpose: string,
): HostAction {
  prune();
  guardCommand(command);
  const now = Date.now();
  const action: HostAction = {
    id: 'hx_' + crypto.randomBytes(10).toString('hex'),
    owner,
    hostId: host.id,
    hostName: host.name,
    hostIp: host.ip,
    command: command.trim(),
    purpose: String(purpose || '').slice(0, 400),
    createdAt: now,
    expiresAt: now + ACTION_TTL_MS,
    status: 'pending',
  };
  actions.set(action.id, action);
  return action;
}

export function listHostActions(owner: string): HostAction[] {
  prune();
  return [...actions.values()].filter((a) => a.owner === owner).slice(-20);
}

export function getHostAction(owner: string, id: string): HostAction | undefined {
  prune();
  const action = actions.get(id);
  if (!action || action.owner !== owner) return undefined;
  return action;
}

export function revokeHostActions(owner: string): number {
  let removed = 0;
  for (const [id, action] of [...actions]) {
    if (action.owner === owner) {
      actions.delete(id);
      removed += 1;
    }
  }
  return removed;
}

/** Approve (and immediately run) or deny a pending AI host action. */
export async function decideHostAction(
  pool: Pool,
  owner: string,
  id: string,
  approve: boolean,
): Promise<HostAction> {
  const action = getHostAction(owner, id);
  if (!action) throw new AppError(404, 404, '这条主机操作不存在或已过期');
  if (action.status !== 'pending') throw new AppError(409, 409, '这条主机操作已处理');

  if (!approve) {
    action.status = 'denied';
    return action;
  }

  const hostResult = await pool.query(
    'SELECT id, name, ip, ssh_port, ssh_username, ssh_password FROM hosts WHERE id = $1 AND deleted_at IS NULL',
    [action.hostId],
  );
  if (hostResult.rows.length === 0) throw new AppError(404, 404, '主机不存在');
  const host = hostResult.rows[0];

  action.status = 'approved';
  try {
    action.result = await execOnHost(host, action.command);
    action.status = 'done';
  } catch (err) {
    action.error = (err as Error).message;
    action.status = 'failed';
  }
  return action;
}
