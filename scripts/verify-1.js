const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// Check 1/utils-toolkit.tgz
const TMP1 = path.join(ROOT, '_tmp_v1');
if (fs.existsSync(TMP1)) fs.rmSync(TMP1, { recursive: true, force: true });
fs.mkdirSync(TMP1);
execSync('tar -xzf "' + path.join(ROOT, '1', 'utils-toolkit.tgz') + '" -C "' + TMP1 + '"', { stdio: 'pipe' });

const html1 = fs.readFileSync(path.join(TMP1, 'utils-toolkit', 'frontend', 'index.html'), 'utf-8');
console.log('=== 1/utils-toolkit.tgz ===');
console.log('Has SSEDecoder:', html1.includes('class SSEDecoder'));
console.log('Has initTabs:', html1.includes('initTabs()'));
const lines1 = html1.split('\n');
console.log('Line 1499:', JSON.stringify(lines1[1498]));
console.log('Total lines:', lines1.length);

// Check if plugin.sig.json exists
const sigPath = path.join(TMP1, 'utils-toolkit', 'plugin.sig.json');
console.log('Has plugin.sig.json:', fs.existsSync(sigPath));
if (fs.existsSync(sigPath)) {
  const sig = JSON.parse(fs.readFileSync(sigPath, 'utf-8'));
  console.log('Signature level:', sig.level);
}
fs.rmSync(TMP1, { recursive: true, force: true });

// Also update 1/ from pkg/
console.log('\n=== Syncing 1/ from pkg/ ===');
fs.copyFileSync(path.join(ROOT, 'pkg', 'utils-toolkit.tgz'), path.join(ROOT, '1', 'utils-toolkit.tgz'));
fs.copyFileSync(path.join(ROOT, 'pkg', 'web-search.tgz'), path.join(ROOT, '1', 'web-search.tgz'));
console.log('Copied pkg/*.tgz -> 1/');
