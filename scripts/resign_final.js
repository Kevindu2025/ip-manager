const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const tar = require('./lib/tar');

const PKG_DIR = 'pkg';
const PRIVATE_KEY = fs.readFileSync('.keys/signing-key.pem', 'utf8');
const PUBLIC_KEY = fs.readFileSync('.keys/signing-key.pub', 'utf8');
const TMP = 'C:/Users/Kevin/AppData/Local/Temp/_resign_final';

function getAllFiles(dir) {
  const result = [];
  function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const fp = path.join(d, e.name);
      if (e.isFile()) result.push(fp);
      else if (e.isDirectory()) walk(fp);
    }
  }
  walk(dir);
  return result;
}

function buildManifestPayload(m, files) {
  const sorted = {};
  for (const k of Object.keys(files || {}).sort()) sorted[k] = files[k];
  return Buffer.from(
    JSON.stringify({
      version: Number(m.version) || 1,
      files: sorted,
      archiveHash: m.archiveHash || '',
      level: m.level || '',
      timestamp: m.timestamp || '',
      signer: m.signer || '',
    }),
    'utf8',
  );
}

function sha256File(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

for (const plugin of ['utils-toolkit', 'web-search']) {
  const tgz = path.join(PKG_DIR, plugin + '.tgz');
  tar.extract(tgz, TMP);
  const root = path.join(TMP, plugin);

  const files = {};
  for (const f of getAllFiles(root)) {
    const rel = path.relative(root, f).replace(/\\/g, '/');
    if (rel === 'plugin.sig.json') continue;
    files[rel] = sha256File(f);
  }

  const sigContent = {
    version: 2,
    archiveHash: '',
    level: 'L3',
    timestamp: new Date().toISOString(),
    signer: 'ipm-signing-key',
  };
  const sign = crypto.createSign('sha384');
  sign.update(buildManifestPayload(sigContent, files));
  sign.end();
  const sig = sign.sign(PRIVATE_KEY, 'base64');

  const sigFile = {
    version: 2,
    files,
    archiveHash: '',
    signature: sig,
    algorithm: 'sha384',
    level: 'L3',
    timestamp: sigContent.timestamp,
    signer: sigContent.signer,
  };
  fs.writeFileSync(path.join(root, 'plugin.sig.json'), JSON.stringify(sigFile, null, 2));

  const raw = JSON.parse(fs.readFileSync(path.join(root, 'plugin.sig.json'), 'utf-8'));
  const v = crypto.createVerify(raw.algorithm || 'sha384');
  v.update(buildManifestPayload(raw, raw.files));
  v.end();
  const ok = v.verify(PUBLIC_KEY, Buffer.from(raw.signature, 'base64'));
  console.log(plugin + ': verify=' + ok + '  sig=' + sig.substring(0, 40) + '...');

  const old = tgz + '.old2';
  try {
    fs.renameSync(tgz, old);
  } catch (e) {}
  tar.create(tgz, TMP, [plugin]);
  console.log('  repacked ' + tgz);
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('Done');
