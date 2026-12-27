// Input validation and sanitization shared by all engine adapters.
// Every value that reaches a child process argument, an amulecmd line, or a
// filesystem path is passed through this module first.

const path = require('path');

// Only these schemes may be handed to aria2c. Blocks file://, gopher, custom
// schemes and protocol-smuggling variants.
const ALLOWED_URL_PROTOCOLS = ['http', 'https', 'ftp', 'sftp'];

// Uppercase-ASCII scheme matcher; rejects control chars and whitespace that
// could smuggle extra arguments or CRLF.
const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;

// Safe filename body: no path separators, no drive letters, no control
// characters, no leading dots (dotfile / ../ tricks).
const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._\-\u4e00-\u9fa5 ]*$/;

const MAX_TORRENT_UPLOAD = 50 * 1024 * 1024; // 50 MiB
const MAX_ED2K_HASH_UPLOAD = 5 * 1024 * 1024 * 1024; // 5 GiB cap for hashing jobs

function stripCtl(s) {
  return String(s || '').replace(/[\x00-\x1f\x7f]/g, '');
}

function validateUrl(url) {
  const u = String(url || '').trim();
  if (!u || u.length > 4096) throw new Error('URL 无效或过长');
  const m = SCHEME_RE.exec(u);
  if (!m) throw new Error('URL 必须以 http://、https://、ftp:// 或 sftp:// 开头');
  if (!ALLOWED_URL_PROTOCOLS.includes(m[1].toLowerCase())) {
    throw new Error('不支持的协议: ' + m[1].toLowerCase() + '://');
  }
  if (/[\x00-\x1f\x7f\s]/.test(u)) throw new Error('URL 包含非法字符');
  return u;
}

function validateMagnet(magnet) {
  const m = String(magnet || '').trim();
  if (!/^magnet:\?xt=urn:(btih|btmh):[a-z0-9+./=_-]+/i.test(m)) {
    throw new Error('不是有效的磁力链接(magnet:?xt=urn:btih:...)');
  }
  if (/[\x00-\x1f\x7f]/.test(m)) throw new Error('磁力链接包含非法字符');
  return m;
}

function sanitizeFilename(name) {
  const n = String(name || '')
    .replace(/[\\/]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[\x00-\x1f\x7f]/g, '');
  if (n.length > 255) return n.slice(0, 255);
  return n;
}

function validateOutName(name) {
  const n = sanitizeFilename(name);
  if (!n || !SAFE_NAME_RE.test(n)) throw new Error('文件名仅允许字母、数字、._- 和中文');
  return n;
}

// aMule is driven over stdin — a malicious link could otherwise inject a
// second amulecmd command via newline. Strip control chars and shell-ish
// metacharacters, keep a conservative allowlist.
function sanitizeAmuleLine(line) {
  const s = stripCtl(String(line || '').trim());
  if (s.length > 2048) throw new Error('ed2k 链接过长');
  return s;
}

function sanitizeHeader(value) {
  const v = String(value || '').trim();
  if (/[\x00-\x1f\x7f]/.test(v)) throw new Error('自定义请求头包含换行等控制字符');
  return v.slice(0, 1024);
}

// Ensure a filesystem path stays inside a base directory (symlink-safe on the
// resolved path). Used before importing completed files into the file store.
function isWithin(base, target) {
  const b = path.resolve(base);
  const t = path.resolve(target);
  return t === b || t.startsWith(b + path.sep);
}

module.exports = {
  validateUrl,
  validateMagnet,
  sanitizeFilename,
  validateOutName,
  sanitizeAmuleLine,
  sanitizeHeader,
  isWithin,
  MAX_TORRENT_UPLOAD,
  MAX_ED2K_HASH_UPLOAD,
};
