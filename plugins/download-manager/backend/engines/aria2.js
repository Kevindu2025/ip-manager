// aria2 engine adapter — HTTP/FTP/SFTP downloads via one dedicated aria2c
// process per task. Progress is parsed from aria2c's human-readable summary
// lines. No RPC daemon is used: no listening port, no background process.

const { spawn, execFile, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const { validateUrl, validateOutName, sanitizeHeader } = require('../security');

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
const DOWNLOAD_DIR = path.resolve(UPLOAD_DIR, '_downloads');
const TMP_DIR = path.join(DOWNLOAD_DIR, '_torrents');

const _tasks = new Map(); // gid -> task

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ensureDirs() {
  for (const d of [DOWNLOAD_DIR, TMP_DIR]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
}

function which(cmd) {
  return new Promise((resolve) => {
    const tool = process.platform === 'win32' ? 'where' : 'which';
    execFile(tool, [cmd], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      const first = stdout.toString().split(/\r?\n/).filter(Boolean)[0];
      resolve(first || null);
    });
  });
}

// "12.3MiB" / "356KiB" / "0B" / "1.2GB" -> bytes
function parseSize(s) {
  const m = /^([\d.]+)\s*([KMGT]?)(?:i?B)?$/.exec(String(s || '').trim());
  if (!m) return 0;
  const n = parseFloat(m[1]);
  switch (m[2]) {
    case 'K':
      return Math.round(n * 1024);
    case 'M':
      return Math.round(n * 1024 * 1024);
    case 'G':
      return Math.round(n * 1024 * 1024 * 1024);
    case 'T':
      return Math.round(n * 1024 * 1024 * 1024 * 1024);
    default:
      return Math.round(n);
  }
}

// aria2 summary: [#gid completed/total(percent) CN:n DL:speed ...]
// NOTE: aria2 abbreviates the gid to its first 6 hex chars in the
// human-readable progress line (e.g. [#41a921 0B/0B CN:1 DL:0B]).
const PROGRESS_RE =
  /#([0-9a-f]{6,16})\s+([\d.]+[KMGT]?i?B)\/([\d.]+[KMGT]?i?B)(?:\((\d+)%\))?\s+CN:(\d+)\s+DL:([\d.]+[KMGT]?i?B)/;
const COMPLETE_RE = /Download complete: (.+)/i;

function taskName(source, options) {
  if (options && options.out) return options.out;
  try {
    const u = new URL(source);
    const base = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    if (base) return base;
    return u.hostname || source;
  } catch {
    return source;
  }
}

const BASE_ARGS = [
  '--auto-file-renaming=true',
  '--check-certificate=true',
  '--split=16',
  '--max-connection-per-server=16',
  '--min-split-size=1M',
  '--bt-enable-lpd=true',
  '--bt-max-peers=100',
  '--bt-request-peer-speed-limit=50K',
  '--seed-time=0',
  '--console-log-level=notice',
  '--summary-interval=1',
  '--human-readable=true',
];

async function resolveBinary() {
  const bin = await which('aria2c');
  if (!bin) {
    throw new Error(
      '系统未找到 aria2c 可执行文件。\n' +
        '  · Debian/Ubuntu: sudo apt-get install aria2\n' +
        '  · Fedora/RHEL:   sudo dnf install aria2\n' +
        '  · macOS:         brew install aria2\n' +
        '  · Windows:       choco install aria2',
    );
  }
  return bin;
}

async function start() {
  ensureDirs();
  await resolveBinary();
}

function launch(bin, gid, source, options, args, cleanupFile) {
  const task = {
    gid,
    source,
    addedAt: new Date().toISOString(),
    options: options || {},
    status: 'active', // active | paused | complete | error | removed
    totalLength: 0,
    completedLength: 0,
    downloadSpeed: 0,
    connections: 0,
    files: [],
    errorMessage: null,
  };
  _tasks.set(gid, task);
  task.name = taskName(source, options);

  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  task._proc = proc;

  let buf = '';
  let stderrTail = '';
  let stdoutTail = '';

  const handleLine = (line) => {
    if (!line || task.status === 'removed') return;
    const pm = PROGRESS_RE.exec(line);
    if (pm) {
      // aria2 summary format: [#gid completed/total(percent) CN:n DL:speed ...]
      task.completedLength = parseSize(pm[2]);
      task.totalLength = parseSize(pm[3]);
      task.connections = parseInt(pm[5], 10) || 0;
      task.downloadSpeed = parseSize(pm[6]);
      return;
    }
    const cm = COMPLETE_RE.exec(line);
    if (cm) {
      const fp = cm[1].trim();
      if (fp && !task.files.some((f) => f.path === fp)) task.files.push({ path: fp });
    }
  };

  const feed = (chunk) => {
    buf += chunk.toString();
    let idx;
    // aria2 rewrites its progress line in place with \r when stdout is not a
    // terminal — treat both \r and \n as line separators.
    while ((idx = buf.search(/[\r\n]/)) >= 0) {
      handleLine(buf.slice(0, idx).trim());
      buf = buf.slice(idx + 1);
    }
  };

  proc.stdout.on('data', (c) => {
    stdoutTail = (stdoutTail + c.toString()).slice(-8192);
    feed(c);
  });
  proc.stderr.on('data', (c) => {
    stderrTail = (stderrTail + c.toString()).slice(-8192);
    feed(c);
  });

  proc.on('error', (err) => {
    task.status = 'error';
    task.errorMessage = 'aria2c 启动失败: ' + err.message;
    task._proc = null;
  });

  // The 'exit' event fires before stdout/stderr streams close, so the final
  // "Download complete:" line may not have been consumed yet. Defer the
  // terminal status until both streams are closed (with a safety timeout).
  let exited = null;
  let streamsClosed = false;
  let finalized = false;

  const finalize = () => {
    if (finalized || task.status === 'removed' || task.status === 'error') return;
    finalized = true;
    task._proc = null;
    if (cleanupFile) fs.unlink(cleanupFile, () => {});
    if (exited && exited.code !== 0) {
      task.status = 'error';
      const combined = (stderrTail + '\n' + stdoutTail).trim();
      let tail = '';
      if (combined) {
        const lines = combined.split('\n');
        const errLines = lines.filter((l) =>
          /ERROR|error|Exception|failed|Failed|拒绝|无法|不能|refused|404|500|timeout/i.test(l),
        );
        tail = (errLines.length ? errLines : lines).slice(-6).join('\n');
      }
      task.errorMessage =
        'aria2c 退出码 ' +
        exited.code +
        (exited.signal ? ' (信号 ' + exited.signal + ')' : '') +
        (tail ? '\n' + tail : '');
      return;
    }
    task.status = 'complete';
    task.downloadSpeed = 0;
    // The completion line can be missed on very fast downloads — locate the
    // file by the requested output name, or the newest file in the download
    // directory modified within the last 60 seconds.
    if (task.files.length === 0) {
      try {
        const candidates = [];
        if (task.options && task.options.out) {
          const p = path.join(DOWNLOAD_DIR, task.options.out);
          if (fs.existsSync(p)) candidates.push(p);
        }
        const cutoff = Date.now() - 60 * 1000;
        for (const name of fs.readdirSync(DOWNLOAD_DIR)) {
          if (name.startsWith('_')) continue;
          const full = path.join(DOWNLOAD_DIR, name);
          if (fs.statSync(full).isFile() && fs.statSync(full).mtimeMs >= cutoff) candidates.push(full);
        }
        for (const p of candidates) {
          if (!task.files.some((f) => f.path === p)) task.files.push({ path: p });
        }
      } catch {
        /* ignore */
      }
    }
    // Backfill the sizes when no progress summary was ever parsed (very fast
    // downloads can complete before the first summary line).
    if (task.completedLength === 0 && task.totalLength === 0 && task.files.length > 0) {
      let total = 0;
      for (const f of task.files) {
        try {
          total += fs.statSync(f.path).size;
        } catch {
          /* ignore */
        }
      }
      if (total > 0) {
        task.completedLength = total;
        task.totalLength = total;
      }
    }
    // Prefer the real saved filename over the source URL tail.
    if (task.files.length > 0 && task.files[0].path && !(task.options && task.options.out)) {
      const base = path.basename(task.files[0].path);
      if (base && base !== task.name) task.name = base;
    }
  };

  proc.stdout.on('close', () => {
    streamsClosed = true;
    if (exited) finalize();
  });
  proc.stderr.on('close', () => {
    streamsClosed = true;
    if (exited) finalize();
  });

  proc.on('exit', (code, signal) => {
    exited = { code, signal };
    if (streamsClosed) finalize();
    else setTimeout(finalize, 3000);
  });

  return gid;
}

function buildArgs(uri, options) {
  const args = [...BASE_ARGS, '--dir=' + DOWNLOAD_DIR];
  if (options.out) args.push('--out=' + options.out);
  if (options.split) args.push('--split=' + options.split);
  if (options.maxConnectionPerServer) args.push('--max-connection-per-server=' + options.maxConnectionPerServer);
  if (Array.isArray(options.header)) {
    for (const h of options.header) args.push('--header=' + sanitizeHeader(h));
  }
  args.push(uri);
  return args;
}

async function addUri(uri, options = {}) {
  ensureDirs();
  const safeUrl = validateUrl(uri);
  const bin = await resolveBinary();
  const gid = crypto.randomBytes(8).toString('hex');
  const safeOpts = { ...options };
  if (safeOpts.out) safeOpts.out = validateOutName(safeOpts.out);
  if (safeOpts.split) safeOpts.split = String(Math.min(16, Math.max(1, parseInt(safeOpts.split, 10) || 16)));
  if (safeOpts.maxConnectionPerServer) {
    safeOpts.maxConnectionPerServer = String(
      Math.min(16, Math.max(1, parseInt(safeOpts.maxConnectionPerServer, 10) || 16)),
    );
  }
  return launch(bin, gid, safeUrl, safeOpts, buildArgs(safeUrl, safeOpts), null);
}

function suspendProc(proc) {
  if (!proc || proc.killed) return;
  if (process.platform === 'win32') exec('taskkill /suspend /pid ' + proc.pid, () => {});
  else proc.kill('SIGSTOP');
}

function resumeProc(proc) {
  if (!proc || proc.killed) return;
  if (process.platform === 'win32') exec('taskkill /resume /pid ' + proc.pid, () => {});
  else proc.kill('SIGCONT');
}

function pause(gid) {
  const t = _tasks.get(gid);
  if (!t) return Promise.reject(new Error('任务不存在: ' + gid));
  if (t.status !== 'active') return Promise.resolve();
  suspendProc(t._proc);
  t.status = 'paused';
  t.downloadSpeed = 0;
  return Promise.resolve();
}

function resume(gid) {
  const t = _tasks.get(gid);
  if (!t) return Promise.reject(new Error('任务不存在: ' + gid));
  if (t.status !== 'paused') return Promise.resolve();
  resumeProc(t._proc);
  t.status = 'active';
  return Promise.resolve();
}

function remove(gid) {
  const t = _tasks.get(gid);
  if (!t) return Promise.resolve();
  t.status = 'removed';
  if (t._proc) {
    try {
      t._proc.kill();
    } catch {
      /* ignore */
    }
  }
  return Promise.resolve();
}

function status(gid) {
  const t = _tasks.get(gid);
  if (!t) return Promise.reject(new Error('任务不存在: ' + gid));
  const { _proc, ...rest } = t;
  return Promise.resolve(rest);
}

function listTracked() {
  return Array.from(_tasks.values()).map(({ _proc, ...rest }) => rest);
}

function untrack(gid) {
  const t = _tasks.get(gid);
  _tasks.delete(gid);
  return t;
}

async function whichBinary() {
  try {
    return await resolveBinary();
  } catch {
    return null;
  }
}

function daemonAlive() {
  for (const t of _tasks.values()) {
    if (t._proc && !t._proc.killed && t._proc.exitCode === null) return true;
  }
  return false;
}

// Adapter-level probes used by /health.
async function probe() {
  const bin = await whichBinary();
  return {
    ok: !!bin,
    binary: bin,
    running: daemonAlive(),
    detail: bin ? (daemonAlive() ? '运行中(任务进程)' : '就绪(按需启动进程)') : '未找到 aria2c — apt install aria2',
  };
}

async function ensure() {
  await start();
}

async function restart() {
  // aria2 spawns per-task processes; nothing to restart.
  return undefined;
}

function lastError() {
  return null;
}

module.exports = {
  name: 'aria2',
  start,
  ensure,
  probe,
  add: addUri,
  status,
  pause,
  resume,
  remove,
  listTracked,
  untrack,
  whichBinary,
  daemonAlive,
  restart,
  lastError,
  DOWNLOAD_DIR,
};
