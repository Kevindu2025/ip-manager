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
  symantec: 'http://timestamp.symantec.com/timestamp',
  digicert: 'http://timestamp.digicert.com',
  sectigo: 'http://timestamp.sectigo.com',
  globalsign: 'http://timestamp.globalsign.com/tsa/r6advanced',
  letsencrypt: 'http://timestamp.letsencrypt.org',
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
  const sigBuf =
    signatureBase64.length > 100 ? Buffer.from(signatureBase64, 'base64') : Buffer.from(signatureBase64, 'hex');
  return verifier.verify(pubKey, sigBuf);
}

export function verifyFileSignature(filePath: string, signaturePath: string): { valid: boolean; error?: string } {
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

export function createSignatureFile(filePath: string, level: SignLevel = 'L2', tsaUrl?: string): SignedPackage {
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
    req.on('timeout', () => {
      req.destroy();
      resolve(new Date().toISOString());
    });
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

/**
 * Canonical bytes covered by the v2 manifest signature. The per-file SHA-256
 * map is part of the signed payload, so a package cannot swap files and
 * recompute hashes without breaking the signature. Keep this byte-for-byte in
 * sync with scripts/lib/signed-manifest.js → buildManifestPayload.
 */
export function buildManifestPayload(m: {
  version: number;
  files?: Record<string, string>;
  archiveHash?: string;
  level?: string;
  timestamp?: string;
  signer?: string;
}): Buffer {
  const files = m.files || {};
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(files).sort()) sorted[key] = files[key];
  return Buffer.from(
    JSON.stringify({
      version: m.version,
      files: sorted,
      archiveHash: m.archiveHash || '',
      level: m.level || '',
      timestamp: m.timestamp || '',
      signer: m.signer || '',
    }),
    'utf8',
  );
}

/** Bytes covered by the legacy (v1) signature: metadata only, no file hashes. */
function buildLegacyPayload(m: SignedManifest): Buffer {
  return Buffer.from(
    JSON.stringify({
      version: m.version,
      archiveHash: m.archiveHash,
      level: m.level,
      timestamp: m.timestamp,
      signer: m.signer,
    }),
  );
}

export interface SignatureVerifyOptions {
  /** Accept v1 manifests (metadata-only signature). Off for installs/updates. */
  allowLegacy?: boolean;
}

export interface SignatureVerifyResult {
  valid: boolean;
  error?: string;
  /** Manifest format that was verified. */
  version?: number;
  /** True when a metadata-only v1 signature had to be accepted. */
  legacy?: boolean;
}

export function verifyEmbeddedPluginSignature(
  extractDir: string,
  expectedLevel?: string,
  opts: SignatureVerifyOptions = {},
): SignatureVerifyResult {
  try {
    const sigPath = path.join(extractDir, 'plugin.sig.json');
    if (!fs.existsSync(sigPath)) {
      return { valid: false, error: '签名文件 plugin.sig.json 不存在' };
    }

    const raw = JSON.parse(fs.readFileSync(sigPath, 'utf-8')) as SignedManifest;
    const { signature, algorithm, files } = raw;
    if (!signature || typeof signature !== 'string') {
      return { valid: false, error: '签名清单缺少 signature 字段' };
    }
    if (!files || typeof files !== 'object') {
      return { valid: false, error: '签名清单缺少 files 哈希表' };
    }

    const sigLevel = raw.level;
    if (sigLevel && expectedLevel && sigLevel !== expectedLevel) {
      return { valid: false, error: `签名等级不匹配: 需要 ${expectedLevel}，实际 ${sigLevel}` };
    }

    const manifestVersion = Number(raw.version) || 1;
    const legacy = manifestVersion < 2;
    if (legacy && !opts.allowLegacy) {
      return {
        valid: false,
        error: '签名清单为 v1（仅签名元数据，文件哈希未被签名），请使用 v2 数字签名重新打包',
        version: manifestVersion,
      };
    }

    const signedBytes = legacy
      ? buildLegacyPayload(raw)
      : buildManifestPayload({
          version: manifestVersion,
          files,
          archiveHash: raw.archiveHash,
          level: raw.level,
          timestamp: raw.timestamp,
          signer: raw.signer,
        });

    if (!verifySignature(signedBytes, signature, algorithm || 'sha384')) {
      return { valid: false, error: '清单签名不匹配（数字签名验证失败）', version: manifestVersion };
    }

    // Verify every extracted file's hash against the signed manifest
    for (const file of getAllFiles(extractDir)) {
      const rel = path.relative(extractDir, file).replace(/\\/g, '/');
      if (rel === 'plugin.sig.json') continue;

      const expected = files[rel];
      if (!expected) {
        return { valid: false, error: `文件 ${rel} 不在签名清单中`, version: manifestVersion };
      }
      if (sha256File(file) !== expected) {
        return { valid: false, error: `文件 ${rel} 哈希不匹配`, version: manifestVersion };
      }
    }

    // Every signed entry must exist (no silently dropped files)
    for (const manifestFile of Object.keys(files)) {
      if (!fs.existsSync(path.join(extractDir, manifestFile))) {
        return { valid: false, error: `签名清单中的文件 ${manifestFile} 未在插件包中找到`, version: manifestVersion };
      }
    }

    return { valid: true, version: manifestVersion, legacy };
  } catch (err: unknown) {
    return { valid: false, error: (err as Error).message };
  }
}

/** Sign a directory's contents and write <dir>/plugin.sig.json (v2 manifest). */
export function signDirectoryManifest(
  dir: string,
  level: string = 'L3',
  opts: { exclude?: string[] } = {},
): SignedManifest {
  if (!_signingKey) loadOrGenerateKeys();
  const exclude = new Set(['plugin.sig.json', ...(opts.exclude || [])]);
  const files: Record<string, string> = {};
  for (const file of getAllFiles(dir)) {
    const rel = path.relative(dir, file).replace(/\\/g, '/');
    if (exclude.has(rel)) continue;
    files[rel] = sha256File(file);
  }
  const timestamp = new Date().toISOString();
  const signer = 'ipm-signing-key';
  const signed = signData(
    buildManifestPayload({ version: 2, files, archiveHash: '', level, timestamp, signer }),
    level as SignLevel,
  );
  const manifest: SignedManifest = {
    version: 2,
    files,
    archiveHash: '',
    signature: signed.signature,
    algorithm: signed.algorithm,
    level,
    timestamp,
    signer,
  };
  fs.writeFileSync(path.join(dir, 'plugin.sig.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}
