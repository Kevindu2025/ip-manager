/**
 * Package and sign IP-Manager artifacts.
 * Usage: node scripts/package.js
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PKG_DIR = path.join(ROOT, 'pkg');
const KEY_DIR = path.join(ROOT, '.keys');
const PRIVATE_KEY_PATH = path.join(KEY_DIR, 'signing-key.pem');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadKey() {
  if (!fs.existsSync(PRIVATE_KEY_PATH)) throw new Error('私钥不存在: ' + PRIVATE_KEY_PATH);
  return crypto.createPrivateKey(fs.readFileSync(PRIVATE_KEY_PATH, 'utf-8'));
}

function signBuffer(data, level = 'L2', algorithm = 'sha384') {
  const key = loadKey();
  const sign = crypto.createSign(algorithm);
  sign.update(data);
  sign.end();
  return {
    signature: sign.sign(key, 'base64'),
    algorithm,
    level,
    signer: 'ipm-signing-key',
    timestamp: new Date().toISOString(),
    certExpiry: new Date(Date.now() + 365 * 86400000).toISOString(),
  };
}

function signFile(filePath, level = 'L2') {
  const fileData = fs.readFileSync(filePath);
  const sig = signBuffer(fileData, level);
  sig.data = fileData.toString('base64');
  const sigPath = filePath + '.sig.json';
  fs.writeFileSync(sigPath, JSON.stringify(sig, null, 2));
  console.log(`  ✓ 已签名: ${path.basename(filePath)}`);
  return sigPath;
}

function run(cmd, cwd = ROOT) {
  execSync(cmd, { cwd, stdio: 'pipe', shell: true });
}

function copyDir(src, dst, filter = () => true) {
  if (!fs.existsSync(src)) return;
  ensureDir(dst);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (!filter(s, entry)) continue;
    if (entry.isDirectory()) copyDir(s, d, filter);
    else fs.copyFileSync(s, d);
  }
}

function copyFile(src, dst) {
  ensureDir(path.dirname(dst));
  fs.copyFileSync(src, dst);
}

// Clean and create pkg dir
ensureDir(PKG_DIR);

// ============================================================
// 1. Source code package
// ============================================================
console.log('\n=== 1. 打包源码 ===');
const srcZip = path.join(PKG_DIR, 'ip-manager-source.tar.gz');
const srcDir = path.join(PKG_DIR, '_src');
ensureDir(srcDir);

const EXCLUDE_DIRS = new Set(['node_modules', 'dist', 'pkg', 'uploads', 'ssl', 'plugin-pkg', '.git']);
for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
  if (EXCLUDE_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
  const s = path.join(ROOT, entry.name);
  const d = path.join(srcDir, entry.name);
  if (entry.isDirectory()) copyDir(s, d);
  else fs.copyFileSync(s, d);
}

// Include .keys (public key only), .env.example
if (fs.existsSync(path.join(ROOT, '.env'))) {
  const envContent = fs.readFileSync(path.join(ROOT, '.env'), 'utf-8');
  // Strip secrets
  const sanitized = envContent
    .split('\n')
    .map((l) => {
      if (l.startsWith('DB_PASSWORD=')) return 'DB_PASSWORD=changeme';
      if (l.startsWith('DEFAULT_API_KEY=')) return 'DEFAULT_API_KEY=changeme';
      if (l.startsWith('LIBRETRANSLATE_API_KEY=')) return 'LIBRETRANSLATE_API_KEY=';
      return l;
    })
    .join('\n');
  fs.writeFileSync(path.join(srcDir, '.env.example'), sanitized);
}
copyFile(path.join(ROOT, '.keys', 'signing-key.pub'), path.join(srcDir, '.keys', 'signing-key.pub'));

// Compress source
const srcTar = path.join(PKG_DIR, 'ip-manager-source.tar.gz');
run(`cd /D "${PKG_DIR}" && tar -czf "${srcTar}" -C "${PKG_DIR}" _src`);
fs.rmSync(srcDir, { recursive: true, force: true });
console.log(`  ✓ 源码包: ${path.basename(srcTar)}`);

// ============================================================
// 2. Compiled version
// ============================================================
console.log('\n=== 2. 打包编译版 ===');
const distDir = path.join(PKG_DIR, '_dist');
ensureDir(distDir);

// Copy dist/
copyDir(path.join(ROOT, 'dist'), path.join(distDir, 'dist'));

// Copy only critical production deps
const prodDeps = new Set([
  'express',
  'multer',
  'pg',
  'ws',
  'uuid',
  'bcryptjs',
  'dotenv',
  'express-rate-limit',
  'ssh2',
  'xterm',
  'xterm-addon-fit',
]);
const nmSrc = path.join(ROOT, 'node_modules');
const nmDst = path.join(distDir, 'node_modules');
ensureDir(nmDst);
for (const dep of prodDeps) {
  const srcDep = path.join(nmSrc, dep);
  if (fs.existsSync(srcDep)) {
    copyDir(srcDep, path.join(nmDst, dep));
  }
}

// Copy package.json for reference
const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
const installScript =
  process.platform === 'win32'
    ? '@echo off\r\ncd /d "%~dp0"\r\nnpm install --production\r\npause'
    : '#!/bin/sh\ncd "$(dirname "$0")"\nnpm install --production\n';
fs.writeFileSync(path.join(distDir, 'install-deps.bat'), installScript);
if (process.platform !== 'win32') {
  fs.writeFileSync(path.join(distDir, 'install-deps.sh'), installScript);
  fs.chmodSync(path.join(distDir, 'install-deps.sh'), '755');
}
console.log('  ✓ 生产依赖复制完成');

// Copy key files
copyFile(path.join(ROOT, '.keys', 'signing-key.pem'), path.join(distDir, '.keys', 'signing-key.pem'));
copyFile(path.join(ROOT, '.keys', 'signing-key.pub'), path.join(distDir, '.keys', 'signing-key.pub'));

// Copy env, package.json, etc
copyFile(path.join(ROOT, 'package.json'), path.join(distDir, 'package.json'));
copyFile(path.join(ROOT, 'package-lock.json'), path.join(distDir, 'package-lock.json'));
if (fs.existsSync(path.join(ROOT, '.env'))) copyFile(path.join(ROOT, '.env'), path.join(distDir, '.env'));
copyFile(path.join(ROOT, 'scripts', 'sign-file.js'), path.join(distDir, 'scripts', 'sign-file.js'));

console.log('  ✓ 编译版文件复制完成（不含插件）');

const distTar = path.join(PKG_DIR, 'ip-manager-dist.tar.gz');
run(`cd /D "${PKG_DIR}" && tar -czf "${distTar}" -C "${PKG_DIR}" _dist`);
fs.rmSync(distDir, { recursive: true, force: true });
const distSize = fs.statSync(distTar).size;
console.log(`  ✓ 编译包: ${path.basename(distTar)} (${(distSize / 1024 / 1024).toFixed(1)} MB)`);

// Sign compiled package
signFile(distTar, 'L3');
console.log(`  ✓ 编译包签名完成`);

// ============================================================
// 3. Plugin packages
// ============================================================
console.log('\n=== 3. 打包插件 ===');

function packagePlugin(name) {
  const pluginDir = path.join(ROOT, 'plugins', name);
  if (!fs.existsSync(pluginDir)) {
    console.log(`  ✗ 插件 ${name} 不存在，跳过`);
    return;
  }

  const tgzPath = path.join(PKG_DIR, `${name}.tgz`);
  run(`cd /D "${ROOT}" && tar -czf "${tgzPath}" -C "${path.dirname(pluginDir)}" "${name}"`);
  console.log(`  ✓ ${name}.tgz (${(fs.statSync(tgzPath).size / 1024).toFixed(1)} KB)`);

  signFile(tgzPath, 'L3');
}

packagePlugin('utils-toolkit');
packagePlugin('web-search');

// ============================================================
// 4. Summary
// ============================================================
console.log('\n=== 打包完成 ===');
for (const f of fs.readdirSync(PKG_DIR)) {
  const fp = path.join(PKG_DIR, f);
  const stat = fs.statSync(fp);
  const size = stat.isFile() ? (stat.size / 1024).toFixed(1) + ' KB' : '(dir)';
  console.log(`  ${f.padEnd(45)} ${size}`);
}
