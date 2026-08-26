import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';

export type SignLevel = 'L1' | 'L2' | 'L3';
export interface SignedPackage {
  data: string;
  signature: string;
  algorithm: string;
  level: SignLevel;
  timestamp?: string;
  certExpiry?: string;
  signer?: string;
}

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const KEY_DIR = path.join(APP_ROOT, '.keys');
const PRIVATE_KEY_PATH = path.join(KEY_DIR, 'signing-key.pem');
const PUBLIC_KEY_PATH = path.join(KEY_DIR, 'signing-key.pub');
const CERT_PATH = path.join(KEY_DIR, 'signing-cert.pem');
const LEVELS: SignLevel[] = ['L1', 'L2', 'L3'];

let _signingKey: crypto.KeyObject | null = null;
let _signingCert: string | null = null;

const TSA_SERVERS: Record<string, string> = {
  'symantec': 'http://timestamp.symantec.com/timestamp',
  'digicert': 'http://timestamp.digicert.com',
  'sectigo': 'http://timestamp.sectigo.com',
  'globalsign': 'http://timestamp.globalsign.com/tsa/r6advanced',
  'letsencrypt': 'http://timestamp.letsencrypt.org',
};

export function getTsaServers() {
  return { ...TSA_SERVERS };
}

function ensureKeyDir(): void {
  if (!fs.existsSync(KEY_DIR)) {
    fs.mkdirSync(KEY_DIR, { recursive: true });
  }
}

export function generateSigningKey(): { privateKey: string; publicKey: string } {
  ensureKeyDir();
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-384',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(PRIVATE_KEY_PATH, privateKey, 'utf-8');
  fs.writeFileSync(PUBLIC_KEY_PATH, publicKey, 'utf-8');
  _signingKey = crypto.createPrivateKey(privateKey);
  return { privateKey, publicKey };
}

export function loadOrGenerateKeys(): { privateKey: string; publicKey: string } {
  ensureKeyDir();
  if (!fs.existsSync(PRIVATE_KEY_PATH) || !fs.existsSync(PUBLIC_KEY_PATH)) {
    // First-run: generate the fixed signing key pair
    return generateSigningKey();
  }
  const privateKey = fs.readFileSync(PRIVATE_KEY_PATH, 'utf-8');
  const publicKey = fs.readFileSync(PUBLIC_KEY_PATH, 'utf-8');
  _signingKey = crypto.createPrivateKey(privateKey);
  return { privateKey, publicKey };
}

export function getPublicKey(): string {
  const pubPath = path.join(KEY_DIR, 'signing-key.pub');
  if (fs.existsSync(pubPath)) return fs.readFileSync(pubPath, 'utf-8');
  return '';
}

export function signData(
  data: Buffer,
  level: SignLevel = 'L2',
  algorithm: string = 'sha384',
): { signature: string; algorithm: string; level: SignLevel; signer: string } {
  if (!_signingKey) loadOrGenerateKeys();
  if (!_signingKey) throw new Error('签名密钥未加载');
  const sign = crypto.createSign(algorithm);
  sign.update(data);
  sign.end();
  return {
    signature: sign.sign(_signingKey, 'base64'),
    algorithm,
    level,
    signer: 'ipm-signing-key',
  };
}

export function verifySignature(
  data: Buffer,
  signatureBase64: string,
  algorithm: string = 'sha384',
  publicKeyPem?: string,
): boolean {
  const pubKey = publicKeyPem || getPublicKey();
  if (!pubKey) throw new Error('公钥不可用');
  const verifier = crypto.createVerify(algorithm);
  verifier.update(data);
  verifier.end();
  const sigBuf = signatureBase64.length > 100
    ? Buffer.from(signatureBase64, 'base64')
    : Buffer.from(signatureBase64, 'hex');
  return verifier.verify(pubKey, sigBuf);
}

export function verifyFileSignature(
  filePath: string,
  signaturePath: string,
): { valid: boolean; error?: string } {
  try {
    if (!fs.existsSync(filePath)) return { valid: false, error: '文件不存在' };
    if (!fs.existsSync(signaturePath)) return { valid: false, error: '签名文件不存在' };
    const signatureData = JSON.parse(fs.readFileSync(signaturePath, 'utf-8')) as SignedPackage;
    const fileData = fs.readFileSync(filePath);
    const valid = verifySignature(fileData, signatureData.signature, signatureData.algorithm);
    if (!valid) return { valid: false, error: '签名不匹配' };

    if (signatureData.certExpiry) {
      const expiry = new Date(signatureData.certExpiry);
      if (expiry < new Date()) {
        return { valid: false, error: `证书已过期 (${signatureData.certExpiry})` };
      }
    }
    if (signatureData.timestamp) {
      const ts = new Date(signatureData.timestamp);
      if (ts > new Date()) {
        return { valid: false, error: '时间戳无效（未来时间）' };
      }
    }

    return { valid: true };
  } catch (err: unknown) {
    return { valid: false, error: (err as Error).message };
  }
}

export function createSignatureFile(
  filePath: string,
  level: SignLevel = 'L2',
  tsaUrl?: string,
): SignedPackage {
  const fileData = fs.readFileSync(filePath);
  const signed = signData(fileData, level);
  const result: SignedPackage = { ...signed, data: fileData.toString('base64') };
  if (tsaUrl) {
    result.timestamp = new Date().toISOString();
  }
  result.certExpiry = new Date(Date.now() + 365 * 86400000).toISOString();
  return result;
}

function fetchTimestamp(tsaUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(tsaUrl);
    const transport = urlObj.protocol === 'https:' ? https : http;
    const req = transport.request(urlObj, { method: 'POST', timeout: 10000 }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve(data || new Date().toISOString()));
    });
    req.on('error', () => resolve(new Date().toISOString()));
    req.on('timeout', () => { req.destroy(); resolve(new Date().toISOString()); });
    req.write(JSON.stringify({}));
    req.end();
  });
}

export function selfVerify(): { passed: boolean; errors: string[] } {
  const errors: string[] = [];
  try {
    loadOrGenerateKeys();
    if (!_signingKey) {
      errors.push('签名密钥加载失败');
      return { passed: false, errors };
    }
    const testData = Buffer.from('ip-manager-self-test-' + Date.now());
    const { signature } = signData(testData, 'L3', 'sha384');
    const valid = verifySignature(testData, signature, 'sha384');
    if (!valid) {
      errors.push('自签名自验失败');
    }
    const pubKeyPath = path.join(KEY_DIR, 'signing-key.pub');
    if (!fs.existsSync(pubKeyPath)) {
      errors.push('公钥文件缺失');
    }
    if (errors.length === 0) {
      console.log('✓ 代码签名自校验通过');
    }
  } catch (err: unknown) {
    errors.push('自校验异常: ' + (err as Error).message);
  }
  return { passed: errors.length === 0, errors };
}

export function verifyPluginTgz(tgzPath: string): { valid: boolean; error?: string } {
  const sigPath = tgzPath + '.sig.json';
  return verifyFileSignature(tgzPath, sigPath);
}

export interface SignedManifest {
  version: number;
  files: Record<string, string>;
  archiveHash: string;
  signature: string;
  algorithm: string;
  level?: string;
  timestamp: string;
  signer: string;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function getAllFiles(dir: string): string[] {
  const result: string[] = [];
  function walk(d: string) {
    const entries = fs.readdirSync(d, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(d, entry.name);
      if (entry.isFile()) result.push(fullPath);
      else if (entry.isDirectory()) walk(fullPath);
    }
  }
  walk(dir);
  return result;
}

export function verifyEmbeddedPluginSignature(extractDir: string, expectedLevel?: string): { valid: boolean; error?: string } {
  try {
    const sigPath = path.join(extractDir, 'plugin.sig.json');
    if (!fs.existsSync(sigPath)) {
      return { valid: false, error: '签名文件 plugin.sig.json 不存在' };
    }

    const raw = JSON.parse(fs.readFileSync(sigPath, 'utf-8')) as SignedManifest;
    const sigLevel = (raw as any).level;
    const { signature, algorithm, files, ...rest } = raw;

    // If sig has a level and an expected level was provided, they must match
    if (sigLevel && expectedLevel && sigLevel !== expectedLevel) {
      return { valid: false, error: `签名等级不匹配: 需要 ${expectedLevel}，实际 ${sigLevel}` };
    }

    // Verify manifest signature (sign the manifest without the signature field)
    const manifestBytes = Buffer.from(JSON.stringify(rest));
    if (!verifySignature(manifestBytes, signature, algorithm || 'sha384')) {
      return { valid: false, error: '清单签名不匹配' };
    }

    // Verify every extracted file's hash against the manifest
    const allFiles = getAllFiles(extractDir);
    for (const file of allFiles) {
      const rel = path.relative(extractDir, file).replace(/\\/g, '/');
      if (rel === 'plugin.sig.json') continue;

      const hash = sha256File(file);
      const expected = files[rel];
      if (!expected) {
        return { valid: false, error: `文件 ${rel} 不在签名清单中` };
      }
      if (hash !== expected) {
        return { valid: false, error: `文件 ${rel} 哈希不匹配` };
      }
    }

    // Check no files listed in manifest are missing from extraction
    for (const manifestFile of Object.keys(files)) {
      const resolved = path.join(extractDir, manifestFile);
      if (!fs.existsSync(resolved)) {
        return { valid: false, error: `签名清单中的文件 ${manifestFile} 未在插件包中找到` };
      }
    }

    return { valid: true };
  } catch (err: unknown) {
    return { valid: false, error: (err as Error).message };
  }
}
