import { AppError } from '../middleware/errorHandler';

/**
 * Lazy add-on models (OCR / ASR) served by the local addons service. They are
 * only loaded when a tool call needs them.
 */
export const ADDONS_URL = process.env.ADDONS_URL || 'http://127.0.0.1:7870';
const ADDONS_TIMEOUT_MS = Number(process.env.ADDONS_TIMEOUT_MS) || 10 * 60 * 1000;

export async function addonsAvailable(): Promise<boolean> {
  try {
    const res = await fetch(`${ADDONS_URL}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function postJson(path: string, body: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${ADDONS_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ADDONS_TIMEOUT_MS),
    });
  } catch (err) {
    throw new AppError(502, 502, `附加组件服务不可用: ${(err as Error).message}`);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new AppError(502, 502, `附加组件调用失败: ${detail.slice(0, 200)}`);
  }
  return res.json();
}

export async function runOcr(buffer: Buffer): Promise<string> {
  const data = await postJson('/ocr', { image: buffer.toString('base64') });
  return String(data?.text || '');
}

export async function runAsr(buffer: Buffer, filename: string): Promise<string> {
  const data = await postJson('/asr', { audio: buffer.toString('base64'), filename });
  return String(data?.text || '');
}
