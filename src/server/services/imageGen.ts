import { execFile } from 'child_process';
import http from 'http';
import fs from 'fs';
import { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler';
import { publishAiFileBuffer } from './aiTools';

/**
 * MOSS-Image sub-agent: calls the local diffusion service (MOSS-Image-Base)
 * running next to ip-manager (default http://127.0.0.1:7860).
 *
 * The iGPU is shared with the chat model, so a request first yields memory by
 * stopping the chat llama-server when free memory is tight, and hands it back
 * after the image is done.
 */
export const IMAGE_API_BASE = process.env.MOSS_IMAGE_URL || 'http://127.0.0.1:7860';
const IMAGE_TIMEOUT_MS = Math.max(30000, Number(process.env.MOSS_IMAGE_TIMEOUT_MS) || 8 * 60 * 1000);
const DEFAULT_SIZE = 512;
const CHAT_UNIT = process.env.AI_CHAT_UNIT || 'qwen4-llama';
const MIN_FREE_BYTES = 12 * 1024 * 1024 * 1024;

export async function imageAgentAvailable(): Promise<boolean> {
  try {
    const res = await fetch(`${IMAGE_API_BASE}/health`, { signal: AbortSignal.timeout(4000) });
    return res.ok;
  } catch {
    return false;
  }
}

export interface ImageRequest {
  prompt: string;
  width?: number;
  height?: number;
  steps?: number;
  seed?: number;
  guidance_scale?: number;
  provider?: 'local' | 'openai';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

function memAvailableBytes(): number {
  try {
    const info = fs.readFileSync('/proc/meminfo', 'utf8');
    const match = /MemAvailable:\s+(\d+) kB/.exec(info);
    return match ? Number(match[1]) * 1024 : Infinity;
  } catch {
    return Infinity;
  }
}

function systemctl(action: 'is-active' | 'stop' | 'start', unit: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('/usr/bin/sudo', ['-n', '/usr/bin/systemctl', action, unit], { timeout: 60000 }, (err, stdout) => {
      const value = err ? '' : String(stdout).trim();
      console.log(`[image] systemctl ${action} ${unit} -> ${JSON.stringify(value)}${err ? ' err=' + (err as Error).message : ''}`);
      resolve(value);
    });
  });
}

async function waitForFree(bytes: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (memAvailableBytes() >= bytes) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return memAvailableBytes() >= bytes;
}


/** POST JSON and read the raw body; node's fetch (undici) caps a slow response at 5 minutes. */
function postJson(pathname: string, payload: unknown, timeoutMs: number): Promise<Buffer> {
  const url = new URL(pathname, IMAGE_API_BASE);
  const body = Buffer.from(JSON.stringify(payload));
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${buf.toString('utf8').slice(0, 200)}`));
          } else resolve(buf);
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('生图请求超时')));
    req.on('error', reject);
    req.end(body);
  });
}

export async function generateImage(pool: Pool, user: any, req: ImageRequest) {
  const prompt = String(req.prompt || '').trim();
  if (!prompt) throw new AppError(400, 400, '缺少生图提示词 prompt');

  const width = clamp(req.width, 128, 1024, DEFAULT_SIZE);
  const height = clamp(req.height, 128, 1024, DEFAULT_SIZE);
  const steps = clamp(req.steps, 1, 60, 20);
  const seed = clamp(req.seed, 0, 2147483647, Math.floor(Math.random() * 100000));

  if (req.provider === 'openai' && req.baseUrl && req.apiKey) {
    const res = await fetch(`${req.baseUrl.replace(/\/+$/, '')}/images/generations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${req.apiKey}` },
      body: JSON.stringify({ model: req.model || 'gpt-image-1', prompt, size: `${width}x${height}`, n: 1 }),
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    }).catch((err: Error) => {
      throw new AppError(502, 502, `外部生图接口不可用: ${err.message}`);
    });
    if (!res.ok) throw new AppError(502, 502, `外部生图接口返回 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
    const first = json.data?.[0];
    let buf: Buffer;
    if (first?.b64_json) buf = Buffer.from(first.b64_json, 'base64');
    else if (first?.url) buf = Buffer.from(await (await fetch(first.url)).arrayBuffer());
    else throw new AppError(502, 502, '外部生图接口没有返回图片');
    const fileName = (prompt.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'image') + '.png';
    const file = await publishAiFileBuffer(pool, user, { name: fileName, buffer: buf });
    return { file, bytes: buf.length, buffer: buf, width, height, steps, seed };
  }

  let chatStopped = false;
  if (memAvailableBytes() < MIN_FREE_BYTES && (await systemctl('is-active', CHAT_UNIT)) === 'active') {
    await systemctl('stop', CHAT_UNIT);
    chatStopped = true;
    await waitForFree(MIN_FREE_BYTES, 30000);
  }

  try {
    let buf: Buffer;
    try {
      buf = await postJson(
        '/generate',
        { prompt, width, height, steps, seed, guidance_scale: req.guidance_scale ?? 3 },
        IMAGE_TIMEOUT_MS,
      );
    } catch (err) {
      throw new AppError(502, 502, `MOSS-Image 生图失败: ${(err as Error).message}`);
    }
    if (!buf.length) throw new AppError(502, 502, 'MOSS-Image 未返回图片数据');
    const safeName = (prompt.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'image') + '.png';
    const file = await publishAiFileBuffer(pool, user, { name: safeName, buffer: buf });
    return { file, bytes: buf.length, buffer: buf, width, height, steps, seed };
  } finally {
    await fetch(`${IMAGE_API_BASE}/unload`, { method: 'POST', signal: AbortSignal.timeout(30000) }).catch(() => {});
    if (chatStopped) await systemctl('start', CHAT_UNIT);
  }
}
