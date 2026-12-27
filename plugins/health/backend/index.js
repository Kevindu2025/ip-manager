// System health & ops plugin.
// Backend entry: (app, pool) => mount routes under /api/v1/health.
//
// Responsibilities:
//   - aggregate health score (%) from disk / memory / components / containers
//   - S.M.A.R.T. status (smartctl, sudoers-gated)
//   - fail2ban jail + banned IPs, ban/unban
//   - installed package listing (unprivileged dpkg-query)
//   - ufw enable / allow / deny rules
//   - sshd port change via ipm-ssh-port.sh
//   - weekly update check results (ipm-update-check.sh -> updates.json) with
//     per-package "ignore" flags stored in plugins.settings.

const express = require('express');
const { execFile } = require('child_process');
const fs = require('fs');

const SUDO = ['sudo', '-n'];
const UPDATES_FILE = '/var/lib/ip-manager/updates.json';

function ok(res, data) {
  res.json({ code: 200, message: 'success', data });
}

function fail(res, status, message) {
  res.status(status).json({ code: status, message, data: null });
}

function run(cmd, args, timeoutMs = 60000, sudo = false) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (err.code != null ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function runSudo(args, timeoutMs = 60000) {
  return run('sudo', ['-n', ...args], timeoutMs);
}

async function getPluginSettings(pool) {
  try {
    const r = await pool.query("SELECT settings FROM plugins WHERE name = 'health'");
    if (!r.rows.length) return {};
    const s = r.rows[0].settings;
    return typeof s === 'string' ? JSON.parse(s) : s || {};
  } catch {
    return {};
  }
}

async function savePluginSettings(pool, s) {
  await pool.query("UPDATE plugins SET settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb WHERE name = 'health'", [
    JSON.stringify(s),
  ]);
}

// --- disk filesystem usage (unprivileged) ---
async function diskUsage() {
  const r = await run('df', ['-h', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'overlay', '-x', 'squashfs'], 15000);
  if (r.code !== 0) return { code: r.code, mounts: [] };
  const mounts = r.stdout
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => {
      const p = line.split(/\s+/);
      return {
        fs: p[0],
        size: p[1],
        used: p[2],
        avail: p[3],
        usePct: p[4],
        mount: p[5],
      };
    })
    .filter((m) => m.mount && m.size && m.usePct);
  return { code: 0, mounts };
}

// --- memory (unprivileged) ---
async function memoryInfo() {
  const r = await run('free', ['-m'], 15000);
  if (r.code !== 0) return { code: r.code, mem: null };
  const line = r.stdout.split('\n')[1].split(/\s+/);
  const total = parseInt(line[1], 10);
  const used = parseInt(line[2], 10);
  const available = parseInt(line[6], 10);
  return {
    code: 0,
    totalMb: total,
    usedMb: used,
    availableMb: available,
    pctUsed: total ? Math.round((used / total) * 100) : 0,
  };
}

// --- S.M.A.R.T. (needs root; sudoers-gated) ---
async function smartStatus() {
  const scan = await runSudo(['/usr/sbin/smartctl', '--scan'], 20000);
  if (scan.code !== 0) return { code: scan.code, devices: [], error: scan.stderr || 'smartctl 不可用' };
  const devices = [];
  for (const line of scan.stdout.split('\n').filter(Boolean)) {
    const m = line.match(/^(\S+)\s+(.*)$/);
    if (!m) continue;
    const dev = m[1];
    const h = await runSudo(['/usr/sbin/smartctl', '-H', dev], 20000);
    const passed = /PASSED/.test(h.stdout);
    const failed = /FAILED|FAILURE/.test(h.stdout);
    devices.push({
      device: dev,
      passed: failed ? false : passed,
      detail:
        h.stdout
          .split('\n')
          .filter((l) => /health|result|overall/i.test(l))
          .join('; ')
          .trim() || (passed ? 'PASSED' : 'UNKNOWN'),
    });
  }
  return { code: 0, devices };
}

// --- fail2ban ---
async function fail2banJails() {
  const r = await runSudo(['/usr/bin/fail2ban-client', 'status'], 20000);
  if (r.code !== 0) return { installed: false, jails: [] };
  const names = [];
  const m = r.stdout.match(/Jail list:\s*(.*)/);
  if (m) names.push(...m[1].trim().split(/,\s*/).filter(Boolean));
  const jails = [];
  for (const name of names) {
    const s = await runSudo(['/usr/bin/fail2ban-client', 'status', name], 20000);
    const banned = [];
    const bm = s.stdout.match(/Banned IP list:\s*(.*)/);
    if (bm && bm[1].trim() && !/^\s*$/.test(bm[1])) banned.push(...bm[1].trim().split(/\s+/));
    const cur = s.stdout.match(/Currently banned:\s*(\d+)/);
    const tot = s.stdout.match(/Total banned:\s*(\d+)/);
    jails.push({
      jail: name,
      currentlyBanned: cur ? parseInt(cur[1], 10) : 0,
      totalBanned: tot ? parseInt(tot[1], 10) : 0,
      bannedIps: banned,
    });
  }
  return { installed: true, jails };
}

async function fail2banBan(jail, ip) {
  const r = await runSudo(['/usr/bin/fail2ban-client', 'set', jail, 'banip', ip], 20000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

async function fail2banUnban(jail, ip) {
  const r = await runSudo(['/usr/bin/fail2ban-client', 'set', jail, 'unbanip', ip], 20000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

// --- packages (unprivileged) ---
async function packageList() {
  const r = await run('dpkg-query', ['-W', '-f=${Package}\t${Version}\t${Status}\n'], 60000);
  if (r.code !== 0) return { code: r.code, packages: [], error: r.stderr };
  const packages = r.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, version, status] = line.split('\t');
      return { name, version, installed: /install ok installed/.test(status || '') };
    })
    .filter((p) => p.installed);
  return { code: 0, total: packages.length, packages };
}

// --- ufw ---
async function ufwStatus() {
  const r = await runSudo(['/usr/sbin/ufw', 'status', 'verbose'], 20000);
  const active = /Status: active/.test(r.stdout);
  const rules = r.stdout
    .split('\n')
    .filter((l) => /^[0-9]+\s+\S/.test(l))
    .map((l) => l.trim());
  // parse default policies: "Default: deny (incoming), allow (outgoing)"
  const dflt = r.stdout.match(/Default:\s*([^\n]*)/);
  let incoming = null,
    outgoing = null;
  if (dflt) {
    const im = dflt[1].match(/incoming\)?\s*$/);
    const om = dflt[1].match(/outgoing\)?\s*$/);
    const im2 = dflt[1].match(/(deny|allow|reject)\s*\(incoming\)/);
    const om2 = dflt[1].match(/(deny|allow|reject)\s*\(outgoing\)/);
    if (im2) incoming = im2[1];
    if (om2) outgoing = om2[1];
    if (!im2 && /incoming\)?$/.test(dflt[1])) incoming = 'allow';
    if (!om2 && /outgoing\)?$/.test(dflt[1])) outgoing = 'allow';
  }
  return { code: r.code, active, incoming, outgoing, raw: r.stdout, rules };
}

async function ufwEnable() {
  const r = await runSudo(['/usr/sbin/ufw', '--force', 'enable'], 30000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

async function ufwAllow(rule, direction) {
  // rule like "22/tcp" or "80,443/tcp" or "3000/tcp"
  const args = ['/usr/sbin/ufw', direction === 'out' ? 'allow' : 'allow'];
  if (direction === 'out') args.push('out');
  args.push(rule);
  const r = await runSudo(args, 30000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

async function ufwDefault(direction, policy) {
  // set default incoming/outgoing policy: allow / deny / reject
  const r = await runSudo(['/usr/sbin/ufw', 'default', policy, direction], 30000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

async function ufwDelete(rule) {
  const r = await runSudo(['/usr/sbin/ufw', 'delete', 'allow', rule], 30000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

// --- ssh port ---
async function sshPort() {
  const r = await run('grep', ['-rh', '^Port', '/etc/ssh/sshd_config', '/etc/ssh/sshd_config.d/'], 15000);
  if (r.code === 0 && r.stdout.trim()) {
    return { code: 0, port: parseInt(r.stdout.trim().split(/\s+/).pop(), 10) };
  }
  return { code: 0, port: 22, default: true };
}

async function sshSetPort(port) {
  const r = await runSudo(['/usr/local/sbin/ipm-ssh-port.sh', String(port)], 30000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

// --- updates ---
function readUpdates() {
  try {
    return { code: 0, data: JSON.parse(fs.readFileSync(UPDATES_FILE, 'utf8')) };
  } catch {
    return { code: 1, data: null, error: '尚未运行更新检查(运行 /usr/local/sbin/ipm-update-check.sh)' };
  }
}

async function runUpdateCheck() {
  const r = await runSudo(['/usr/local/sbin/ipm-update-check.sh'], 180000);
  return { code: r.code, output: (r.stdout || r.stderr).trim() };
}

module.exports = function (app, pool) {
  const router = express.Router();

  router.get('/about', (_req, res) => {
    ok(res, {
      name: 'health',
      version: '0.1.0',
      description: '系统健康检查与运维(磁盘/S.M.A.R.T/内存/组件/容器/fail2ban/ufw/SSH/更新)',
    });
  });

  // --- aggregate health score ---
  router.get('/overview', async (_req, res) => {
    try {
      const [disk, mem, smart, jails, ufw] = await Promise.all([
        diskUsage(),
        memoryInfo(),
        smartStatus().catch(() => ({ code: 1, devices: [] })),
        fail2banJails().catch(() => ({ installed: false, jails: [] })),
        ufwStatus().catch(() => ({ code: 1, active: false })),
      ]);
      // component probes (unprivileged)
      const probes = [
        ['ip-manager', 'http://127.0.0.1:3000/'],
        ['nginx', 'http://127.0.0.1/'],
        ['dnsmasq', null, 'dns'],
        ['RAGFlow Web', 'http://127.0.0.1:8380/'],
        ['RAGFlow API', 'http://127.0.0.1:9380/api/v1/system/status'],
        ['SearXNG', 'http://127.0.0.1:8880/'],
        ['CasaOS', 'http://127.0.0.1:8082/'],
      ];
      const components = [];
      for (const [name, url, svc] of probes) {
        if (svc === 'dns') {
          const r = await run('systemctl', ['is-active', 'dnsmasq'], 10000);
          components.push({ name, up: r.stdout.trim() === 'active' });
          continue;
        }
        try {
          const r = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(5000) });
          components.push({ name, up: r.status < 500 });
        } catch {
          components.push({ name, up: false });
        }
      }
      // containers
      const cr = await run('docker', ['ps', '--format', '{{.Names}}\t{{.Status}}'], 20000);
      const containers =
        cr.code === 0
          ? cr.stdout
              .trim()
              .split('\n')
              .filter(Boolean)
              .map((l) => {
                const [name, status] = l.split('\t');
                return { name, running: /^Up/.test(status), status };
              })
          : [];
      const containersUp = containers.filter((c) => c.running).length;
      const containersTotal = containers.length;

      // score: disk(25) + memory(25) + smart(15) + components(25) + containers(10)
      let score = 0;
      const diskOk = disk.mounts.filter((m) => parseInt(m.usePct, 10) < 90).length / (disk.mounts.length || 1);
      score += Math.round(25 * diskOk);
      const memOk = mem.pctUsed < 90 ? 1 : 0;
      score += Math.round(25 * (1 - mem.pctUsed / 100));
      const smartOk = smart.devices.length ? smart.devices.filter((d) => d.passed).length / smart.devices.length : 0;
      score += Math.round(15 * smartOk);
      const compOk = components.filter((c) => c.up).length / (components.length || 1);
      score += Math.round(25 * compOk);
      const contOk = containersTotal ? containersUp / containersTotal : 1;
      score += Math.round(10 * contOk);

      ok(res, {
        score,
        disk,
        memory: mem,
        smart,
        components,
        containers,
        fail2ban: jails,
        ufw: { active: ufw.active },
      });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  // --- individual collectors (for tab refresh) ---
  router.get('/disk', async (_req, res) => ok(res, await diskUsage()));
  router.get('/memory', async (_req, res) => ok(res, await memoryInfo()));
  router.get('/smart', async (_req, res) => ok(res, await smartStatus()));
  router.get('/containers', async (_req, res) => {
    const r = await run('docker', ['ps', '--format', '{{.Names}}\t{{.Status}}'], 20000);
    const containers =
      r.code === 0
        ? r.stdout
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((l) => {
              const [name, status] = l.split('\t');
              return { name, running: /^Up/.test(status), status };
            })
        : [];
    ok(res, { code: r.code, containers });
  });

  // --- fail2ban ---
  router.get('/fail2ban', async (_req, res) => ok(res, await fail2banJails()));
  router.post('/fail2ban/ban', async (req, res) => {
    const jail = String(req.body.jail || 'sshd');
    const ip = String(req.body.ip || '').trim();
    if (!/^[\d.:a-fA-F]+$/.test(ip)) return fail(res, 400, '非法 IP');
    const r = await fail2banBan(jail, ip);
    r.code === 0 ? ok(res, r) : fail(res, 502, r.output || '封禁失败');
  });
  router.post('/fail2ban/unban', async (req, res) => {
    const jail = String(req.body.jail || 'sshd');
    const ip = String(req.body.ip || '').trim();
    if (!/^[\d.:a-fA-F]+$/.test(ip)) return fail(res, 400, '非法 IP');
    const r = await fail2banUnban(jail, ip);
    r.code === 0 ? ok(res, r) : fail(res, 502, r.output || '解封失败');
  });

  // --- packages ---
  router.get('/packages', async (req, res) => {
    const query = String(req.query.q || '').toLowerCase();
    const p = await packageList();
    if (p.code !== 0) return fail(res, 502, p.error || '获取软件包失败');
    const list = query ? p.packages.filter((x) => x.name.includes(query)) : p.packages;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const size = Math.min(200, Math.max(10, parseInt(req.query.size, 10) || 100));
    const start = (page - 1) * size;
    ok(res, { total: list.length, page, size, packages: list.slice(start, start + size) });
  });

  // --- ufw ---
  router.get('/ufw', async (_req, res) => ok(res, await ufwStatus()));
  router.post('/ufw/enable', async (_req, res) => {
    const r = await ufwEnable();
    r.code === 0 ? ok(res, r) : fail(res, 502, r.output || '启用 ufw 失败');
  });
  router.post('/ufw/allow', async (req, res) => {
    const rule = String(req.body.rule || '').trim();
    const direction = req.body.direction === 'out' ? 'out' : 'in';
    if (!/^[\d\s,\/a-zA-Z-]+$/.test(rule)) return fail(res, 400, '非法规则');
    const r = await ufwAllow(rule, direction);
    r.code === 0 ? ok(res, r) : fail(res, 502, r.output || '放行失败');
  });
  router.post('/ufw/default', async (req, res) => {
    const direction = req.body.direction === 'outgoing' ? 'outgoing' : 'incoming';
    const policy = String(req.body.policy || '').trim();
    if (!['allow', 'deny', 'reject'].includes(policy)) return fail(res, 400, '策略必须是 allow/deny/reject');
    const r = await ufwDefault(direction, policy);
    r.code === 0 ? ok(res, r) : fail(res, 502, r.output || '设置默认策略失败');
  });
  router.post('/ufw/delete', async (req, res) => {
    const rule = String(req.body.rule || '').trim();
    if (!/^[\d\s,\/a-zA-Z-]+$/.test(rule)) return fail(res, 400, '非法规则');
    const r = await ufwDelete(rule);
    r.code === 0 ? ok(res, r) : fail(res, 502, r.output || '删除规则失败');
  });

  // --- ssh port ---
  router.get('/ssh', async (_req, res) => ok(res, await sshPort()));
  router.post('/ssh/port', async (req, res) => {
    const port = parseInt(req.body.port, 10);
    if (!(port >= 1 && port <= 65535)) return fail(res, 400, '非法端口');
    const r = await sshSetPort(port);
    r.code === 0 ? ok(res, r) : fail(res, 502, r.output || '修改 SSH 端口失败');
  });

  // --- updates ---
  router.get('/updates', async (_req, res) => {
    const s = await getPluginSettings(pool);
    const ignored = Array.isArray(s.ignoredUpdates) ? s.ignoredUpdates : [];
    const u = readUpdates();
    if (u.code !== 0) return ok(res, { available: false, ignored });
    const apt = (u.data.apt || []).filter((p) => !ignored.includes(p.name));
    const docker = u.data.docker || [];
    ok(res, {
      timestamp: u.data.timestamp,
      available: apt.length > 0,
      aptCount: apt.length,
      apt,
      docker,
      ignored,
    });
  });
  router.post('/updates/check', async (_req, res) => {
    const r = await runUpdateCheck();
    if (r.code !== 0) return fail(res, 502, r.output || '更新检查失败');
    ok(res, { checked: true, output: r.output });
  });
  router.post('/updates/ignore', async (req, res) => {
    const name = String(req.body.name || '').trim();
    const ignore = !!req.body.ignore;
    if (!name) return fail(res, 400, '缺少包名');
    const s = await getPluginSettings(pool);
    let ignored = Array.isArray(s.ignoredUpdates) ? s.ignoredUpdates : [];
    if (ignore) {
      if (!ignored.includes(name)) ignored.push(name);
    } else {
      ignored = ignored.filter((x) => x !== name);
    }
    await savePluginSettings(pool, { ignoredUpdates: ignored });
    ok(res, { ignored });
  });

  app.use('/api/v1/health', router);
};
