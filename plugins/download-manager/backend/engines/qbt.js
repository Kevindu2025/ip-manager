// qBittorrent-nox engine adapter — BitTorrent / magnet downloads via the
// qBittorrent Web API (http://127.0.0.1:8080). The daemon is spawned lazily
// (or adopted if already running), tracked tasks are polled via
// /api/v2/torrents/info. qBittorrent 5.x generates a random temporary WebUI
// password on first start — we read it from our spawn log.

const { spawn, execFile } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const { validateMagnet } = require('../security');

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
const DOWNLOAD_DIR = path.resolve(UPLOAD_DIR, '_downloads', 'bt');
const HOME_DIR = process.env.QBT_HOME || path.resolve(UPLOAD_DIR, '_qbt');
const WEBUI_PORT = parseInt(process.env.QBT_WEBUI_PORT || '8080', 10);
const QBT_USER = process.env.QBT_USER || 'admin';
const QBT_PASS = process.env.QBT_PASS || 'adminadmin';

let _proc = null;
let _cookie = null;
let _tmpPassword = null; // qBittorrent 5.x random WebUI password on first start
let _ensurePromise = null;
let _lastError = null;
const _tasks = new Map(); // hash -> { gid, source, addedAt, options }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ensureDirs() {
  if (!fs.existsSync(DOWNLOAD_DIR)) fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  if (!fs.existsSync(HOME_DIR)) fs.mkdirSync(HOME_DIR, { recursive: true });
}

// Pre-generate a qBittorrent.conf for a fresh HOME so the WebUI is fully
// under our control: known credentials, LocalHostAuth=false (no password
// dance — qBittorrent 5.x otherwise generates a random temp password on
// first start), CSRF/host-header protection disabled for the loopback API.
function ensureQbtConf() {
  const confDir = path.join(HOME_DIR, '.config', 'qBittorrent');
  const conf = path.join(confDir, 'qBittorrent.conf');
  if (fs.existsSync(conf) && /WebUI\\Password_PBKDF2/.test(fs.readFileSync(conf, 'utf8'))) return;
  fs.mkdirSync(confDir, { recursive: true });
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(QBT_PASS, salt, 100000, 64, 'sha512');
  const savePath = DOWNLOAD_DIR.replace(/\\/g, '/');
  const lines = [
    '[LegalNotice]',
    'Accepted=true',
    '',
    '[Preferences]',
    'WebUI\\Username=' + QBT_USER,
    'WebUI\\Password_PBKDF2=@ByteArray(' + salt.toString('base64') + ':' + hash.toString('base64') + ')',
    'WebUI\\Port=' + WEBUI_PORT,
    'WebUI\\Address=127.0.0.1',
    'WebUI\\LocalHostAuth=false',
    'WebUI\\CSRFProtection=false',
    'WebUI\\HostHeaderValidation=false',
    'WebUI\\ClickjackingProtection=false',
    'WebUI\\MaxAuthenticationFailCount=1000',
    'WebUI\\BanDuration=0',
    'General\\Locale=zh_CN',
    'Downloads\\SavePath=' + savePath,
    'Downloads\\TempPath=' + savePath + '/tmp',
    'Downloads\\PreAllocation=true',
    '',
  ];
  try {
    fs.writeFileSync(conf, lines.join('\n'));
    console.log('[download-manager] qBittorrent 初始配置已生成:', conf);
  } catch (e) {
    console.warn('[download-manager] qBittorrent 配置生成失败:', e.message);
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

function api(method, apiPath, form) {
  return new Promise((resolve, reject) => {
    const body = form ? form.toString() : '';
    const headers = {
      'Content-Length': Buffer.byteLength(body),
      ...(_cookie ? { Cookie: _cookie } : {}),
    };
    if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: WEBUI_PORT,
        path: apiPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const setCookie = res.headers['set-cookie'];
          if (setCookie && setCookie.length) {
            _cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
          }
          const data = Buffer.concat(chunks).toString();
          if (res.statusCode === 403 && apiPath !== '/api/v2/auth/login') {
            return login(_tmpPassword || undefined).then(
              () => api(method, apiPath, form).then(resolve, reject),
              reject,
            );
          }
          if (res.statusCode >= 400 && apiPath !== '/api/v2/auth/login') {
            return reject(new Error('qBittorrent API ' + res.statusCode + ': ' + (data || apiPath)));
          }
          resolve(data);
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('qBittorrent API 超时')));
    req.write(body);
    req.end();
  });
}

async function login(candidatePass) {
  const data = await api(
    'POST',
    '/api/v2/auth/login',
    new URLSearchParams({
      username: QBT_USER,
      password: candidatePass || QBT_PASS,
    }),
  );
  if (data.trim() === 'Ok.') return;
  throw new Error('qBittorrent 登录失败 — 请设置环境变量 QBT_USER/QBT_PASS(默认 admin/adminadmin)');
}

// qBittorrent 5.x prints a random temporary WebUI password to the console on
// first start when no password is configured yet.
function extractTempPassword(bootLog) {
  const m = /temporary password[^:\r\n]*:\s*([A-Za-z0-9]+)/i.exec(bootLog);
  return m ? m[1] : null;
}

async function reachable() {
  try {
    await api('GET', '/api/v2/app/version');
    return true;
  } catch (e) {
    // 403 means the WebUI is up but not logged in yet — still reachable.
    return /403/.test(String(e.message));
  }
}

async function appVersion() {
  try {
    const v = (await api('GET', '/api/v2/app/version')).trim();
    return v || null;
  } catch {
    return null;
  }
}

async function whichBinary() {
  return (await which('qbittorrent-nox')) || null;
}

function daemonAlive() {
  return !!_proc && !_proc.killed && _proc.exitCode === null;
}

async function ensureDaemon() {
  if (_ensurePromise) return _ensurePromise;
  _ensurePromise = (async () => {
    ensureDirs();
    if (await reachable()) {
      try {
        await login(_tmpPassword || undefined);
        _lastError = null;
        return;
      } catch {
        _lastError =
          'WebUI 在运行但无法登录 — 若是手动/其他进程启动的实例(随机密码),请执行 sudo pkill -f qbittorrent-nox 后点"重启组件"';
        return;
      }
    }
    const bin = await which('qbittorrent-nox');
    if (!bin) {
      throw new Error(
        '未找到 qbittorrent-nox 可执行文件。\n' +
          '  · Debian/Ubuntu: sudo apt-get install qbittorrent-nox\n' +
          '  · Fedora/RHEL:   sudo dnf install qbittorrent-nox\n' +
          '  · macOS:         brew install qbittorrent',
      );
    }
    ensureQbtConf();
    _proc = spawn(bin, ['--webui-port=' + WEBUI_PORT], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      windowsHide: true,
      env: { ...process.env, HOME: HOME_DIR },
    });
    let bootLog = '';
    _proc.stdout.on('data', (c) => {
      bootLog = (bootLog + c.toString()).slice(-2048);
    });
    _proc.stderr.on('data', (c) => {
      bootLog = (bootLog + c.toString()).slice(-2048);
    });
    _proc.on('error', (err) => {
      _lastError = '启动失败: ' + err.message;
      console.error('[download-manager] qbittorrent-nox 启动失败:', err.message);
      _proc = null;
    });
    _proc.on('exit', (code, signal) => {
      if (code !== 0) {
        _lastError =
          '进程退出 code=' +
          code +
          (signal ? ' signal=' + signal : '') +
          (bootLog ? ' — ' + bootLog.split('\n').filter(Boolean).slice(-3).join(' | ') : '');
        console.error('[download-manager] qbittorrent-nox 异常退出:', _lastError);
        _proc = null;
      }
    });
    _proc.unref();

    // First launch generates the config and can take a while. qBittorrent 5.x
    // may also use a random temporary WebUI password — read it from the log.
    const start = Date.now();
    while (Date.now() - start < 45000) {
      const tmp = extractTempPassword(bootLog);
      if (tmp && tmp !== _tmpPassword) _tmpPassword = tmp;
      try {
        await login(_tmpPassword || undefined);
        _lastError = null;
        return;
      } catch {
        /* keep waiting for the WebUI */
      }
      await sleep(500);
    }
    throw new Error('qBittorrent WebUI 启动超时(45 秒)' + (_lastError ? ' — ' + _lastError : ''));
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
  _cookie = null;
  _tmpPassword = null;
  _lastError = null;
  _ensurePromise = null;
  return ensureDaemon();
}

function track(hash, source, options) {
  const gid = 'qbt:' + hash;
  _tasks.set(hash, { gid, source, addedAt: new Date().toISOString(), options: options || {} });
  return gid;
}

function findHashByMagnet(magnet) {
  const m = /^magnet:.*?xt=urn:btih:([a-zA-Z0-9]{40})/i.exec(magnet);
  if (m) return m[1].toLowerCase();
  const b32 = /^magnet:.*?xt=urn:btih:([a-z2-7]{32})/i.exec(magnet);
  if (b32) {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    let bits = '';
    for (const ch of b32[1].toLowerCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
    return Buffer.from(
      bits
        .slice(0, 160)
        .match(/.{8}/g)
        .map((b) => parseInt(b, 2)),
    ).toString('hex');
  }
  return null;
}

async function addMagnet(magnet, options = {}) {
  const safe = validateMagnet(magnet);
  await ensureDaemon();
  const hash = findHashByMagnet(safe);
  if (!hash) throw new Error('无法从磁力链接解析 info-hash');
  const savepath = (options && options.dir) || DOWNLOAD_DIR;
  await api(
    'POST',
    '/api/v2/torrents/add',
    new URLSearchParams({
      urls: safe,
      savepath,
      paused: 'false',
    }),
  );
  track(hash, safe, options);
  return 'qbt:' + hash;
}

async function addTorrentFile(torrentBuf, name, options = {}) {
  await ensureDaemon();
  const boundary = '----ipm' + crypto.randomBytes(8).toString('hex');
  const savepath = (options && options.dir) || DOWNLOAD_DIR;
  const parts = [
    '--' +
      boundary +
      '\r\n' +
      'Content-Disposition: form-data; name="torrents"; filename="' +
      (name || 'upload.torrent') +
      '"\r\n' +
      'Content-Type: application/x-bittorrent\r\n\r\n',
    torrentBuf,
    '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="savepath"\r\n\r\n' + savepath + '\r\n',
    '--' + boundary + '--\r\n',
  ];
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));

  const data = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: WEBUI_PORT,
        path: '/api/v2/torrents/add',
        method: 'POST',
        headers: {
          'Content-Type': 'multipart/form-data; boundary=' + boundary,
          'Content-Length': body.length,
          ...(_cookie ? { Cookie: _cookie } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const setCookie = res.headers['set-cookie'];
          if (setCookie && setCookie.length) {
            _cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
          }
          const buf = Buffer.concat(chunks).toString();
          if (res.statusCode === 403)
            return login(_tmpPassword || undefined)
              .then(() => addTorrentFile(torrentBuf, name, options))
              .then(resolve, reject);
          if (res.statusCode >= 400) return reject(new Error('qBittorrent API ' + res.statusCode + ': ' + buf));
          resolve(buf);
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('qBittorrent 上传超时')));
    req.write(body);
    req.end();
  });

  // qBittorrent does not echo the added torrent's hash — find the most recent
  // addition that matches the name.
  await sleep(2000);
  const infos = JSON.parse(await api('GET', '/api/v2/torrents/info?filter=all'));
  const match = infos
    .filter(
      (t) =>
        !t.name ||
        t.name.toLowerCase().includes(
          String(name || '')
            .toLowerCase()
            .replace(/\.torrent$/, ''),
        ),
    )
    .sort((a, b) => b.added_on - a.added_on)[0];
  if (!match) throw new Error('qBittorrent 未确认新种子(请检查 WebUI 是否拒绝添加)');
  track(match.hash, 'torrent:' + match.name, options);
  return 'qbt:' + match.hash;
}

const STATE_MAP = {
  downloading: 'active',
  uploading: 'active',
  stalledDL: 'active',
  stalledUP: 'active',
  checkingDL: 'active',
  checkingUP: 'active',
  queuedDL: 'queued',
  queuedUP: 'queued',
  pausedDL: 'paused',
  pausedUP: 'paused',
  moving: 'active',
  error: 'error',
  missingFiles: 'error',
};

async function status(hash) {
  let infos;
  try {
    infos = JSON.parse(await api('GET', '/api/v2/torrents/info?hashes=' + hash));
  } catch (e) {
    return { gid: 'qbt:' + hash, status: 'unknown', errorMessage: e.message };
  }
  if (!infos || infos.length === 0) {
    return { gid: 'qbt:' + hash, status: 'removed', errorMessage: '任务不存在或已被移除' };
  }
  const t = infos[0];
  let files = [];
  try {
    const raw = JSON.parse(await api('GET', '/api/v2/torrents/files?hash=' + hash));
    files = raw.map((f) => ({ path: path.join(DOWNLOAD_DIR, f.name) }));
  } catch {
    /* ignore */
  }
  const state = STATE_MAP[t.state] || 'active';
  return {
    gid: 'qbt:' + hash,
    name: t.name || null,
    infoHash: t.hash || hash,
    status: state === 'active' && t.progress >= 1 ? 'complete' : state,
    totalLength: t.size || 0,
    completedLength: Math.round((t.size || 0) * (t.progress || 0)),
    downloadSpeed: t.dlspeed || 0,
    uploadSpeed: t.upspeed || 0,
    connections: (t.num_leechs || 0) + (t.num_seeds || 0),
    numSeeders: t.num_seeds || 0,
    files,
    errorMessage: t.error_message || null,
  };
}

function pause(hash) {
  return api('POST', '/api/v2/torrents/stop', new URLSearchParams({ hashes: hash })).then(() => undefined);
}

function resume(hash) {
  return api('POST', '/api/v2/torrents/start', new URLSearchParams({ hashes: hash })).then(() => undefined);
}

function remove(hash) {
  return api('POST', '/api/v2/torrents/delete', new URLSearchParams({ hashes: hash, deleteFiles: 'false' })).then(
    () => {
      _tasks.delete(hash);
    },
  );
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
  ensureDirs();
  if (await reachable()) return;
  const bin = await which('qbittorrent-nox');
  if (!bin) throw new Error('未找到 qbittorrent-nox(apt install qbittorrent-nox)');
}

// Adapter-level probes used by /health.
async function probe() {
  const bin = await whichBinary();
  const webui = await reachable();
  const version = await appVersion();
  const bootErr = lastError();
  return {
    ok: !!(bin && webui),
    binary: bin,
    daemon: daemonAlive(),
    webui: '127.0.0.1:' + WEBUI_PORT,
    reachable: webui,
    version,
    home: HOME_DIR,
    lastError: bootErr,
    detail: !bin
      ? '未找到 qbittorrent-nox — apt install qbittorrent-nox'
      : webui
        ? 'WebUI 可达 (v' + (version || '?') + ')'
        : 'WebUI 未就绪' + (bootErr ? ' — ' + bootErr : ' — 可能正在启动,或点击下方"重启组件"重试'),
  };
}

module.exports = {
  name: 'qbittorrent',
  start,
  ensure: ensureDaemon,
  probe,
  addMagnet,
  addTorrentFile,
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
