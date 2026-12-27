const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, '_tmp_verify2');
if (fs.existsSync(TMP)) fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP);

execSync('tar -xzf "' + path.join(ROOT, 'pkg', 'utils-toolkit.tgz') + '" -C "' + TMP + '"', { stdio: 'pipe' });

const html = fs.readFileSync(path.join(TMP, 'utils-toolkit', 'frontend', 'index.html'), 'utf-8');
console.log('Has SSEDecoder:', html.includes('class SSEDecoder'));
console.log('Has initTabs:', html.includes('initTabs()'));
const lines = html.split('\n');
console.log('Line 1499:', JSON.stringify(lines[1498]));
console.log('Total lines:', lines.length);

// Check source file too
const srcHtml = fs.readFileSync(path.join(ROOT, 'plugins', 'utils-toolkit', 'frontend', 'index.html'), 'utf-8');
const srcLines = srcHtml.split('\n');
console.log('Source line 1499:', JSON.stringify(srcLines[1498]));
console.log('Files match:', html === srcHtml);

fs.rmSync(TMP, { recursive: true, force: true });
