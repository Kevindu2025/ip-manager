const dns = require('dns/promises');
const path = require('path');
const fs = require('fs');

async function getPluginSettings(pool) {
  try {
    const r = await pool.query("SELECT settings FROM plugins WHERE name = 'web-search'");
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

// Default API key persisted by the main server (.api-key next to the app root)
let DEFAULT_API_KEY = null;
try {
  const apiKeyFile = path.resolve(__dirname, '..', '..', '..', '.api-key');
  if (fs.existsSync(apiKeyFile)) DEFAULT_API_KEY = fs.readFileSync(apiKeyFile, 'utf8').trim();
} catch {}

const PRIVATE_IP_RANGES = [
  /^10\./,
  /^172\.(1[6-9]|2[0-9]|3[01])\./,
  /^192\.168\./,
  /^127\./,
  /^169\.254\./,
  /^0\./,
  /^::1$/,
  /^fe80:/i,
  /^fc00:/i,
];

async function isPrivateOrBlocked(host) {
  let ips;
  try {
    ips = await dns.lookup(host, { all: true });
  } catch {
    return true;
  }
  return ips.some(({ address }) => PRIVATE_IP_RANGES.some((re) => re.test(address)));
}

module.exports = function (app, pool) {
  // Token check for the proxy (public route): header OR ?t= query (iframe).
  async function isTokenValid(token) {
    if (!token) return false;
    if (DEFAULT_API_KEY && token === DEFAULT_API_KEY) return true;
    try {
      const s = await pool.query(
        'SELECT 1 FROM sessions WHERE token = $1 AND (expires_at IS NULL OR expires_at > NOW())',
        [token],
      );
      if (s.rows.length > 0) return true;
      const t = await pool.query(
        'SELECT 1 FROM api_tokens WHERE token = $1 AND is_active = true AND (never_expires = true OR expires_at IS NULL OR expires_at > NOW())',
        [token],
      );
      return t.rows.length > 0;
    } catch {
      return false;
    }
  }

  // API key 状态 — 读取插件设置中的 apiKey 字段
  app.get('/api/web-search/api-key', async (req, res) => {
    const apiKey = await getApiKey(pool);
    res.json({ code: 200, message: 'success', data: { configured: !!apiKey } });
  });

  // SearXNG 本地实例搜索(JSON 模式)— 仅供本机 127.0.0.1:8880,不对外网
  app.get('/api/web-search/searxng', async (req, res) => {
    try {
      const auth = req.headers.authorization;
      const q = req.query.t;
      const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : typeof q === 'string' ? q : '';
      if (!(await isTokenValid(token))) {
        return res.status(401).json({ code: 401, message: '未登录', data: null });
      }
      const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!query) return res.status(400).json({ code: 400, message: 'Missing query', data: null });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      const searxngUrl = new URL('http://127.0.0.1:8880/search');
      searxngUrl.searchParams.set('q', query);
      searxngUrl.searchParams.set('format', 'json');
      // Use reachable engines by default (international ones time out on CN networks)
      if (typeof req.query.engines === 'string' && req.query.engines.trim()) {
        searxngUrl.searchParams.set('engines', req.query.engines.trim());
      } else {
        searxngUrl.searchParams.set('engines', 'baidu,bing,sogou,360search');
      }
      const response = await fetch(searxngUrl.href, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (!response.ok) {
        return res.status(502).json({ code: 502, message: `SearXNG 返回 ${response.status}`, data: null });
      }
      const data = await response.json();
      const results = Array.isArray(data.results)
        ? data.results
            .map((r) => ({
              title: r.title || '',
              url: r.url || '',
              content: r.content || '',
              engine: Array.isArray(r.engines) ? r.engines.join(', ') : r.engine || '',
            }))
            .filter((r) => r.url)
        : [];
      res.json({ code: 200, message: 'success', data: { results, unresponsive: data.unresponsive_engines || [] } });
    } catch (err) {
      res.status(502).json({ code: 502, message: 'SearXNG 不可用: ' + err.message, data: null });
    }
  });

  // Proxy endpoint for search results (strips X-Frame-Options for iframe embedding)
  app.get('/api/web-search/proxy', async (req, res) => {
    try {
      const auth = req.headers.authorization;
      const q = req.query.t;
      const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : typeof q === 'string' ? q : '';
      if (!(await isTokenValid(token))) {
        return res.status(401).json({ code: 401, message: '未登录', data: null });
      }

      const { url } = req.query;
      if (!url) return res.status(400).json({ code: 400, message: 'Missing url', data: null });

      let targetUrl;
      try {
        targetUrl = new URL(decodeURIComponent(url));
      } catch {
        return res.status(400).json({ code: 400, message: 'Invalid URL', data: null });
      }

      // 1. Only http/https allowed
      if (!/^https?:$/.test(targetUrl.protocol)) {
        return res.status(400).json({ code: 400, message: 'Only http/https allowed', data: null });
      }

      // 2. Block private/internal IPs
      if (await isPrivateOrBlocked(targetUrl.hostname)) {
        return res.status(403).json({ code: 403, message: 'Internal network blocked', data: null });
      }

      // 3. Fetch with timeout + size limit
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);

      const response = await fetch(targetUrl.href, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        redirect: 'follow',
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      // 4. Limit response size (5MB)
      const MAX_SIZE = 5 * 1024 * 1024;
      const reader = response.body.getReader();
      let received = 0;
      const chunks = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > MAX_SIZE) {
          reader.cancel();
          return res
            .status(413)
            .send(
              `<html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>响应过大</h2><p>搜索结果超过 5MB 限制</p></body></html>`,
            );
        }
        chunks.push(value);
      }
      let html = Buffer.concat(chunks).toString('utf-8');

      // Inject base tag for relative URLs
      const origin = targetUrl.origin;
      html = html.replace('<head>', `<head><base href="${origin}/">`);

      // Remove scripts to prevent execution issues in iframe
      html = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');

      // Remove X-Frame-Options and CSP headers
      res.removeHeader('X-Frame-Options');
      res.removeHeader('Content-Security-Policy');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (err) {
      res
        .status(502)
        .send(
          `<html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>无法加载搜索结果</h2><p>${err.message}</p><p>请尝试在新标签页中打开。</p></body></html>`,
        );
    }
  });
};
