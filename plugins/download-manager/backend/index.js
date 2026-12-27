// Plugin entry: (app, pool) => mount routes under /api/v1/download-manager.
// requireAuth runs upstream for /api/v1/* so req.user is populated when the
// session is valid.
//
// Multi-engine routing:
//   http/https/ftp/... -> aria2c   (engines/aria2.js, per-task CLI driver)
//   magnet / .torrent  -> qBittorrent-nox (engines/qbt.js, Web API)
//   ed2k / ed2ks       -> aMule     (engines/amule.js, aMule EC protocol)
// Task ids are namespaced: a2:<gid> / qbt:<hash> / amule:<hash>.

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const engines = {
  aria2: require('./engines/aria2'),
  qbt: require('./engines/qbt'),
  amule: require('./engines/amule'),
};
const ed2k = require('./lib/ed2k');
const store = require('./lib/store');
const { health } = require('./health');
const {
  validateUrl,
  validateMagnet,
  sanitizeFilename,
  validateOutName,
  sanitizeAmuleLine,
  sanitizeHeader,
  MAX_TORRENT_UPLOAD,
  MAX_ED2K_HASH_UPLOAD,
} = require('./security');

const upload = multer({
  dest: path.resolve(process.env.UPLOAD_DIR || './uploads', '_downloads', '_tmp'),
  limits: { fileSize: MAX_TORRENT_UPLOAD, files: 1 },
});

const hashUpload = multer({
  dest: path.resolve(process.env.UPLOAD_DIR || './uploads', '_downloads', '_tmp'),
  limits: { fileSize: MAX_ED2K_HASH_UPLOAD, files: 1 },
});

function ok(res, data) {
  res.json({ code: 200, message: 'success', data });
}

function fail(res, status, message) {
  res.status(status).json({ code: status, message, data: null });
}

function userId(req) {
  return (req.user && req.user.user_id) || null;
}

function routeGid(gid) {
  if (typeof gid === 'string' && gid.startsWith('qbt:')) {
    return { engine: engines.qbt, id: gid.slice(4) };
  }
  if (typeof gid === 'string' && gid.startsWith('amule:')) {
    return { engine: engines.amule, id: gid.slice(6) };
  }
  return { engine: engines.aria2, id: gid };
}

async function getPluginSettings(pool) {
  try {
    const r = await pool.query("SELECT settings FROM plugins WHERE name = 'download-manager'");
    if (!r.rows.length) return {};
    const s = r.rows[0].settings;
    return typeof s === 'string' ? JSON.parse(s) : s || {};
  } catch {
    return {};
  }
}

async function getApiKey(pool) {
  const s = await getPluginSettings(pool);
  return s.apiKey || s.api_key || null;
}

module.exports = function (app, pool) {
  const router = express.Router();

  // --- meta ---
  router.get('/api-key', async (_req, res) => {
    const apiKey = await getApiKey(pool);
    ok(res, { configured: !!apiKey });
  });
  router.get('/health', async (_req, res) => {
    try {
      const result = await health(engines);
      ok(res, {
        engines: result,
        downloadDir: engines.aria2.DOWNLOAD_DIR,
        btDir: engines.qbt.DOWNLOAD_DIR,
      });
    } catch (e) {
      fail(res, 503, e.message);
    }
  });

  // Restart daemons in the background — the client re-checks shortly after.
  router.post('/health/restart', (_req, res) => {
    for (const engine of [engines.qbt, engines.amule]) {
      engine
        .restart()
        .catch((e) => console.warn('[download-manager] ' + engine.name + ' 重启失败:', e.message.split('\n')[0]));
    }
    ok(res, { restarting: ['qbittorrent', 'amule'] });
  });

  router.get('/about', (_req, res) => {
    ok(res, {
      name: 'download-manager',
      version: '0.2.1',
      description: '多引擎下载工具:aria2c(HTTP/FTP)+ qBittorrent-nox(BT/磁力)+ aMule(ed2k)',
      protocols: ['HTTP', 'HTTPS', 'FTP', 'SFTP', 'BitTorrent', 'Magnet', 'ed2k', 'ed2ks'],
      engines: {
        aria2: 'HTTP/FTP 直链(CLI 驱动)',
        qbittorrent: 'BT/磁力(qBittorrent-nox Web API)',
        amule: 'ed2k/ed2ks(aMule EC 协议)',
      },
      dependencies: [
        'aria2 二进制（Linux: apt install aria2）',
        'qbittorrent-nox 二进制（Linux: apt install qbittorrent-nox）',
        'amule-daemon + amule-utils（Linux: apt install amule-daemon amule-utils）',
      ],
      endpoints: [
        'GET    /api/v1/download-manager/health',
        'POST   /api/v1/download-manager/health/restart',
        'GET    /api/v1/download-manager/about',
        'POST   /api/v1/download-manager/tasks',
        'GET    /api/v1/download-manager/tasks',
        'GET    /api/v1/download-manager/tasks/:gid',
        'DELETE /api/v1/download-manager/tasks/:gid',
        'POST   /api/v1/download-manager/tasks/:gid/pause',
        'POST   /api/v1/download-manager/tasks/:gid/resume',
        'POST   /api/v1/download-manager/tasks/:gid/import',
        'POST   /api/v1/download-manager/torrent/upload',
        'POST   /api/v1/download-manager/ed2k/parse',
        'POST   /api/v1/download-manager/ed2k/hash',
        'POST   /api/v1/download-manager/ed2k/make',
      ],
    });
  });

  // --- tasks ---
  router.post('/tasks', async (req, res) => {
    try {
      const { url, filename, split, maxConnectionPerServer, header } = req.body || {};
      if (!url || typeof url !== 'string') return fail(res, 400, '缺少 url');

      if (/^magnet:/i.test(url.trim())) {
        const gid = await engines.qbt.addMagnet(validateMagnet(url));
        return ok(res, { gid, engine: 'qbittorrent', source: url, options: {} });
      }

      if (/^ed2ks?:\/\//i.test(url.trim())) {
        const parsed = ed2k.parseEd2k(url);
        if (parsed.type !== 'file') {
          return fail(res, 400, '该 ed2k 链接不是文件链接（仅 file 类型可下载）');
        }
        const gid = await engines.amule.add(sanitizeAmuleLine(url));
        return ok(res, { gid, engine: 'amule', source: url, options: {}, ed2k: parsed });
      }

      const opts = {};
      if (filename) opts.out = validateOutName(String(filename));
      if (split) opts.split = String(Math.min(16, Math.max(1, parseInt(split, 10) || 16)));
      if (maxConnectionPerServer) {
        opts.maxConnectionPerServer = String(Math.min(16, Math.max(1, parseInt(maxConnectionPerServer, 10) || 16)));
      }
      if (Array.isArray(header) && header.length) {
        opts.header = header.filter((h) => typeof h === 'string').map(sanitizeHeader);
      }

      const gid = await engines.aria2.add(validateUrl(url), opts);
      ok(res, { gid, engine: 'aria2', source: url, options: opts, ed2k: null });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  router.get('/tasks', async (_req, res) => {
    try {
      const all = Object.values(engines).flatMap((en) => en.listTracked());
      const results = await Promise.all(
        all.map(async (t) => {
          try {
            const r = routeGid(t.gid);
            const st = await r.engine.status(r.id);
            return { ...t, ...st };
          } catch {
            return { ...t, status: 'unknown' };
          }
        }),
      );
      ok(res, results);
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  router.get('/tasks/:gid', async (req, res) => {
    try {
      const r = routeGid(req.params.gid);
      const st = await r.engine.status(r.id);
      ok(res, st);
    } catch (e) {
      fail(res, 404, e.message);
    }
  });

  router.delete('/tasks/:gid', async (req, res) => {
    try {
      const r = routeGid(req.params.gid);
      await r.engine.remove(r.id);
      r.engine.untrack(r.id);
      ok(res, { removed: req.params.gid });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  router.post('/tasks/:gid/pause', async (req, res) => {
    try {
      const r = routeGid(req.params.gid);
      await r.engine.pause(r.id);
      ok(res, { paused: req.params.gid });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  router.post('/tasks/:gid/resume', async (req, res) => {
    try {
      const r = routeGid(req.params.gid);
      await r.engine.resume(r.id);
      ok(res, { resumed: req.params.gid });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  router.post('/tasks/:gid/import', async (req, res) => {
    try {
      let ownerId = userId(req);
      if (!ownerId) {
        // API-token / default-key auth carries no user context — attribute the
        // imported files to the first sudo user so apiKey callers can save.
        const r = await pool.query("SELECT id FROM users WHERE role = 'sudo' ORDER BY created_at LIMIT 1");
        ownerId = r.rows.length ? r.rows[0].id : null;
        if (!ownerId) return fail(res, 401, '未登录或登录已失效');
      }

      const r = routeGid(req.params.gid);
      if (r.engine === engines.amule) {
        return fail(res, 400, 'aMule 不提供文件信息,请在 amuleweb(http://<host>:4712)中查看/管理下载');
      }

      const st = await r.engine.status(r.id);
      if (st.status !== 'complete') return fail(res, 400, `下载未完成（当前状态: ${st.status}）`);

      const files = st.files || [];
      if (files.length === 0) return fail(res, 400, '引擎未返回文件信息');

      const tracked = Object.values(engines)
        .flatMap((en) => en.listTracked())
        .find((t) => t.gid === req.params.gid);
      const sourceDesc = tracked ? tracked.source : '下载';
      const description = (req.body && req.body.description) || `下载自 ${sourceDesc}`;

      const imported = [];
      for (const f of files) {
        const raw = f.path;
        if (!raw) continue;
        let fp;
        try {
          fp = decodeURIComponent(raw);
        } catch {
          fp = raw;
        }
        if (!fs.existsSync(fp)) continue;
        const row = await store.importToFiles(pool, {
          srcPath: fp,
          originalName: sanitizeFilename(path.basename(fp)),
          ownerId,
          description,
        });
        imported.push(row);
      }

      ok(res, { imported, count: imported.length });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  // --- torrent file upload (qBittorrent) ---
  router.post('/torrent/upload', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) return fail(res, 400, '缺少 file 字段');
      const buf = fs.readFileSync(req.file.path);
      fs.unlink(req.file.path, () => {});
      const name = sanitizeFilename(req.file.originalname);
      const gid = await engines.qbt.addTorrentFile(buf, name);
      ok(res, { gid, name, engine: 'qbittorrent' });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  // --- ed2k tools ---
  router.post('/ed2k/parse', (req, res) => {
    try {
      const { url } = req.body || {};
      if (!url) return fail(res, 400, '缺少 url');
      ok(res, ed2k.parseEd2k(url));
    } catch (e) {
      fail(res, 400, e.message);
    }
  });

  router.post('/ed2k/hash', hashUpload.single('file'), async (req, res) => {
    try {
      if (!req.file) return fail(res, 400, '缺少 file 字段');
      const hash = await ed2k.ed2kHashFile(req.file.path);
      fs.unlink(req.file.path, () => {});
      ok(res, { hash, algorithm: 'ed2k', chunkSize: ed2k.CHUNK_SIZE });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  router.post('/ed2k/make', hashUpload.single('file'), async (req, res) => {
    try {
      if (!req.file) return fail(res, 400, '缺少 file 字段');
      const stat = fs.statSync(req.file.path);
      const hash = await ed2k.ed2kHashFile(req.file.path);
      fs.unlink(req.file.path, () => {});
      const scheme = (req.body && req.body.scheme) === 'ed2ks' ? 'ed2ks' : 'ed2k';
      const link = ed2k.makeEd2kLink({
        name: sanitizeFilename(req.file.originalname),
        size: stat.size,
        hash,
        scheme,
      });
      ok(res, { link, hash, size: stat.size, name: sanitizeFilename(req.file.originalname) });
    } catch (e) {
      fail(res, 500, e.message);
    }
  });

  app.use('/api/v1/download-manager', router);

  // Preload — probe binaries and bring daemons up in the background so that
  // the first task creation does not block on a cold start.
  for (const [key, engine] of Object.entries(engines)) {
    if (key === 'aria2') {
      engine.start().catch((e) => console.warn('[download-manager] aria2 未就绪:', e.message.split('\n')[0]));
    } else {
      engine
        .ensure()
        .catch((e) =>
          console.warn('[download-manager] ' + engine.name + ' 启动失败(创建任务时会重试):', e.message.split('\n')[0]),
        );
    }
  }
};
