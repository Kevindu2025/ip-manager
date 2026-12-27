import { IncomingMessage } from 'http';
import { Pool } from 'pg';
import { getDefaultApiKey } from './auth';

export function wsAuthMiddleware(pool: Pool) {
  return async (req: IncomingMessage): Promise<{ ok: boolean; user?: any; reason?: string }> => {
    const protoHeader = req.headers['sec-websocket-protocol'];
    let token: string | null = null;

    if (protoHeader && protoHeader.startsWith('Bearer.')) {
      token = protoHeader.substring(7);
    } else if (req.headers.authorization?.startsWith('Bearer ')) {
      token = req.headers.authorization.substring(7);
    }

    if (!token) return { ok: false, reason: 'no_token' };

    // Check default API key
    if (token === getDefaultApiKey()) return { ok: true };

    try {
      const r = await pool.query(
        `SELECT s.user_id, u.role FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = $1 AND (s.expires_at IS NULL OR s.expires_at > NOW()) AND u.is_active = true`,
        [token],
      );
      if (r.rows.length > 0) return { ok: true, user: r.rows[0] };

      const t = await pool.query(
        `SELECT id FROM api_tokens WHERE token = $1 AND is_active = true
         AND (never_expires = true OR expires_at IS NULL OR expires_at > NOW())`,
        [token],
      );
      if (t.rows.length > 0) {
        await pool.query('UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1', [t.rows[0].id]);
        return { ok: true };
      }

      return { ok: false, reason: 'invalid_token' };
    } catch {
      return { ok: false, reason: 'server_error' };
    }
  };
}
