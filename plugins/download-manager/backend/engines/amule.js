// aMule engine adapter — ed2k / ed2ks downloads via the aMule EC protocol
// (TCP 127.0.0.1:4712). The daemon is spawned lazily with a generated
// amule.conf (AcceptExternalConnections=1 + ECPassword). No amulecmd
// subprocess is used — real progress, pause/resume and cancel come straight
// from the EC protocol.

const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const { AmuleEC } = require('../lib/ec/ec');
const ed2k = require('../lib/ed2k');
const { sanitizeAmuleLine } = require('../security');

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
const HOME = process.env.AMULE_HOME || path.resolve(UPLOAD_DIR, '_amule');
const PASSWORD = process.env.AMULE_PASS || 'ipmanager';
const ECPASSWORD = crypto.createHash('md5').update(PASSWORD).digest('hex');

let _proc = null;
let _ensurePromise = null;
let _lastError = null;
const _tasks = new Map(); // hash -> { gid, source, addedAt, options }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function ensureConf(conf) {
  if (!fs.existsSync(conf)) return false;
  let text = fs.readFileSync(conf, 'utf8');
  const set = (key, value) => {
    if (new RegExp('^' + key + '\\s*=', 'm').test(text)) {
      text = text.replace(new RegExp('^' + key + '\\s*=[^\\r\\n]*', 'm'), key + '=' + value);
    } else {
      text += '\n' + key + '=' + value + '\n';
    }
  };
  set('AcceptExternalConnections', '1');
  set('ECPassword', ECPASSWORD);
  fs.writeFileSync(conf, text);
  return true;
}

async function ensureDaemon() {
  if (_ensurePromise) return _ensurePromise;
  _ensurePromise = (async () => {
    const amuled = await which('amuled');
    if (!amuled) {
      throw new Error('未找到 amuled。\n' + '  · Debian/Ubuntu: sudo apt-get install amule-daemon amule-utils');
    }

    // Quick EC probe — if amuled is already up and reachable, nothing to do.
    try {
      const ec = new AmuleEC(PASSWORD, { timeoutMs: 3000 });
      await ec.connect();
      ec.close();
      _lastError = null;
      return;
    } catch {
      /* not up yet — spawn below */
    }

    fs.mkdirSync(path.join(HOME, '.aMule'), { recursive: true });
    const conf = path.join(HOME, '.aMule', 'amule.conf');

    const startProc = () => {
      _proc = spawn(amuled, [], {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, HOME },
      });
      _proc.on('error', (err) => {
        _lastError = '启动失败: ' + err.message;
        console.error('[download-manager] amuled 启动失败:', err.message);
        _proc = null;
      });
      _proc.on('exit', (code, signal) => {
        if (code !== 0) {
          _lastError = 'amuled 退出 code=' + code + (signal ? ' signal=' + signal : '');
          console.error('[download-manager] amuled 异常退出:', _lastError);
          _proc = null;
        }
      });
      _proc.unref();
    };

    startProc();
    const waitConf = Date.now();
    while (!fs.existsSync(conf) && Date.now() - waitConf < 30000) {
      await sleep(500);
    }
    if (!fs.existsSync(conf)) {
      _lastError = 'amuled 未生成配置文件: ' + conf;
      throw new Error('amuled 未生成配置文件: ' + conf + ' — 请手动运行 amuled 一次');
    }
    if (ensureConf(conf)) {
      // Restart so the new EC settings take effect.
      try {
        if (_proc) _proc.kill();
      } catch {
        /* ignore */
      }
      await sleep(1500);
      startProc();
    }

    // Wait for the EC endpoint to come up (bounded).
    const start = Date.now();
    while (Date.now() - start < 30000) {
      try {
        const ec = new AmuleEC(PASSWORD, { timeoutMs: 3000 });
        await ec.connect();
        ec.close();
        _lastError = null;
        return;
      } catch {
        /* keep waiting */
      }
      await sleep(1000);
    }
    _lastError = 'aMule EC 30 秒内未就绪(端口 4712)';
    throw new Error('aMule EC 30 秒内未就绪 — 查看"启动错误"或点击"重启组件"重试');
  })();
  _ensurePromise.catch(() => {
    _ensurePromise = null;
  });
  return _ensurePromise;
}

function lastError() {
  return _lastError;
}

async function restart() {
  if (_proc && _proc.exitCode === null) {
    try {
      _proc.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    await sleep(1500);
  }
  _proc = null;
  _lastError = null;
  _ensurePromise = null;
  return ensureDaemon();
}

async function add(link) {
  const safe = sanitizeAmuleLine(link);
  const parsed = ed2k.parseEd2k(safe);
  if (parsed.type !== 'file' || !parsed.hash) {
    throw new Error('仅支持 ed2k 文件链接');
  }
  await ensureDaemon();
  const ec = new AmuleEC(PASSWORD);
  try {
    await ec.addLink(safe);
  } finally {
    ec.close();
  }
  const gid = 'amule:' + parsed.hash;
  _tasks.set(parsed.hash, { gid, source: safe, addedAt: new Date().toISOString(), options: {} });
  return gid;
}

// aMule partfile statuses (EDownloadState): 0=downloading, 1=onqueue,
// 11=error. The stopped flag (EC_TAG_PARTFILE_STOPPED) means paused.
function mapState(part) {
  if (part.stopped) return 'paused';
  switch (part.status) {
    case 0:
      return 'active';
    case 11:
      return 'error';
    default:
      return 'queued';
  }
}

async function status(hash) {
  const t = _tasks.get(hash);
  const ec = new AmuleEC(PASSWORD);
  try {
    const queue = await ec.getDownloadQueue();
    const part = queue.find((p) => p.hash === hash);
    if (!part) {
      const base = t ? { gid: t.gid, source: t.source, addedAt: t.addedAt, options: t.options } : {};
      return {
        ...base,
        gid: 'amule:' + hash,
        status: 'removed',
        totalLength: 0,
        completedLength: 0,
        downloadSpeed: 0,
        files: [],
        errorMessage: null,
        note: '下载不再出现在 aMule 队列中(可能已完成或被清除),请在 amuleweb 中查看',
      };
    }
    const state = mapState(part);
    const done = part.size > 0 ? Math.min(part.done, part.size) : part.done;
    return {
      gid: 'amule:' + hash,
      name: part.name || null,
      infoHash: hash,
      status: state === 'active' && part.size > 0 && done >= part.size ? 'complete' : state,
      totalLength: part.size,
      completedLength: done,
      downloadSpeed: part.speed,
      files: part.name ? [{ name: part.name }] : [],
      errorMessage: state === 'error' ? 'aMule 报告下载错误(状态 ' + part.status + ')' : null,
      note: part.name || '未命名',
    };
  } finally {
    ec.close();
  }
}

async function pause(hash) {
  const ec = new AmuleEC(PASSWORD);
  try {
    await ec.pause(hash);
  } finally {
    ec.close();
  }
}

async function resume(hash) {
  const ec = new AmuleEC(PASSWORD);
  try {
    await ec.resume(hash);
  } finally {
    ec.close();
  }
}

async function remove(hash) {
  const ec = new AmuleEC(PASSWORD);
  try {
    await ec.cancel(hash);
  } finally {
    ec.close();
  }
  _tasks.delete(hash);
}

function listTracked() {
  return Array.from(_tasks.values());
}

function untrack(hash) {
  const t = _tasks.get(hash);
  _tasks.delete(hash);
  return t;
}

async function start() {
  const amuled = await which('amuled');
  if (!amuled) throw new Error('未找到 amuled(apt install amule-daemon amule-utils)');
}

async function whichBinary() {
  const amuled = await which('amuled');
  if (!amuled) return { binary: null, missing: ['amuled'] };
  return { binary: amuled, missing: [] };
}

function daemonAlive() {
  return !!_proc && !_proc.killed && _proc.exitCode === null;
}

// Quick reachability probe via the EC protocol (bounded).
async function amuleReachable() {
  const ec = new AmuleEC(PASSWORD, { timeoutMs: 3000 });
  try {
    await ec.connect();
    return true;
  } catch {
    return false;
  } finally {
    ec.close();
  }
}

// Adapter-level probes used by /health.
async function probe() {
  const info = await whichBinary();
  const bin = info ? info.binary : null;
  const missing = info ? info.missing : ['amuled'];
  const alive = await amuleReachable();
  const bootErr = lastError();
  return {
    ok: !!(bin && alive),
    binary: bin,
    missing,
    daemon: daemonAlive(),
    reachable: alive,
    home: HOME,
    lastError: bootErr,
    detail: missing.length
      ? '未找到 ' + missing.join('/') + ' — apt install amule-daemon amule-utils'
      : alive
        ? 'EC 可达 (端口 4712)'
        : '守护进程未就绪' + (bootErr ? ' — ' + bootErr : ' — 可能正在启动,或点击下方"重启组件"重试'),
  };
}

module.exports = {
  name: 'amule',
  start,
  ensure: ensureDaemon,
  probe,
  add,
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
  HOME,
};
