import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

export const IS_WIN = process.platform === 'win32';
export const IS_LINUX = process.platform === 'linux';

export function killProcess(pid: number, force: boolean = false): boolean {
  try {
    if (IS_WIN) {
      const flag = force ? '/F' : '';
      execSync(`taskkill ${flag} /PID ${pid} /T 2>nul`, { stdio: 'pipe' });
      return true;
    } else {
      const sig = force ? 'SIGKILL' : 'SIGTERM';
      process.kill(pid, sig);
      return true;
    }
  } catch {
    return false;
  }
}

export function isProcessAlive(pid: number): boolean {
  try {
    if (IS_WIN) {
      execSync(`tasklist /FI "PID eq ${pid}" 2>nul`, { stdio: 'pipe', encoding: 'utf-8' });
      return true;
    } else {
      process.kill(pid, 0);
      return true;
    }
  } catch {
    return false;
  }
}

export function spawnDetached(command: string, args: string[], cwd: string): import('child_process').ChildProcess {
  const child = spawn(command, args, {
    cwd,
    stdio: 'ignore',
    detached: true,
    windowsHide: true,
  });
  child.unref();
  return child;
}

export function getNodeCommand(): string {
  return process.execPath;
}

export function getMainScriptPath(appRoot: string): string {
  return IS_WIN
    ? `"${appRoot}\\dist\\server\\server.js"`
    : `${appRoot}/dist/server/server.js`;
}

export function extractTarGz(filePath: string, destDir: string): void {
  const flags = IS_WIN
    ? `-xzf "${filePath}" -C "${destDir}"`
    : `-xzf "${filePath}" -C "${destDir}" --no-same-owner`;
  execSync(`tar ${flags}`, { stdio: 'pipe', timeout: 60000 });
}

export function getNodeScript(command: string, args: string[], cwd: string): import('child_process').ChildProcess {
  const child = spawn(command, args, {
    cwd,
    stdio: 'inherit',
    timeout: 60000,
    shell: false,
  });
  return child;
}

export function getPlatformName(): string {
  if (IS_WIN) return 'Windows';
  if (IS_LINUX) {
    try {
      const osRelease = fs.readFileSync('/etc/os-release', 'utf-8');
      const idMatch = osRelease.match(/^ID=(.+)$/m);
      if (idMatch) return idMatch[1].replace(/"/g, '');
    } catch {}
    return 'Linux';
  }
  return process.platform;
}
