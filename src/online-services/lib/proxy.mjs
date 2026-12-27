// 受限网络代理: 调用方提供 token + 目标 URL, 服务端代为请求, 控制白名单/大小/超时
import { URL } from 'node:url';
import dns from 'node:dns/promises';

const ALLOW_HOST_RE = /^[a-z0-9.-]+$/i;
const BLOCKED_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
const BLOCKED_SUFFIXES = ['.local', '.internal', '.intranet', '.corp'];
const MAX_BYTES = 5 * 1024 * 1024; // 5 MiB
const TIMEOUT_MS = 15000;

export async function probeHostAllowed(hostname) {
  if (!hostname) return false;
  if (BLOCKED_HOSTS.has(hostname)) return false;
  if (!ALLOW_HOST_RE.test(hostname)) return false;
  for (const sfx of BLOCKED_SUFFIXES) if (hostname.endsWith(sfx)) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return false;  // 不允许直接 IP
  try {
    const addrs = await dns.lookup(hostname, { all: true });
    for (const a of addrs) {
      if (a.address === '127.0.0.1' || a.address === '::1' || a.address.startsWith('0.')) return false;
      if (a.address.startsWith('10.') || a.address.startsWith('192.168.') || a.address.startsWith('169.254.')) return false;
    }
  } catch { return false; }
  return true;
}

export async function proxyFetch(rawUrl, { method = 'GET', headers = {}, body = null } = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return { error: 'URL 格式错误' }; }
  if (!['http:', 'https:'].includes(url.protocol)) return { error: '只支持 http(s)' };
  if (!(await probeHostAllowed(url.hostname))) return { error: '目标主机被拒绝(私有/本地/内网地址)' };

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(rawUrl, {
      method,
      headers: { 'user-agent': 'IPManager-Proxy/1.0', ...headers },
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      signal: ctl.signal,
      redirect: 'follow',
    });
    const reader = resp.body.getReader();
    let received = 0;
    const chunks = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_BYTES) return { error: `响应过大(>${MAX_BYTES} 字节)` };
      chunks.push(value);
    }
    const buf = Buffer.concat(chunks);
    return {
      ok: resp.ok, status: resp.status,
      headers: Object.fromEntries(resp.headers.entries()),
      bodyBase64: buf.toString('base64'),
      bytes: buf.length,
      finalUrl: resp.url,
    };
  } catch (e) {
    return { error: e.name === 'AbortError' ? `请求超时(${TIMEOUT_MS}ms)` : e.message };
  } finally {
    clearTimeout(timer);
  }
}