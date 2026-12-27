/**
 * Re-sign installed plugin directories in place (manifest v2: the per-file
 * SHA-256 map is covered by the ECDSA signature).
 *
 * Usage: node scripts/sign-plugins-inplace.js <plugin-name> [<plugin-name> ...]
 */
const fs = require('fs');
const path = require('path');
const { collectFiles, signManifest } = require('./lib/signed-manifest');

const ROOT = path.resolve(__dirname, '..');
const LEVEL = process.env.PLUGIN_SIGN_LEVEL || 'L3';

for (const name of process.argv.slice(2)) {
  const pluginDir = path.join(ROOT, 'plugins', name);
  if (!fs.existsSync(pluginDir)) {
    console.error('插件目录不存在:', pluginDir);
    continue;
  }
  const sigPath = path.join(pluginDir, 'plugin.sig.json');
  if (fs.existsSync(sigPath)) fs.unlinkSync(sigPath);

  const files = collectFiles(pluginDir);
  const sigFile = signManifest({ files, level: LEVEL });
  fs.writeFileSync(sigPath, JSON.stringify(sigFile, null, 2));
  console.log('✓ 已签名', name, `(${Object.keys(files).length} 个文件, v2 数字签名)`);
}
