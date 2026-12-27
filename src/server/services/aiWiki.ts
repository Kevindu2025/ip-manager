import { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler';
import { ADDONS_URL } from './aiAddons';

/**
 * Long-term memory ("LLM wiki"): a public knowledge table any reader can query
 * (only admins may write) and a private per-user table the user and the model
 * may read, where every model write must be approved in the chat first.
 */
export const EMBED_DIM = 512;

export async function ensureWikiTables(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_wiki_public (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    embedding vector(${EMBED_DIM}),
    source TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_wiki_personal (
    id BIGSERIAL PRIMARY KEY,
    owner_key TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    embedding vector(${EMBED_DIM}),
    source TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_wiki_personal_owner ON ai_wiki_personal(owner_key)`);
}

async function addonsPost(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${ADDONS_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new AppError(502, 502, `嵌入服务不可用: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

export async function embedTexts(texts: string[], isQuery = false): Promise<number[][]> {
  const json = await addonsPost('/embed', { texts, query: isQuery });
  return (json?.vectors || []) as number[][];
}

export async function rerank(query: string, documents: string[]): Promise<number[]> {
  const json = await addonsPost('/rerank', { query, documents });
  return (json?.scores || []) as number[];
}

export interface WikiHit {
  id: string;
  title: string;
  content: string;
  score: number;
  scope: 'public' | 'personal';
}

export async function searchWiki(
  pool: Pool,
  owner: string,
  query: string,
  opts: { publicLimit?: number; personalLimit?: number } = {},
): Promise<WikiHit[]> {
  const text = String(query || '').trim();
  if (!text) return [];
  let vector: number[];
  try {
    [vector] = await embedTexts([text], true);
  } catch {
    return [];
  }
  if (!vector) return [];
  const vec = `[${vector.join(',')}]`;
  const hits: WikiHit[] = [];
  const pub = await pool
    .query(
      `SELECT id, title, content, 1 - (embedding <=> $1::vector) AS score
       FROM ai_wiki_public WHERE embedding IS NOT NULL ORDER BY embedding <=> $1::vector LIMIT $2`,
      [vec, opts.publicLimit ?? 4],
    )
    .catch(() => ({ rows: [] as any[] }));
  for (const row of pub.rows) {
    hits.push({ id: String(row.id), title: row.title, content: row.content, score: Number(row.score), scope: 'public' });
  }
  const mine = await pool
    .query(
      `SELECT id, title, content, 1 - (embedding <=> $1::vector) AS score
       FROM ai_wiki_personal WHERE owner_key = $2 AND embedding IS NOT NULL
       ORDER BY embedding <=> $1::vector LIMIT $3`,
      [vec, owner, opts.personalLimit ?? 4],
    )
    .catch(() => ({ rows: [] as any[] }));
  for (const row of mine.rows) {
    hits.push({ id: String(row.id), title: row.title, content: row.content, score: Number(row.score), scope: 'personal' });
  }
  return hits.sort((a, b) => b.score - a.score);
}

export async function addPublicKnowledge(
  pool: Pool,
  actor: string,
  input: { title: string; content: string; source?: string },
) {
  const title = String(input.title || '').trim().slice(0, 200);
  const content = String(input.content || '').trim();
  if (!title || !content) throw new AppError(400, 400, '标题和内容不能为空');
  const [vector] = await embedTexts([`${title}\n${content}`]);
  const result = await pool.query(
    `INSERT INTO ai_wiki_public (title, content, embedding, source, created_by)
     VALUES ($1, $2, $3::vector, $4, $5) RETURNING id, title, content, created_at`,
    [title, content, vector ? `[${vector.join(',')}]` : null, input.source || null, actor],
  );
  return result.rows[0];
}

export async function addPersonalMemory(
  pool: Pool,
  owner: string,
  input: { title: string; content: string; source?: string },
) {
  const title = String(input.title || '').trim().slice(0, 200);
  const content = String(input.content || '').trim();
  if (!title || !content) throw new AppError(400, 400, '标题和内容不能为空');
  const [vector] = await embedTexts([`${title}\n${content}`]);
  const result = await pool.query(
    `INSERT INTO ai_wiki_personal (owner_key, title, content, embedding, source)
     VALUES ($1, $2, $3, $4::vector, $5) RETURNING id, title, content, created_at`,
    [owner, title, content, vector ? `[${vector.join(',')}]` : null, input.source || null],
  );
  return result.rows[0];
}

export async function listWiki(pool: Pool, owner: string, limit = 50) {
  const pub = await pool.query(
    'SELECT id, title, content, source, created_by, created_at FROM ai_wiki_public ORDER BY id DESC LIMIT $1',
    [limit],
  );
  const mine = await pool.query(
    'SELECT id, title, content, source, created_at FROM ai_wiki_personal WHERE owner_key = $1 ORDER BY id DESC LIMIT $2',
    [owner, limit],
  );
  return { public: pub.rows, personal: mine.rows };
}

export function memoryPrompt(hits: WikiHit[]): string {
  if (hits.length === 0) return '';
  const lines = hits.map(
    (h, i) => `${i + 1}. [${h.scope === 'public' ? '公共知识' : '个人记忆'}] ${h.title}\n${h.content.slice(0, 800)}`,
  );
  return `## 检索到的长期记忆（按相关度）\n${lines.join('\n\n')}`;
}
