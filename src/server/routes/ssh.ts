import { WebSocketServer, WebSocket } from 'ws';
import { Pool } from 'pg';
import { IncomingMessage } from 'http';
import { Client, ClientChannel } from 'ssh2';
import { checkDangerousCommand } from '../middleware/sshGuard';
import { wsAuthMiddleware } from '../middleware/wsAuth';

export function setupSshWs(wss: WebSocketServer, pool: Pool): void {
  const auth = wsAuthMiddleware(pool);

  wss.on('connection', async (ws: WebSocket, req: IncomingMessage) => {
    const url = new URL(req.url || '', `http://${req.headers.host}`);
    const parts = url.pathname.split('/');
    const sshIdx = parts.indexOf('ssh');
    if (sshIdx === -1) return;

    // Authenticate
    const check = await auth(req);
    if (!check.ok) {
      ws.send(JSON.stringify({ type: 'error', message: 'WebSocket 认证失败: ' + (check.reason || 'unauthorized') }));
      ws.close(4401, 'unauthorized');
      return;
    }

    const hostId = parts[sshIdx + 1];
    let stream: ClientChannel | null = null;
    let sshClient: Client | null = null;
    let pendingPassword: string | null = null;

    const send = (type: string, data?: string | Record<string, unknown>) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(typeof data === 'string' ? { type, data } : { type, ...data }));
      }
    };

    const getSshMode = (host: any, userId: string | undefined): 'auto' | 'prompt' => {
      const sam: Record<string, string> =
        typeof host.ssh_auth_mode === 'string' ? JSON.parse(host.ssh_auth_mode) : host.ssh_auth_mode || {};
      if (userId && sam[userId]) return sam[userId] as 'auto' | 'prompt';
      return (host.ssh_password_mode || 'save') === 'prompt' ? 'prompt' : 'auto';
    };

    const initConnection = async (passwordOverride?: string) => {
      try {
        const dbResult = await pool.query(
          'SELECT ip, ssh_port, ssh_username, ssh_password, ssh_password_mode, ssh_auth_mode FROM hosts WHERE id = $1 AND deleted_at IS NULL',
          [hostId],
        );
        if (dbResult.rows.length === 0) {
          send('error', { message: '主机不存在' });
          return;
        }

        const host = dbResult.rows[0];
        const { ip, ssh_port, ssh_username, ssh_password } = host;
        const effectivePassword = passwordOverride || ssh_password || undefined;

        sshClient = new Client();

        sshClient.on('ready', () => {
          send('output', '\r\n*** SSH 连接已建立 ***\r\n\r\n');
          sshClient!.shell({ term: 'xterm-256color', cols: 80, rows: 24 }, (err, ch) => {
            if (err) {
              send('error', { message: 'Shell 创建失败' });
              return;
            }
            stream = ch;

            ch.on('data', (data: Buffer) => send('output', data.toString('utf-8')));
            ch.stderr.on('data', (data: Buffer) => send('output', data.toString('utf-8')));

            ch.on('close', () => {
              send('close', { reason: 'SSH 会话已关闭' });
              cleanup();
            });

            ws.on('message', (raw: Buffer) => {
              try {
                const msg = JSON.parse(raw.toString());
                if (msg.type === 'input') {
                  const check = checkDangerousCommand(msg.data);
                  if (check.blocked) {
                    send('blocked', { reason: check.reason, command: msg.data, matchedRule: check.matchedRule });
                    pool
                      .query(
                        `INSERT INTO activity_logs (action_type, target_type, target_id, details)
                       VALUES ('ssh_blocked', 'host', $1, $2)`,
                        [hostId, JSON.stringify({ command: msg.data, reason: check.reason })],
                      )
                      .catch(() => {});
                    return;
                  }
                  ch.write(msg.data);
                } else if (msg.type === 'resize' && msg.cols && msg.rows) {
                  ch.setWindow(msg.rows || 24, msg.cols || 80, 0, 0);
                }
              } catch {
                send('error', { message: '消息格式错误' });
              }
            });
          });
        });

        sshClient.on('error', (err) => {
          send('error', { message: `SSH 连接失败: ${err.message}` });
          cleanup();
        });

        sshClient.on('close', () => {
          send('close', { reason: 'SSH 连接已断开' });
          cleanup();
        });

        sshClient.connect({
          host: ip,
          port: ssh_port || 22,
          username: ssh_username || 'root',
          password: effectivePassword,
          readyTimeout: 10000,
        });
      } catch {
        send('error', { message: '数据库查询失败' });
      }
    };

    const cleanup = () => {
      if (stream) {
        try {
          stream.close();
        } catch {}
        stream = null;
      }
      if (sshClient) {
        try {
          sshClient.end();
        } catch {}
        sshClient = null;
      }
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);

    // Determine SSH auth mode
    try {
      const dbResult = await pool.query(
        'SELECT ssh_password_mode, ssh_auth_mode FROM hosts WHERE id = $1 AND deleted_at IS NULL',
        [hostId],
      );
      if (dbResult.rows.length === 0) {
        send('error', { message: '主机不存在' });
        return;
      }
      const mode = getSshMode(dbResult.rows[0], check.user?.user_id);
      if (mode === 'prompt') {
        send('require_password', { hostId });
        // Wait for client to send password
        const pwdHandler = (raw: Buffer) => {
          try {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'password') {
              ws.removeListener('message', pwdHandler);
              initConnection(msg.value);
            }
          } catch {}
        };
        ws.on('message', pwdHandler);
      } else {
        initConnection();
      }
    } catch {
      send('error', { message: '查询 SSH 配置失败' });
    }
  });
}
