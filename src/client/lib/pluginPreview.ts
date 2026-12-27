import { get, post } from '../api/client';
import { getAuthToken } from '../api/tokenSafe';

export interface PreviewPluginInfo {
  name: string;
  displayName: string;
  /** Plugin page loaded in the sandboxed window (previewEntry, falls back to frontendEntry). */
  view: string;
}

interface PluginRow {
  name: string;
  displayName: string;
  enabled: boolean;
  previewExtensions: string[] | null;
  previewEntry: string | null;
  frontendEntry: string | null;
}

let cacheTs = 0;
let cacheExtMap = new Map<string, PreviewPluginInfo>();
const CACHE_TTL_MS = 60000;

async function refreshMap(): Promise<Map<string, PreviewPluginInfo>> {
  const rows = await get<PluginRow[]>('/plugins');
  const map = new Map<string, PreviewPluginInfo>();
  for (const p of rows) {
    if (!p.enabled || !p.previewExtensions || p.previewExtensions.length === 0) continue;
    const view = p.previewEntry || p.frontendEntry || '';
    for (const ext of p.previewExtensions) {
      if (!map.has(ext)) {
        map.set(ext, { name: p.name, displayName: p.displayName, view });
      }
    }
  }
  cacheExtMap = map;
  cacheTs = Date.now();
  return map;
}

/** Find the plugin that claims a file extension (e.g. ".stl"), if any. */
export async function getPreviewPluginForExt(ext: string): Promise<PreviewPluginInfo | null> {
  if (Date.now() - cacheTs > CACHE_TTL_MS) {
    try {
      await refreshMap();
    } catch {
      return cacheExtMap.get(ext.toLowerCase()) || null;
    }
  }
  return cacheExtMap.get(ext.toLowerCase()) || null;
}

/** Issue a one-time scoped token the sandboxed preview iframe can use to fetch the file. */
export async function createPreviewToken(
  fileId: string,
  password?: string,
): Promise<{ token: string; expiresIn: number }> {
  return post<{ token: string; expiresIn: number }>('/plugin-preview', { fileId, password });
}

export { getAuthToken };
