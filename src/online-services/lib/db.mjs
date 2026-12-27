// SQLite 数据库封装 — better-sqlite3 同步 API, 单文件存储
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { fileURLToPath } from 'url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(HERE, 'data');
const DB_PATH = process.env.OS_DB || path.join(DATA_DIR, 'online-services.sqlite');

export function openDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      username   TEXT PRIMARY KEY,
      pwd_hash   TEXT NOT NULL,
      role       TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS certs (
      sid          TEXT PRIMARY KEY,        -- 证书 SID(短唯一号)
      label        TEXT NOT NULL,           -- 显示名
      algo         TEXT NOT NULL DEFAULT 'RSA-PSS-SHA384',
      public_jwk   TEXT NOT NULL,           -- 公钥 JWK
      private_pem  TEXT NOT NULL,           -- 加密私钥 PEM
      pwd_hash     TEXT NOT NULL,           -- 强密码 bcrypt
      scopes       TEXT NOT NULL DEFAULT 'sign,verify',
      status       TEXT NOT NULL DEFAULT 'active',
      created_by   TEXT NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      use_count    INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS updates (
      id          TEXT PRIMARY KEY,
      channel     TEXT NOT NULL,         -- stable / beta / nightly
      version     TEXT NOT NULL,
      platform    TEXT NOT NULL DEFAULT 'any',
      arch        TEXT NOT NULL DEFAULT 'any',
      url         TEXT NOT NULL,
      sha256      TEXT,
      notes       TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(channel, version, platform, arch)
    );
    CREATE TABLE IF NOT EXISTS feedback (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      source      TEXT,                  -- ip-manager, webui, anon
      contact     TEXT,
      category    TEXT,
      content     TEXT NOT NULL,
      meta        TEXT,
      ip          TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS usage (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      event       TEXT NOT NULL,         -- /cert/sign, /proxy, /updates/check ...
      source      TEXT,
      detail      TEXT,
      status      INTEGER,
      ip          TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_usage_event ON usage(event, created_at);
    CREATE INDEX IF NOT EXISTS idx_updates_channel ON updates(channel, created_at DESC);
    CREATE TABLE IF NOT EXISTS proxy_tokens (
      token       TEXT PRIMARY KEY,
      label       TEXT,
      owner       TEXT,
      expires_at  TEXT NOT NULL,
      max_calls   INTEGER NOT NULL DEFAULT 1000,
      used_calls  INTEGER NOT NULL DEFAULT 0,
      disabled    INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}