/**
 * Embed a signed manifest (v2) into an already-built system update tgz.
 * The signature covers update.json, files/** and every other entry, so the
 * update route can prove the package was produced by the maintainer's key.
 *
 * Usage: node scripts/embed-update-sig.js <update.tgz> [level=L2]
 */
const fs = require('fs');
const path = require('path');
const { collectFiles, readPublicKey, signManifest, verifyManifest } = require('./lib/signed-manifest');
const tar = require('./lib/tar');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_KEY = readPublicKey();
const TMP = path.join(ROOT, 'tmp-update-sig');

const tgzPath = process.argv[2];
const level = process.argv[3] || 'L2';
if (!tgzPath) {
  console.error('用法: node scripts/embed-update-sig.js <update.tgz> [L1|L2|L3]');
  process.exit(1);
}
if (!fs.existsSync(tgzPath)) {
  console.error('错误: 文件不存在:', tgzPath);
  process.exit(1);
}

if (fs.existsSync(TMP)) fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
tar.extract(tgzPath, TMP);

if (!fs.existsSync(path.join(TMP, 'update.json'))) {
  console.error('错误: 更新包根目录缺少 update.json，无法签名为系统更新包');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(1);
}

const files = collectFiles(TMP);
const sigFile = signManifest({ files, level });
fs.writeFileSync(path.join(TMP, 'plugin.sig.json'), JSON.stringify(sigFile, null, 2));

if (!verifyManifest(sigFile, PUBLIC_KEY)) {
  console.error('自验证失败: 清单签名不匹配');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(1);
}

fs.unlinkSync(tgzPath);
tar.create(tgzPath, TMP, ['.']);
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`已嵌入 v2 数字签名: ${path.basename(tgzPath)} (level=${level}, ${Object.keys(files).length} 文件)`);
