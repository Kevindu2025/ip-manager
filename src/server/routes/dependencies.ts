import { Router, Request, Response } from 'express';
import { Pool } from 'pg';
import fs from 'fs';
import path from 'path';
import { execSync, execFileSync, spawn } from 'child_process';
import os from 'os';
import { requireSudo } from '../middleware/auth';

const router = Router();

const DOCKER_NODE_IMAGE = process.env.DOCKER_NODE_IMAGE || 'node:18-alpine';
const DOCKER_DEB_IMAGE = process.env.DOCKER_DEB_IMAGE || 'debian:bookworm-slim';

// npm 包名规则: 小写字母数字开头, 允许 -._~, 可选 @scope/ 前缀
const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
// Debian 包名规则: 小写字母数字开头, 后续允许 [a-z0-9.+-]
const DEB_NAME_RE = /^[a-z0-9][a-z0-9.+-]*$/;
const MAX_NAME_LENGTH = 214;

function isValidPackageName(type: string, name: string): boolean {
  if (!name || name.length > MAX_NAME_LENGTH) return false;
  if (type === 'npm' || type === 'npm-dev') return NPM_NAME_RE.test(name);
  if (type === 'deb') return DEB_NAME_RE.test(name);
  return false;
}

function getNodeModules(): { name: string; version: string; description: string }[] {
  const appDir = path.resolve(__dirname, '..', '..', '..');
  const pkgPath = path.join(appDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return [];
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  return Object.entries(deps).map(([name, ver]) => {
    let resolved = '';
    try {
      const modulePkg = path.join(appDir, 'node_modules', name, 'package.json');
      if (fs.existsSync(modulePkg)) resolved = JSON.parse(fs.readFileSync(modulePkg, 'utf-8')).version || String(ver);
    } catch {
      resolved = String(ver);
    }
    return { name, version: resolved || String(ver), description: '' };
  });
}

function getSystemPackages(): { name: string; version: string; source: string }[] {
  const pkgs: { name: string; version: string; source: string }[] = [];
  try {
    const out = execFileSync('dpkg', ['-l'], { stdio: 'pipe', timeout: 10000, encoding: 'utf-8' });
    for (const line of out.split('\n')) {
      const m = line.match(/^ii\s+(\S+)\s+(\S+)\s+/);
      if (m) pkgs.push({ name: m[1], version: m[2], source: 'dpkg' });
    }
  } catch {}
  if (pkgs.length === 0) {
    try {
      const out = execFileSync('rpm', ['-qa', '--queryformat', '%{NAME} %{VERSION}\\n'], {
        stdio: 'pipe',
        timeout: 10000,
        encoding: 'utf-8',
      });
      for (const line of out.split('\n')) {
        const [name, ver] = line.trim().split(/\s+/);
        if (name) pkgs.push({ name, version: ver || '', source: 'rpm' });
      }
    } catch {}
  }
  return pkgs;
}

function checkDocker(): { available: boolean; version: string } {
  try {
    const out = execSync('docker --version', { stdio: 'pipe', timeout: 5000, encoding: 'utf-8' }).trim();
    return { available: true, version: out.replace(/^Docker version /, '') };
  } catch {
    return { available: false, version: '未安装' };
  }
}

function getDockerStatus() {
  const docker = checkDocker();
  const notes: Record<string, string> = {
    'dep-manager': 'docker',
    'docker-available': docker.available ? `✔ ${docker.version}` : '✗ 未安装',
    'docker-node-image': DOCKER_NODE_IMAGE,
    'docker-deb-image': DOCKER_DEB_IMAGE,
    'docker-host': process.env.DOCKER_HOST || 'unix:///var/run/docker.sock',
    'process-user': `运行用户: ${os.userInfo().username}`,
    'process-uid': `UID: ${process.getuid ? process.getuid() : 'N/A'} / GID: ${process.getgid ? process.getgid() : 'N/A'}`,
    cgroup:
      fs.existsSync('/proc/1/cgroup') && fs.readFileSync('/proc/1/cgroup', 'utf-8').includes('docker')
        ? '容器: Docker'
        : '容器: 无',
    'in-docker-group': '需运行: groups | grep -q docker',
  };
  return notes;
}

export default function dependenciesRouter(pool: Pool) {
  router.get('/', (_req: Request, res: Response) => {
    try {
      const nodeModules = getNodeModules();
      const systemPkgs = getSystemPackages();
      const docker = checkDocker();
      if (docker.available) {
        systemPkgs.unshift({ name: 'docker', version: docker.version, source: 'docker' });
      }
      res.json({
        code: 200,
        data: {
          nodeModules,
          systemPackages: systemPkgs,
          sandbox: getDockerStatus(),
          platform: process.platform,
          nodeVersion: process.version,
        },
      });
    } catch (err: any) {
      res.status(500).json({ code: 500, message: err.message, data: null });
    }
  });

  router.post('/install', requireSudo, (req: Request, res: Response) => {
    const { type, name } = req.body;
    if (!type || !name) return res.status(400).json({ code: 400, message: '缺少 type 或 name', data: null });
    if (!isValidPackageName(type, name)) {
      return res.status(400).json({ code: 400, message: `非法的包名: ${name}`, data: null });
    }

    const dockerCheck = checkDocker();
    if (!dockerCheck.available) {
      return res.status(503).json({ code: 503, message: 'Docker 未安装，无法通过 Docker 管理依赖', data: null });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (event: string, data: any) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    send('status', { message: `通过 Docker 安装 ${name}...`, progress: 0 });

    const appDir = path.resolve(__dirname, '..', '..', '..');
    let proc: ReturnType<typeof spawn> | null = null;

    if (type === 'npm' || type === 'npm-dev') {
      const saveFlag = type === 'npm-dev' ? '-D' : '--save';
      const dockerArgs = [
        'run',
        '--rm',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges:true',
        '-v',
        `${appDir}:/app`,
        '-w',
        '/app',
        DOCKER_NODE_IMAGE,
        'npm',
        'install',
        name,
        saveFlag,
        '--no-audit',
        '--no-fund',
      ];
      send('status', { message: `Docker: 运行 npm install ${name}...`, progress: 10 });
      proc = spawn('docker', dockerArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } else if (type === 'deb') {
      // name 通过位置参数传入 "$1", 不拼进 shell 脚本字符串, 杜绝命令注入
      const dockerArgs = [
        'run',
        '--rm',
        '--cap-drop',
        'ALL',
        // apt 的 _apt 沙箱用户需要 setuid/setgid/chown/fowner/dac_override 降权
        '--cap-add',
        'SETUID',
        '--cap-add',
        'SETGID',
        '--cap-add',
        'CHOWN',
        '--cap-add',
        'FOWNER',
        '--cap-add',
        'DAC_OVERRIDE',
        '--security-opt',
        'no-new-privileges:true',
        DOCKER_DEB_IMAGE,
        'bash',
        '-c',
        'apt-get update -qq && apt-get install -y -- "$1"',
        'bash',
        name,
      ];
      send('status', { message: `Docker: 运行 apt-get install ${name}...`, progress: 10 });
      proc = spawn('docker', dockerArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } else {
      send('error', { message: `不支持的安装类型: ${type}` });
      res.end();
      return;
    }

    if (!proc) {
      send('error', { message: '无法启动 Docker 进程' });
      res.end();
      return;
    }

    proc.stdout?.on('data', (chunk: Buffer) => {
      send('output', { text: chunk.toString('utf-8') });
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      send('output', { text: chunk.toString('utf-8') });
    });

    proc.on('error', (err: Error) => {
      send('error', { message: `无法启动 Docker 进程: ${err.message}` });
      send('output', { text: `错误: ${err.message}\n请确保 Docker 已安装且当前用户有权限访问 Docker\n` });
      send('complete', { success: false, name, code: -1 });
      res.end();
    });

    proc.on('close', (code, signal) => {
      if (code === 0) {
        send('status', { message: `✔ ${name} 安装完成`, progress: 100 });
        send('complete', { success: true, name });
      } else {
        const reason =
          code === null && signal ? `进程被信号 ${signal} 终止` : code === null ? '进程异常退出' : `退出码: ${code}`;
        send('error', { message: `安装失败 — ${reason}` });
        send('output', { text: `提示: Docker 安装失败，请确保 Docker 服务运行中\n` });
        send('complete', { success: false, name, code });
      }
      res.end();
    });

    req.on('close', () => {
      if (proc && !proc.killed) proc.kill();
    });
  });

  return router;
}
