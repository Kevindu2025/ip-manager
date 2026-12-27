import { getAuthToken, clearAuth } from './tokenSafe';

const BASE_URL = '/api/v1';

function getApiKey(): string {
  return getAuthToken();
}

function isOnLoginPage(): boolean {
  try {
    return window.location.pathname === '/login';
  } catch {
    return false;
  }
}

export class ApiError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data: T | null;
}

export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> extends ApiResponse<T[]> {
  pagination: Pagination;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const apiKey = getApiKey();
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  if (res.status === 401) {
    clearAuth();
    // The login page itself must never be redirected to /login — that turns
    // any background request into an endless reload loop.
    if (!isOnLoginPage()) window.location.href = '/login';
    throw new ApiError(401, '登录已过期，请重新登录');
  }

  const json: ApiResponse<T> = await res.json();

  if (!res.ok || json.code !== 200) {
    throw new ApiError(json.code, json.message);
  }

  return json.data as T;
}

export function get<T>(path: string): Promise<T> {
  return request<T>(path);
}

export function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    body: body instanceof FormData ? body : JSON.stringify(body),
  });
}

export function put<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
}

export function del<T = void>(path: string): Promise<T> {
  return request<T>(path, { method: 'DELETE' });
}

export async function getPaginated<T>(
  path: string,
  params: Record<string, string | number> = {},
): Promise<{ data: T[]; pagination: Pagination }> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    query.set(k, String(v));
  }
  const url = `${BASE_URL}${path}?${query.toString()}`;
  let apiKey = getApiKey();
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  let res = await fetch(url, { headers });
  if (res.status === 401) {
    clearAuth();
    // The login page itself must never be redirected to /login — that turns
    // any background request into an endless reload loop.
    if (!isOnLoginPage()) window.location.href = '/login';
    throw new ApiError(401, '登录已过期，请重新登录');
  }
  const json: PaginatedResponse<T> = await res.json();
  if (!res.ok || json.code !== 200) {
    throw new ApiError(json.code, json.message);
  }
  return { data: json.data || [], pagination: json.pagination };
}

export interface StreamDelta {
  content?: string;
  reasoning?: string;
  tool?: string;
  status?: string;
  file?: unknown;
  memory?: { id: string; title: string; content: string };
  hostAction?: { id: string; hostName: string; hostIp: string; command: string; purpose: string; status?: string };
}

/** POSTs JSON and yields SSE deltas until the stream ends. */
export async function* postStream<T>(path: string, body: unknown): AsyncGenerator<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = getApiKey();
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  const res = await fetch(`${BASE_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (res.status === 401) {
    clearAuth();
    if (!isOnLoginPage()) window.location.href = '/login';
    throw new ApiError(401, '登录已过期，请重新登录');
  }
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => '');
    throw new ApiError(res.status, detail || `请求失败（${res.status}）`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf('\n\n');
    while (index >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return;
        try {
          const parsed = JSON.parse(payload) as T & { error?: string };
          if (parsed && typeof parsed === 'object' && 'error' in parsed && parsed.error) {
            throw new ApiError(500, String(parsed.error));
          }
          yield parsed as T;
        } catch (err) {
          if (err instanceof ApiError) throw err;
        }
      }
      index = buffer.indexOf('\n\n');
    }
  }
}

/** Upload one file for the AI chat attachments; returns the created file record. */
export async function uploadFile(file: File): Promise<{ id: string; originalName: string }> {
  const form = new FormData();
  form.append('file', file);
  const headers: Record<string, string> = {};
  const apiKey = getApiKey();
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  const res = await fetch(`${BASE_URL}/files/upload`, { method: 'POST', headers, body: form });
  if (res.status === 401) {
    clearAuth();
    if (!isOnLoginPage()) window.location.href = '/login';
    throw new ApiError(401, '登录已过期，请重新登录');
  }
  const json: ApiResponse<{ id: string; originalName: string }> = await res.json();
  if (!res.ok || json.code !== 200) throw new ApiError(json.code, json.message);
  return json.data as { id: string; originalName: string };
}
