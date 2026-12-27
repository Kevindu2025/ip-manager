/**
 * Shared signing helpers for signed plugin / system-update packages.
 *
 * Manifest v2 signs the whole manifest payload — including the per-file
 * SHA-256 map — with the maintainer's ECDSA P-384 key. v1 only signed the
 * metadata, which let anyone rewrite the hash list, so v2 is required for
 * every package produced from now on.
 *
 * Byte-level contract (must stay in sync with
 * src/server/services/codeSigning.ts → buildManifestPayload):
 *
 *   JSON.stringify({
 *     version: 2,
 *     files: { <relpath>: <sha256 lowercase hex>, ... },   // keys sorted
 *     archiveHash: '',
 *     level: 'L1' | 'L2' | 'L3',
 *     timestamp: <ISO-8601>,
 *     signer: 'ipm-signing-key',
 *   })
 *
 * signature = ECDSA(P-384, SHA-384) over those bytes, base64 raw r||s.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const KEY_DIR = path.join(ROOT, '.keys');

const ALGORITHM = 'sha384';
const SIGNER = 'ipm-signing-key';
const MANIFEST_VERSION = 2;
const SIG_FILE = 'plugin.sig.json';

function readPrivateKey(keyDir = KEY_DIR) {
  return fs.readFileSync(path.join(keyDir, 'signing-key.pem'), 'utf8');
}

function readPublicKey(keyDir = KEY_DIR) {
  return fs.readFileSync(path.join(keyDir, 'signing-key.pub'), 'utf8');
}

function sortFiles(files) {
  const out = {};
  for (const key of Object.keys(files).sort()) out[key] = files[key];
  return out;
}

function buildManifestPayload({
  files,
  level,
  timestamp,
  archiveHash = '',
  signer = SIGNER,
  version = MANIFEST_VERSION,
}) {
  return Buffer.from(
    JSON.stringify({
      version,
      files: sortFiles(files || {}),
      archiveHash,
      level,
      timestamp,
      signer,
    }),
    'utf8',
  );
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function collectFiles(dir, { exclude = [SIG_FILE] } = {}) {
  const files = {};
  function walk(d) {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        if (exclude.includes(rel)) continue;
        files[rel] = sha256File(full);
      }
    }
  }
  walk(dir);
  return files;
}

function signManifest({ files, level, timestamp, archiveHash = '', signer = SIGNER, privateKey }) {
  const key = privateKey || readPrivateKey();
  const ts = timestamp || new Date().toISOString();
  const payload = buildManifestPayload({ files, level, timestamp: ts, archiveHash, signer });
  const signature = crypto.createSign(ALGORITHM).update(payload).sign(key, 'base64');
  return {
    version: MANIFEST_VERSION,
    files: sortFiles(files || {}),
    archiveHash,
    signature,
    algorithm: ALGORITHM,
    level,
    timestamp: ts,
    signer,
  };
}

function verifyManifest(manifest, publicKey) {
  const key = publicKey || readPublicKey();
  const { signature, algorithm, ...rest } = manifest || {};
  if (!signature) return false;
  const payload = buildManifestPayload({
    files: rest.files,
    level: rest.level,
    timestamp: rest.timestamp,
    archiveHash: rest.archiveHash,
    signer: rest.signer,
    version: rest.version,
  });
  return crypto
    .createVerify(algorithm || ALGORITHM)
    .update(payload)
    .verify(key, Buffer.from(signature, 'base64'));
}

/** Sign a directory in place: writes <dir>/plugin.sig.json and returns the manifest. */
function signDirectory(dir, level, opts = {}) {
  const manifest = signManifest({ files: collectFiles(dir, opts), level });
  fs.writeFileSync(path.join(dir, SIG_FILE), JSON.stringify(manifest, null, 2));
  return manifest;
}

module.exports = {
  ALGORITHM,
  SIGNER,
  MANIFEST_VERSION,
  SIG_FILE,
  buildManifestPayload,
  collectFiles,
  readPrivateKey,
  readPublicKey,
  sha256File,
  signDirectory,
  signManifest,
  sortFiles,
  verifyManifest,
};
