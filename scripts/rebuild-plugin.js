const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG_DIR = path.join(ROOT, 'pkg');
const TMP = path.join(ROOT, '_tmp_build');
if (fs.existsSync(TMP)) fs.rmSync(TMP, { recursive: true, force: true });

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      copyDir(s, d);
    } else fs.copyFileSync(s, d);
  }
}

for (const plugin of ['utils-toolkit', 'web-search']) {
  const srcDir = path.join(ROOT, 'plugins', plugin);
  if (!fs.existsSync(srcDir)) {
    console.log('Skip ' + plugin + ': source not found');
    continue;
  }

  const outDir = path.join(TMP, plugin);
  fs.mkdirSync(outDir, { recursive: true });

  copyDir(path.join(srcDir, 'backend'), path.join(outDir, 'backend'));
  copyDir(path.join(srcDir, 'frontend'), path.join(outDir, 'frontend'));
  fs.copyFileSync(path.join(srcDir, 'plugin.json'), path.join(outDir, 'plugin.json'));

  const tgzPath = path.join(PKG_DIR, plugin + '.tgz');
  if (fs.existsSync(tgzPath)) fs.unlinkSync(tgzPath);
  execSync('tar -czf "' + tgzPath + '" -C "' + TMP + '" "' + plugin + '"', { stdio: 'pipe' });
  console.log('Created ' + tgzPath);

  // Verify
  const htmlPath = path.join(outDir, 'frontend', 'index.html');
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, 'utf-8');
    if (html.includes('class SSEDecoder')) {
      console.log('  OK: has SSEDecoder');
      const lines = html.split('\n');
      console.log('  Line 1499: ' + JSON.stringify(lines[1498]));
    } else {
      console.log('  WARN: missing SSEDecoder');
    }
  }
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('Done');
