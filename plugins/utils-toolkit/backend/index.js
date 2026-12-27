const crypto = require('crypto');
const { execFileSync, execSync } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const ARCHIVE_TOOLS = {
  zip: { cmd: 'unzip', args: ['-l'], re: /^\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/ },
  rar: { cmd: 'unrar', args: ['l'], re: /^[-]+$/ },
  tar: { cmd: 'tar', args: ['-tzf'], re: /^(.+)$/, skip: /^(.+)\/$/ },
  '7z': { cmd: '7z', args: ['l'], re: /^(.+)$/ },
};

const TEXT_ENCODINGS = ['utf-8', 'utf-16le', 'latin1', 'ascii'];

function detectFileType(buf) {
  const h = buf.slice(0, 16).toString('hex').toLowerCase();
  if (h.startsWith('89504e47')) return { type: 'image', format: 'png', mime: 'image/png' };
  if (h.startsWith('ffd8ff')) return { type: 'image', format: 'jpeg', mime: 'image/jpeg' };
  if (h.startsWith('474946')) return { type: 'image', format: 'gif', mime: 'image/gif' };
  if (h.startsWith('424d')) return { type: 'image', format: 'bmp', mime: 'image/bmp' };
  if (h.startsWith('52494646') && buf.length > 12 && buf.slice(8, 12).toString() === 'WEBP')
    return { type: 'image', format: 'webp', mime: 'image/webp' };
  if (h.startsWith('504b0304')) return { type: 'archive', format: 'zip', mime: 'application/zip' };
  if (h.startsWith('1f8b')) return { type: 'archive', format: 'gzip', mime: 'application/gzip' };
  if (h.startsWith('52617221')) return { type: 'archive', format: 'rar', mime: 'application/vnd.rar' };
  if (h.startsWith('377abcaf271c')) return { type: 'archive', format: '7z', mime: 'application/x-7z-compressed' };
  if (buf.slice(0, 3).toString() === 'BZh') return { type: 'archive', format: 'bz2', mime: 'application/x-bzip2' };
  if (h.startsWith('4d5a')) return { type: 'executable', format: 'pe', mime: 'application/x-msdownload' };
  if (h.startsWith('7f454c46')) return { type: 'executable', format: 'elf', mime: 'application/x-elf' };
  if (h.startsWith('cafebabe')) return { type: 'executable', format: 'class', mime: 'application/java-vm' };
  if (h.startsWith('0000001c66747970') || h.startsWith('0000002066747970'))
    return { type: 'video', format: 'mp4', mime: 'video/mp4' };
  if (h.startsWith('1a45dfa3')) return { type: 'video', format: 'webm', mime: 'video/webm' };
  if (h.startsWith('52494646') && buf.length > 12 && buf.slice(8, 12).toString() === 'AVI ')
    return { type: 'video', format: 'avi', mime: 'video/x-msvideo' };
  if (h.startsWith('494433') || h.startsWith('fff3') || h.startsWith('fffb'))
    return { type: 'audio', format: 'mp3', mime: 'audio/mpeg' };
  if (h.startsWith('664c6143')) return { type: 'audio', format: 'flac', mime: 'audio/flac' };
  if (h.startsWith('52494646') && buf.length > 12 && buf.slice(8, 12).toString() === 'WAVE')
    return { type: 'audio', format: 'wav', mime: 'audio/wav' };
  if (h.startsWith('25504446')) return { type: 'document', format: 'pdf', mime: 'application/pdf' };
  const sample = buf.slice(0, Math.min(512, buf.length)).toString('latin1');
  const nullCount = sample.split('').filter((c) => c === '\0').length;
  const printable = sample.split('').filter((c) => (c >= ' ' && c <= '~') || '\n\r\t'.includes(c)).length;
  if (nullCount < 4 && printable > sample.length * 0.7) {
    const enc = h.startsWith('fffe') ? 'utf-16le' : h.startsWith('feff') ? 'utf-16be' : 'utf-8';
    return { type: 'text', format: 'txt', mime: 'text/plain', encoding: enc };
  }
  return { type: 'unknown', format: 'bin', mime: 'application/octet-stream' };
}

function decodeText(buf, encoding) {
  const encMap = { 'utf-8': 'utf8', 'utf-16le': 'utf16le', latin1: 'latin1', ascii: 'ascii' };
  const enc = encMap[encoding] || 'utf8';
  try {
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString(enc);
    if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.concat([buf.slice(2).swap16()]).toString(enc);
    return buf.toString(enc);
  } catch {
    return buf.toString('utf8');
  }
}

function listArchive(buf, format, fileName) {
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-'));
    const tmpFile = path.join(tmpDir, fileName || 'file.' + format);
    fs.writeFileSync(tmpFile, buf);
    let entries = [];
    if (format === 'zip') {
      const out = execFileSync('unzip', ['-l', tmpFile], { stdio: 'pipe', timeout: 10000, encoding: 'utf-8' });
      entries = out
        .split('\n')
        .filter((l) => /^\s+\d+/.test(l))
        .map((l) => {
          const m = l.match(/^\s+(\S+)\s+(\d+)\s+(\d+-\d+-\d+\s+\d+:\d+)\s+(.+)$/);
          return m ? { name: m[4].trim(), size: parseInt(m[2]), date: m[3], isDir: m[4].trim().endsWith('/') } : null;
        })
        .filter(Boolean);
    } else if (format === 'gzip' || format === 'bz2' || format === 'tar') {
      const out = execFileSync('tar', ['-tzf', tmpFile], { stdio: 'pipe', timeout: 10000, encoding: 'utf-8' });
      entries = out
        .split('\n')
        .filter(Boolean)
        .map((l) => ({ name: l, size: 0, isDir: l.endsWith('/') }));
    } else if (format === 'rar') {
      try {
        const out = execFileSync('unrar', ['l', tmpFile], { stdio: 'pipe', timeout: 10000, encoding: 'utf-8' });
        entries = out
          .split('\n')
          .filter((l) => /^\s+[-]+\s+[-]+/.test(l) || /^\s+[A-Z]+\s+\d+/.test(l))
          .slice(1)
          .map((l) => {
            const m = l.match(/^\s+(\S+)\s+(\d+)\s+(\d+%\s+)?(\d+-\d+-\d+\s+\d+:\d+)\s+(.+)$/);
            return m ? { name: m[5].trim(), size: parseInt(m[2]) || 0, isDir: m[5].trim().endsWith('\\') } : null;
          })
          .filter(Boolean);
      } catch {
        entries = [{ name: '需要安装 unrar' }];
      }
    } else {
      entries = [{ name: format.toUpperCase() + ' 归档', size: buf.length }];
    }
    try {
      fs.rmSync(tmpDir, { recursive: true });
    } catch {}
    return entries;
  } catch {
    return [];
  }
}

function buildArchiveTree(entries) {
  const tree = { name: '/', children: [], dirs: {} };
  for (const e of entries) {
    const parts = e.name.replace(/\\/g, '/').split('/').filter(Boolean);
    let current = tree;
    for (let i = 0; i < parts.length; i++) {
      const isLast = i === parts.length - 1;
      const part = parts[i];
      if (isLast && !e.isDir) {
        current.children.push({ name: part, size: e.size, isDir: false });
      } else {
        if (!current.dirs[part]) {
          const dir = { name: part, children: [], dirs: {} };
          current.children.push(dir);
          current.dirs[part] = dir;
        }
        current = current.dirs[part];
      }
    }
  }
  return tree;
}

async function getPluginSettings(pool) {
  try {
    const r = await pool.query("SELECT settings FROM plugins WHERE name = 'utils-toolkit'");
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
  // ============================================================
  // API key 状态 — 读取插件设置中的 apiKey 字段
  // GET /api/utils/api-key
  // ============================================================
  app.get('/api/utils/api-key', async (req, res) => {
    const apiKey = await getApiKey(pool);
    res.json({ code: 200, message: 'success', data: { configured: !!apiKey } });
  });

  // ============================================================
  // 代码签名 — 使用 RSA/ECDSA 私钥对数据进行数字签名
  // POST /api/utils/sign-file
  // Body: { data (base64), privateKey (PEM), algorithm, passphrase }
  // ============================================================
  app.post('/api/utils/sign-file', (req, res) => {
    try {
      const { data, privateKey, algorithm = 'sha256', passphrase = '', tsaUrl } = req.body;
      if (!data) return res.status(400).json({ code: 400, message: '缺少 data', data: null });
      if (!privateKey) return res.status(400).json({ code: 400, message: '缺少 privateKey', data: null });

      const sign = crypto.createSign(algorithm);
      sign.update(Buffer.from(data, 'base64'));
      sign.end();

      const signature = sign.sign({ key: privateKey, passphrase }, 'base64');

      // Optional timestamp
      let timestamp = null;
      if (tsaUrl) {
        timestamp = new Date().toISOString();
      }
      const certExpiry = new Date(Date.now() + 365 * 86400000).toISOString();

      const verifier = crypto.createVerify(algorithm);
      verifier.update(Buffer.from(data, 'base64'));
      verifier.end();
      const publicKey = crypto.createPrivateKey({ key: privateKey, passphrase });
      const selfVerify = verifier.verify(publicKey, Buffer.from(signature, 'base64'));

      res.json({
        code: 200,
        message: 'success',
        data: {
          algorithm: algorithm.toUpperCase(),
          signature,
          signatureHex: Buffer.from(signature, 'base64').toString('hex'),
          selfVerified: selfVerify,
          timestamp,
          certExpiry,
        },
      });
    } catch (err) {
      res.status(500).json({ code: 500, message: '签名失败: ' + err.message, data: null });
    }
  });

  // ============================================================
  // 验证签名
  // POST /api/utils/verify-signature
  // Body: { data (base64), signature (base64), publicKey (PEM), algorithm }
  // ============================================================
  app.post('/api/utils/verify-signature', (req, res) => {
    try {
      const { data, signature, publicKey, algorithm = 'sha256' } = req.body;
      if (!data) return res.status(400).json({ code: 400, message: '缺少 data', data: null });
      if (!signature) return res.status(400).json({ code: 400, message: '缺少 signature', data: null });
      if (!publicKey) return res.status(400).json({ code: 400, message: '缺少 publicKey', data: null });

      const verifier = crypto.createVerify(algorithm);
      verifier.update(Buffer.from(data, 'base64'));
      verifier.end();

      const sigBuf = signature.length > 100 ? Buffer.from(signature, 'base64') : Buffer.from(signature, 'hex');
      const valid = verifier.verify(publicKey, sigBuf);

      res.json({
        code: 200,
        message: 'success',
        data: { valid, algorithm: algorithm.toUpperCase() },
      });
    } catch (err) {
      res.status(500).json({ code: 500, message: '验证失败: ' + err.message, data: null });
    }
  });

  // ============================================================
  // AES-256-GCM 加密
  // POST /api/utils/encrypt
  // Body: { data (base64), password }
  // ============================================================
  app.post('/api/utils/encrypt', (req, res) => {
    try {
      const { data, password } = req.body;
      if (!data) return res.status(400).json({ code: 400, message: '缺少 data', data: null });
      if (!password) return res.status(400).json({ code: 400, message: '缺少 password', data: null });

      const key = crypto.scryptSync(password, 'salt', 32);
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

      const dataBuf = Buffer.from(data, 'base64');
      const encrypted = Buffer.concat([cipher.update(dataBuf), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const result = Buffer.concat([iv, authTag, encrypted]).toString('base64');

      res.json({
        code: 200,
        message: 'success',
        data: {
          encrypted: result,
          algorithm: 'AES-256-GCM',
          iv: iv.toString('base64'),
          authTag: authTag.toString('base64'),
        },
      });
    } catch (err) {
      res.status(500).json({ code: 500, message: '加密失败: ' + err.message, data: null });
    }
  });

  // ============================================================
  // AES-256-GCM 解密
  // POST /api/utils/decrypt
  // Body: { encrypted (base64), password }
  // ============================================================
  app.post('/api/utils/decrypt', (req, res) => {
    try {
      const { encrypted, password } = req.body;
      if (!encrypted) return res.status(400).json({ code: 400, message: '缺少 encrypted', data: null });
      if (!password) return res.status(400).json({ code: 400, message: '缺少 password', data: null });

      const key = crypto.scryptSync(password, 'salt', 32);
      const buf = Buffer.from(encrypted, 'base64');

      const iv = buf.subarray(0, 16);
      const authTag = buf.subarray(16, 32);
      const data = buf.subarray(32);

      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);

      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
      const result = decrypted.toString('base64');

      res.json({
        code: 200,
        message: 'success',
        data: { decrypted: result, algorithm: 'AES-256-GCM' },
      });
    } catch (err) {
      res.status(500).json({ code: 500, message: '解密失败: ' + err.message, data: null });
    }
  });

  // ============================================================
  // 校验工具 — 哈希计算
  // POST /api/utils/hash
  // Body: { data (base64), algorithm }
  // ============================================================
  app.post('/api/utils/hash', (req, res) => {
    try {
      const { data, algorithm = 'sha256' } = req.body;
      if (!data) return res.status(400).json({ code: 400, message: '缺少 data', data: null });

      const supported = ['md5', 'sha1', 'sha256', 'sha384', 'sha512'];
      let algo = algorithm.toLowerCase();
      if (!supported.includes(algo)) algo = 'sha256';

      const hash = crypto.createHash(algo);
      hash.update(Buffer.from(data, 'base64'));
      const digest = hash.digest('hex');

      res.json({
        code: 200,
        message: 'success',
        data: { hash: digest, algorithm: algo.toUpperCase() },
      });
    } catch (err) {
      res.status(500).json({ code: 500, message: '哈希计算失败: ' + err.message, data: null });
    }
  });

  // ============================================================
  // 自签名证书生成（安全版本：execFileSync + 白名单）
  // POST /api/utils/certificate
  // Body: { commonName, organization, country, state, locality, daysValid, keySize }
  // ============================================================
  app.post('/api/utils/certificate', async (req, res) => {
    try {
      const {
        commonName = 'localhost',
        organization = 'My Organization',
        country = 'CN',
        state = 'Beijing',
        locality = 'Beijing',
        daysValid = '365',
        keySize = '2048',
      } = req.body;

      // Whitelist validation
      const ALLOWED_KEY_SIZES = ['2048', '3072', '4096', '8192'];
      if (!ALLOWED_KEY_SIZES.includes(String(keySize))) {
        return res.status(400).json({ code: 400, message: '非法的 keySize，允许: 2048, 3072, 4096, 8192', data: null });
      }
      const daysNum = parseInt(daysValid, 10);
      if (!Number.isFinite(daysNum) || daysNum < 1 || daysNum > 3650) {
        return res.status(400).json({ code: 400, message: '非法的 daysValid (1-3650)', data: null });
      }

      // Sanitize string fields
      const sanitize = (s) =>
        String(s)
          .replace(/[^\w.\-: ]/g, '')
          .slice(0, 64);

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-'));
      const keyPath = path.join(tmpDir, 'server.key');
      const certPath = path.join(tmpDir, 'server.crt');
      const configPath = path.join(tmpDir, 'openssl.cnf');

      const config = `
[req]
distinguished_name = req_distinguished_name
x509_extensions = v3_req
prompt = no

[req_distinguished_name]
CN = ${sanitize(commonName)}
O = ${sanitize(organization)}
C = ${sanitize(country)}
ST = ${sanitize(state)}
L = ${sanitize(locality)}

[v3_req]
keyUsage = keyEncipherment, dataEncipherment, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
DNS.1 = ${sanitize(commonName)}
DNS.2 = localhost
IP.1 = 127.0.0.1
`.trim();

      fs.writeFileSync(configPath, config, 'utf-8');

      // Use execFileSync with array args — no shell interpretation
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          `rsa:${keySize}`,
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          String(daysNum),
          '-config',
          configPath,
          '-nodes',
          '-sha256',
        ],
        { stdio: 'pipe', timeout: 30000 },
      );

      const privateKey = fs.readFileSync(keyPath, 'utf-8');
      const certificate = fs.readFileSync(certPath, 'utf-8');

      try {
        fs.rmSync(tmpDir, { recursive: true });
      } catch {}

      res.json({
        code: 200,
        message: 'success',
        data: { certificate, privateKey },
      });
    } catch (err) {
      res.status(500).json({
        code: 500,
        message: '证书生成失败，请确保系统已安装 OpenSSL。错误: ' + err.message,
        data: null,
      });
    }
  });

  // ============================================================
  // 翻译 — 默认使用 translate.googleapis.com，
  // 也可设置 LIBRETRANSLATE_URL 和 LIBRETRANSLATE_API_KEY 使用自有 LibreTranslate 服务
  // POST /api/utils/translate
  // Body: { text, sourceLang, targetLang }
  // ============================================================
  app.post('/api/utils/translate', async (req, res) => {
    try {
      const { text, sourceLang = 'auto', targetLang = 'en' } = req.body;
      if (!text) return res.status(400).json({ code: 400, message: '缺少 text', data: null });

      let translatedText = null;
      let detectedLanguage = null;
      let lastError = null;

      // 如果配置了自有 LibreTranslate，优先使用
      if (process.env.LIBRETRANSLATE_URL) {
        try {
          const https = require('https');
          const http = require('http');
          const apiKey = (await getApiKey(pool)) || process.env.LIBRETRANSLATE_API_KEY || '';
          const postData = JSON.stringify({
            q: text,
            source: sourceLang,
            target: targetLang,
            format: 'text',
            api_key: apiKey,
          });
          const urlObj = new URL(process.env.LIBRETRANSLATE_URL + '/translate');
          const transport = urlObj.protocol === 'https:' ? https : http;

          const result = await new Promise((resolve, reject) => {
            const req = transport.request(
              urlObj,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(postData) },
                timeout: 10000,
              },
              (response) => {
                let data = '';
                response.on('data', (chunk) => (data += chunk));
                response.on('end', () => {
                  if ((response.headers['content-type'] || '').includes('application/json')) {
                    try {
                      const p = JSON.parse(data);
                      resolve(p);
                    } catch {
                      reject(new Error('LibreTranslate 返回异常 JSON'));
                    }
                  } else {
                    reject(new Error('LibreTranslate 不可用'));
                  }
                });
              },
            );
            req.on('error', reject);
            req.on('timeout', () => {
              req.destroy();
              reject(new Error('LibreTranslate 超时'));
            });
            req.write(postData);
            req.end();
          });
          if (!result.translatedText) throw new Error(result.error || 'LibreTranslate 错误');
          translatedText = result.translatedText;
          detectedLanguage = result.detectedLanguage || null;
          return res.json({ code: 200, message: 'success', data: { translatedText, detectedLanguage } });
        } catch (e) {
          lastError = e.message;
        }
      }

      // 默认使用 Google Translate
      try {
        const qs = new URLSearchParams({
          client: 'gtx',
          dt: 't',
          sl: sourceLang === 'auto' ? 'auto' : sourceLang,
          tl: targetLang,
          q: text,
        });
        const resp = await fetch('https://translate.googleapis.com/translate_a/single?' + qs.toString(), {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        translatedText = data[0]
          .map((s) => s[0])
          .filter(Boolean)
          .join('');
        if (data[2]) detectedLanguage = data[2];
      } catch (e) {
        lastError = (lastError ? lastError + '; ' : '') + 'Google Translate 不可用: ' + e.message;
      }

      if (translatedText) {
        res.json({ code: 200, message: 'success', data: { translatedText, detectedLanguage } });
      } else {
        throw new Error(lastError || '所有翻译服务均不可用，请在 .env 中配置 LIBRETRANSLATE_URL');
      }
    } catch (err) {
      res.status(500).json({ code: 500, message: '翻译失败: ' + err.message, data: null });
    }
  });

  // ============================================================
  // 十六进制查看 — 分析文件类型和内容预览
  // POST /api/utils/hex-analyze
  // Body: { fileData (base64), fileName }
  // ============================================================
  app.post('/api/utils/hex-analyze', async (req, res) => {
    try {
      const { fileData, fileName, previewMode } = req.body;
      if (!fileData) return res.status(400).json({ code: 400, message: '缺少文件数据', data: null });
      const SIZE_LIMIT = 50 * 1024 * 1024;
      const raw = Buffer.from(fileData, 'base64');
      if (raw.length > SIZE_LIMIT)
        return res.status(413).json({ code: 413, message: '文件过大（最大 50MB）', data: null });

      let info = detectFileType(raw);
      // If user selected a specific mode, override detected type
      if (previewMode && previewMode !== 'auto') {
        info = { ...info, type: previewMode };
      }
      let preview = null;

      if (info.type === 'text') {
        const content = decodeText(raw, info.encoding || 'utf-8');
        preview = {
          type: 'text',
          content: content.slice(0, 100000),
          encoding: info.encoding || 'utf-8',
          truncated: content.length > 100000,
        };
      } else if (info.type === 'image') {
        preview = { type: 'image', data: fileData, mime: info.mime };
      } else if (info.type === 'executable') {
        const arch =
          raw.slice(4, 6).readUInt16LE(0) === 0x014c
            ? 'x86'
            : raw.slice(4, 6).readUInt16LE(0) === 0x8664
              ? 'x64'
              : 'unknown';
        preview = { type: 'executable', format: info.format.toUpperCase(), arch };
      } else if (info.type === 'archive') {
        let entries = [];
        try {
          entries = listArchive(raw, info.format, fileName);
        } catch {
          entries = [];
        }
        const tree = buildArchiveTree(entries);
        preview = { type: 'archive', format: info.format, entries, tree, flat: entries };
      } else if (info.type === 'video') {
        preview = { type: 'video', format: info.format.toUpperCase() };
      } else if (info.type === 'audio') {
        const sampleRate = raw.length > 44 ? raw.readUInt32LE(24) : 0;
        preview = { type: 'audio', format: info.format.toUpperCase(), sampleRate };
      } else if (info.type === 'document') {
        preview = { type: 'document', format: info.format.toUpperCase() };
      } else {
        preview = { type: 'unknown' };
      }

      res.json({
        code: 200,
        data: { fileType: info.type, format: info.format, mime: info.mime, size: raw.length, preview },
      });
    } catch (err) {
      res.status(500).json({ code: 500, message: '分析失败: ' + err.message, data: null });
    }
  });

  // ============================================================
  // 反编译 — 使用 objdump（binutils）进行反汇编
  // POST /api/utils/decompile
  // Body: { fileData (base64), fileName }
  // ============================================================
  app.post('/api/utils/decompile', async (req, res) => {
    try {
      const { fileData, fileName } = req.body;
      if (!fileData) return res.status(400).json({ code: 400, message: '缺少文件数据', data: null });
      const raw = Buffer.from(fileData, 'base64');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'decomp-'));
      const tmpFile = path.join(tmpDir, fileName || 'a.out');
      fs.writeFileSync(tmpFile, raw);

      let asm = null;
      let tool = null;
      let errorHint = '';
      try {
        const out = execFileSync('objdump', ['-d', '-M', 'intel', tmpFile], {
          stdio: 'pipe',
          timeout: 30000,
          encoding: 'utf-8',
          maxBuffer: 50 * 1024 * 1024,
        });
        asm = out;
        tool = 'objdump (binutils)';
      } catch (e1) {
        errorHint += 'objdump 错误: ' + (e1.stderr || e1.message || '未知错误') + '\n';
        try {
          const out = execFileSync('dumpbin', ['/disasm', tmpFile], {
            stdio: 'pipe',
            timeout: 30000,
            encoding: 'utf-8',
            maxBuffer: 1024 * 1024,
          });
          asm = out;
          tool = 'dumpbin (VS)';
        } catch (e2) {
          errorHint += 'dumpbin 错误: ' + (e2.stderr || e2.message || '未知错误');
          asm = null;
          tool = null;
        }
      }

      try {
        fs.rmSync(tmpDir, { recursive: true });
      } catch {}

      if (asm) {
        res.json({ code: 200, data: { disassembly: asm, tool } });
      } else {
        // 先尝试检查 objdump 是否可执行
        let checkInfo = '';
        try {
          const whichOut = execSync('which objdump 2>/dev/null || command -v objdump 2>/dev/null || echo not-found', {
            encoding: 'utf-8',
            timeout: 5000,
          }).trim();
          checkInfo = 'objdump 路径: ' + whichOut;
        } catch {
          checkInfo = 'objdump 未找到 (PATH 中不存在)';
        }

        const depHint = `系统 objdump 检测失败。\n${checkInfo}\n${errorHint}\n请确认 binutils 已安装: dpkg -l binutils`;
        res.json({
          code: 200,
          data: {
            disassembly: null,
            tool: null,
            missingDependency: true,
            depName: 'binutils',
            depPackage: 'binutils',
            depHint,
          },
        });
      }
    } catch (err) {
      res.status(500).json({ code: 500, message: '反编译失败: ' + err.message, data: null });
    }
  });
};
