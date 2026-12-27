import { get, post, del, patch } from './client';
import { getAuthToken } from './tokenSafe';

export interface ApiToken {
  id: string;
  name: string;
  description: string;
  tokenPrefix: string;
  permissions: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  neverExpires: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string | null;
}

export interface CreateTokenResult extends ApiToken {
  token: string;
}

export interface CreateTokenInput {
  name: string;
  description?: string;
  permissions: string[];
  neverExpires: boolean;
  expiresInDays?: number;
}

export function fetchTokens() {
  return get<ApiToken[]>('/tokens');
}

export function createToken(input: CreateTokenInput) {
  return post<CreateTokenResult>('/tokens', input);
}

export function updateToken(id: string, updates: Partial<CreateTokenInput & { isActive: boolean }>) {
  return patch<ApiToken>(`/tokens/${id}`, updates);
}

export function revokeToken(id: string) {
  return del<{ revoked: boolean; deleted: boolean }>(`/tokens/${id}`);
}

export async function deleteTokenPermanently(id: string) {
  const res = await fetch(`/api/v1/tokens/${id}`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getAuthToken() || ''}`,
    },
    body: JSON.stringify({ confirm: true }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.message);
  return json.data;
}

export async function fetchDefaultKey(): Promise<string | null> {
  try {
    const res = await fetch('/api/v1/auth/default-key', {
      headers: { Authorization: `Bearer ${getAuthToken() || ''}` },
    });
    const json = await res.json();
    if (json.code === 200 && json.data?.apiKey) {
      return json.data.apiKey;
    }
  } catch {}
  return null;
}
