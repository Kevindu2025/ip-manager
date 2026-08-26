import { getAuthToken, clearAuth } from './tokenSafe';

const BASE_URL = '/api/v1';

function getApiKey(): string {
  return getAuthToken();
}

export class ApiError extends Error {
  constructor(
    public code: number,
    message: string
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

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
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
    window.location.href = '/login';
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

export function del<T = void>(path: string): Promise<T> {
  return request<T>(path, { method: 'DELETE' });
}

export async function getPaginated<T>(
  path: string,
  params: Record<string, string | number> = {}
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
    window.location.href = '/login';
    throw new ApiError(401, '登录已过期，请重新登录');
  }
  const json: PaginatedResponse<T> = await res.json();
  if (!res.ok || json.code !== 200) {
    throw new ApiError(json.code, json.message);
  }
  return { data: json.data || [], pagination: json.pagination };
}
