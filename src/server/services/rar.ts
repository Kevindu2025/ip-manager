import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AppError } from '../middleware/errorHandler';
import { IS_WIN } from './platform';

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');

/** RAR5 archives open with this 8-byte signature; RAR4 uses a 7-byte one. */
const RAR5_SIG = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
const RAR4_SIG = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);

const ENTRY_NAME_LIMIT = 4096;
const UNRAR_TIMEOUT_MS = 60000;

export interface RarEntry {
  path: string;
  size: number;
  isDir: boolean;
}

export function isRarName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.rar')) return true;
  return /\.r\d\d$/.test(lower) || /\.part\d+\.rar$/.test(lower);
}

export function isRarArchive(buf: Buffer): boolean {
  return buf.length >= 8 && buf.subarray(0, 8).equals(RAR5_SIG);
}

function readVint(buf: Buffer, pos: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let p = pos;
  for (;;) {
    if (p >= buf.length) throw new AppError(400, 400, 'RAR 头部被截断');
    const byte = buf[p++];
    value += (byte & 0x7f) * Math.pow(2, shift);
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 63) throw new AppError(400, 400, 'RAR 变长整数非法');
  }
  return { value, next: p };
}

/**
 * Parse a RAR5 archive's file headers directly (no external tool).
 * Returns null when the archive uses encrypted headers, where only the
 * UnRAR engine can enumerate entries.
 */
export function rar5List(buf: Buffer, limit = 1000): RarEntry[] | null {
  if (!isRarArchive(buf)) return null;
  const entries: RarEntry[] = [];
  let pos = 8;
  while (pos + 5 <= buf.length) {
    const headerStart = pos;
    let cur = pos + 4; // skip CRC32 of the header
    const size = readVint(buf, cur);
    cur = size.next;
    const headerSize = size.value;
    const headerDataStart = cur;
    const type = readVint(buf, cur);
    cur = type.next;
    const flags = readVint(buf, cur);
    cur = flags.next;
    let dataSize = 0;
    if (flags.value & 0x0001) {
      const extra = readVint(buf, cur);
      cur = extra.next;
    }
    if (flags.value & 0x0002) {
      const data = readVint(buf, cur);
      cur = data.next;
      dataSize = data.value;
    }

    if (type.value === 4) return null; // encryption header → headers are encrypted
    if (type.value === 5) break; // end of archive

    if (type.value === 2) {
      const fileFlags = readVint(buf, cur);
      cur = fileFlags.next;
      const unpacked = readVint(buf, cur);
      cur = unpacked.next;
      const attrib = readVint(buf, cur);
      cur = attrib.next;
      if (fileFlags.value & 0x0002) cur += 4; // mtime
      if (fileFlags.value & 0x0004) cur += 4; // data crc32
      const compInfo = readVint(buf, cur);
      cur = compInfo.next;
      const hostOs = readVint(buf, cur);
      cur = hostOs.next;
      const nameLen = readVint(buf, cur);
      cur = nameLen.next;
      if (nameLen.value > ENTRY_NAME_LIMIT || cur + nameLen.value > buf.length) {
        throw new AppError(400, 400, 'RAR 条目名非法');
      }
      const name = buf
        .subarray(cur, cur + nameLen.value)
        .toString('utf8')
        .replace(/\\/g, '/');
      if (name) {
        entries.push({
          path: name,
          size: unpacked.value,
          isDir: (fileFlags.value & 0x0001) !== 0,
        });
        if (entries.length > limit) {
          throw new AppError(400, 400, `RAR 条目过多（超过 ${limit} 项）`);
        }
      }
    }

    pos = headerDataStart + headerSize + dataSize;
    if (pos <= headerStart) break;
  }
  return entries;
}

/** Locate an UnRAR-compatible executable: env override, bundled binary, then PATH. */
export function rarBinary(): string | null {
  const candidates: string[] = [];
  if (process.env.IPM_UNRAR_PATH) candidates.push(process.env.IPM_UNRAR_PATH);
  candidates.push(path.join(APP_ROOT, 'bin', IS_WIN ? 'win32' : 'linux', IS_WIN ? 'UnRAR.exe' : 'unrar'));
  candidates.push(path.join(APP_ROOT, 'bin', IS_WIN ? 'UnRAR.exe' : 'unrar'));
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  for (const name of IS_WIN ? ['UnRAR.exe', 'unrar.exe', 'rar.exe'] : ['unrar', 'rar']) {
    try {
      execFileSync(IS_WIN ? 'where' : 'which', [name], { stdio: 'pipe' });
      return name;
    } catch {
      /* not on PATH */
    }
  }
  return null;
}

function cliPassword(password?: string): string {
  return password ? `-p${password}` : '-p-';
}

function runUnrar(args: string[], timeout = UNRAR_TIMEOUT_MS): Buffer {
  const bin = rarBinary();
  if (!bin) {
    throw new AppError(400, 400, 'RAR 预览需要 UnRAR 命令（设置 IPM_UNRAR_PATH 或安装 unrar）');
  }
  try {
    return execFileSync(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err: unknown) {
    const e = err as { stderr?: Buffer; stdout?: Buffer; message?: string };
    const stderr = (e.stderr || e.stdout || Buffer.alloc(0)).toString('utf8').trim();
    throw new AppError(400, 400, `UnRAR 执行失败: ${stderr || e.message || '未知错误'}`);
  }
}

/** List RAR entries through UnRAR (`lb` is locale-independent), sizes omitted. */
function cliList(archivePath: string, password?: string): RarEntry[] {
  const out = runUnrar(['lb', cliPassword(password), '-y', '--', archivePath]).toString('utf8');
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((name) => ({
      path: name.replace(/\\/g, '/'),
      size: 0,
      isDir: name.endsWith('/') || name.endsWith('\\'),
    }));
}

/**
 * List a RAR archive: RAR5 headers are parsed in-process; anything we cannot
 * read ourselves (RAR4, encrypted headers) falls back to the UnRAR CLI.
 */
export function rarList(buf: Buffer, archivePath?: string, password?: string, limit = 1000): RarEntry[] {
  const parsed = rar5List(buf, limit);
  if (parsed) return parsed;
  if (!archivePath) {
    throw new AppError(400, 400, '该 RAR 使用了加密头部，需要 UnRAR 才能列出内容');
  }
  return cliList(archivePath, password);
}

/** Extract one entry of a RAR archive to memory, capped at `cap` bytes. */
export function rarReadEntry(
  archivePath: string,
  entryPath: string,
  password: string | undefined,
  cap: number,
): Buffer {
  const normalized = entryPath.replace(/\\/g, '/');
  if (!normalized || normalized.split('/').includes('..') || path.posix.isAbsolute(normalized)) {
    throw new AppError(400, 400, '归档条目路径非法');
  }
  const out = runUnrar(['p', '-inul', cliPassword(password), '-y', '--', archivePath, normalized]);
  if (out.length > cap) {
    throw new AppError(
      400,
      400,
      `归档条目过大（${(out.length / 1048576).toFixed(1)} MB），超过 ${(cap / 1048576).toFixed(0)} MB 上限`,
    );
  }
  return out;
}

/** Write `buf` to a temp file so an external UnRAR run has a real path. */
export function withTempArchive<T>(buf: Buffer, name: string, fn: (tempPath: string) => T): T {
  const suffix = path.extname(name) || '.rar';
  const tempPath = path.join(os.tmpdir(), `ipm-rar-${Date.now()}-${Math.random().toString(16).slice(2)}${suffix}`);
  fs.writeFileSync(tempPath, buf);
  try {
    return fn(tempPath);
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      /* best effort */
    }
  }
}
