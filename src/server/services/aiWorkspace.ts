import fs from 'fs';
import path from 'path';
import { AppError } from '../middleware/errorHandler';

/**
 * Shared scratch space where the chat model and the sub-agents (DeepPresenter,
 * MOSS-Image) hand files to each other.
 */
export const AI_WORKSPACE_DIR = process.env.AI_WORKSPACE_DIR || path.join(process.cwd(), 'ai-workspace');
const MAX_READ_BYTES = 64 * 1024;

function safeName(name: string): string {
  const base = path.basename(String(name || '').trim()).replace(/[\\/:*?"<>|]/g, '_');
  if (!base || base === '.' || base === '..') throw new AppError(400, 400, '文件名无效');
  return base.slice(0, 120);
}

export function workspacePath(name: string): string {
  fs.mkdirSync(AI_WORKSPACE_DIR, { recursive: true });
  return path.join(AI_WORKSPACE_DIR, safeName(name));
}

export function listWorkspace(): { name: string; size: number; modifiedAt: string }[] {
  fs.mkdirSync(AI_WORKSPACE_DIR, { recursive: true });
  return fs
    .readdirSync(AI_WORKSPACE_DIR, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => {
      const stat = fs.statSync(path.join(AI_WORKSPACE_DIR, d.name));
      return { name: d.name, size: stat.size, modifiedAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : -1))
    .slice(0, 100);
}

export function readWorkspace(name: string): string {
  const file = workspacePath(name);
  if (!fs.existsSync(file)) throw new AppError(404, 404, `工作区里没有 ${name}`);
  const buf = fs.readFileSync(file);
  return buf.subarray(0, MAX_READ_BYTES).toString('utf8');
}

export function writeWorkspace(name: string, content: string): { name: string; bytes: number } {
  return writeWorkspaceBuffer(name, Buffer.from(String(content ?? ''), 'utf8'));
}

export function writeWorkspaceBuffer(name: string, buf: Buffer): { name: string; bytes: number } {
  const file = workspacePath(name);
  fs.writeFileSync(file, buf);
  return { name: path.basename(file), bytes: buf.length };
}

/** System-prompt fragment describing the shared workspace to the model. */
export function workspacePrompt(): string {
  return `## 共享工作区
你和子代理（DeepPresenter 生成 PPT、MOSS-Image 生成图片）共用同一个工作区。
工作区默认不向任何人展示文件：只有你主动用工具 list_workspace / read_workspace 指定某个文件才算共享，不要在回复里凭空提文件内容。`;
}
