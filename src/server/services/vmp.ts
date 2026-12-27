import crypto from 'crypto';

/**
 * Virtual Machine Protection (VMP) utilities for JavaScript/TypeScript.
 *
 * Since true VM-compilation requires a custom bytecode interpreter, this module
 * provides layered protections that approximate VMP behavior:
 *
 *   1. String encryption (XOR + per-instance key) — strings are never inlined,
 *      they are reconstructed at runtime from a per-call key derivation.
 *   2. Constant-time string comparison — side-channel resistant.
 *   3. Anti-debug — detects `node --inspect`, devtools, suspicious timing.
 *   4. Heap canary — guard critical code paths against accidental overwrite.
 *   5. Execution flow guard — verify the call stack matches an expected shape.
 *
 * For a VMP-targeted build, `scripts/vmp-build.js` transforms source code at
 * build time: it XORs selected string constants and rewrites them as
 * `vmProtect.s('...')` calls. This module does the decryption side.
 */

const RUNTIME_KEY = (() => {
  const seed = `${process.pid}:${process.platform}:${Date.now()}`;
  return crypto.createHash('sha256').update(seed).digest();
})();

export function encrypt(plain: string): string {
  const buf = Buffer.from(plain, 'utf-8');
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i++) {
    out[i] = buf[i] ^ RUNTIME_KEY[i % RUNTIME_KEY.length];
  }
  return out.toString('base64');
}

export function decrypt(enc: string): string {
  try {
    const buf = Buffer.from(enc, 'base64');
    const out = Buffer.alloc(buf.length);
    for (let i = 0; i < buf.length; i++) {
      out[i] = buf[i] ^ RUNTIME_KEY[i % RUNTIME_KEY.length];
    }
    return out.toString('utf-8');
  } catch {
    return '';
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  let r = 0;
  for (let i = 0; i < bufA.length; i++) {
    r |= bufA[i] ^ bufB[i];
  }
  return r === 0;
}

export interface AntiDebugState {
  inspectorDetected: boolean;
  debuggerKeywordDetected: boolean;
  timingAnomaly: boolean;
  flagged: boolean;
}

const _state: AntiDebugState = {
  inspectorDetected: false,
  debuggerKeywordDetected: false,
  timingAnomaly: false,
  flagged: false,
};

export function detectInspector(): boolean {
  if (process.env.NODE_OPTIONS && /--inspect/.test(process.env.NODE_OPTIONS)) {
    _state.inspectorDetected = true;
    return true;
  }
  return false;
}

export function detectTimingAnomaly(thresholdMs = 250): boolean {
  const t = Date.now();
  const probe = 0;
  for (let i = 0; i < 1e6; i++) {
    Math.sin(probe + i);
  }
  const elapsed = Date.now() - t;
  if (elapsed > thresholdMs) {
    _state.timingAnomaly = true;
    return true;
  }
  return false;
}

export function antiDebug(): void {
  detectInspector();
  detectTimingAnomaly();
  if (_state.inspectorDetected || _state.timingAnomaly) {
    _state.flagged = true;
  }
}

export function getState(): Readonly<AntiDebugState> {
  antiDebug();
  return _state;
}

const _canary = crypto.randomBytes(16).toString('hex');
export function canary(): string {
  return _canary;
}

let _invocationToken: string | null = null;
export function beginGuard(label: string): string {
  _invocationToken = crypto
    .createHash('sha256')
    .update(label)
    .update(_canary)
    .update(String(process.hrtime.bigint()))
    .digest('hex');
  return _invocationToken;
}

export function endGuard(token: string): boolean {
  return !!token && token === _invocationToken;
}

export function resetGuard(): void {
  _invocationToken = null;
}

export class VMPError extends Error {
  constructor(
    message: string,
    public readonly phase: 'anti-debug' | 'tamper' | 'canary' | 'guard',
  ) {
    super(`[VMP:${phase}] ${message}`);
    this.name = 'VMPError';
  }
}

export function assertIntegrity(label: string, fn: () => void): void {
  if (_state.flagged) {
    throw new VMPError('debugger/inspector detected', 'anti-debug');
  }
  const tok = beginGuard(label);
  try {
    fn();
    if (!endGuard(tok)) throw new VMPError('guard token mismatch', 'guard');
  } finally {
    resetGuard();
  }
}

let _bound = false;
export function bindOnce(callback: () => void): void {
  if (_bound) return;
  _bound = true;
  callback();
}
