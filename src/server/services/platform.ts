import { execSync, execFileSync, spawn } from 'child_process';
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
  return IS_WIN ? `"${appRoot}\\dist\\server\\server.js"` : `${appRoot}/dist/server/server.js`;
}

export function extractTarGz(filePath: string, destDir: string): void {
  // tar reads a bare `D:\...` argument as a remote host on Windows, so run from
  // the archive's own directory and pass only the file name.
  const archiveCwd = path.dirname(path.resolve(filePath));
  const archiveName = path.basename(filePath);
  // Windows paths look like `host:path` to tar, so disable its remote handling.
  const localFlag = IS_WIN ? ['--force-local'] : [];
  // Validate member names before extraction. Post-extraction checks are too late:
  // tar may already have written through an absolute path or `..` component.
  const listing = execFileSync('tar', [...localFlag, '-tzf', archiveName], {
    cwd: archiveCwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  const members = listing.split(/\r?\n/).filter(Boolean);
  if (members.length > 10000) throw new Error('Archive contains too many entries');
  const verbose = execFileSync('tar', [...localFlag, '-tvzf', archiveName], {
    cwd: archiveCwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  for (const line of verbose.split(/\r?\n/).filter(Boolean)) {
    const type = line[0];
    if (['l', 'h', 'b', 'c', 'p'].includes(type)) throw new Error('Archive links and special files are not allowed');
  }
  for (const member of members) {
    const normalized = member.replace(/\\/g, '/');
    const parts = normalized.split('/');
    if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || parts.includes('..')) {
      throw new Error(`Unsafe archive member: ${member}`);
    }
  }

  const destArg = IS_WIN ? path.resolve(destDir).replace(/\\/g, '/') : path.resolve(destDir);
  const args = [...localFlag, '-xzf', archiveName, '-C', destArg];
  if (!IS_WIN) args.push('--no-same-owner', '--no-same-permissions');
  execFileSync('tar', args, { cwd: archiveCwd, stdio: 'pipe', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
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
