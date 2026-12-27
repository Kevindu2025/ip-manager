import { Client } from 'ssh2';

interface CollectResult {
  cpuPercent: number;
  ramPercent: number;
  collectedAt: string;
}

function parseCpuLinux(output: string): number {
  const topLine = output.split('\n').find((l) => l.includes('Cpu') || l.includes('cpu'));
  if (!topLine) return -1;
  const idle = topLine.match(/(\d+\.?\d*)\s*id/);
  if (idle) return Math.round((100 - parseFloat(idle[1])) * 10) / 10;
  const us = topLine.match(/(\d+\.?\d*)\s*us/);
  if (us) return Math.round(parseFloat(us[1]) * 10) / 10;
  return -1;
}

function parseRamLinux(output: string): number {
  const memLine = output.split('\n').find((l) => l.startsWith('Mem') || l.includes('MemTotal'));
  if (!memLine) return -1;
  const parts = memLine.split(/\s+/);
  const total = parseInt(parts[1], 10);
  if (parts[0] === 'Mem:') {
    const free = parseInt(parts[3], 10) + parseInt(parts[5] || '0', 10) + parseInt(parts[6] || '0', 10);
    return total > 0 ? Math.round(((total - free) / total) * 100 * 10) / 10 : -1;
  }
  const available = parseInt(memLine.match(/MemAvailable:\s*(\d+)/)?.[1] || '0', 10);
  if (total > 0 && available > 0) return Math.round(((total - available) / total) * 100 * 10) / 10;
  return -1;
}

function parseFreeOutput(output: string): number {
  const line = output.split('\n').find((l) => l.includes('Mem:'));
  if (!line) return -1;
  const parts = line.split(/\s+/).filter(Boolean);
  const total = parseInt(parts[1], 10);
  const used = parseInt(parts[2], 10);
  return total > 0 ? Math.round((used / total) * 100 * 10) / 10 : -1;
}

function parseProcStatCpu(first: string, second: string): number {
  const a = first.trim().split(/\s+/).slice(1).map(Number);
  const b = second.trim().split(/\s+/).slice(1).map(Number);
  if (a.length < 4 || b.length < 4) return -1;
  const idle1 = a[3] + (a[4] || 0);
  const idle2 = b[3] + (b[4] || 0);
  const total1 = a.reduce((x, y) => x + y, 0);
  const total2 = b.reduce((x, y) => x + y, 0);
  const totalDelta = total2 - total1;
  const idleDelta = idle2 - idle1;
  if (totalDelta <= 0) return -1;
  return Math.round((1 - idleDelta / totalDelta) * 1000) / 10;
}

function parseMeminfo(output: string): number {
  const total = parseInt(output.match(/MemTotal:\s*(\d+)/)?.[1] || '0', 10);
  const available = parseInt(output.match(/MemAvailable:\s*(\d+)/)?.[1] || '0', 10);
  if (total <= 0 || available <= 0) return -1;
  return Math.round(((total - available) / total) * 1000) / 10;
}

export async function collectLiveMetrics(
  ip: string,
  sshPort: number,
  sshUsername: string,
  sshPassword?: string,
): Promise<CollectResult | null> {
  return new Promise((resolve) => {
    const conn = new Client();
    let resolved = false;

    const done = (result: CollectResult | null) => {
      if (!resolved) {
        resolved = true;
        conn.end();
        resolve(result);
      }
    };

    conn.on('ready', () => {
      const cmd = "awk '/^cpu /{print}' /proc/stat; sleep 0.4; awk '/^cpu /{print}' /proc/stat; head -3 /proc/meminfo";
      conn.exec(cmd, (err, stream) => {
        if (err) {
          done(null);
          return;
        }
        let out = '';
        stream.on('data', (d: Buffer) => {
          out += d.toString('utf-8');
        });
        stream.stderr.on('data', () => {});
        stream.on('close', () => {
          const lines = out.split('\n').filter((l) => l.trim());
          const cpuLines = lines.filter((l) => l.startsWith('cpu '));
          const cpu = cpuLines.length >= 2 ? parseProcStatCpu(cpuLines[0], cpuLines[1]) : -1;
          const ram = parseMeminfo(out);
          done({ cpuPercent: cpu, ramPercent: ram, collectedAt: new Date().toISOString() });
        });
        stream.on('error', () => done(null));
      });
    });

    conn.on('error', () => done(null));
    conn.on('close', () => {
      if (!resolved) done(null);
    });

    conn.connect({
      host: ip,
      port: sshPort || 22,
      username: sshUsername || 'root',
      password: sshPassword || undefined,
      readyTimeout: 8000,
    });
  });
}
