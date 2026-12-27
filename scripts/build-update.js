/**
 * Build a signed system-update package for GitHub release distribution.
 *
 * Output: ip-manager-update-<version>-L2-signed.tgz
 *   update.json          { version, changelog }
 *   files/dist/...       freshly built server + client
 *   files/scripts/...    signing/packaging tools
 *   plugin.sig.json      v2 manifest (signed hash list, level L2)
 *
 * Upload the .tgz as a release asset named exactly as produced: the in-app
 * updater picks `ip-manager-update-*.tgz` (signed variants first) and verifies
 * both the GitHub-reported SHA-256 digest and the embedded signature.
 *
 * Usage: node scripts/build-update.js [--changelog "text"]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const tar = require('./lib/tar');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'tmp-update');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
const version = String(pkg.version || '0.0.0');
const OUT = path.join(ROOT, `ip-manager-update-${version}-L2-signed.tgz`);

const changelogIndex = process.argv.indexOf('--changelog');
const changelog =
  changelogIndex > -1 && process.argv[changelogIndex + 1]
    ? process.argv[changelogIndex + 1]
    : `版本 ${version} 更新`;

if (!fs.existsSync(path.join(ROOT, 'dist', 'server'))) {
  console.error('错误: dist/server 不存在，请先运行 npm run build');
  process.exit(1);
}

console.log('Generating integrity manifest...');
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'sign-dist.js')], { stdio: 'inherit', cwd: ROOT });
} catch (err) {
  console.error('  warning: integrity manifest generation failed:', err.message);
}

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(path.join(TMP, 'files'), { recursive: true });

copyDir(path.join(ROOT, 'dist'), path.join(TMP, 'files', 'dist'));
copyDir(path.join(ROOT, 'scripts'), path.join(TMP, 'files', 'scripts'));
if (fs.existsSync(path.join(ROOT, 'schema.sql'))) {
  fs.copyFileSync(path.join(ROOT, 'schema.sql'), path.join(TMP, 'files', 'schema.sql'));
}
if (fs.existsSync(path.join(ROOT, '.env.example'))) {
  fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(TMP, 'files', '.env.example'));
}

const manifestSrc = path.join(ROOT, 'dist', 'INTEGRITY-MANIFEST.json');
if (fs.existsSync(manifestSrc)) {
  fs.copyFileSync(manifestSrc, path.join(TMP, 'files', 'dist', 'INTEGRITY-MANIFEST.json'));
  console.log('  • integrity manifest included');
}

fs.writeFileSync(
  path.join(TMP, 'update.json'),
  JSON.stringify({ version, changelog }, null, 2) + '\n',
  'utf-8',
);

if (fs.existsSync(OUT)) fs.unlinkSync(OUT);
tar.create(OUT, TMP, ['update.json', 'files']);
console.log('✓ update tgz created:', path.basename(OUT));

execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'embed-update-sig.js'), OUT, 'L2'], {
  stdio: 'inherit',
  cwd: ROOT,
});

fs.rmSync(TMP, { recursive: true, force: true });

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      if (['node_modules'].includes(e.name)) continue;
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}
