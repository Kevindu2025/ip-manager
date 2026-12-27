import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler';
import { publishAiFileBuffer } from './aiTools';

/**
 * DeepPresenter sub-agent: drives the local `pptagent` CLI (DeepPresenter 1.1.39)
 * whose research/design agents run on the local qwen4-35b-a3b server (port 8080);
 * DeepPresenter-9B (port 7811) stays as the vision model for slide inspection.
 */
export const PRESENTER_BIN = process.env.PPTAGENT_BIN || '/home/admin1/deeppresenter/.venv/bin/pptagent';
const PRESENT_TIMEOUT_MS = Math.max(60000, Number(process.env.PPTAGENT_TIMEOUT_MS) || 20 * 60 * 1000);
const PRESENTER_BIN_DIR = path.dirname(PRESENTER_BIN);
const TRANSITION_SCRIPT = process.env.PPTX_TRANSITION_SCRIPT || '/home/admin1/deeppresenter/pptx_transitions.py';

export function presenterAvailable(): boolean {
  try {
    return fs.existsSync(PRESENTER_BIN);
  } catch {
    return false;
  }
}

export interface PresentRequest {
  prompt: string;
  pages?: string;
  language?: 'zh' | 'en';
  files?: string[];
}

export async function generatePresentation(pool: Pool, user: any, req: PresentRequest) {
  if (!presenterAvailable()) throw new AppError(503, 503, 'DeepPresenter 子代理未安装（缺少 pptagent 可执行文件）');
  const prompt = String(req.prompt || '').trim();
  if (!prompt) throw new AppError(400, 400, '缺少演示主题 prompt');

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipm-ppt-'));
  const outFile = path.join(workDir, 'deck.pptx');
  const args = ['generate', prompt, '-o', outFile, '-l', req.language === 'en' ? 'en' : 'zh'];
  if (req.pages) args.push('-p', String(req.pages).slice(0, 16));
  for (const f of req.files || []) args.push('-f', f);

  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        PRESENTER_BIN,
        args,
        {
          timeout: PRESENT_TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
          cwd: workDir,
          env: {
            ...process.env,
            HF_HUB_OFFLINE: '1',
            HF_ENDPOINT: process.env.HF_ENDPOINT || 'https://hf-mirror.com',
            PATH: `${PRESENTER_BIN_DIR}:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`,
          },
        },
        (err) => {
          if (err) reject(new AppError(502, 502, `DeepPresenter 生成失败: ${(err as Error).message}`));
          else resolve();
        },
      );
    });
    if (!fs.existsSync(outFile)) throw new AppError(502, 502, 'DeepPresenter 未产出 pptx 文件');
    await new Promise<void>((resolve) => {
      execFile('/usr/bin/python3', [TRANSITION_SCRIPT, outFile], { timeout: 30000 }, () => resolve());
    });
    const buf = fs.readFileSync(outFile);
    const safeName = (prompt.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'presentation') + '.pptx';
    const file = await publishAiFileBuffer(pool, user, { name: safeName, buffer: buf });
    return { file, bytes: buf.length, buffer: buf };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
