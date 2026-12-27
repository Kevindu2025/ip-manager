import { WebSocketServer, WebSocket } from 'ws';
import { Pool } from 'pg';
import { IncomingMessage } from 'http';
import net from 'net';
import { wsAuthMiddleware } from '../middleware/wsAuth';

export function setupVncWs(wss: WebSocketServer, pool: Pool): void {
  const auth = wsAuthMiddleware(pool);

  wss.on('connection', async (ws: WebSocket, req: IncomingMessage) => {
    const url = new URL(req.url || '', `http://${req.headers.host}`);
    const parts = url.pathname.split('/');
    const vncIdx = parts.indexOf('vnc');
    if (vncIdx === -1) return;

    // Authenticate
    const check = await auth(req);
    if (!check.ok) {
      ws.send(JSON.stringify({ type: 'error', message: 'WebSocket 认证失败: ' + (check.reason || 'unauthorized') }));
      ws.close(4401, 'unauthorized');
      return;
    }

    const hostId = parts[vncIdx + 1];
    const vmIndex = parseInt(parts[vncIdx + 2], 10) || 0;

    let tcpSocket: net.Socket | null = null;

    const cleanup = () => {
      if (tcpSocket) {
        try {
          tcpSocket.destroy();
        } catch {}
        tcpSocket = null;
      }
    };

    const init = async () => {
      try {
        const dbResult = await pool.query('SELECT vms FROM hosts WHERE id = $1 AND deleted_at IS NULL', [hostId]);
        if (dbResult.rows.length === 0) {
          ws.send(JSON.stringify({ type: 'error', message: '主机不存在' }));
          ws.close();
          return;
        }

        const vms: { ip: string; hasVnc?: boolean; vncPort?: number }[] =
          typeof dbResult.rows[0].vms === 'string' ? JSON.parse(dbResult.rows[0].vms) : dbResult.rows[0].vms || [];

        const vm = vms[vmIndex];
        if (!vm || !vm.hasVnc) {
          ws.send(JSON.stringify({ type: 'error', message: 'VM 未启用 VNC' }));
          ws.close();
          return;
        }

        const vncHost = vm.ip;
        const vncPort = vm.vncPort || 5900;

        tcpSocket = new net.Socket();
        tcpSocket.setTimeout(10000);
        tcpSocket.setNoDelay(true);

        tcpSocket.on('connect', () => {
          ws.send(JSON.stringify({ type: 'connected', message: 'VNC 已连接' }));
        });

        tcpSocket.on('data', (data) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(data);
          }
        });

        tcpSocket.on('close', () => {
          try {
            ws.close();
          } catch {}
          cleanup();
        });

        tcpSocket.on('error', (err) => {
          ws.send(JSON.stringify({ type: 'error', message: `VNC 连接失败: ${err.message}` }));
          cleanup();
        });

        tcpSocket.on('timeout', () => {
          ws.send(JSON.stringify({ type: 'error', message: 'VNC 连接超时' }));
          tcpSocket?.destroy();
          cleanup();
        });

        ws.on('message', (data) => {
          if (tcpSocket && !tcpSocket.destroyed) {
            tcpSocket.write(Buffer.from(data as ArrayBuffer));
          }
        });

        tcpSocket.connect(vncPort, vncHost);
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: '数据库查询失败' }));
        ws.close();
      }
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
    ws.binaryType = 'arraybuffer';

    init();
  });
}
