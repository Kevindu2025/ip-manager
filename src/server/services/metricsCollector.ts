import { Client } from 'ssh2';

interface CollectResult {
  cpuPercent: number;
  ramPercent: number;
  collectedAt: string;
}

function parseCpuLinux(output: string): number {
  const topLine = output.split('\n').find(l => l.includes('Cpu') || l.includes('cpu'));
  if (!topLine) return -1;
  const idle = topLine.match(/(\d+\.?\d*)\s*id/);
  if (idle) return Math.round((100 - parseFloat(idle[1])) * 10) / 10;
  const us = topLine.match(/(\d+\.?\d*)\s*us/);
  if (us) return Math.round(parseFloat(us[1]) * 10) / 10;
  return -1;
}

function parseRamLinux(output: string): number {
  const memLine = output.split('\n').find(l => l.startsWith('Mem') || l.includes('MemTotal'));
  if (!memLine) return -1;
  const parts = memLine.split(/\s+/);
  const total = parseInt(parts[1], 10);
  if (parts[0] === 'Mem:') {
    const free = parseInt(parts[3], 10) + parseInt(parts[5] || '0', 10) + parseInt(parts[6] || '0', 10);
    return total > 0 ? Math.round((total - free) / total * 100 * 10) / 10 : -1;
  }
  const available = parseInt(memLine.match(/MemAvailable:\s*(\d+)/)?.[1] || '0', 10);
  if (total > 0 && available > 0) return Math.round((total - available) / total * 100 * 10) / 10;
  return -1;
}

function parseFreeOutput(output: string): number {
  const line = output.split('\n').find(l => l.includes('Mem:'));
  if (!line) return -1;
  const parts = line.split(/\s+/).filter(Boolean);
  const total = parseInt(parts[1], 10);
  const used = parseInt(parts[2], 10);
  return total > 0 ? Math.round(used / total * 100 * 10) / 10 : -1;
}

export async function collectLiveMetrics(
  ip: string,
  sshPort: number,
  sshUsername: string,
  sshPassword?: string
): Promise<CollectResult | null> {
  return new Promise((resolve) => {
    const conn = new Client();
    let resolved = false;

    const done = (result: CollectResult | null) => {
      if (!resolved) { resolved = true; conn.end(); resolve(result); }
    };

    conn.on('ready', () => {
      conn.exec('top -bn1 2>/dev/null | head -10', (err, stream) => {
        if (err) { done(null); return; }
        let topOut = '';
        stream.on('data', (d: Buffer) => { topOut += d.toString('utf-8'); });
        stream.stderr.on('data', () => {});
        stream.on('close', () => {
          const cpu = parseCpuLinux(topOut);
          conn.exec('free 2>/dev/null | grep Mem', (err2, stream2) => {
            if (err2) { done({ cpuPercent: cpu >= 0 ? cpu : -1, ramPercent: -1, collectedAt: new Date().toISOString() }); return; }
            let freeOut = '';
            stream2.on('data', (d: Buffer) => { freeOut += d.toString('utf-8'); });
            stream2.stderr.on('data', () => {});
            stream2.on('close', () => {
              const ram = parseFreeOutput(freeOut);
              done({
                cpuPercent: cpu >= 0 ? cpu : -1,
                ramPercent: ram >= 0 ? ram : -1,
                collectedAt: new Date().toISOString(),
              });
            });
            stream2.on('error', () => done({ cpuPercent: cpu >= 0 ? cpu : -1, ramPercent: -1, collectedAt: new Date().toISOString() }));
          });
        });
        stream.on('error', () => done(null));
      });
    });

    conn.on('error', () => done(null));
    conn.on('close', () => { if (!resolved) done(null); });

    conn.connect({
      host: ip,
      port: sshPort || 22,
      username: sshUsername || 'root',
      password: sshPassword || undefined,
      readyTimeout: 8000,
    });
  });
}
