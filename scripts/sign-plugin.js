/**
 * Package a plugin directory into a signed .tgz with embedded plugin.sig.json
 * matching the host's verifyEmbeddedPluginSignature expectations (level L3).
 *
 * Usage: node scripts/sign-plugin.js <插件目录> [等级=L3]
 * Output: pkg/<pluginName>-<level>.tgz
 */
const fs = require('fs');
const path = require('path');
const { collectFiles, readPublicKey, signManifest, verifyManifest } = require('./lib/signed-manifest');
const tar = require('./lib/tar');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_KEY = readPublicKey();

const pluginDir = path.resolve(process.argv[2] || '');
const level = process.argv[3] || 'L3';

if (!pluginDir || !fs.existsSync(pluginDir) || !fs.statSync(pluginDir).isDirectory()) {
  console.error('用法: node scripts/sign-plugin.js <插件目录> [等级=L3]');
  console.error('  等级: L1, L2, L3（安装端仅接受 L3）');
  process.exit(1);
}

if (!['L1', 'L2', 'L3'].includes(level)) {
  console.error('错误: 等级必须是 L1/L2/L3');
  process.exit(1);
}

const pluginName = path.basename(pluginDir);
const TMP = path.join(ROOT, 'tmp-plugin-sig', pluginName + '-' + Date.now());
const OUT = path.join(ROOT, 'pkg', `${pluginName}-${level}.tgz`);

// Clean staging
if (fs.existsSync(TMP)) fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(path.dirname(TMP), { recursive: true });
fs.mkdirSync(path.join(TMP, pluginName), { recursive: true });

// Copy plugin files into staging
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}
copyDir(pluginDir, path.join(TMP, pluginName));

// Signed manifest v2: per-file SHA-256 map is part of the signed payload.
const files = collectFiles(path.join(TMP, pluginName));
const sigFile = signManifest({ files, level });
fs.writeFileSync(path.join(TMP, pluginName, 'plugin.sig.json'), JSON.stringify(sigFile, null, 2));

// Self-verify before packaging
if (!verifyManifest(sigFile, PUBLIC_KEY)) {
  console.error('自验证失败: 清单签名不匹配');
  process.exit(1);
}
for (const [rel, expected] of Object.entries(sigFile.files)) {
  const digest = require('crypto')
    .createHash('sha256')
    .update(fs.readFileSync(path.join(TMP, pluginName, rel)))
    .digest('hex');
  if (digest !== expected) {
    console.error('哈希不匹配: ' + rel);
    process.exit(1);
  }
}

// Repack
if (!fs.existsSync(path.dirname(OUT))) fs.mkdirSync(path.dirname(OUT), { recursive: true });
if (fs.existsSync(OUT)) fs.unlinkSync(OUT);
tar.create(OUT, TMP, [pluginName]);

// Cleanup
fs.rmSync(TMP, { recursive: true, force: true });

const size = (fs.statSync(OUT).size / 1024).toFixed(1);
console.log(`✓ ${path.relative(ROOT, OUT)} (${size} KB, level=${level})`);
console.log(`  - ${Object.keys(files).length} file(s) hashed, manifest v2 (signed hash list)`);
console.log(`  - install via POST /api/v1/plugins/install with field "plugin"`);
