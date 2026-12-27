/**
 * Sign a file with the project's code signing key.
 * Usage: node scripts/sign-file.js <file-path> [level] [algorithm]
 * Creates <file-path>.sig.json alongside the file.
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const KEY_DIR = path.join(ROOT, '.keys');
const PRIVATE_KEY_PATH = path.join(KEY_DIR, 'signing-key.pem');

function loadKey() {
  if (!fs.existsSync(PRIVATE_KEY_PATH)) {
    console.error('错误: 未找到签名私钥', PRIVATE_KEY_PATH);
    process.exit(1);
  }
  return crypto.createPrivateKey(fs.readFileSync(PRIVATE_KEY_PATH, 'utf-8'));
}

function signFile(filePath, level = 'L2', algorithm = 'sha384') {
  if (!fs.existsSync(filePath)) {
    console.error('错误: 文件不存在:', filePath);
    process.exit(1);
  }

  const key = loadKey();
  const fileData = fs.readFileSync(filePath);

  const sign = crypto.createSign(algorithm);
  sign.update(fileData);
  sign.end();
  const signature = sign.sign(key, 'base64');

  const sigData = {
    data: fileData.toString('base64'),
    signature,
    algorithm,
    level,
    signer: 'ipm-signing-key',
    certExpiry: new Date(Date.now() + 365 * 86400000).toISOString(),
    timestamp: new Date().toISOString(),
  };

  const sigPath = filePath + '.sig.json';
  fs.writeFileSync(sigPath, JSON.stringify(sigData, null, 2), 'utf-8');
  console.log(`✓ 已签名: ${path.basename(filePath)}`);
  console.log(`  签名文件: ${path.basename(sigPath)}`);
  console.log(`  等级: ${level} | 算法: ${algorithm}`);
  console.log(`  到期: ${sigData.certExpiry}`);
}

const filePath = process.argv[2];
const level = process.argv[3] || 'L2';
const algorithm = process.argv[4] || 'sha384';

if (!filePath) {
  console.error('用法: node scripts/sign-file.js <文件路径> [等级] [算法]');
  console.error('  等级: L1, L2, L3 (默认 L2)');
  console.error('  算法: sha256, sha384, sha512 (默认 sha384)');
  process.exit(1);
}

signFile(filePath, level, algorithm);
