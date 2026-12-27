const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT || '3000', 10);

function loadKeys() {
  const k2 = process.env.API_KEY_L2;
  const k3 = process.env.API_KEY_L3;
  if (!k2 || !k3) throw new Error('set API_KEY_L2 and API_KEY_L3');
  return { L2: k2, L3: k3 };
}

function loadPem() {
  const p =
    process.env.SIGNING_PEM ||
    fs.readFileSync(process.env.PEM_PATH || path.join(__dirname, '..', '..', '..', '.keys', 'signing-key.pem'), 'utf8');
  return p;
}

function jsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function jsonRes(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

const API_KEYS = loadKeys();
const PEM = loadPem();

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  if (req.method !== 'POST') {
    jsonRes(res, 405, { error: 'only POST' });
    return;
  }

  let body;
  try {
    body = await jsonBody(req);
  } catch {
    jsonRes(res, 400, { error: 'bad json' });
    return;
  }

  const { key, level } = body || {};
  if (!level || (level !== 'L2' && level !== 'L3')) {
    jsonRes(res, 400, { error: 'invalid level' });
    return;
  }
  if (!key || key !== API_KEYS[level]) {
    jsonRes(res, 403, { error: 'invalid key' });
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/auth') {
    const aesKey = crypto.createHash('sha256').update(key, 'utf8').digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    const pt = JSON.stringify({ level, timestamp: new Date().toISOString() });
    const ct = Buffer.concat([cipher.update(pt, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    jsonRes(res, 200, { iv: iv.toString('hex'), ct: ct.toString('hex'), tag: tag.toString('hex') });
    return;
  }

  if (url.pathname === '/sign') {
    const { files } = body || {};
    if (!files || typeof files !== 'object') {
      jsonRes(res, 400, { error: 'missing files' });
      return;
    }
    try {
      const manifest = {
        version: 1,
        files,
        archiveHash: '',
        level,
        timestamp: new Date().toISOString(),
        signer: 'ipm-signing-key',
      };
      const sign = crypto.createSign('sha384');
      sign.update(JSON.stringify(manifest));
      sign.end();
      const sig = sign.sign(PEM, 'base64');
      jsonRes(res, 200, { ...manifest, signature: sig, algorithm: 'sha384' });
    } catch (e) {
      jsonRes(res, 500, { error: e.message });
    }
    return;
  }

  jsonRes(res, 404, { error: 'not found' });
});

server.listen(PORT, () => {
  console.log(`signing-server on :${PORT} (zero deps)`);
  console.log(`L2 key: ${API_KEYS.L2.substring(0, 12)}...`);
  console.log(`L3 key: ${API_KEYS.L3.substring(0, 12)}...`);
});
