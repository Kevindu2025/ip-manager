import { Pool } from 'pg';

/**
 * Per-user AI configuration: which chat / image model to use, and optional
 * personal external API endpoints (base url + key) overriding the local ones.
 */
export interface ChatSettings {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface ImageSettings {
  provider?: 'local' | 'openai';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  steps?: number;
}

export interface ModelProvider {
  id: string;
  label: string;
  kind: 'chat' | 'image';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  provider?: 'local' | 'openai';
}

export interface HostAccessSettings {
  enabled: boolean;
}

export interface AiSettings {
  hostAccess?: HostAccessSettings;
  chat?: ChatSettings;
  image?: ImageSettings;
  providers?: ModelProvider[];
  active?: { chat?: string; image?: string };
}

export async function ensureSettingsTable(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_user_settings (
    owner_key TEXT PRIMARY KEY,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

export async function getSettings(pool: Pool, owner: string): Promise<AiSettings> {
  const result = await pool.query('SELECT settings FROM ai_user_settings WHERE owner_key = $1', [owner]);
  return (result.rows[0]?.settings as AiSettings) || {};
}

export async function saveSettings(pool: Pool, owner: string, settings: AiSettings): Promise<AiSettings> {
  const clean: AiSettings = {};
  if (settings.chat) {
    clean.chat = {
      baseUrl: String(settings.chat.baseUrl || '').trim() || undefined,
      apiKey: String(settings.chat.apiKey || '').trim() || undefined,
      model: String(settings.chat.model || '').trim() || undefined,
    };
  }
  if (settings.image) {
    clean.image = {
      provider: settings.image.provider === 'openai' ? 'openai' : 'local',
      baseUrl: String(settings.image.baseUrl || '').trim() || undefined,
      apiKey: String(settings.image.apiKey || '').trim() || undefined,
      model: String(settings.image.model || '').trim() || undefined,
      steps: settings.image.steps ? Math.min(60, Math.max(1, Number(settings.image.steps))) : undefined,
    };
  }
  if (Array.isArray(settings.providers)) {
    clean.providers = settings.providers
      .filter((p) => p && p.id && p.label)
      .slice(0, 20)
      .map((p) => ({
        id: String(p.id),
        label: String(p.label).slice(0, 60),
        kind: p.kind === 'image' ? 'image' : 'chat',
        baseUrl: String(p.baseUrl || '').trim() || undefined,
        apiKey: String(p.apiKey || '').trim() || undefined,
        model: String(p.model || '').trim() || undefined,
        provider: p.provider === 'openai' ? 'openai' : p.provider === 'local' ? 'local' : undefined,
      }));
  }
  if (settings.active) {
    clean.active = {
      chat: String(settings.active.chat || '').trim() || undefined,
      image: String(settings.active.image || '').trim() || undefined,
    };
  }
  const existing = await getSettings(pool, owner);
  const hostAccess = settings.hostAccess ?? existing.hostAccess;
  if (hostAccess) clean.hostAccess = { enabled: hostAccess.enabled !== false };
  await pool.query(
    `INSERT INTO ai_user_settings (owner_key, settings, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (owner_key) DO UPDATE SET settings = $2, updated_at = NOW()`,
    [owner, JSON.stringify(clean)],
  );
  return clean;
}
