export const PREVIEW_TOKEN_TTL_MS = 5 * 60 * 1000;
export interface PreviewToken {
  fileId: string;
  password?: string;
  expiresAt: number;
  consumed: boolean;
}
export const previewTokenStore = new Map<string, PreviewToken>();

export function prunePreviewTokens(): void {
  const now = Date.now();
  for (const [k, v] of previewTokenStore) {
    if (v.expiresAt < now || v.consumed) previewTokenStore.delete(k);
  }
}
