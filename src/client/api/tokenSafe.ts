// Typed wrapper around the global IPM_TOKEN_SAFE obfuscation layer
// (defined in public/ipm-token-safe.js). Falls back to legacy plaintext
// localStorage keys if the script was not loaded (defensive only).

interface TokenSafe {
  getSession(): string;
  setSession(t: string): void;
  getApiKey(): string;
  setApiKey(t: string): void;
  getToken(): string;
  clearAuth(): void;
}

declare global {
  interface Window {
    IPM_TOKEN_SAFE?: TokenSafe;
  }
}

function legacyGet(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}
function legacySet(key: string, v: string): void {
  try {
    if (v) localStorage.setItem(key, v);
    else localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function getSessionToken(): string {
  if (window.IPM_TOKEN_SAFE) return window.IPM_TOKEN_SAFE.getSession();
  return legacyGet('ipm-session');
}
export function setSessionToken(t: string): void {
  if (window.IPM_TOKEN_SAFE) {
    window.IPM_TOKEN_SAFE.setSession(t);
    return;
  }
  legacySet('ipm-session', t);
}
export function getApiToken(): string {
  if (window.IPM_TOKEN_SAFE) return window.IPM_TOKEN_SAFE.getApiKey();
  return legacyGet('ipm-api-key');
}
export function setApiToken(t: string): void {
  if (window.IPM_TOKEN_SAFE) {
    window.IPM_TOKEN_SAFE.setApiKey(t);
    return;
  }
  legacySet('ipm-api-key', t);
}
export function getAuthToken(): string {
  if (window.IPM_TOKEN_SAFE) return window.IPM_TOKEN_SAFE.getToken();
  return legacyGet('ipm-session') || legacyGet('ipm-api-key');
}
export function clearAuth(): void {
  if (window.IPM_TOKEN_SAFE) {
    window.IPM_TOKEN_SAFE.clearAuth();
    return;
  }
  legacySet('ipm-session', '');
  legacySet('ipm-api-key', '');
}
