import express, { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import zlib from 'zlib';
import bcrypt from 'bcryptjs';
import { StringDecoder } from 'string_decoder';
import { v4 as uuidv4 } from 'uuid';
import { AppError } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE_MB || '500', 10) * 1024 * 1024;
const AES_IV_LEN = 16;
const AES_TAG_LEN = 16;
const AES_KEY_LEN = 32;
const PBKDF2_SALT_LEN = 32;
const PBKDF2_ITERATIONS = 100000;

const PREVIEW_TEXT_LIMIT = 2 * 1024 * 1024;
const CHUNK_DIR = path.resolve(UPLOAD_DIR, '.chunks');
const ARCHIVE_MAX_ENTRIES = 1000;
const ARCHIVE_LIST_LIMIT = 96 * 1024 * 1024; // whole-archive decrypted cap for listing
const ARCHIVE_ENTRY_LIMIT = 8 * 1024 * 1024;
const TAR_MAX_FILE = 8 * 1024 * 1024 * 1024; // octal length limit of ustar headers

// ---------- line-level diff (Myers) for versioning / conflict UI ----------
interface DiffOp { type: 'keep' | 'ins' | 'del'; line: number; text: string; }
interface Hunk { startOld: number; oldLines: string[]; newLines: string[]; }

// Myers diff on line arrays, capped for very large files (falls back to
// whole-file replace so pathological inputs stay O(n+m)-ish bounded).
function lineDiff(oldLines: string[], newLines: string[]): DiffOp[] {
  const MAX_DIFF_LINES = 20000;
  if (oldLines.length + newLines.length > MAX_DIFF_LINES) {
    const out: DiffOp[] = [];
    for (let i = 0; i < oldLines.length; i++) out.push({ type: 'del', line: i, text: oldLines[i] });
    for (let j = 0; j < newLines.length; j++) out.push({ type: 'ins', line: j, text: newLines[j] });
    return out;
  }

  // LCS table (short common prefix/suffix trimmed first)
  const n = oldLines.length, m = newLines.length;
  let i = 0;
  while (i < n && i < m && oldLines[i] === newLines[i]) i++;
  let e = 0;
  while (e < n - i && e < m - i && oldLines[n - 1 - e] === newLines[m - 1 - e]) e++;

  const a = oldLines.slice(i, n - e);
  const b = newLines.slice(i, m - e);
  const dp: Uint16Array[] = [];
  // DP[i][j] = LCS length of a[0..i) vs b[0..j); store rows to backtrack
  const rows = b.length + 1;
  for (let r = 0; r <= a.length; r++) dp.push(new Uint16Array(rows));
  for (let r = 1; r <= a.length; r++) {
    for (let c = 1; c <= b.length; c++) {
      dp[r][c] = a[r - 1] === b[c - 1]
        ? dp[r - 1][c - 1] + 1
        : Math.max(dp[r - 1][c], dp[r][c - 1]);
    }
  }

  const ops: DiffOp[] = [];
  for (let k = 0; k < i; k++) ops.push({ type: 'keep', line: k, text: oldLines[k] });
  const core: DiffOp[] = [];
  let r = a.length, c = b.length;
  while (r > 0 || c > 0) {
    if (r > 0 && c > 0 && a[r - 1] === b[c - 1]) {
      core.push({ type: 'keep', line: i + r - 1, text: a[r - 1] });
      r--; c--;
    } else if (c > 0 && (r === 0 || dp[r][c - 1] >= dp[r - 1][c])) {
      core.push({ type: 'ins', line: i + c - 1, text: b[c - 1] });
      c--;
    } else {
      core.push({ type: 'del', line: i + r - 1, text: a[r - 1] });
      r--;
    }
  }
  core.reverse();
  ops.push(...core);
  for (let k = n - e; k < n; k++) ops.push({ type: 'keep', line: k, text: oldLines[k] });
  return ops;
}

// Group diff ops into hunks (contiguous change regions).
function diffHunks(oldLines: string[], newLines: string[]): Hunk[] {
  const ops = lineDiff(oldLines, newLines);
  const runs: Hunk[] = [];
  let cur: Hunk | null = null;
  let o = 0, nn = 0;
  for (const op of ops) {
    if (op.type === 'keep') {
      o++; nn++;
      cur = null;
      continue;
    }
    if (!cur) {
      cur = { startOld: o, oldLines: [], newLines: [] };
      runs.push(cur);
    }
    if (op.type === 'del') { cur.oldLines.push(op.text); o++; }
    else { cur.newLines.push(op.text); nn++; }
  }
  return runs;
}

/** Apply ops to produce attribution: keep rows map to old index, inserted rows get the editor. */
function buildAttrib(ops: DiffOp[], oldAttrib: Map<number, { editorId: string | null; editorName: string; version: number }>): { lineNo: number; editorId: string | null; editorName: string; version: number }[] {
  const out: { lineNo: number; editorId: string | null; editorName: string; version: number }[] = [];
  let oldIdx = 0;
  let newLine = 0;
  for (const op of ops) {
    if (op.type === 'keep') {
      const a = oldAttrib.get(oldIdx);
      if (a) out.push({ lineNo: newLine, editorId: a.editorId, editorName: a.editorName, version: a.version });
      else out.push({ lineNo: newLine, editorId: null, editorName: '未知', version: 0 });
      oldIdx++;
      newLine++;
    } else if (op.type === 'del') {
      oldIdx++;
    } else {
      // inserted line — will be stamped by the caller with the current editor
      out.push({ lineNo: newLine, editorId: null, editorName: '', version: 0 });
      newLine++;
    }
  }
  return out;
}

const TEXT_EXTS = new Set([
  'txt', 'log', 'md', 'markdown', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties',
  'xml', 'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'svelte',
  'py', 'rb', 'php', 'go', 'rs', 'java', 'kt', 'kts', 'c', 'h', 'cpp', 'hpp', 'cs', 'sh', 'bash', 'zsh',
  'bat', 'cmd', 'ps1', 'sql', 'csv', 'tsv', 'svg', 'gitignore', 'dockerfile', 'makefile', 'lock', 'json5', 'geojson', 'svgz',
]);
const JSON_EXTS = new Set(['json', 'json5', 'geojson', 'lock']);
const MARKDOWN_EXTS = new Set(['md', 'markdown']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'm4v', 'mov', 'ogv', 'mkv', 'avi', 'flv']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus']);
const MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4', webm: 'video/webm', m4v: 'video/mp4', mov: 'video/quicktime', ogv: 'video/ogg',
  mkv: 'video/x-matroska', avi: 'video/x-msvideo', flv: 'video/x-flv',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac',
  m4a: 'audio/mp4', aac: 'audio/aac', opus: 'audio/opus',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
  pdf: 'application/pdf',
};

const IMAGES_DIR = path.resolve(UPLOAD_DIR, 'file_images');

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']);
const ALLOWED_IMAGE_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/svg+xml',
]);

const storage = multer.diskStorage({
  destination: (_req, file, cb) => {
    if (file.fieldname === 'images') {
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      cb(null, IMAGES_DIR);
    } else {
      cb(null, UPLOAD_DIR);
    }
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${uuidv4()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'images' && !ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      cb(null, false);
      return;
    }
    cb(null, true);
  },
});

async function saveIntroImages(images: unknown): Promise<string[]> {
  if (!Array.isArray(images)) return [];
  const out: string[] = [];
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  for (const item of images.slice(0, 9)) {
    if (typeof item !== 'string' || !item.startsWith('data:')) continue;
    const m = /^data:([^;]+);base64,(.+)$/.exec(item);
    if (!m) continue;
    const mime = m[1];
    if (!ALLOWED_IMAGE_MIMES.has(mime)) continue;
    const ext =
      mime === 'image/png' ? '.png' :
      mime === 'image/gif' ? '.gif' :
      mime === 'image/webp' ? '.webp' :
      mime === 'image/svg+xml' ? '.svg' : '.jpg';
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 8 * 1024 * 1024) continue;
    const fname = `${uuidv4()}${ext}`;
    fs.writeFileSync(path.join(IMAGES_DIR, fname), buf);
    out.push(fname);
  }
  return out;
}

function encryptFileKey(password: string, plainKey: Buffer): { encryptedKey: string; salt: string } {
  const salt = crypto.randomBytes(PBKDF2_SALT_LEN);
  const wrapKey = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, AES_KEY_LEN, 'sha512');
  const cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, Buffer.alloc(AES_IV_LEN, 0));
  const enc = Buffer.concat([cipher.update(plainKey), cipher.final()]);
  return { encryptedKey: enc.toString('hex') + cipher.getAuthTag().toString('hex'), salt: salt.toString('hex') };
}

function decryptFileKey(password: string, encryptedKeyHex: string, saltHex: string): Buffer {
  const salt = Buffer.from(saltHex, 'hex');
  const wrapKey = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, AES_KEY_LEN, 'sha512');
  const data = Buffer.from(encryptedKeyHex, 'hex');
  const tag = data.subarray(-AES_TAG_LEN);
  const ct = data.subarray(0, data.length - AES_TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', wrapKey, Buffer.alloc(AES_IV_LEN, 0));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

/** Resolve the raw file key (password-protected or not). Throws on wrong password. */
function fileKeyFor(row: any, password?: string): Buffer {
  const meta = JSON.parse(row.encrypted_key);
  if (meta.hasPassword) {
    if (!password) throw new AppError(403, 403, '预览需要密码');
    return decryptFileKey(password, meta.key, meta.salt);
  }
  return Buffer.from(meta.key, 'hex');
}

function decryptStream(row: any, password?: string): crypto.Decipher {
  const meta = JSON.parse(row.encrypted_key);
  const fileKey = meta.hasPassword
    ? decryptFileKey(password || '', meta.key, meta.salt)
    : Buffer.from(meta.key, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, Buffer.from(meta.iv, 'hex'));
  // New uploads carry the auth tag in metadata; legacy files fall back to
  // unverified decryption (matching the historical download behavior).
  if (meta.tag) decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
  return decipher;
}

/** Streaming-able async text preview read (decrypt + collect, capped at `limit`). */
async function readDecryptedTextAsync(row: any, password: string | undefined, limit: number): Promise<{ content: string; truncated: boolean }> {
  const meta = JSON.parse(row.encrypted_key);
  const legacy = !meta.tag;
  const decipher = decryptStream(row, password);
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  const readStream = fs.createReadStream(path.resolve(UPLOAD_DIR, row.stored_path));

  await new Promise<void>((resolve, reject) => {
    decipher.on('data', (c: Buffer) => {
      const need = limit - total + 1;
      if (need <= 0) {
        truncated = true;
        decipher.destroy();
        readStream.destroy();
        resolve();
        return;
      }
      if (c.length > need) {
        chunks.push(c.subarray(0, need));
        total += need;
        truncated = true;
        decipher.destroy();
        readStream.destroy();
        resolve();
        return;
      }
      chunks.push(c);
      total += c.length;
    });
    decipher.on('end', resolve);
    decipher.on('error', (err) => {
      // Legacy files have no stored auth tag; their stream still yields the
      // (unverifiable) plaintext, so degrade gracefully instead of failing.
      if (legacy) resolve();
      else reject(err);
    });
    readStream.on('error', reject);
    readStream.pipe(decipher);
  });

  const decoder = new StringDecoder('utf8');
  let content = '';
  for (const c of chunks) content += decoder.write(c);
  content += decoder.end();
  return { content, truncated };
}

function detectPreviewType(name: string): { kind: string; mime: string } {
  const ext = path.extname(name).toLowerCase().replace(/^\./, '');
  const lower = name.toLowerCase();
  if (IMAGE_EXTS.has(ext)) return { kind: 'image', mime: MIME_BY_EXT[ext] || 'image/*' };
  if (VIDEO_EXTS.has(ext)) return { kind: 'video', mime: MIME_BY_EXT[ext] || 'video/*' };
  if (AUDIO_EXTS.has(ext)) return { kind: 'audio', mime: MIME_BY_EXT[ext] || 'audio/*' };
  if (ext === 'm3u8') return { kind: 'hls', mime: 'application/vnd.apple.mpegurl' };
  if (ext === 'pdf') return { kind: 'pdf', mime: 'application/pdf' };
  if (lower.endsWith('.zip') || lower.endsWith('.tar') || lower.endsWith('.tgz') || lower.endsWith('.tar.gz'))
    return { kind: 'archive', mime: 'application/octet-stream' };
  if (MARKDOWN_EXTS.has(ext)) return { kind: 'markdown', mime: 'text/markdown' };
  if (JSON_EXTS.has(ext)) return { kind: 'json', mime: 'application/json' };
  if (TEXT_EXTS.has(ext)) return { kind: 'text', mime: 'text/plain' };
  return { kind: 'binary', mime: 'application/octet-stream' };
}

function parseVis(vis: unknown): unknown[] {
  if (typeof vis === 'string') {
    try { return JSON.parse(vis); } catch { return []; }
  }
  return Array.isArray(vis) ? vis : [];
}

// ---- shared access helpers (module scope so ONLYOFFICE router can reuse) ----

function canAccess(user: any, row: any, requireWrite = false): boolean {
  if (user?.role === 'sudo') return true;
  if (!user) return true;
  if (row.owner_id === user.user_id) return true;
  if (row.visibility === 'specific_users') {
    const vt: string[] = parseVis(row.visible_to) as string[];
    // users the owner explicitly listed are collaborators: read + edit
    if (vt.includes(user.user_id)) return true;
  }
  if (requireWrite) return false;
  if (row.visibility === 'everyone') return true;
  return false;
}

// API-key authenticated requests carry no user identity; they are explicitly
// provisioned operator credentials, so treat them as trusted for writes.
function canWrite(user: any, row: any): boolean {
  return !user || canAccess(user, row, true);
}

function VERSIONS_DIR(): string {
  return path.resolve(UPLOAD_DIR, 'file_versions');
}

function readSnapshot(fileId: string, version: number): string {
  const p = path.join(VERSIONS_DIR(), fileId, `${version}.content`);
  if (!fs.existsSync(p)) throw new AppError(404, 404, '版本快照不存在');
  return fs.readFileSync(p, 'utf8');
}

function isEditableKind(name: string): boolean {
  const { kind } = detectPreviewType(name);
  return kind === 'text' || kind === 'markdown' || kind === 'json';
}

// ==================== folder access password (not encryption) ====================

function hashFolderPwd(pwd: string): string {
  return bcrypt.hashSync(pwd, 10);
}
function checkFolderPwd(pwd: string | undefined, hash: string | null): boolean {
  if (!hash) return true;
  if (!pwd) return false;
  try { return bcrypt.compareSync(pwd, hash); } catch { return false; }
}

/** Verify the folder access password of a parent folder, if any. */
async function requireParentUnlocked(pool: Pool, parentId: string | null | undefined, password?: string): Promise<void> {
  if (!parentId) return;
  const parent = await pool.query('SELECT id, is_folder, folder_password_hash FROM files WHERE id = $1 AND is_hidden = false', [parentId]);
  if (parent.rows.length === 0 || !parent.rows[0].is_folder) throw new AppError(404, 404, '目标文件夹不存在');
  if (!checkFolderPwd(password, parent.rows[0].folder_password_hash)) {
    throw new AppError(449, 449, '文件夹需要密码');
  }
}

// ==================== full decrypted read (encrypted or plain files) ====================

async function readWholeDecrypted(row: any, password: string | undefined, cap: number): Promise<Buffer> {
  if (Number(row.size) > cap) throw new AppError(400, 400, '文件过大，无法在线解析');
  const filePath = path.resolve(UPLOAD_DIR, row.stored_path);
  if (!fs.existsSync(filePath)) throw new AppError(404, 404, '存储文件不存在');
  const decipher = decryptStream(row, password);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    decipher.on('data', (c: Buffer) => chunks.push(c));
    decipher.on('end', resolve);
    decipher.on('error', reject);
    fs.createReadStream(filePath).pipe(decipher);
  });
  return Buffer.concat(chunks);
}

// ==================== minimal tar writer (UStar, streaming-friendly) ====================

function tarHeader(name: string, size: number, mtimeSec: number, typeFlag: '0' | '5'): Buffer {
  const buf = Buffer.alloc(512);
  buf.write(name.slice(0, 100), 0, 100, 'utf8');
  buf.write('0000644\0', 100);
  buf.write('0000000\0', 108);
  buf.write('0000000\0', 116);
  const sizeOct = Math.max(0, Math.floor(size)).toString(8);
  buf.write(sizeOct.padStart(11, '0') + '\0', 124);
  buf.write(Math.floor(mtimeSec).toString(8).padStart(11, '0') + '\0', 136);
  buf.write('        ', 148);
  buf.write(typeFlag, 156);
  buf.write('ustar\0', 257);
  buf.write('00', 263);
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += buf[i];
  buf.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
  return buf;
}

// ==================== minimal zip/tar listing (no external deps) ====================

interface ArchiveEntry {
  path: string;
  size: number;
  isDir: boolean;
  /** zip central-dir entry index (only meaningful within one listing call) */
  idx?: number;
}

function zipListEntries(buf: Buffer): { entries: ArchiveEntry[]; meta: ZipEntryMeta[] } {
  const end = buf.length;
  const maxScan = Math.min(end, 65557);
  let eocd = -1;
  for (let i = end - 22; i >= end - maxScan; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new AppError(400, 400, '不是有效的 ZIP 文件');
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (total > ARCHIVE_MAX_ENTRIES) throw new AppError(400, 400, `ZIP 条目过多（${total}），仅支持前 ${ARCHIVE_MAX_ENTRIES} 项`);
  const entries: ArchiveEntry[] = [];
  const meta: ZipEntryMeta[] = [];
  let pos = cdOff;
  for (let i = 0; i < total; i++) {
    if (pos + 46 > end || buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const isDir = name.endsWith('/');
    entries.push({
      path: name.replace(/\/+$/, ''),
      size: uncompSize,
      isDir,
      idx: i,
    });
    meta.push({ method, compSize, localOff, nameLen, name });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, meta };
}

interface ZipEntryMeta { method: number; compSize: number; localOff: number; nameLen: number; name: string }

function zipReadEntry(buf: Buffer, meta: ZipEntryMeta[], idx: number, cap: number): Buffer {
  const m = meta[idx];
  if (!m) throw new AppError(404, 404, '压缩条目不存在');
  const local = m.localOff;
  const nameLen = buf.readUInt16LE(local + 26) || m.nameLen;
  const extraLen = buf.readUInt16LE(local + 28);
  const dataStart = local + 30 + nameLen + extraLen;
  const data = buf.subarray(dataStart, dataStart + m.compSize);
  if (m.method === 0) return Buffer.from(data);
  if (m.method === 8) {
    return zlib.inflateRawSync(data, { maxOutputLength: cap });
  }
  throw new AppError(400, 400, `不支持的压缩算法（method ${m.method}）`);
}

function tarListEntries(fullPath: string, cap: number): ArchiveEntry[] {
  const fd = fs.openSync(fullPath, 'r');
  try {
    const entries: ArchiveEntry[] = [];
    let offset = 0;
    for (let i = 0; i < ARCHIVE_MAX_ENTRIES; i++) {
      const head = Buffer.alloc(512);
      const n = fs.readSync(fd, head, 0, 512, offset);
      if (n < 512) break;
      if (head.every((b) => b === 0)) break;
      const name = head.subarray(0, 100).toString('utf8').split('\0')[0].trim();
      if (!name) break;
      let sizeOct = head.subarray(124, 136).toString('utf8').trim().split('\0')[0];
      // base-256 encoding (bit 0x80 set) for huge sizes
      let size: number;
      if (sizeOct.length > 0 && sizeOct.charCodeAt(0) === 0x80) {
        size = Number(head.readBigInt64BE(120));
      } else {
        if (/[^0-7]/.test(sizeOct)) sizeOct = sizeOct.replace(/[^0-7]/g, '');
        size = parseInt(sizeOct || '0', 8) || 0;
      }
      const typeFlag = String.fromCharCode(head[156] || 48);
      const isDir = typeFlag === '5';
      entries.push({ path: name, size: Number(size), isDir });
      if (size > cap) throw new AppError(400, 400, `压缩包内文件过大（${name}）`);
      offset += 512 + Math.ceil(Number(size) / 512) * 512;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function tarReadEntry(fullPath: string, target: string, cap: number): Buffer {
  const fd = fs.openSync(fullPath, 'r');
  try {
    let offset = 0;
    for (let i = 0; i < ARCHIVE_MAX_ENTRIES; i++) {
      const head = Buffer.alloc(512);
      const n = fs.readSync(fd, head, 0, 512, offset);
      if (n < 512) break;
      if (head.every((b) => b === 0)) break;
      const name = head.subarray(0, 100).toString('utf8').split('\0')[0].trim();
      if (!name) break;
      let size = 0;
      const sizeOct = head.subarray(124, 136).toString('utf8').trim().split('\0')[0];
      if (sizeOct.length > 0 && sizeOct.charCodeAt(0) === 0x80) {
        size = Number(head.readBigInt64BE(120));
      } else {
        size = parseInt((sizeOct.replace(/[^0-7]/g, '') || '0'), 8) || 0;
      }
      if (name === target) {
        if (size > cap) throw new AppError(400, 400, '压缩条目过大');
        const data = Buffer.alloc(size);
        fs.readSync(fd, data, 0, size, offset + 512);
        return data;
      }
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    throw new AppError(404, 404, '压缩条目不存在');
  } finally {
    fs.closeSync(fd);
  }
}

function isArchiveName(name: string): string | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.tar')) return 'tar';
  if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) return 'tar';
  return null;
}

function isTextContent(buf: Buffer): boolean {
  if (buf.length === 0) return true;
  let binary = 0;
  for (let i = 0; i < Math.min(buf.length, 4096); i++) {
    const b = buf[i];
    if (b === 0) binary++;
  }
  return binary === 0;
}

export default function filesRouter(pool: Pool): Router {
  const router = Router();

  function visibilityWhereClause(user: any, params: unknown[], startIdx: number): { clause: string; idx: number } {
    if (user?.role === 'sudo') return { clause: '', idx: startIdx };
    let idx = startIdx;
    const userId = user?.user_id;
    const clauses: string[] = [];
    if (userId) {
      clauses.push(`(owner_id = $${idx}::uuid)`);
      params.push(userId);
      idx++;
      clauses.push(`(visibility = 'everyone')`);
      clauses.push(`(visibility = 'specific_users' AND visible_to @> to_jsonb($${idx}::text)::jsonb)`);
      params.push(userId);
      idx++;
    } else {
      clauses.push(`(visibility = 'everyone')`);
    }
    return { clause: `AND (${clauses.join(' OR ')})`, idx };
  }

  router.post(
    '/upload',
    upload.fields([{ name: 'file', maxCount: 1 }, { name: 'images', maxCount: 10 }]),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const uploadedFiles = req.files as { [fieldname: string]: Express.Multer.File[] };
        const mainFile = uploadedFiles['file']?.[0];
        if (!mainFile) {
          throw new AppError(400, 400, '请选择要上传的文件');
        }

        const { password, expiresInHours, description, visibility, visibleTo, parentId } = req.body;
        const user = (req as any).user;
        const tmpPath = mainFile.path;
        const finalName = mainFile.filename;
        const encPath = path.resolve(UPLOAD_DIR, finalName + '.enc');

        // Parent folder validation (if uploading into a directory)
        let parentVis: string | null = null;
        let parentVisTo: unknown = null;
        if (parentId) {
          // `folderPassword` (unlock) is distinct from `password` (file encryption)
          await requireParentUnlocked(pool, parentId, req.body.folderPassword as string | undefined);
          const parentResult = await pool.query(
            'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = true',
            [parentId]
          );
          if (parentResult.rows.length === 0) {
            throw new AppError(404, 404, '目标文件夹不存在');
          }
          const parent = parentResult.rows[0];
          if (!canWrite(user, parent)) {
            throw new AppError(403, 403, '没有该文件夹的写入权限');
          }
          parentVis = parent.visibility;
          parentVisTo = parent.visible_to;
        }

        const sha256 = await new Promise<string>((resolve, reject) => {
          const hash = crypto.createHash('sha256');
          const stream = fs.createReadStream(tmpPath);
          stream.on('data', (chunk) => hash.update(chunk));
          stream.on('end', () => resolve(hash.digest('hex')));
          stream.on('error', reject);
        });

        const fileKey = crypto.randomBytes(AES_KEY_LEN);
        const iv = crypto.randomBytes(AES_IV_LEN);
        const fileCipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
        const input = fs.createReadStream(tmpPath);
        const output = fs.createWriteStream(encPath);

        await new Promise<void>((resolve, reject) => {
          input.pipe(fileCipher).pipe(output);
          output.on('finish', resolve);
          output.on('error', reject);
          fileCipher.on('error', reject);
        });

        // Replace original with encrypted
        fs.unlinkSync(tmpPath);
        fs.renameSync(encPath, path.resolve(UPLOAD_DIR, finalName));

        // Node streaming GCM does NOT embed the auth tag in the output — it must
        // be captured after final() and stored, otherwise decryption can never
        // authenticate (historical files simply decrypt unverified).
        const encTag = fileCipher.getAuthTag();

        let encryptedKey: string;
        let salt: string | null = null;

        if (password) {
          const result = encryptFileKey(password, fileKey);
          encryptedKey = result.encryptedKey;
          salt = result.salt;
        } else {
          encryptedKey = fileKey.toString('hex');
        }

        const expiresAt = expiresInHours
          ? new Date(Date.now() + parseInt(expiresInHours, 10) * 3600000)
          : new Date(Date.now() + 72 * 3600000);

        const encMeta = JSON.stringify({
          method: 'aes-256-gcm',
          iv: iv.toString('hex'),
          key: encryptedKey,
          salt,
          hasPassword: !!password,
          tag: encTag.toString('hex'),
        });

        const imageFiles = uploadedFiles['images'] || [];
        const imagePaths = imageFiles.map((f) => f.filename);

        const finalPath = path.resolve(UPLOAD_DIR, finalName);
        const stat = fs.statSync(finalPath);
        // Children inherit the parent folder's visibility unless explicitly overridden
        const finalVis = visibility || parentVis || 'everyone';
        const finalVisTo = visibility ? (visibleTo || []) : parseVis(parentVisTo);
        const result = await pool.query(
          `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, false) RETURNING *`,
          [
            mainFile.originalname, finalName, sha256, stat.size, !!password, encMeta, expiresAt,
            description || null, JSON.stringify(imagePaths),
            user?.user_id || null,
            finalVis,
            JSON.stringify(finalVisTo),
            parentId || null,
          ]
        );

        res.status(201).json({
          code: 200,
          message: 'success',
          data: mapFile(result.rows[0], user),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize as string) || 20));
      const search = (req.query.search as string) || '';
      const parentId = (req.query.parentId as string) || '';
      const offset = (page - 1) * pageSize;
      const user = (req as any).user;

      if (parentId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parentId)) {
        throw new AppError(400, 400, '父目录 ID 无效');
      }

      if (parentId) {
        await requireParentUnlocked(pool, parentId, req.query.password as string | undefined);
      }

      let where = 'WHERE is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())';
      const params: unknown[] = [];
      let idx = 1;

      if (parentId) {
        where += ` AND parent_id = $${idx} `;
        params.push(parentId);
        idx++;
      } else {
        where += ' AND parent_id IS NULL ';
      }

      if (search) {
        where += ` AND original_name ILIKE $${idx} `;
        params.push(`%${search}%`);
        idx++;
      }

      // Visibility filter
      const vis = visibilityWhereClause(user, params, idx);
      where += vis.clause;
      idx = vis.idx;

      const countResult = await pool.query(`SELECT COUNT(*) FROM files ${where}`, params);
      const total = parseInt(countResult.rows[0].count, 10);

      params.push(pageSize, offset);
      const dataResult = await pool.query(
        `SELECT f.*, (SELECT COUNT(*) FROM files c WHERE c.parent_id = f.id AND c.is_hidden = false) AS child_count
         FROM files f ${where} ORDER BY f.is_folder DESC, f.created_at DESC LIMIT $${idx} OFFSET $${idx + 1}`,
        params
      );

      res.json({
        code: 200,
        message: 'success',
        data: dataResult.rows.map((r) => mapFile(r, user)),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/folder', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { name, parentId, visibility, visibleTo } = req.body;
      const user = (req as any).user;
      const cleanName = String(name || '').trim().replace(/[/\\]/g, '').slice(0, 255);
      if (!cleanName) throw new AppError(400, 400, '文件夹名称无效');

      let parentVis: string | null = null;
      let parentVisTo: unknown = null;
      if (parentId) {
        await requireParentUnlocked(pool, parentId, req.body.folderPassword as string | undefined);
        const parentResult = await pool.query(
          'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = true',
          [parentId]
        );
        if (parentResult.rows.length === 0) throw new AppError(404, 404, '目标文件夹不存在');
        if (!canWrite(user, parentResult.rows[0])) throw new AppError(403, 403, '没有该文件夹的写入权限');
        parentVis = parentResult.rows[0].visibility;
        parentVisTo = parentResult.rows[0].visible_to;
      }

      // Idempotent: return the existing folder if a same-named one already exists here
      const exists = await pool.query(
        'SELECT * FROM files WHERE is_hidden = false AND is_folder = true AND original_name = $1 AND parent_id IS NOT DISTINCT FROM $2',
        [cleanName, parentId || null]
      );
      if (exists.rows.length > 0) {
        return res.json({ code: 200, message: 'success', data: mapFile({ ...exists.rows[0], child_count: 0 }, user) });
      }

      const finalVis = visibility || parentVis || 'everyone';
      const finalVisTo = visibility ? (visibleTo || []) : parseVis(parentVisTo);
      const result = await pool.query(
        `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder)
         VALUES ($1, '', '', 0, false, '{}', NULL, NULL, '[]', $2, $3, $4, $5, true) RETURNING *`,
        [cleanName, user?.user_id || null, finalVis, JSON.stringify(finalVisTo), parentId || null]
      );

      res.status(201).json({ code: 200, message: 'success', data: mapFile({ ...result.rows[0], child_count: 0 }, user) });
    } catch (err) {
      next(err);
    }
  });

  // ---------- folder access password (set / change / clear) ----------

  router.post('/:id/folder-password', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件夹不存在');
      const row = file.rows[0];
      if (!row.is_folder) throw new AppError(400, 400, '仅文件夹支持设置访问密码');
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件夹所有者或管理员可以设置密码');

      const { password } = req.body;
      if (password && String(password).length < 4) throw new AppError(400, 400, '密码至少 4 位');
      const newHash = password ? hashFolderPwd(String(password)) : null;
      await pool.query('UPDATE files SET folder_password_hash = $1, created_at = created_at WHERE id = $2', [newHash, req.params.id]);
      res.json({ code: 200, message: password ? '文件夹访问密码已设置' : '文件夹访问密码已清除', data: null });
    } catch (err) {
      next(err);
    }
  });

  // ---------- encrypt an existing plaintext file ----------

  router.post('/:id/encrypt', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = file.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不能加密');
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件所有者或管理员可以加密');
      if (row.has_password) throw new AppError(400, 400, '文件已加密，无需重复加密');

      const { password, confirmPassword } = req.body;
      if (!password || password.length < 6) throw new AppError(400, 400, '加密密码至少 6 位');
      if (password !== confirmPassword) throw new AppError(400, 400, '两次输入的密码不一致');

      const srcPath = path.resolve(UPLOAD_DIR, row.stored_path);
      if (!fs.existsSync(srcPath)) throw new AppError(404, 404, '存储文件不存在');
      const meta = JSON.parse(row.encrypted_key);
      const oldKey = Buffer.from(meta.key, 'hex');
      const newKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const decipher = crypto.createDecipheriv('aes-256-gcm', oldKey, Buffer.from(meta.iv, 'hex'));
      if (meta.tag) decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
      const cipher = crypto.createCipheriv('aes-256-gcm', newKey, iv);
      const tmpPath = srcPath + '.encx';
      await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(tmpPath);
        fs.createReadStream(srcPath).pipe(decipher).pipe(cipher).pipe(out);
        out.on('finish', resolve);
        out.on('error', reject);
        cipher.on('error', reject);
        decipher.on('error', reject);
      });
      const tag = cipher.getAuthTag();
      fs.renameSync(tmpPath, srcPath);

      const wrap = encryptFileKey(password, newKey);
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm',
        iv: iv.toString('hex'),
        key: wrap.encryptedKey,
        salt: wrap.salt,
        hasPassword: true,
        tag: tag.toString('hex'),
      });
      await pool.query('UPDATE files SET has_password = true, encrypted_key = $1, created_at = created_at WHERE id = $2', [encMeta, req.params.id]);
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  // ---------- edit text content (save / save-as) ----------

  router.put('/:id/content', async (req: Request, res: Response, next: NextFunction) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const file = await client.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false FOR UPDATE', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = file.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持编辑');
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件所有者、指定协作者或管理员可以编辑');
      if (!isEditableKind(row.original_name)) throw new AppError(400, 400, '该文件类型不支持在线编辑');

      const user = (req as any).user;
      const editorId = user?.user_id || null;
      const editorName = user?.username
        ? String(user.username)
        : (process.env.API_KEY_NAME || 'API');

      const { content, password, saveAsName, newPassword, baseVersion } = req.body;
      if (typeof content !== 'string') throw new AppError(400, 400, '内容无效');
      if (baseVersion != null && (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion) || baseVersion < 0)) {
        throw new AppError(400, 400, '版本号无效');
      }

      if (row.has_password) {
        const meta = JSON.parse(row.encrypted_key);
        try { decryptFileKey(String(password || ''), meta.key, meta.salt); }
        catch { throw new AppError(403, 403, '文件密码错误'); }
      }

      // optimistic concurrency: baseVersion is the version the editor loaded.
      // A mismatch means someone saved meanwhile -> conflict for the client.
      const currentVersion = Number(row.edit_version) || 0;
      const base = baseVersion == null ? currentVersion : Number(baseVersion);
      if (base < currentVersion) {
        await client.query('COMMIT');
        res.status(409).json({
          code: 409,
          message: `文件已被他人修改（当前为 v${currentVersion}，你基于 v${base}）`,
          data: { currentVersion, baseVersion: base, canForce: true },
        });
        return;
      }

      const cap = Math.max(64 * 1024 * 1024, Number(row.size) * 2 + 1024 * 1024);
      let oldBuf: Buffer;
      try { oldBuf = await readWholeDecrypted(row, password, cap); }
      catch (err) {
        if ((err as AppError).statusCode === 404) throw err;
        oldBuf = Buffer.from('');
      }
      const oldLines = oldBuf.toString('utf8').split('\n');

      const buf = Buffer.from(content, 'utf8');
      const newLines = buf.toString('utf8').split('\n');
      const ops = lineDiff(oldLines, newLines);
      const changeLines = ops.filter((o: DiffOp) => o.type !== 'keep').length;

      const fileKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
      const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
      const tag = cipher.getAuthTag();

      const keepEncryption = row.has_password && !newPassword;
      let encryptedKey: string;
      let salt: string | null = null;
      if (keepEncryption) {
        const meta = JSON.parse(row.encrypted_key);
        const wrap = encryptFileKey(password, fileKey);
        encryptedKey = wrap.encryptedKey;
        salt = wrap.salt;
      } else if (newPassword) {
        const wrap = encryptFileKey(newPassword, fileKey);
        encryptedKey = wrap.encryptedKey;
        salt = wrap.salt;
      } else {
        encryptedKey = fileKey.toString('hex');
      }
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm',
        iv: iv.toString('hex'),
        key: encryptedKey,
        salt,
        hasPassword: keepEncryption || !!newPassword,
        tag: tag.toString('hex'),
      });

      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

      if (saveAsName) {
        // save-as: new row, same visibility/owner, fresh 72h expiry, v1 history
        const finalName = `${uuidv4()}${path.extname(row.original_name).toLowerCase()}`;
        fs.writeFileSync(path.resolve(UPLOAD_DIR, finalName), enc);
        const saved = await client.query(
          `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder, edit_version)
           VALUES ($1, $2, $3, $4, $5, $6, NOW() + INTERVAL '72 hours', $7, '[]', $8, $9, $10, $11, false, 1) RETURNING *`,
          [String(saveAsName).slice(0, 255), finalName, sha256, buf.length, keepEncryption || !!newPassword, encMeta,
            row.description || null, row.owner_id, row.visibility, JSON.stringify(parseVis(row.visible_to)), row.parent_id]
        );
        const newId = saved.rows[0].id;
        const vdir = path.resolve(UPLOAD_DIR, 'file_versions', newId);
        fs.mkdirSync(vdir, { recursive: true });
        fs.writeFileSync(path.join(vdir, '1.content'), content, 'utf8');
        const attribArr = newLines.map((_l, idx) => ({ lineNo: idx, editorId, editorName, version: 1 }));
        await client.query(`INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
          VALUES ($1, 1, $2, $3, 'save-as', $4, $5, $6, $7)`,
          [newId, editorId, editorName, newLines.length, currentVersion, sha256, JSON.stringify(attribArr)]);
        await client.query(`INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
          SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
          [newId, JSON.stringify(attribArr)]);
        await client.query('COMMIT');
        res.status(201).json({ code: 200, message: 'success', data: mapFile(saved.rows[0], user) });
        return;
      }

      const nextVersion = currentVersion + 1;
      const vdir = path.resolve(UPLOAD_DIR, 'file_versions', req.params.id);
      fs.mkdirSync(vdir, { recursive: true });
      fs.writeFileSync(path.join(vdir, `${nextVersion}.content`), content, 'utf8');

      // attribution: carry over kept lines, stamp inserted ones
      const attribRows = await client.query(`SELECT line_no, editor_id, editor_name, version FROM file_line_attrib WHERE file_id = $1`, [req.params.id]);
      const oldAttrib = new Map<number, { editorId: string | null; editorName: string; version: number }>();
      for (const r of attribRows.rows) {
        oldAttrib.set(Number(r.line_no), { editorId: r.editor_id, editorName: r.editor_name, version: Number(r.version) });
      }
      const attribArr = buildAttrib(ops, oldAttrib).map((a) => ({
        ...a,
        editorId: a.editorName === '' ? editorId : a.editorId,
        editorName: a.editorName === '' ? editorName : a.editorName,
        version: a.editorName === '' ? nextVersion : a.version,
      }));
      // keep lines whose text is identical may still drift if We delete+reinsert
      // identical lines elsewhere: attribution binds by position from the diff,
      // so positions are consistent.

      const finalPath = path.resolve(UPLOAD_DIR, row.stored_path);
      fs.writeFileSync(finalPath, enc);
      await client.query(
        'UPDATE files SET sha256 = $1, size = $2, has_password = $3, encrypted_key = $4, edit_version = $5, created_at = created_at WHERE id = $6',
        [sha256, buf.length, keepEncryption || !!newPassword, encMeta, nextVersion, req.params.id]
      );
      await client.query(
        `INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
         VALUES ($1, $2, $3, $4, 'edit', $5, $6, $7, $8::jsonb)`,
        [req.params.id, nextVersion, editorId, editorName, changeLines, base, sha256, JSON.stringify(attribArr)]
      );
      await client.query('DELETE FROM file_line_attrib WHERE file_id = $1', [req.params.id]);
      await client.query(`INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
        SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
        [req.params.id, JSON.stringify(attribArr)]);
      await client.query('COMMIT');
      res.json({ code: 200, message: 'success', data: { version: nextVersion, changeLines } });
    } catch (err) {
      await client.query('ROLLBACK');
      next(err);
    } finally {
      client.release();
    }
  });

  // ---------- version history: list / single / diff / blame / status / revert ----------

  // GET /api/v1/files/:id/version-status — current edit version + last editor
  router.get('/:id/version-status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = result.rows[0];
      const vuser = (req as any).user;
      if (vuser && !canAccess(vuser, row)) throw new AppError(403, 403, '没有查看权限');
      const last = await pool.query(
        'SELECT version, editor_name, edit_type, change_lines, created_at FROM file_versions WHERE file_id = $1 ORDER BY version DESC LIMIT 1',
        [req.params.id]
      );
      res.json({
        code: 200, message: 'success',
        data: {
          editVersion: Number(row.edit_version) || 0,
          last: last.rows[0] ? {
            version: Number(last.rows[0].version),
            editorName: last.rows[0].editor_name,
            editType: last.rows[0].edit_type,
            changeLines: Number(last.rows[0].change_lines),
            createdAt: last.rows[0].created_at,
          } : null,
        },
      });
    } catch (err) { next(err); }
  });

  // GET /api/v1/files/:id/versions — metadata list (no contents)
  router.get('/:id/versions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v2user = (req as any).user;
      if (v2user && !canAccess(v2user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const result = await pool.query(
        `SELECT v.version, v.editor_id, v.editor_name, v.edit_type, v.change_lines, v.base_version, v.content_hash, v.created_at,
                u.username AS editor_username
         FROM file_versions v LEFT JOIN users u ON u.id = v.editor_id
         WHERE v.file_id = $1 ORDER BY v.version DESC`,
        [req.params.id]
      );
      res.json({ code: 200, message: 'success', data: result.rows.map((r) => ({
        version: Number(r.version),
        editorId: r.editor_id,
        editorName: r.editor_name,
        editorUsername: r.editor_username || null,
        editType: r.edit_type,
        changeLines: Number(r.change_lines),
        baseVersion: r.base_version == null ? null : Number(r.base_version),
        contentHash: r.content_hash,
        createdAt: r.created_at,
      })) });
    } catch (err) { next(err); }
  });

  // GET /api/v1/files/:id/versions/:v — full snapshot content (read-only)
  router.get('/:id/versions/:v', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const v = Number(req.params.v);
      if (!Number.isInteger(v) || v < 1) throw new AppError(400, 400, '版本号无效');
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v3user = (req as any).user;
      if (v3user && !canAccess(v3user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const meta = await pool.query(
        `SELECT version, editor_name, edit_type, change_lines, created_at FROM file_versions WHERE file_id = $1 AND version = $2`,
        [req.params.id, v]
      );
      if (meta.rows.length === 0) throw new AppError(404, 404, '版本不存在');
      let content = '';
      try { content = readSnapshot(req.params.id, v); }
      catch { throw new AppError(404, 404, '版本快照丢失'); }
      res.json({ code: 200, message: 'success', data: { ...meta.rows[0], content } });
    } catch (err) { next(err); }
  });

  // GET /api/v1/files/:id/diff?from=&to= — hunks between two snapshot versions
  router.get('/:id/diff', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const from = Number(req.query.from);
      const to = Number(req.query.to);
      if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1 || from === to) {
        throw new AppError(400, 400, 'diff 参数需为两个不同的正整数版本号');
      }
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v4user = (req as any).user;
      if (v4user && !canAccess(v4user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const metas = await pool.query('SELECT version FROM file_versions WHERE file_id = $1 AND version IN ($2, $3)', [req.params.id, from, to]);
      if (metas.rows.length !== 2) throw new AppError(404, 404, '版本不存在');
      // normalize: from must be the older side
      const [older, newer] = from < to ? [from, to] : [to, from];
      const fromContent = readSnapshot(req.params.id, older);
      const toContent = readSnapshot(req.params.id, newer);
      res.json({
        code: 200, message: 'success',
        data: { from: older, to: newer, hunks: diffHunks(fromContent.split('\n'), toContent.split('\n')) },
      });
    } catch (err) { next(err); }
  });

  // GET /api/v1/files/:id/blame — per-line last editor
  router.get('/:id/blame', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const v5user = (req as any).user;
      if (v5user && !canAccess(v5user, file.rows[0])) throw new AppError(403, 403, '没有查看权限');
      const result = await pool.query(
        'SELECT line_no, editor_id, editor_name, version FROM file_line_attrib WHERE file_id = $1 ORDER BY line_no',
        [req.params.id]
      );
      res.json({
        code: 200, message: 'success',
        data: {
          editVersion: Number(file.rows[0].edit_version) || 0,
          lines: result.rows.map((r) => ({
            lineNo: Number(r.line_no) + 1,
            editorId: r.editor_id,
            editorName: r.editor_name,
            version: Number(r.version),
          })),
        },
      });
    } catch (err) { next(err); }
  });

  // POST /api/v1/files/:id/revert — restore a snapshot as a new version
  router.post('/:id/revert', async (req: Request, res: Response, next: NextFunction) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const file = await client.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false FOR UPDATE', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const row = file.rows[0];
      if (!canWrite((req as any).user, row)) throw new AppError(403, 403, '只有文件所有者、指定协作者或管理员可以编辑');
      const { toVersion } = req.body;
      if (!Number.isInteger(toVersion) || toVersion < 1) throw new AppError(400, 400, '版本号无效');
      const meta = await client.query(
        'SELECT version, attrib_json FROM file_versions WHERE file_id = $1 AND version = $2',
        [req.params.id, toVersion]
      );
      if (meta.rows.length === 0) throw new AppError(404, 404, '目标版本不存在');

      const content = readSnapshot(req.params.id, toVersion);
      const buf = Buffer.from(content, 'utf8');
      const oldBuf = await readWholeDecrypted(row, undefined, Math.max(64 * 1024 * 1024, Number(row.size) * 2 + 1024 * 1024));
      const ops = lineDiff(oldBuf.toString('utf8').split('\n'), buf.toString('utf8').split('\n'));
      const changeLines = ops.filter((o: DiffOp) => o.type !== 'keep').length;

      const fileKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
      const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
      const tag = cipher.getAuthTag();
      // Revert to snapshot: the file is re-encrypted with a fresh random key.
      // Password protection cannot survive without the user's password here,
      // so reverted files become password-less (noted in the UI).
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm', iv: iv.toString('hex'), key: fileKey.toString('hex'), salt: null,
        hasPassword: false, tag: tag.toString('hex'),
      });

      let attribArr: { lineNo: number; editorId: string | null; editorName: string; version: number }[];
      const snapshotAttrib = meta.rows[0].attrib_json;
      if (snapshotAttrib && Array.isArray(snapshotAttrib)) {
        attribArr = snapshotAttrib.map((a: any) => ({ lineNo: a.lineNo, editorId: a.editorId, editorName: a.editorName, version: a.version }));
      } else {
        const user = (req as any).user;
        attribArr = buf.toString('utf8').split('\n').map((_l, idx) => ({
          lineNo: idx,
          editorId: user?.user_id || null,
          editorName: user?.username ? String(user.username) : (process.env.API_KEY_NAME || 'API'),
          version: 0,
        }));
      }

      const currentVersion = Number(row.edit_version) || 0;
      const nextVersion = currentVersion + 1;
      const vdir = path.resolve(UPLOAD_DIR, 'file_versions', req.params.id);
      fs.mkdirSync(vdir, { recursive: true });
      fs.writeFileSync(path.join(vdir, `${nextVersion}.content`), content, 'utf8');

      const user = (req as any).user;
      const editorName = user?.username ? String(user.username) : (process.env.API_KEY_NAME || 'API');
      fs.writeFileSync(path.resolve(UPLOAD_DIR, row.stored_path), enc);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      await client.query(
        'UPDATE files SET sha256 = $1, size = $2, has_password = false, encrypted_key = $3, edit_version = $4, created_at = created_at WHERE id = $5',
        [sha256, buf.length, encMeta, nextVersion, req.params.id]
      );
      await client.query(
        `INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
         VALUES ($1, $2, $3, $4, 'revert', $5, $6, $7, $8::jsonb)`,
        [req.params.id, nextVersion, user?.user_id || null, editorName, changeLines, toVersion, sha256, JSON.stringify(attribArr)]
      );
      await client.query('DELETE FROM file_line_attrib WHERE file_id = $1', [req.params.id]);
      await client.query(`INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
        SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
        [req.params.id, JSON.stringify(attribArr)]);
      await client.query('COMMIT');
      res.json({ code: 200, message: 'success', data: { version: nextVersion, changeLines } });
    } catch (err) {
      await client.query('ROLLBACK');
      next(err);
    } finally {
      client.release();
    }
  });

  // ---------- download folder as tar (streaming) ----------

  router.get('/:id/download-folder', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件夹不存在');
      const row = file.rows[0];
      if (!row.is_folder) throw new AppError(400, 400, '仅文件夹支持打包下载');
      const user = (req as any).user;
      if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');
      await requireParentUnlocked(pool, row.id, req.query.password as string | undefined);

      const tree = await pool.query(
        `WITH RECURSIVE tree AS (
           SELECT f.*, f.original_name::varchar AS rel_path
           FROM files f WHERE f.id = $1 AND f.is_hidden = false
           UNION ALL
           SELECT f.*, (t.rel_path || '/' || f.original_name)::varchar
           FROM files f JOIN tree t ON f.parent_id = t.id AND f.is_hidden = false
         )
         SELECT id, original_name, parent_id, stored_path, size, has_password, encrypted_key, is_folder, rel_path
         FROM tree WHERE id <> $1 ORDER BY is_folder DESC, rel_path`,
        [req.params.id]
      );
      const rootName = row.original_name.replace(/[/\\]/g, '_').slice(0, 80) || 'folder';
      const skipped = tree.rows.filter((c: any) => !c.is_folder && (c.has_password || Number(c.size) > TAR_MAX_FILE)).length;
      if (skipped > 0) {
        res.setHeader('X-Skipped-Encrypted', String(skipped));
      }

      res.setHeader('Content-Type', 'application/x-tar');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(rootName + '.tar')}`);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');

      const writeHeader = (name: string, size: number, typeFlag: '0' | '5') =>
        new Promise<void>((resolve, reject) => {
          res.write(tarHeader(name, size, Date.now() / 1000, typeFlag), (err?: Error | null) => err ? reject(err) : resolve());
        });

      const streamDecrypted = (child: any) =>
        new Promise<void>((resolve, reject) => {
          const filePath = path.resolve(UPLOAD_DIR, child.stored_path);
          if (!fs.existsSync(filePath)) { resolve(); return; }
          const decipher = decryptStream(child, undefined);
          const readStream = fs.createReadStream(filePath);
          const size = Number(child.size);
          res.on('error', reject);
          readStream.on('error', () => { resolve(); });
          decipher.on('error', () => { resolve(); });
          readStream.pipe(decipher).pipe(res, { end: false });
          decipher.on('end', () => {
            const pad = (512 - (size % 512)) % 512;
            if (pad > 0) {
              res.write(Buffer.alloc(pad), (err?: Error | null) => err ? reject(err) : resolve());
            } else {
              resolve();
            }
          });
        });

      let err: unknown = null;
      for (const child of tree.rows) {
        if (err) break;
        if (child.is_folder) {
          await writeHeader(`${rootName}/${child.rel_path}/`, 0, '5').catch(e => { err = e; });
        } else {
          if (child.has_password) continue;
          if (Number(child.size) > TAR_MAX_FILE) continue;
          await writeHeader(`${rootName}/${child.rel_path}`, Number(child.size), '0').catch(e => { err = e; });
          await streamDecrypted(child).catch(e => { err = e; });
        }
      }
      // two zero blocks terminate the archive
      res.write(Buffer.alloc(1024));
      res.end();
    } catch (err) {
      next(err);
    }
  });

  // ---------- archive preview (zip / tar) ----------

  async function loadArchiveRow(id: string, req: Request) {
    const result = await pool.query(
      'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
      [id]
    );
    if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
    const row = result.rows[0];
    if (row.is_folder) throw new AppError(400, 400, '文件夹不支持压缩包预览');
    const user = (req as any).user;
    if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');
    return row;
  }

  router.get('/:id/archive', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await loadArchiveRow(req.params.id, req);
      const format = isArchiveName(row.original_name);
      if (!format) throw new AppError(400, 400, '仅支持 ZIP / TAR / TGZ 预览');
      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        try { fileKeyFor(row, req.query.password as string | undefined); }
        catch { throw new AppError(403, 403, '密码错误'); }
      }
      const buf = await readWholeDecrypted(row, req.query.password as string | undefined, ARCHIVE_LIST_LIMIT);

      let entries: ArchiveEntry[];
      if (format === 'zip') {
        const { entries: es } = zipListEntries(buf);
        entries = es;
      } else {
        entries = tarListEntries(path.resolve(UPLOAD_DIR, row.stored_path), ARCHIVE_ENTRY_LIMIT);
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.json({ code: 200, message: 'success', data: { format, entries } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/archive/entry', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await loadArchiveRow(req.params.id, req);
      const format = isArchiveName(row.original_name);
      if (!format) throw new AppError(400, 400, '仅支持 ZIP / TAR / TGZ 预览');
      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        try { fileKeyFor(row, req.query.password as string | undefined); }
        catch { throw new AppError(403, 403, '密码错误'); }
      }
      const target = String(req.query.path || '');
      if (!target || target.length > 2048) throw new AppError(400, 400, '条目路径无效');

      let data: Buffer;
      if (format === 'zip') {
        const buf = await readWholeDecrypted(row, req.query.password as string | undefined, ARCHIVE_LIST_LIMIT);
        const { entries, meta: em } = zipListEntries(buf);
        const idx = entries.findIndex(e => e.path === target);
        if (idx < 0) throw new AppError(404, 404, '压缩条目不存在');
        data = zipReadEntry(buf, em, idx, ARCHIVE_ENTRY_LIMIT);
      } else {
        data = tarReadEntry(path.resolve(UPLOAD_DIR, row.stored_path), target, ARCHIVE_ENTRY_LIMIT);
      }

      const isText = isTextContent(data);
      let content = '';
      let truncated = false;
      if (isText && data.length > PREVIEW_TEXT_LIMIT) {
        content = data.subarray(0, PREVIEW_TEXT_LIMIT).toString('utf8');
        truncated = true;
      } else if (isText) {
        content = data.toString('utf8');
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.json({
        code: 200,
        message: 'success',
        data: { path: target, size: data.length, binary: !isText, content, truncated },
      });
    } catch (err) {
      next(err);
    }
  });

  // ---------- resumable chunked upload ----------

  const chunkStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(CHUNK_DIR, { recursive: true });
      cb(null, CHUNK_DIR);
    },
    filename: (_req, file, cb) => cb(null, `${uuidv4()}.part`),
  });
  const chunkUpload = multer({ storage: chunkStorage, limits: { fileSize: MAX_FILE_SIZE } });

  router.post('/upload-chunk', chunkUpload.single('chunk'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = (req as any).file?.path as string | undefined;
      const uploadId = String(req.body.uploadId || '');
      const index = parseInt(String(req.body.index), 10);
      if (!q) throw new AppError(400, 400, '分片缺失');
      if (!/^[0-9a-f-]{8,64}$/i.test(uploadId)) {
        fs.unlinkSync(q);
        throw new AppError(400, 400, 'uploadId 无效');
      }
      if (!Number.isInteger(index) || index < 0) {
        fs.unlinkSync(q);
        throw new AppError(400, 400, '分片序号无效');
      }
      const dir = path.join(CHUNK_DIR, uploadId);
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `${String(index).padStart(6, '0')}.part`);
      // allow overwrite: resuming with a damaged chunk replaces it
      fs.renameSync(q, target);
      res.status(201).json({ code: 200, message: 'success', data: { uploadId, index } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/upload-chunk/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const uploadId = String(req.query.uploadId || '');
      if (!/^[0-9a-f-]{8,64}$/i.test(uploadId)) throw new AppError(400, 400, 'uploadId 无效');
      const dir = path.join(CHUNK_DIR, uploadId);
      if (!fs.existsSync(dir)) return res.json({ code: 200, message: 'success', data: { received: [] } });
      const received = fs.readdirSync(dir)
        .filter(f => /^\d{6}\.part$/.test(f))
        .map(f => parseInt(f.slice(0, 6), 10))
        .sort((a, b) => a - b);
      res.json({ code: 200, message: 'success', data: { received } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/upload-chunk/complete', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { uploadId, name, totalChunks, password, expiresInHours, description, visibility, visibleTo, parentId, folderPassword, images } = req.body;
      if (!/^[0-9a-f-]{8,64}$/i.test(String(uploadId))) throw new AppError(400, 400, 'uploadId 无效');
      const n = parseInt(String(totalChunks), 10);
      if (!Number.isInteger(n) || n < 1 || n > 100000) throw new AppError(400, 400, '分片数无效');
      if (!name || String(name).length > 255) throw new AppError(400, 400, '文件名无效');

      const user = (req as any).user;
      let parentVis: string | null = null;
      let parentVisTo: unknown = null;
      if (parentId) {
        await requireParentUnlocked(pool, parentId, folderPassword as string | undefined);
        const parentResult = await pool.query(
          'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = true',
          [parentId]
        );
        if (parentResult.rows.length === 0) throw new AppError(404, 404, '目标文件夹不存在');
        if (!canWrite(user, parentResult.rows[0])) throw new AppError(403, 403, '没有该文件夹的写入权限');
        parentVis = parentResult.rows[0].visibility;
        parentVisTo = parentResult.rows[0].visible_to;
      }

      const dir = path.join(CHUNK_DIR, String(uploadId));
      if (!fs.existsSync(dir)) throw new AppError(400, 400, '上传会话不存在');

      // validate all chunks present
      const present = new Set<number>();
      for (const f of fs.readdirSync(dir)) {
        const m = /^(\d{6})\.part$/.exec(f);
        if (m) present.add(parseInt(m[1], 10));
      }
      const missing: number[] = [];
      for (let i = 0; i < n; i++) if (!present.has(i)) missing.push(i);
      if (missing.length > 0) throw new AppError(400, 400, `缺少分片: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '...' : ''}（请续传后重试）`);

      const finalName = `${uuidv4()}${path.extname(String(name)).toLowerCase()}`;
      const encPath = path.resolve(UPLOAD_DIR, finalName + '.enc');
      const fileKey = crypto.randomBytes(AES_KEY_LEN);
      const iv = crypto.randomBytes(AES_IV_LEN);
      const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
      const sha = crypto.createHash('sha256');
      let total = 0;

      await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(encPath);
        out.on('error', reject);
        cipher.on('error', reject);
        const pipeNext = (i: number): void => {
          if (i >= n) {
            cipher.end();
            return;
          }
          const partPath = path.join(dir, `${String(i).padStart(6, '0')}.part`);
          const rs = fs.createReadStream(partPath);
          rs.on('data', (c) => { sha.update(c); total += c.length; });
          rs.on('error', reject);
          rs.on('end', () => setImmediate(() => pipeNext(i + 1)));
          rs.pipe(cipher, { end: false });
        };
        cipher.pipe(out);
        cipher.on('end', () => out.end(() => resolve()));
        pipeNext(0);
      });
      const tag = cipher.getAuthTag();
      const shaHex = sha.digest('hex');
      fs.renameSync(encPath, path.resolve(UPLOAD_DIR, finalName));
      fs.rmSync(dir, { recursive: true, force: true });

      let encryptedKey: string;
      let salt: string | null = null;
      if (password) {
        const r = encryptFileKey(password, fileKey);
        encryptedKey = r.encryptedKey;
        salt = r.salt;
      } else {
        encryptedKey = fileKey.toString('hex');
      }
      const encMeta = JSON.stringify({
        method: 'aes-256-gcm',
        iv: iv.toString('hex'),
        key: encryptedKey,
        salt,
        hasPassword: !!password,
        tag: tag.toString('hex'),
      });
      const expiresAt = expiresInHours
        ? new Date(Date.now() + parseInt(expiresInHours, 10) * 3600000)
        : new Date(Date.now() + 72 * 3600000);
      const finalVis = visibility || parentVis || 'everyone';
      const finalVisTo = visibility ? (visibleTo || []) : parseVis(parentVisTo);

      const imagePaths = await saveIntroImages(images);
      const result = await pool.query(
        `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, false) RETURNING *`,
        [String(name), finalName, shaHex, total, !!password, encMeta, expiresAt,
          description || null, JSON.stringify(imagePaths), user?.user_id || null, finalVis, JSON.stringify(finalVisTo), parentId || null]
      );
      res.status(201).json({
        code: 200,
        message: 'success',
        data: { ...mapFile(result.rows[0], user), sha256: shaHex },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/path', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const chain: { id: string; name: string }[] = [];
      let cur: string | null = req.params.id;
      let first = true;
      while (cur) {
        const result: { rows: { id: string; original_name: string; parent_id: string | null; is_hidden: boolean }[] } = await pool.query(
          'SELECT id, original_name, parent_id, is_hidden FROM files WHERE id = $1',
          [cur]
        );
        if (result.rows.length === 0) break;
        const row = result.rows[0];
        if (row.is_hidden) {
          chain.length = 0;
          break;
        }
        // Only ancestors are returned; the requested node itself is excluded
        if (!first) chain.unshift({ id: row.id, name: row.original_name });
        first = false;
        cur = row.parent_id;
      }
      res.json({ code: 200, message: 'success', data: { path: chain } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/preview', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [req.params.id]
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      const user = (req as any).user;
      if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持预览');

      const meta = JSON.parse(row.encrypted_key);
      const password = req.query.password as string | undefined;
      if (meta.hasPassword) {
        try { fileKeyFor(row, password); }
        catch { throw new AppError(403, 403, '密码错误'); }
      }

      const { kind, mime } = detectPreviewType(row.original_name);
      if (kind === 'text' || kind === 'markdown' || kind === 'json' || kind === 'hls') {
        const { content, truncated } = await readDecryptedTextAsync(row, password, PREVIEW_TEXT_LIMIT);
        return res.json({
          code: 200,
          message: 'success',
          data: {
            name: row.original_name,
            size: Number(row.size),
            type: kind,
            mime,
            content,
            truncated,
            limit: PREVIEW_TEXT_LIMIT,
          },
        });
      }

      res.json({
        code: 200,
        message: 'success',
        data: {
          name: row.original_name,
          size: Number(row.size),
          type: kind,
          mime,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/sha256', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query(
        'SELECT id, original_name, sha256 FROM files WHERE id = $1 AND is_hidden = false',
        [req.params.id]
      );
      if (result.rows.length === 0) {
        throw new AppError(404, 404, '文件不存在');
      }
      res.json({
        code: 200,
        message: 'success',
        data: {
          id: result.rows[0].id,
          originalName: result.rows[0].original_name,
          sha256: result.rows[0].sha256,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/download-token', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const fileResult = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [req.params.id]
      );
      if (fileResult.rows.length === 0) {
        throw new AppError(404, 404, '文件不存在或已过期');
      }

      const file = fileResult.rows[0];
      if (file.has_password) {
        if (!req.body.password) {
          throw new AppError(403, 403, '请输入密码');
        }
        try {
          const meta = JSON.parse(file.encrypted_key);
          decryptFileKey(req.body.password, meta.key, meta.salt);
        } catch {
          throw new AppError(403, 403, '密码错误');
        }
      }

      const token = uuidv4().replace(/-/g, '');
      const expiresAt = new Date(Date.now() + 12 * 3600000);

      await pool.query(
        'INSERT INTO download_tokens (file_id, token, expires_at) VALUES ($1, $2, $3)',
        [file.id, token, expiresAt]
      );

      const qs = file.has_password && req.body.password ? `?password=${encodeURIComponent(req.body.password)}` : '';

      res.json({
        code: 200,
        message: 'success',
        data: {
          token,
          expiresAt: expiresAt.toISOString(),
          downloadUrl: `/api/v1/files/download/${token}${qs}`,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id/visibility', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      if (!canWrite((req as any).user, file.rows[0]))
        throw new AppError(403, 403, '只有文件所有者或管理员可以修改权限');

      const { visibility, visibleTo } = req.body;
      if (!['everyone', 'specific_users', 'self'].includes(visibility))
        throw new AppError(400, 400, '可见性取值无效');

      await pool.query(
        `UPDATE files SET visibility = $1, visible_to = $2 WHERE id = $3`,
        [visibility, JSON.stringify(visibleTo || []), req.params.id]
      );

      res.json({ code: 200, message: 'success', data: null });
    } catch (err) { next(err); }
  });

  router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false', [req.params.id]);
      if (file.rows.length === 0) throw new AppError(404, 404, '文件不存在');
      const actor = (req as any).user;
      if (actor && !canAccess(actor, file.rows[0], true))
        throw new AppError(403, 403, '只有文件所有者或管理员可以删除');

      if (file.rows[0].is_folder) {
        // Hide the folder and everything beneath it
        await pool.query(
          `WITH RECURSIVE tree AS (
             SELECT id FROM files WHERE id = $1
             UNION ALL
             SELECT f.id FROM files f JOIN tree t ON f.parent_id = t.id
           )
           UPDATE files SET is_hidden = true, hidden_at = NOW() WHERE id IN (SELECT id FROM tree)`,
          [req.params.id]
        );
      } else {
        await pool.query(
          'UPDATE files SET is_hidden = true, hidden_at = NOW() WHERE id = $1',
          [req.params.id]
        );
      }
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createDownloadRouter(pool: Pool): Router {
  const router = Router();

  router.get('/:token', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tokenResult = await pool.query(
        'SELECT * FROM download_tokens WHERE token = $1 AND used = false AND expires_at > NOW()',
        [req.params.token]
      );
      if (tokenResult.rows.length === 0) {
        throw new AppError(404, 404, '下载链接无效或已过期');
      }

      const tokenRow = tokenResult.rows[0];
      const fileResult = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false',
        [tokenRow.file_id]
      );
      if (fileResult.rows.length === 0) {
        throw new AppError(404, 404, '文件不存在');
      }

      await pool.query('UPDATE download_tokens SET used = true WHERE id = $1', [tokenRow.id]);
      await pool.query('UPDATE files SET download_count = download_count + 1 WHERE id = $1', [tokenRow.file_id]);

      const file = fileResult.rows[0];
      let filePath = path.resolve(UPLOAD_DIR, file.stored_path);

      if (!fs.existsSync(filePath)) {
        const altPath = path.resolve('./uploads', file.stored_path);
        if (!fs.existsSync(altPath)) {
          throw new AppError(404, 404, '存储文件不存在，请重新上传');
        }
        filePath = altPath;
      }

      const meta = JSON.parse(file.encrypted_key);
      const iv = Buffer.from(meta.iv, 'hex');
      let fileKey: Buffer;

      if (meta.hasPassword) {
        const { password } = req.query;
        if (!password) {
          throw new AppError(403, 403, '下载需要密码');
        }
        fileKey = decryptFileKey(password as string, meta.key, meta.salt);
      } else {
        fileKey = Buffer.from(meta.key, 'hex');
      }

      const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, iv);
      if (meta.tag) decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
      const readStream = fs.createReadStream(filePath);

      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.original_name)}"`);
      res.setHeader('Content-Type', 'application/octet-stream');

      readStream.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      decipher.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      res.on('error', () => {});

      readStream.pipe(decipher).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createStreamRouter(pool: Pool): Router {
  const router = Router();

  // Inline media/text streaming for <img>/<video>/<audio>/<iframe> previews.
  // Token is validated by the tokenGuard middleware (?t= query), matching the
  // file-images endpoint; encrypted files require ?password=.
  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [req.params.id]
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持流式访问');

      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        const password = req.query.password as string | undefined;
        if (!password) throw new AppError(403, 403, '预览需要密码');
        try { fileKeyFor(row, password); }
        catch { throw new AppError(403, 403, '密码错误'); }
      }

      const { mime } = detectPreviewType(row.original_name);
      const decipher = decryptStream(row, req.query.password as string | undefined);
      const readStream = fs.createReadStream(path.resolve(UPLOAD_DIR, row.stored_path));

      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.original_name)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');

      readStream.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      decipher.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      res.on('error', () => {});

      readStream.pipe(decipher).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

// ---------- plugin preview: one-time scoped file access tokens ----------
// The plugin preview window runs in a sandboxed iframe (opaque origin) and
// must never receive real paths or file ids. The main app exchanges a short
// TTL, single-use token for a streamed file; the plugin page only ever holds
// the token, so even a compromised plugin can only read the exact file the
// user chose to preview.
const PREVIEW_TOKEN_TTL_MS = 5 * 60 * 1000;
interface PreviewToken { fileId: string; password?: string; expiresAt: number; consumed: boolean; }
const previewTokenStore = new Map<string, PreviewToken>();

function prunePreviewTokens(): void {
  const now = Date.now();
  for (const [k, v] of previewTokenStore) {
    if (v.expiresAt < now || v.consumed) previewTokenStore.delete(k);
  }
}

export function createPluginPreviewTokenRouter(pool: Pool): Router {
  const router = Router();

  // POST /api/v1/plugin-preview — issue a one-time token for { fileId, password? }.
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { fileId, password } = req.body || {};
      if (!fileId || typeof fileId !== 'string') throw new AppError(400, 400, '缺少文件 ID');
      if (password != null && typeof password !== 'string') throw new AppError(400, 400, '密码格式无效');

      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [fileId]
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持预览');

      const meta = JSON.parse(row.encrypted_key);
      if (meta.hasPassword) {
        try { fileKeyFor(row, password); }
        catch { throw new AppError(403, 403, '密码错误'); }
      }

      prunePreviewTokens();
      const token = crypto.randomBytes(32).toString('hex');
      previewTokenStore.set(token, {
        fileId,
        password: meta.hasPassword ? password : undefined,
        expiresAt: Date.now() + PREVIEW_TOKEN_TTL_MS,
        consumed: false,
      });
      res.json({ code: 200, message: 'success', data: { token, expiresIn: Math.floor(PREVIEW_TOKEN_TTL_MS / 1000) } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

// ---------- ONLYOFFICE Docs integration ----------
// Self-hosted ONLYOFFICE Document Server editing/preview.
//   GET  /status            -> { enabled, url } for frontend gating / script load
//   POST /config            -> signed editor config (auth required)
//   GET  /file?t=<jwt>      -> decrypted file stream (token is the credential)
//   POST /callback          -> DS save callback -> versioned save via snapshots
// The DS (separate container) fetches /file and POSTs /callback without our
// auth headers, so those two endpoints are token-protected instead.

const OO_EDITABLE_EXTS = new Set([
  'doc', 'docx', 'docm', 'dot', 'dotx', 'odt', 'ott', 'rtf', 'txt', 'html', 'htm',
  'csv', 'fods', 'ods', 'ots', 'xls', 'xlsm', 'xlsx', 'xlt', 'xltx',
  'odp', 'otp', 'pot', 'potm', 'potx', 'pps', 'ppsm', 'ppsx', 'ppt', 'pptm', 'pptx',
]);

function ooDocType(ext: string): 'word' | 'cell' | 'slide' {
  if (['xls', 'xlsm', 'xlsx', 'xlt', 'xltx', 'csv', 'fods', 'ods', 'ots'].includes(ext)) return 'cell';
  if (['ppt', 'pptm', 'pptx', 'pot', 'potm', 'potx', 'pps', 'ppsm', 'ppsx', 'odp', 'otp'].includes(ext)) return 'slide';
  return 'word';
}

function ooSecret(): string {
  return process.env.ONLYOFFICE_SECRET || 'onlyoffice-dev-secret';
}
function ooUrl(): string {
  return process.env.ONLYOFFICE_URL || 'http://192.168.31.218:8081';
}
function ooPublicBase(req: Request): string {
  return (process.env.ONLYOFFICE_PUBLIC_URL || `http://${req.headers.host}`).replace(/\/$/, '');
}

function signJwt(payload: Record<string, unknown>, ttlSec: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  const sig = crypto.createHmac('sha256', ooSecret()).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyJwt(token: string): Record<string, unknown> | null {
  try {
    const [h, b, s] = token.split('.');
    if (!h || !b || !s) return null;
    const expect = crypto.createHmac('sha256', ooSecret()).update(`${h}.${b}`).digest('base64url');
    const a = Buffer.from(expect, 'base64url');
    const c = Buffer.from(s, 'base64url');
    if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) return null;
    const payload = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
    if (!payload.exp || Number(payload.exp) < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

const OO_DOWNLOAD_CAP = 128 * 1024 * 1024;

export function createOnlyOfficeRouter(pool: Pool): Router {
  const router = Router();

  router.use((req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();
    res.on('finish', () => {
      const line = `[onlyoffice] ${req.method} ${req.originalUrl.split('?')[0]} -> ${res.statusCode} ${Date.now() - start}ms`;
      console.log(line);
      try { fs.appendFileSync('/tmp/oo-ipm.log', `${new Date().toISOString()} ${line}\n`); } catch { /* ignore */ }
    });
    next();
  });

  // GET /api/v1/onlyoffice/status
  router.get('/status', (_req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: { enabled: true, url: ooUrl() } });
  });

  // POST /api/v1/onlyoffice/config — build the signed editor config.
  router.post('/config', async (req: Request, res: Response, next: NextFunction) => {
    try {
      await new Promise<void>((resolve, reject) => {
        requireAuthSafe(pool)(req, res, (err: unknown) => (err ? reject(err) : resolve()));
      });
      const { fileId, password } = req.body || {};
      if (!fileId || typeof fileId !== 'string') throw new AppError(400, 400, '缺少文件 ID');

      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [fileId]
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持在线编辑');

      const user = (req as any).user;
      if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');

      const ext = (String(row.original_name).split('.').pop() || '').toLowerCase();
      if (!OO_EDITABLE_EXTS.has(ext)) throw new AppError(400, 400, '该文件类型不支持 ONLYOFFICE 编辑');

      // Password-protected files cannot be re-wrapped during save (no password
      // on the callback), so they open in read-only mode.
      const writable = canWrite(user, row) && !row.has_password;
      if (row.has_password) {
        try { fileKeyFor(row, password); }
        catch { throw new AppError(403, 403, '密码错误'); }
      }

      const key = `${String(row.id).replace(/-/g, '')}_v${Number(row.edit_version) || 0}`;
      const base = ooPublicBase(req);
      const fileToken = signJwt({ fid: String(row.id), pwd: row.has_password ? (password || undefined) : undefined }, 600);

      const config = {
        document: {
          fileType: ext,
          key,
          title: String(row.original_name),
          url: `${base}/api/v1/onlyoffice/file?t=${fileToken}`,
          permissions: { edit: writable },
        },
        documentType: ooDocType(ext),
        editorConfig: {
          callbackUrl: `${base}/api/v1/onlyoffice/callback`,
          lang: 'zh-CN',
          mode: writable ? 'edit' : 'view',
          user: {
            id: user?.user_id || 'api-key',
            name: user?.username ? String(user.username) : (process.env.API_KEY_NAME || 'API'),
          },
        },
      };

      res.json({
        code: 200,
        message: 'success',
        data: { dsUrl: ooUrl(), mode: writable ? 'edit' : 'view', config, token: signJwt(config as unknown as Record<string, unknown>, 3600) },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/onlyoffice/file?t=<jwt> — decrypted document for the DS.
  router.get('/file', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const payload = verifyJwt(String(req.query.t || ''));
      if (!payload || !payload.fid) throw new AppError(403, 403, '令牌无效或已过期');
      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [payload.fid]
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.has_password) {
        try { fileKeyFor(row, payload.pwd as string | undefined); }
        catch { throw new AppError(403, 403, '密码错误'); }
      }
      const decipher = decryptStream(row, payload.pwd as string | undefined);
      const readStream = fs.createReadStream(path.resolve(UPLOAD_DIR, row.stored_path));
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.original_name)}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      readStream.on('error', (e) => { if (!res.headersSent) next(e); else res.end(); });
      decipher.on('error', (e) => { if (!res.headersSent) next(e); else res.end(); });
      res.on('error', () => {});
      readStream.pipe(decipher).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/onlyoffice/callback — DS reports save status; store new version.
  router.post('/callback', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body || {}) as Record<string, any>;
      const auth = req.headers.authorization || '';
      if (auth.startsWith('Bearer ')) {
        if (!verifyJwt(auth.slice(7))) throw new AppError(403, 403, '回调签名无效');
      } else if (typeof body.token === 'string' && body.token) {
        if (!verifyJwt(body.token)) throw new AppError(403, 403, '回调签名无效');
      }

      const status = Number(body.status);
      if (status === 2 || status === 6) {
        const dlUrl = String(body.url || '');
        if (!dlUrl) throw new AppError(400, 400, '回调缺少下载地址');
        const userIds: unknown[] = Array.isArray(body.users) ? body.users : [];

        const rowResult = await pool.query(
          'SELECT * FROM files WHERE id = $1 AND is_hidden = false',
          [String(body.key || '').split('_v')[0]]
        );
        if (rowResult.rows.length === 0) throw new AppError(404, 404, '文件不存在');
        const row = rowResult.rows[0];

        const download = await fetch(dlUrl, { signal: AbortSignal.timeout(120000), headers: { 'user-agent': 'Mozilla/5.0 (ip-manager onlyoffice callback)' } });
        if (!download.ok) throw new AppError(502, 502, `ONLYOFFICE 下载失败 (${download.status})`);
        const buf = Buffer.from(await download.arrayBuffer());
        if (buf.length > OO_DOWNLOAD_CAP) throw new AppError(413, 413, '文档过大');

        const editorIdRaw = String(userIds[0] || '');
        const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        let editorId: string | null = uuidRe.test(editorIdRaw) ? editorIdRaw : null;
        let editorName = editorIdRaw || 'ONLYOFFICE';
        if (editorId) {
          const editorCheck = await pool.query('SELECT username FROM users WHERE id = $1 AND is_active = true', [editorId]);
          if (editorCheck.rows.length === 0) {
            editorId = null;
          } else {
            editorName = String(editorCheck.rows[0].username);
          }
        }

        const nextVersion = (Number(row.edit_version) || 0) + 1;
        const vdir = path.join(VERSIONS_DIR(), String(row.id));
        fs.mkdirSync(vdir, { recursive: true });
        fs.writeFileSync(path.join(vdir, `${nextVersion}.content`), buf);

        // Attribution: diff against the latest snapshot when both sides are text,
        // otherwise stamp every line as changed by this editor.
        let attribArr: { lineNo: number; editorId: string | null; editorName: string; version: number }[] = [];
        let changeLines = 0;
        try {
          const latestMeta = await pool.query(
            'SELECT version FROM file_versions WHERE file_id = $1 ORDER BY version DESC LIMIT 1',
            [String(row.id)]
          );
          if (latestMeta.rows.length > 0) {
            const prev = readSnapshot(String(row.id), Number(latestMeta.rows[0].version));
            const oldLines = prev.split('\n');
            const newLines = buf.toString('utf8').split('\n');
            const oldAttrib = new Map<number, { editorId: string | null; editorName: string; version: number }>();
            const attribRows = await pool.query('SELECT line_no, editor_id, editor_name, version FROM file_line_attrib WHERE file_id = $1', [String(row.id)]);
            for (const r of attribRows.rows) {
              oldAttrib.set(Number(r.line_no), { editorId: r.editor_id, editorName: r.editor_name, version: Number(r.version) });
            }
            const ops = lineDiff(oldLines, newLines);
            changeLines = ops.filter((o: DiffOp) => o.type !== 'keep').length;
            attribArr = buildAttrib(ops, oldAttrib).map((a) => ({
              ...a,
              editorId: a.editorName === '' ? editorId : a.editorId,
              editorName: a.editorName === '' ? editorName : a.editorName,
              version: a.editorName === '' ? nextVersion : a.version,
            }));
          }
        } catch {
          attribArr = [];
        }
        if (attribArr.length === 0) {
          const lines = buf.toString('utf8').split('\n');
          attribArr = lines.map((_l, idx) => ({ lineNo: idx, editorId, editorName, version: nextVersion }));
          changeLines = lines.length;
        }

        // Fresh random key (these files have no password by construction).
        const fileKey = crypto.randomBytes(AES_KEY_LEN);
        const iv = crypto.randomBytes(AES_IV_LEN);
        const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
        const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
        const tag = cipher.getAuthTag();
        const encMeta = JSON.stringify({
          method: 'aes-256-gcm', iv: iv.toString('hex'), key: fileKey.toString('hex'), salt: null,
          hasPassword: false, tag: tag.toString('hex'),
        });
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

        await pool.query('UPDATE files SET sha256 = $1, size = $2, has_password = false, encrypted_key = $3, edit_version = $4, created_at = created_at WHERE id = $5',
          [sha256, buf.length, encMeta, nextVersion, String(row.id)]);
        fs.writeFileSync(path.resolve(UPLOAD_DIR, row.stored_path), enc);
        await pool.query(
          `INSERT INTO file_versions (file_id, version, editor_id, editor_name, edit_type, change_lines, base_version, content_hash, attrib_json)
           VALUES ($1, $2, $3, $4, 'edit', $5, $6, $7, $8::jsonb)`,
          [String(row.id), nextVersion, editorId, editorName, changeLines, Number(row.edit_version) || 0, sha256, JSON.stringify(attribArr)]);
        await pool.query('DELETE FROM file_line_attrib WHERE file_id = $1', [String(row.id)]);
        if (attribArr.length > 0) {
          await pool.query(`INSERT INTO file_line_attrib (file_id, line_no, editor_id, editor_name, version)
            SELECT $1, "lineNo", "editorId", "editorName", "version" FROM jsonb_to_recordset($2::jsonb) AS x("lineNo" int, "editorId" uuid, "editorName" text, "version" int)`,
            [String(row.id), JSON.stringify(attribArr)]);
        }
      }

      res.json({ error: 0 });
    } catch (err) {
      console.error('ONLYOFFICE callback error:', (err as Error).message);
      res.status(500).json({ error: 1 });
    }
  });

  return router;
}

function requireAuthSafe(pool: Pool) {
  // Reuse the default requireAuth middleware but without throwing on OPTIONS.
  const mw = requireAuth(pool);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') return next();
    mw(req, res, next);
  };
}

export function createPluginPreviewFileRouter(pool: Pool): Router {
  const router = Router();

  // GET /plugin-preview-files/:token — no auth; the token itself is the
  // credential. Consumed exactly once and expires after 5 minutes.
  router.get('/:token', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token } = req.params;
      if (!/^[0-9a-f]{64}$/.test(token)) throw new AppError(400, 400, '令牌无效');

      const entry = previewTokenStore.get(token);
      if (!entry) throw new AppError(404, 404, '令牌不存在或已使用');
      if (entry.consumed) throw new AppError(410, 410, '令牌已使用，请重新打开预览');
      if (entry.expiresAt < Date.now()) { previewTokenStore.delete(token); throw new AppError(401, 401, '令牌已过期'); }

      const result = await pool.query(
        'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
        [entry.fileId]
      );
      if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
      const row = result.rows[0];
      if (row.is_folder) throw new AppError(400, 400, '文件夹不支持预览');

      entry.consumed = true;

      const { mime } = detectPreviewType(row.original_name);
      const decipher = decryptStream(row, entry.password);
      const readStream = fs.createReadStream(path.resolve(UPLOAD_DIR, row.stored_path));

      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.original_name)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');

      readStream.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      decipher.on('error', (streamErr) => {
        if (!res.headersSent) return next(streamErr);
        res.end();
      });
      res.on('error', () => {});

      readStream.pipe(decipher).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function mapFile(row: Record<string, unknown>, user?: any) {
  const vt = row.visible_to;
  const size = Number(row.size);
  const isFolder = !!row.is_folder;
  const manage = !user || user.role === 'sudo' || row.owner_id === user.user_id;
  return {
    id: row.id,
    originalName: row.original_name,
    size: Number.isFinite(size) ? size : 0,
    sha256: row.sha256 || '',
    hasPassword: !!row.has_password,
    hasFolderPassword: isFolder ? !!row.folder_password_hash : undefined,
    canManage: manage,
    description: row.description || null,
    images: row.images ? JSON.parse(row.images as string) : [],
    expiresAt: row.expires_at,
    downloadCount: Number(row.download_count) || 0,
    createdAt: row.created_at,
    ownerId: row.owner_id || null,
    visibility: row.visibility || 'everyone',
    visibleTo: parseVis(vt) as string[],
    parentId: row.parent_id || null,
    isFolder,
    childCount: isFolder ? Number(row.child_count) || 0 : 0,
    editVersion: Number(row.edit_version) || 0,
  };
}