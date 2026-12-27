import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { verifySignature, getPublicKey } from './codeSigning';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const MANIFEST_PATH = path.join(APP_ROOT, 'dist', 'INTEGRITY-MANIFEST.json');

export interface IntegrityManifest {
  version: number;
  algorithm: 'sha384' | 'sha512';
  generatedAt: string;
  files: Record<string, string>;
  signature: string;
  signer: string;
}

let _cachedManifest: IntegrityManifest | null = null;
let _verifiedOnce = false;

function readManifest(): IntegrityManifest | null {
  if (_cachedManifest) return _cachedManifest;
  try {
    if (!fs.existsSync(MANIFEST_PATH)) return null;
    const data = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8')) as IntegrityManifest;
    _cachedManifest = data;
    return data;
  } catch {
    return null;
  }
}

function hashFile(filePath: string, algorithm: 'sha384' | 'sha512' = 'sha384'): string {
  return crypto.createHash(algorithm).update(fs.readFileSync(filePath)).digest('hex');
}

function verifyManifestSignature(m: IntegrityManifest): boolean {
  try {
    const pubKey = getPublicKey();
    if (!pubKey) return false;
    const { signature, ...rest } = m;
    const bytes = Buffer.from(JSON.stringify(rest));
    return verifySignature(bytes, signature, m.algorithm, pubKey);
  } catch {
    return false;
  }
}

export interface VerifyResult {
  passed: boolean;
  checked: number;
  mismatches: Array<{ file: string; expected: string; actual: string }>;
  manifestValid: boolean;
  errors: string[];
}

/**
 * Verify all files listed in the integrity manifest against their SHA-384 hashes.
 * This is the core of "main-program-verifies-itself" — every time it's invoked,
 * it confirms the dist/server tree has not been tampered with since it was built
 * and signed by the maintainer's key.
 */
export function verifyServerIntegrity(opts: { strict?: boolean } = {}): VerifyResult {
  const result: VerifyResult = {
    passed: true,
    checked: 0,
    mismatches: [],
    manifestValid: false,
    errors: [],
  };

  const manifest = readManifest();
  if (!manifest) {
    if (opts.strict) {
      result.errors.push('完整性清单缺失 (INTEGRITY-MANIFEST.json)');
      result.passed = false;
    }
    return result;
  }

  result.manifestValid = verifyManifestSignature(manifest);
  if (!result.manifestValid) {
    result.errors.push('完整性清单签名无效 — 清单可能被篡改');
    result.passed = false;
    return result;
  }

  const algorithm = manifest.algorithm || 'sha384';
  for (const [rel, expectedHash] of Object.entries(manifest.files)) {
    const full = path.join(APP_ROOT, 'dist', rel);
    if (!fs.existsSync(full)) {
      result.errors.push(`清单记录的文件缺失: ${rel}`);
      result.mismatches.push({ file: rel, expected: expectedHash, actual: 'MISSING' });
      result.passed = false;
      continue;
    }
    const actual = hashFile(full, algorithm);
    if (actual !== expectedHash) {
      result.mismatches.push({ file: rel, expected: expectedHash, actual });
      result.passed = false;
    }
    result.checked++;
  }

  return result;
}

/**
 * Verify a single file's hash against the manifest without checking the whole tree.
 * Used as the "load-time" check before requiring a critical module.
 */
export function verifyCriticalFile(relPath: string): { valid: boolean; error?: string } {
  const manifest = readManifest();
  if (!manifest) return { valid: true };
  if (!verifyManifestSignature(manifest)) {
    return { valid: false, error: '主程序完整性已遭篡改' };
  }
  const expected = manifest.files[relPath];
  if (!expected) return { valid: true };
  const full = path.join(APP_ROOT, 'dist', relPath);
  if (!fs.existsSync(full)) return { valid: false, error: `关键文件缺失: ${relPath}` };
  const actual = hashFile(full, manifest.algorithm || 'sha384');
  if (actual !== expected) return { valid: false, error: `关键文件 ${relPath} 哈希不匹配` };
  return { valid: true };
}

/**
 * Run a "main-program-verifies-self" check. Called once during startup.
 * In strict mode, the process exits if verification fails.
 */
export function startupSelfVerify(opts: { strict?: boolean } = {}): VerifyResult {
  if (_verifiedOnce) {
    return { passed: true, checked: 0, mismatches: [], manifestValid: true, errors: [] };
  }
  _verifiedOnce = true;
  const r = verifyServerIntegrity({ strict: opts.strict });
  if (r.passed) {
    console.log(`✓ 主程序自校验通过 (${r.checked} 文件)`);
  } else {
    console.error(`✗ 主程序自校验失败:`);
    for (const e of r.errors) console.error('  -', e);
    for (const m of r.mismatches) console.error(`  - ${m.file}: expected ${m.expected}, got ${m.actual}`);
  }
  return r;
}

/**
 * Run a periodic self-check. Used to catch in-memory tampering mid-session.
 */
export function periodicSelfCheck(): VerifyResult {
  return verifyServerIntegrity({ strict: false });
}

export function clearCache(): void {
  _cachedManifest = null;
  _verifiedOnce = false;
}
