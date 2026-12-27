import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { Pool } from 'pg';
import { Client } from 'ssh2';
import { AppError } from '../middleware/errorHandler';
import { checkDangerousCommand } from '../middleware/sshGuard';
import {
  AES_IV_LEN,
  AES_KEY_LEN,
  UPLOAD_DIR,
  canAccess,
  decryptStream,
  mapFile,
  readDecryptedTextAsync,
} from '../routes/files/helpers';
import { officeToText } from './officeText';

/**
 * Shared helpers for the AI assistant: file snippets the user explicitly
 * shares, and host access that always needs a second, human confirmation.
 */

export interface SharedSnippet {
  fileId: string;
  name: string;
  size: number;
  truncated: boolean;
  text: string;
}

const MAX_ATTACHMENTS = 5;
const MAX_CHARS_PER_FILE = 24000;

/**
 * Read text snippets of shared files. Isolation rules:
 * - only files the user can already see (same rule as the files API)
 * - text only, capped size, no stored paths or ids are exposed to the model
 * - the caller decides which ids to share; nothing is discovered implicitly
 */

function readDecryptedBuffer(row: any, limitBytes = 40 * 1024 * 1024): Buffer {
  const decipher = decryptStream(row);
  const encrypted = fs.readFileSync(path.resolve(UPLOAD_DIR, row.stored_path));
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return plain.subarray(0, limitBytes);
}

export async function loadSharedSnippets(pool: Pool, user: any, ids: string[]): Promise<SharedSnippet[]> {
  const unique = [...new Set((ids || []).filter((v) => typeof v === 'string' && v))].slice(0, MAX_ATTACHMENTS);
  const out: SharedSnippet[] = [];
  for (const id of unique) {
    const result = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = false', [
      id,
    ]);
    if (result.rows.length === 0) continue;
    const row = result.rows[0];
    if (!canAccess(user, row)) continue;
    try {
      const name = String(row.original_name || '未命名文件').slice(0, 200);
      const office = name.match(/\.(docx|pptx|xlsx|odt|ods|odp)$/i);
      if (office) {
        const text = officeToText(readDecryptedBuffer(row), name) || '';
        out.push({
          fileId: String(row.id),
          name,
          size: Number(row.size) || 0,
          truncated: text.length > MAX_CHARS_PER_FILE,
          text: text.slice(0, MAX_CHARS_PER_FILE) || '（未能从该 Office 文件里提取到文本）',
        });
        continue;
      }
      const { content, truncated } = await readDecryptedTextAsync(row, undefined, MAX_CHARS_PER_FILE);
      out.push({
        fileId: String(row.id),
        name,
        size: Number(row.size) || 0,
        truncated,
        text: content,
      });
    } catch {
      out.push({
        fileId: String(row.id),
        name: String(row.original_name || '未命名文件').slice(0, 200),
        size: Number(row.size) || 0,
        truncated: false,
        text: '（该文件为二进制或以密码加密的文件，无法作为文本读取）',
      });
    }
  }
  return out;
}

export function buildAttachmentPrompt(snippets: SharedSnippet[]): string {
  if (snippets.length === 0) return '';
  const parts = snippets.map(
    (s, i) =>
      `### 文件 ${i + 1}: ${s.name}（${s.size} 字节${s.truncated ? '，已截断' : ''}）\n` + '```\n' + s.text + '\n```',
  );
  return `用户与你分享了以下文件内容（只读，仅用于回答本次问题）：\n\n${parts.join('\n\n')}`;
}

// ---------------- host access grants ----------------

interface PendingApproval {
  id: string;
  userId: string;
  hostId: string;
  hostName: string;
  hostIp: string;
  purpose: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  grantId?: string;
}

interface Grant {
  id: string;
  hostId: string;
  userId: string;
  expiresAt: number;
  used: boolean;
}

const APPROVAL_TTL_MS = 5 * 60 * 1000;
const GRANT_TTL_MS = 5 * 60 * 1000;
const approvals = new Map<string, PendingApproval>();
const grants = new Map<string, Grant>();

function pruneExpired(): void {
  const now = Date.now();
  for (const [id, a] of approvals) {
    if (a.status === 'pending' && a.expiresAt < now) approvals.delete(id);
  }
  for (const [id, g] of grants) {
    if (g.expiresAt < now) grants.delete(id);
  }
}

export function createApproval(userId: string, host: { id: string; name: string; ip: string }, purpose: string) {
  pruneExpired();
  const now = Date.now();
  const approval: PendingApproval = {
    id: 'ap_' + crypto.randomBytes(12).toString('hex'),
    userId,
    hostId: host.id,
    hostName: host.name,
    hostIp: host.ip,
    purpose: purpose.slice(0, 500),
    createdAt: now,
    expiresAt: now + APPROVAL_TTL_MS,
    status: 'pending',
  };
  approvals.set(approval.id, approval);
  return approval;
}

export function listApprovals(userId: string) {
  pruneExpired();
  return [...approvals.values()].filter((a) => a.userId === userId).slice(-20);
}

export function resolveApproval(approvalId: string, userId: string, approve: boolean) {
  pruneExpired();
  const approval = approvals.get(approvalId);
  if (!approval) throw new AppError(404, 404, '授权请求不存在或已过期');
  if (approval.userId !== userId) throw new AppError(403, 403, '无权处理该授权请求');
  if (approval.status !== 'pending') throw new AppError(409, 409, '授权请求已处理');
  if (approve) {
    const grant: Grant = {
      id: 'gr_' + crypto.randomBytes(16).toString('hex'),
      hostId: approval.hostId,
      userId,
      expiresAt: Date.now() + GRANT_TTL_MS,
      used: false,
    };
    grants.set(grant.id, grant);
    approval.status = 'approved';
    approval.grantId = grant.id;
    return { approval, grant: { id: grant.id, hostId: grant.hostId, expiresAt: grant.expiresAt } };
  }
  approval.status = 'denied';
  return { approval, grant: null };
}

export function consumeGrant(grantId: string, hostId: string, userId: string): Grant {
  pruneExpired();
  const grant = grants.get(grantId);
  if (!grant) throw new AppError(403, 403, '主机授权无效或已过期，请重新申请授权');
  if (grant.userId !== userId) throw new AppError(403, 403, '授权不属于当前用户');
  if (grant.hostId !== hostId) throw new AppError(403, 403, '授权与目标主机不匹配');
  if (grant.expiresAt < Date.now()) throw new AppError(403, 403, '授权已过期');
  if (grant.used) throw new AppError(403, 403, '授权已使用，一次授权只能执行一条命令');
  grant.used = true;
  return grant;
}

// ---------------- remote command execution ----------------

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number | null;
  durationMs: number;
}

const EXEC_TIMEOUT_MS = 20000;
const EXEC_OUTPUT_LIMIT = 16000;

export function guardCommand(command: string): void {
  const check = checkDangerousCommand(command);
  if (check.blocked) throw new AppError(400, 400, check.reason || '命令被拦截');
  if (!command.trim() || command.length > 2000) throw new AppError(400, 400, '命令为空或过长');
}

/** Run one command over SSH using the credentials stored for that host. */
export function execOnHost(
  host: { ip: string; ssh_port: number; ssh_username: string; ssh_password: string | null },
  command: string,
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const conn = new Client();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      try {
        conn.end();
      } catch {
        /* ignore */
      }
      fn();
    };
    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) return finish(() => reject(new AppError(502, 502, '远程执行失败: ' + err.message)));
        let stdout = '';
        let stderr = '';
        let code: number | null = null;
        stream.on('data', (chunk: Buffer) => {
          if (stdout.length < EXEC_OUTPUT_LIMIT) stdout += chunk.toString('utf8');
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          if (stderr.length < EXEC_OUTPUT_LIMIT) stderr += chunk.toString('utf8');
        });
        stream.on('close', (exitCode: number | null) => {
          code = exitCode;
          finish(() =>
            resolve({
              stdout: stdout.slice(0, EXEC_OUTPUT_LIMIT),
              stderr: stderr.slice(0, EXEC_OUTPUT_LIMIT),
              code,
              durationMs: Date.now() - started,
            }),
          );
        });
      });
    });
    conn.on('error', (err) => finish(() => reject(new AppError(502, 502, 'SSH 连接失败: ' + err.message))));
    conn.on('keyboard-interactive', (_name, _instruction, _lang, prompts, finishPrompt) => {
      finishPrompt(prompts.map(() => host.ssh_password || ''));
    });
    conn.connect({
      host: host.ip,
      port: host.ssh_port || 22,
      username: host.ssh_username || 'root',
      password: host.ssh_password || undefined,
      tryKeyboard: true,
      readyTimeout: 12000,
    });
    setTimeout(() => finish(() => reject(new AppError(504, 504, '远程命令执行超时'))), EXEC_TIMEOUT_MS);
  });
}

// ---------------- AI-produced files ----------------

const MAX_AI_FILE_BYTES = Math.max(2 * 1024 * 1024, Number(process.env.AI_MAX_FILE_BYTES) || 50 * 1024 * 1024);

function sanitizeFileName(input: unknown): string {
  const raw = String(input || '')
    .trim()
    .replace(/[\u0000-\u001f<>:"|?*\/]+/g, '_');
  const name = raw.slice(0, 180);
  return name || `ai-output-${Date.now()}.md`;
}

/**
 * Store model output as a regular, encrypted file owned by the caller.
 * Visibility starts as `self` (owner only): the user must explicitly publish it.
 */
export async function publishAiFile(pool: Pool, user: any, input: { name?: string; content: string }) {
  return publishAiFileBuffer(pool, user, {
    name: input.name,
    buffer: Buffer.from(String(input.content || ''), 'utf8'),
  });
}

/** Binary-friendly variant: store any buffer as an encrypted, owner-only file. */
export async function publishAiFileBuffer(pool: Pool, user: any, input: { name?: string; buffer: Buffer }) {
  const buf = input.buffer;
  if (!buf || buf.length === 0) throw new AppError(400, 400, '文件内容为空');
  if (buf.length > MAX_AI_FILE_BYTES)
    throw new AppError(400, 400, `AI 生成的内容过大（${(buf.length / 1024 / 1024).toFixed(1)} MB，上限 ${Math.round(MAX_AI_FILE_BYTES / 1024 / 1024)} MB）`);

  const originalName = sanitizeFileName(input.name);
  const stored = uuidv4();
  const key = crypto.randomBytes(AES_KEY_LEN);
  const iv = crypto.randomBytes(AES_IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(buf), cipher.final()]);
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, stored), encrypted);

  const meta = JSON.stringify({
    method: 'aes-256-gcm',
    iv: iv.toString('hex'),
    key: key.toString('hex'),
    salt: null,
    hasPassword: false,
    tag: cipher.getAuthTag().toString('hex'),
  });
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  const result = await pool.query(
    `INSERT INTO files (original_name, stored_path, sha256, size, has_password, encrypted_key, expires_at, description, images, owner_id, visibility, visible_to, parent_id, is_folder)
     VALUES ($1, $2, $3, $4, false, $5, NULL, $6, '[]', $7, 'self', '[]', NULL, false) RETURNING *`,
    [originalName, stored, sha256, buf.length, meta, '由 AI 助手生成', user?.user_id || null],
  );
  return mapFile(result.rows[0], user);
}

/** Decrypt a shared file's bytes for an add-on (OCR / ASR) call. */
export async function readSharedFileBuffer(pool: Pool, user: any, id: string): Promise<{ name: string; buffer: Buffer }> {
  const result = await pool.query('SELECT * FROM files WHERE id = $1 AND is_hidden = false AND is_folder = false', [id]);
  if (result.rows.length === 0) throw new AppError(404, 404, '文件不存在');
  const row = result.rows[0];
  if (!canAccess(user, row)) throw new AppError(403, 403, '没有该文件的访问权限');
  return { name: String(row.original_name || 'file'), buffer: readDecryptedBuffer(row) };
}
