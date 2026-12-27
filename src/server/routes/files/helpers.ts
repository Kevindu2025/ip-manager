import { Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import zlib from 'zlib';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import { StringDecoder } from 'string_decoder';
import { v4 as uuidv4 } from 'uuid';
import { AppError } from '../../middleware/errorHandler';
import { requireAuth } from '../../middleware/auth';
import { isRarName } from '../../services/rar';

export const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
export const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE_MB || '500', 10) * 1024 * 1024;
export const AES_IV_LEN = 16;
export const AES_TAG_LEN = 16;
export const AES_KEY_LEN = 32;
export const PBKDF2_SALT_LEN = 32;
export const PBKDF2_ITERATIONS = 100000;

export const PREVIEW_TEXT_LIMIT = 2 * 1024 * 1024;
export const CHUNK_DIR = path.resolve(UPLOAD_DIR, '.chunks');
export const ARCHIVE_MAX_ENTRIES = 1000;
export const ARCHIVE_LIST_LIMIT = 96 * 1024 * 1024; // whole-archive decrypted cap for listing
export const ARCHIVE_ENTRY_LIMIT = 8 * 1024 * 1024;
export const TAR_MAX_FILE = 8 * 1024 * 1024 * 1024; // octal length limit of ustar headers

// ---------- line-level diff (Myers) for versioning / conflict UI ----------
export interface DiffOp {
  type: 'keep' | 'ins' | 'del';
  line: number;
  text: string;
}
export interface Hunk {
  startOld: number;
  oldLines: string[];
  newLines: string[];
}

// Myers diff on line arrays, capped for very large files (falls back to
// whole-file replace so pathological inputs stay O(n+m)-ish bounded).
export function lineDiff(oldLines: string[], newLines: string[]): DiffOp[] {
  const MAX_DIFF_LINES = 20000;
  if (oldLines.length + newLines.length > MAX_DIFF_LINES) {
    const out: DiffOp[] = [];
    for (let i = 0; i < oldLines.length; i++) out.push({ type: 'del', line: i, text: oldLines[i] });
    for (let j = 0; j < newLines.length; j++) out.push({ type: 'ins', line: j, text: newLines[j] });
    return out;
  }

  // LCS table (short common prefix/suffix trimmed first)
  const n = oldLines.length,
    m = newLines.length;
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
      dp[r][c] = a[r - 1] === b[c - 1] ? dp[r - 1][c - 1] + 1 : Math.max(dp[r - 1][c], dp[r][c - 1]);
    }
  }

  const ops: DiffOp[] = [];
  for (let k = 0; k < i; k++) ops.push({ type: 'keep', line: k, text: oldLines[k] });
  const core: DiffOp[] = [];
  let r = a.length,
    c = b.length;
  while (r > 0 || c > 0) {
    if (r > 0 && c > 0 && a[r - 1] === b[c - 1]) {
      core.push({ type: 'keep', line: i + r - 1, text: a[r - 1] });
      r--;
      c--;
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
export function diffHunks(oldLines: string[], newLines: string[]): Hunk[] {
  const ops = lineDiff(oldLines, newLines);
  const runs: Hunk[] = [];
  let cur: Hunk | null = null;
  let o = 0,
    nn = 0;
  for (const op of ops) {
    if (op.type === 'keep') {
      o++;
      nn++;
      cur = null;
      continue;
    }
    if (!cur) {
      cur = { startOld: o, oldLines: [], newLines: [] };
      runs.push(cur);
    }
    if (op.type === 'del') {
      cur.oldLines.push(op.text);
      o++;
    } else {
      cur.newLines.push(op.text);
      nn++;
    }
  }
  return runs;
}

/** Apply ops to produce attribution: keep rows map to old index, inserted rows get the editor. */
export function buildAttrib(
  ops: DiffOp[],
  oldAttrib: Map<number, { editorId: string | null; editorName: string; version: number }>,
): { lineNo: number; editorId: string | null; editorName: string; version: number }[] {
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

export const TEXT_EXTS = new Set([
  'txt',
  'log',
  'md',
  'markdown',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'cfg',
  'env',
  'properties',
  'xml',
  'html',
  'htm',
  'css',
  'scss',
  'less',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'vue',
  'svelte',
  'py',
  'rb',
  'php',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'sh',
  'bash',
  'zsh',
  'bat',
  'cmd',
  'ps1',
  'sql',
  'csv',
  'tsv',
  'svg',
  'gitignore',
  'dockerfile',
  'makefile',
  'lock',
  'json5',
  'geojson',
  'svgz',
]);
export const JSON_EXTS = new Set(['json', 'json5', 'geojson', 'lock']);
export const MARKDOWN_EXTS = new Set(['md', 'markdown']);
export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
export const VIDEO_EXTS = new Set(['mp4', 'webm', 'm4v', 'mov', 'ogv', 'mkv', 'avi', 'flv']);
export const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus']);
export const MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  flv: 'video/x-flv',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  opus: 'audio/opus',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  pdf: 'application/pdf',
};

export const IMAGES_DIR = path.resolve(UPLOAD_DIR, 'file_images');

export const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']);
export const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/svg+xml',
]);

export const storage = multer.diskStorage({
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

export const upload = multer({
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

export async function saveIntroImages(images: unknown): Promise<string[]> {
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
      mime === 'image/png'
        ? '.png'
        : mime === 'image/gif'
          ? '.gif'
          : mime === 'image/webp'
            ? '.webp'
            : mime === 'image/svg+xml'
              ? '.svg'
              : '.jpg';
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 8 * 1024 * 1024) continue;
    const fname = `${uuidv4()}${ext}`;
    fs.writeFileSync(path.join(IMAGES_DIR, fname), buf);
    out.push(fname);
  }
  return out;
}

export function encryptFileKey(password: string, plainKey: Buffer): { encryptedKey: string; salt: string } {
  const salt = crypto.randomBytes(PBKDF2_SALT_LEN);
  const wrapKey = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, AES_KEY_LEN, 'sha512');
  const cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, Buffer.alloc(AES_IV_LEN, 0));
  const enc = Buffer.concat([cipher.update(plainKey), cipher.final()]);
  return { encryptedKey: enc.toString('hex') + cipher.getAuthTag().toString('hex'), salt: salt.toString('hex') };
}

export function decryptFileKey(password: string, encryptedKeyHex: string, saltHex: string): Buffer {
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
export function fileKeyFor(row: any, password?: string): Buffer {
  const meta = JSON.parse(row.encrypted_key);
  if (meta.hasPassword) {
    if (!password) throw new AppError(403, 403, '预览需要密码');
    return decryptFileKey(password, meta.key, meta.salt);
  }
  return Buffer.from(meta.key, 'hex');
}

export function decryptStream(row: any, password?: string): crypto.Decipher {
  const meta = JSON.parse(row.encrypted_key);
  const fileKey = meta.hasPassword ? decryptFileKey(password || '', meta.key, meta.salt) : Buffer.from(meta.key, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, Buffer.from(meta.iv, 'hex'));
  // New uploads carry the auth tag in metadata; legacy files fall back to
  // unverified decryption (matching the historical download behavior).
  if (meta.tag) decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
  return decipher;
}

/** Streaming-able async text preview read (decrypt + collect, capped at `limit`). */
export async function readDecryptedTextAsync(
  row: any,
  password: string | undefined,
  limit: number,
): Promise<{ content: string; truncated: boolean }> {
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

export function detectPreviewType(name: string): { kind: string; mime: string } {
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

export function parseVis(vis: unknown): unknown[] {
  if (typeof vis === 'string') {
    try {
      return JSON.parse(vis);
    } catch {
      return [];
    }
  }
  return Array.isArray(vis) ? vis : [];
}

// ---- shared access helpers (module scope so ONLYOFFICE router can reuse) ----

export function canAccess(user: any, row: any, requireWrite = false): boolean {
  if (user?.role === 'sudo') return true;
  if (!user) return false;
  if (user.role === 'token') {
    const permissions: string[] = Array.isArray(user.permissions) ? user.permissions : [];
    const allowed = requireWrite
      ? permissions.includes('write') || permissions.includes('admin')
      : permissions.some((p: string) => ['read', 'write', 'admin'].includes(p));
    return allowed && row.visibility === 'everyone';
  }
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
export function canWrite(user: any, row: any): boolean {
  return canAccess(user, row, true);
}

export function VERSIONS_DIR(): string {
  return path.resolve(UPLOAD_DIR, 'file_versions');
}

export function readSnapshot(fileId: string, version: number): string {
  const p = path.join(VERSIONS_DIR(), fileId, `${version}.content`);
  if (!fs.existsSync(p)) throw new AppError(404, 404, '版本快照不存在');
  return fs.readFileSync(p, 'utf8');
}

export function isEditableKind(name: string): boolean {
  const { kind } = detectPreviewType(name);
  return kind === 'text' || kind === 'markdown' || kind === 'json';
}

// ==================== folder access password (not encryption) ====================

export function hashFolderPwd(pwd: string): string {
  return bcrypt.hashSync(pwd, 10);
}
export function checkFolderPwd(pwd: string | undefined, hash: string | null): boolean {
  if (!hash) return true;
  if (!pwd) return false;
  try {
    return bcrypt.compareSync(pwd, hash);
  } catch {
    return false;
  }
}

/** Verify the folder access password of a parent folder, if any. */
export async function requireParentUnlocked(
  pool: Pool,
  parentId: string | null | undefined,
  password?: string,
): Promise<void> {
  if (!parentId) return;
  const parent = await pool.query(
    'SELECT id, is_folder, folder_password_hash FROM files WHERE id = $1 AND is_hidden = false',
    [parentId],
  );
  if (parent.rows.length === 0 || !parent.rows[0].is_folder) throw new AppError(404, 404, '目标文件夹不存在');
  if (!checkFolderPwd(password, parent.rows[0].folder_password_hash)) {
    throw new AppError(449, 449, '文件夹需要密码');
  }
}

// ==================== full decrypted read (encrypted or plain files) ====================

export async function readWholeDecrypted(row: any, password: string | undefined, cap: number): Promise<Buffer> {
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

export function tarHeader(name: string, size: number, mtimeSec: number, typeFlag: '0' | '5'): Buffer {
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

export interface ArchiveEntry {
  path: string;
  size: number;
  isDir: boolean;
  /** zip central-dir entry index (only meaningful within one listing call) */
  idx?: number;
}

export function zipListEntries(buf: Buffer): { entries: ArchiveEntry[]; meta: ZipEntryMeta[] } {
  const end = buf.length;
  const maxScan = Math.min(end, 65557);
  let eocd = -1;
  for (let i = end - 22; i >= end - maxScan; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new AppError(400, 400, '不是有效的 ZIP 文件');
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (total > ARCHIVE_MAX_ENTRIES)
    throw new AppError(400, 400, `ZIP 条目过多（${total}），仅支持前 ${ARCHIVE_MAX_ENTRIES} 项`);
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

export interface ZipEntryMeta {
  method: number;
  compSize: number;
  localOff: number;
  nameLen: number;
  name: string;
}

export function zipReadEntry(buf: Buffer, meta: ZipEntryMeta[], idx: number, cap: number): Buffer {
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

export function tarListEntries(fullPath: string, cap: number): ArchiveEntry[] {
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

export function tarReadEntry(fullPath: string, target: string, cap: number): Buffer {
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
        size = parseInt(sizeOct.replace(/[^0-7]/g, '') || '0', 8) || 0;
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

export function isArchiveName(name: string): string | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.tar')) return 'tar';
  if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) return 'tar';
  if (isRarName(lower)) return 'rar';
  return null;
}

export function isTextContent(buf: Buffer): boolean {
  if (buf.length === 0) return true;
  let binary = 0;
  for (let i = 0; i < Math.min(buf.length, 4096); i++) {
    const b = buf[i];
    if (b === 0) binary++;
  }
  return binary === 0;
}

export function visibilityWhereClause(user: any, params: unknown[], startIdx: number): { clause: string; idx: number } {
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

export async function loadArchiveRow(pool: Pool, id: string, req: Request) {
  const result = await pool.query(
    'SELECT * FROM files WHERE id = $1 AND is_hidden = false AND (expires_at IS NULL OR expires_at > NOW())',
    [id],
  );
  if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在或已过期');
  const row = result.rows[0];
  if (row.is_folder) throw new AppError(400, 400, '文件夹不支持压缩包预览');
  const user = (req as any).user;
  if (user && !canAccess(user, row)) throw new AppError(403, 403, '没有查看权限');
  return row;
}

export function requireAuthSafe(pool: Pool) {
  // Reuse the default requireAuth middleware but without throwing on OPTIONS.
  const mw = requireAuth(pool);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') return next();
    mw(req, res, next);
  };
}

export function mapFile(row: Record<string, unknown>, user?: any) {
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
