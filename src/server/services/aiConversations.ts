import { Pool } from 'pg';

/**
 * Per-user AI chat sessions, persisted so every person keeps their own threads.
 * `owner_key` is the user id, or the token label for API-key callers.
 */
export function ownerKey(user: any): string {
  return String(user?.user_id || user?.username || 'anonymous');
}

export async function ensureConversationTables(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_key TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '新会话',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_conversations_owner ON ai_conversations(owner_key, updated_at DESC)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_messages (
    id BIGSERIAL PRIMARY KEY,
    conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    reasoning TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id, id)`);
}

export async function listConversations(pool: Pool, owner: string) {
  const result = await pool.query(
    'SELECT id, title, created_at, updated_at FROM ai_conversations WHERE owner_key = $1 ORDER BY updated_at DESC LIMIT 50',
    [owner],
  );
  return result.rows;
}

export async function createConversation(pool: Pool, owner: string, title?: string) {
  const result = await pool.query(
    'INSERT INTO ai_conversations (owner_key, title) VALUES ($1, $2) RETURNING id, title, created_at, updated_at',
    [owner, (title || '新会话').slice(0, 80)],
  );
  return result.rows[0];
}

export async function deleteConversation(pool: Pool, owner: string, id: string) {
  await pool.query('DELETE FROM ai_conversations WHERE id = $1 AND owner_key = $2', [id, owner]);
}

export async function ownConversation(pool: Pool, owner: string, id: string) {
  const result = await pool.query('SELECT id, title FROM ai_conversations WHERE id = $1 AND owner_key = $2', [
    id,
    owner,
  ]);
  return result.rows[0] || null;
}

export async function listMessages(pool: Pool, conversationId: string) {
  const result = await pool.query(
    'SELECT id, role, content, reasoning, created_at FROM ai_messages WHERE conversation_id = $1 ORDER BY id ASC LIMIT 200',
    [conversationId],
  );
  return result.rows;
}

export async function appendMessage(
  pool: Pool,
  conversationId: string,
  role: 'user' | 'assistant',
  content: string,
  reasoning?: string,
) {
  await pool.query('INSERT INTO ai_messages (conversation_id, role, content, reasoning) VALUES ($1, $2, $3, $4)', [
    conversationId,
    role,
    content,
    reasoning || null,
  ]);
  await pool.query('UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1', [conversationId]);
}

export async function autoTitle(pool: Pool, conversationId: string, text: string) {
  const title = text.replace(/\s+/g, ' ').trim().slice(0, 40) || '新会话';
  await pool.query("UPDATE ai_conversations SET title = $2 WHERE id = $1 AND title = '新会话'", [conversationId, title]);
}
