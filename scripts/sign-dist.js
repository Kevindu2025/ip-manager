#!/usr/bin/env node
/**
 * Generate integrity manifest for the built dist/server tree.
 *
 *   1. Walk dist/server/**
 *   2. SHA-384 hash every file
 *   3. Sign the manifest with the maintainer's L3 private key
 *   4. Write dist/INTEGRITY-MANIFEST.json
 *
 * At server startup, integrity.ts loads this file, verifies its signature
 * against the public key, then re-hashes every file. If anything has been
 * modified after this script ran, server refuses to start (in strict mode).
 *
 * Usage:
 *   node scripts/sign-dist.js                    # generate + sign
 *   node scripts/sign-dist.js --verify           # verify only
 *   node scripts/sign-dist.js --verify --strict  # exit non-zero on mismatch
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const KEY_DIR = path.join(ROOT, '.keys');
const PRIVATE_KEY = path.join(KEY_DIR, 'signing-key.pem');
const PUBLIC_KEY = path.join(KEY_DIR, 'signing-key.pub');
const MANIFEST_PATH = path.join(DIST, 'INTEGRITY-MANIFEST.json');
const SERVER_DIR = path.join(DIST, 'server');

const args = new Set(process.argv.slice(2));
const VERIFY_ONLY = args.has('--verify');
const STRICT = args.has('--strict');

const ALGORITHM = 'sha384';

function sha384(file) {
  return crypto.createHash(ALGORITHM).update(fs.readFileSync(file)).digest('hex');
}

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile()) out.push(full);
    else if (entry.isDirectory()) out.push(...walk(full));
  }
  return out;
}

function generateManifest() {
  if (!fs.existsSync(SERVER_DIR)) {
    console.error(`✗ ${SERVER_DIR} 不存在 — 请先运行 npm run build`);
    process.exit(1);
  }

  const files = walk(SERVER_DIR);
  const map = {};
  for (const f of files) {
    const rel = path.relative(DIST, f).replace(/\\/g, '/');
    map[rel] = sha384(f);
  }

  if (!fs.existsSync(PRIVATE_KEY)) {
    console.error(`✗ 私钥缺失: ${PRIVATE_KEY}`);
    console.error('  运行 scripts/gen-new-keys.js 生成密钥对');
    process.exit(1);
  }

  const privPem = fs.readFileSync(PRIVATE_KEY, 'utf-8');
  const keyObj = crypto.createPrivateKey(privPem);

  const partial = {
    version: 1,
    algorithm: ALGORITHM,
    generatedAt: new Date().toISOString(),
    files: map,
    signer: 'ipm-L3-signing-key',
  };

  const sig = crypto.createSign(ALGORITHM).update(JSON.stringify(partial)).end().sign(keyObj, 'base64');
  const manifest = { ...partial, signature: sig };

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  console.log(`✓ 完整性清单已写入 (${files.length} 文件): ${path.relative(ROOT, MANIFEST_PATH)}`);
}

function verifyManifest({ strict = false } = {}) {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error('✗ 完整性清单不存在 — 请先运行 sign-dist.js 一次以生成');
    process.exit(1);
  }

  if (!fs.existsSync(PUBLIC_KEY)) {
    console.error(`✗ 公钥缺失: ${PUBLIC_KEY}`);
    process.exit(1);
  }

  const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
  const pubPem = fs.readFileSync(PUBLIC_KEY, 'utf-8');
  const verifier = crypto.createVerify(m.algorithm || ALGORITHM);
  verifier.update(JSON.stringify({ ...m, signature: undefined }));
  const sigOk = verifier.verify(pubPem, Buffer.from(m.signature, 'base64'));

  let allHashesOk = true;
  let filesChecked = 0;
  let mismatches = [];

  for (const [rel, expected] of Object.entries(m.files)) {
    const full = path.join(DIST, rel);
    if (!fs.existsSync(full)) {
      mismatches.push({ file: rel, reason: '缺失' });
      allHashesOk = false;
      continue;
    }
    const actual = sha384(full);
    if (actual !== expected) {
      mismatches.push({ file: rel, expected, actual });
      allHashesOk = false;
    }
    filesChecked++;
  }

  console.log(`  清单签名 : ${sigOk ? '✔' : '✗'}`);
  console.log(`  文件哈希 : ${mismatches.length === 0 ? '✔' : '✗'} (${filesChecked} 文件)`);

  if (mismatches.length > 0) {
    for (const x of mismatches) console.error('  ✗', x);
  }

  const ok = sigOk && allHashesOk;
  if (ok) {
    console.log('✓ 完整性校验通过');
    process.exit(0);
  }
  console.error('✗ 完整性校验失败');
  if (strict) process.exit(1);
}

if (VERIFY_ONLY) {
  verifyManifest({ strict: STRICT });
} else {
  generateManifest();
  if (args.has('--with-verify')) {
    console.log('\n--- 校验 ---');
    verifyManifest({ strict: STRICT });
  }
}
