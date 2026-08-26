const BASE_URL = '/api/v1';
const TOKEN_KEY = 'ipm_token';

export function getToken(): string {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
export function setToken(t: string) {
  try { localStorage.setItem(TOKEN_KEY, t); } catch { /* ignore */ }
}
export function clearToken() {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
}

export function getCurrentUserId(): string | null {
  const token = getToken();
  if (!token) return null;
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(decodeURIComponent(escape(atob(payload))));
    return json.user_id || json.sub || json.userId || null;
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const headers: Record<string, string> = { ...(options.headers as Record<string, string>) };

  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const token = getToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(url, { ...options, headers });

  if (res.status === 401) {
    clearToken();
    window.location.href = '/login';
    throw new ApiError(401, '登录已过期，请重新登录');
  }

  const json = await res.json();

  if (!res.ok || json.code !== 200) {
    throw new ApiError(json.code ?? res.status, json.message || '请求失败');
  }

  return json.data as T;
}

export const get = <T>(path: string) => request<T>(path);
export const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) });
export const put = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
export const del = <T>(path: string) => request<T>(path, { method: 'DELETE' });
export const patch = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${path}`, { method: 'POST', headers, body: formData });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.code !== 200) {
    throw new ApiError(json.code ?? res.status, json.message || '上传失败');
  }
  return json.data as T;
}

export function getWsBase(): string {
  const { protocol, hostname, port } = window.location;
  if (port === '8080' || port === '5173') {
    return 'ws://192.168.31.218:3000';
  }
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${hostname}${port ? ':' + port : ''}`;
}

export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export async function getPaginated<T>(
  path: string,
  params: Record<string, string | number> = {},
): Promise<{ data: T[]; pagination: Pagination }> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== '' && v !== undefined && v !== null) query.set(k, String(v));
  }
  const url = `${BASE_URL}${path}?${query.toString()}`;
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (res.status === 401) {
    clearToken();
    window.location.href = '/login';
    throw new ApiError(401, '登录已过期，请重新登录');
  }
  const json = await res.json();
  if (!res.ok || json.code !== 200) {
    throw new ApiError(json.code ?? res.status, json.message || '请求失败');
  }
  return { data: json.data || [], pagination: json.pagination };
}
