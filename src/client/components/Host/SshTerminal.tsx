import React, { useEffect, useRef } from 'react';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import { getAuthToken } from '../../api/tokenSafe';

interface SshTerminalProps {
  hostId: string;
  hostName: string;
}

export function SshTerminal({ hostId, hostName }: SshTerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const passwordResolve = useRef<((pw: string) => void) | null>(null);

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      fontFamily: 'Consolas, "JetBrains Mono", monospace',
      theme: {
        background: '#1e1e1e',
        foreground: '#d4d4d4',
        cursor: '#d4d4d4',
        selectionBackground: '#264f78',
        black: '#000000',
        red: '#cd3131',
        green: '#0dbc79',
        yellow: '#e5e510',
        blue: '#2472c8',
        magenta: '#bc3fbc',
        cyan: '#11b8bd',
        white: '#e5e5e5',
        brightBlack: '#666666',
        brightRed: '#f14c4c',
        brightGreen: '#23d18b',
        brightYellow: '#f5f543',
        brightBlue: '#3b8eea',
        brightMagenta: '#d670d6',
        brightCyan: '#29b8bd',
        brightWhite: '#e5e5e5',
      },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    if (containerRef.current) {
      term.open(containerRef.current);
      setTimeout(() => fitAddon.fit(), 50);
    }

    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${wsProto}//${window.location.host}/api/v1/ws/ssh/${hostId}`, [
      'Bearer.' + getAuthToken(),
    ]);
    wsRef.current = ws;

    ws.onopen = () => {
      term.write(`\x1b[33m正在连接 ${hostName}...\x1b[0m\r\n`);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        switch (msg.type) {
          case 'output':
            term.write(msg.data);
            break;
          case 'blocked':
            term.write(`\r\n\x1b[31m⛔ ${msg.reason}\x1b[0m\r\n`);
            break;
          case 'error':
            term.write(`\r\n\x1b[31m⚠ ${msg.message}\x1b[0m\r\n`);
            break;
          case 'close':
            term.write(`\r\n\x1b[33m${msg.reason}\x1b[0m\r\n`);
            break;
          case 'require_password':
            term.write('\r\n\x1b[33m需要 SSH 密码，请输入:\x1b[0m ');
            let pwBuffer = '';
            const origOnData = term.onData;
            const pwdHandler = (data: string) => {
              if (data === '\r' || data === '\n') {
                term.write('\r\n');
                ws.send(JSON.stringify({ type: 'password', value: pwBuffer }));
                pwBuffer = '';
                term.onData = origOnData;
              } else if (data === '\x7f' || data === '\b') {
                if (pwBuffer.length > 0) {
                  pwBuffer = pwBuffer.slice(0, -1);
                  term.write('\b \b');
                }
              } else if (data.length === 1) {
                pwBuffer += data;
                term.write('*');
              }
            };
            (term as any).onData = pwdHandler;
            break;
        }
      } catch {
        term.write(event.data);
      }
    };

    ws.onclose = () => {
      term.write('\r\n\x1b[31m连接已断开\x1b[0m\r\n');
    };

    term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const resizeHandler = () => {
      fitAddon.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'resize',
            cols: term.cols,
            rows: term.rows,
          }),
        );
      }
    };
    window.addEventListener('resize', resizeHandler);

    termRef.current = term;

    return () => {
      window.removeEventListener('resize', resizeHandler);
      ws.close();
      term.dispose();
    };
  }, [hostId, hostName]);

  return <div ref={containerRef} style={{ width: '100%', height: '500px' }} />;
}
