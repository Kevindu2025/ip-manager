# Agent Guide

## Project shape

- React/Vite frontend (`src/client/`) + Express/`ws` backend (`src/server/`), shared types in `src/shared/`. Server entry: `src/server/server.ts`; admin console entry: `src/server/console.ts`.
- `src/online-services/` (independent Express 5 + better-sqlite3 service, port 8095) has its own `package.json`/`node_modules`; root `npm run build` and `npm run typecheck` do **not** cover it. A former Vue client under `src/vue-client/` was archived (see `archive/README.md`) and removed on 2026-12-23 — React is the only shipped client.
- `signing-worker/` is a separate Cloudflare Worker package; run its npm commands from that directory, not the root.
- Plugins live in root `plugins/`. `src/server/services/pluginLoader.ts` scans the dir and registers backend routes at startup; plugin frontends are served from disk (only the `frontend/` subtree is exposed).

## Commands

- Prereqs: Node 18+, npm, Docker (Postgres 16 via `docker compose up -d`), then `npm install`.
- `npm run dev` = ts-node server on :3000 + Vite on :5173 (proxies `/api` and websockets to :3000). The root `.env` is loaded by an explicit path in `server.ts`; `src/server/db.ts` defaults match `docker-compose.yml`, so `.env` is optional against the local DB.
- `npm start` serves `dist/`, so run `npm run build` first. Build = `tsc -p tsconfig.server.json` → `dist/server` + `dist/shared`, then a manual `cpSync('src/server/lib', 'dist/server/lib')` (tsc does not emit `.js` assets — non-TS files added under `src/server/lib` only ship if that copy step is kept), then `vite build` → `dist/client`.
- `npm run typecheck` = both tsconfigs, currently clean. Focused: `npx tsc --noEmit -p tsconfig.server.json` / `npx tsc --noEmit -p tsconfig.client.json`.
- **No lint, format, or test scripts and no test suite — do not invent a test command.** Verify with typecheck/build plus manual API calls (below).
- Admin console has no npm script: dev = `npx ts-node src/server/console.ts` (:3001, localhost-only); production runs `dist/server/console.js`.
- `vite build` writes to `dist/client` with `emptyOutDir`, so a client build always replaces that directory wholesale.

## Archive previews

- ZIP and TAR/TGZ are parsed in-process (`src/server/routes/files/helpers.ts`). RAR5 listings come from `src/server/services/rar.ts`, which parses RAR5 file headers directly; extraction and RAR4 / header-encrypted archives shell out to an `unrar` binary (lookup: `IPM_UNRAR_PATH` → `bin/<platform>/UnRAR.exe|unrar` → `PATH`). `bin/win32/UnRAR.exe` is bundled under the UnRAR license (`bin/win32/UNRAR-LICENSE.txt`).

## AI assistant panel

- Right-hand chat panel (`src/client/components/AI/AIChatPanel.tsx`) + `/api/v1/ai/*` routes.
- Shared files: the client sends explicit file ids; `aiTools.loadSharedSnippets` re-checks `canAccess`, reads text only (24k chars/file, 5 files), never exposes stored paths.
- Host access is two-step: `POST /ai/hosts/:id/access` creates a pending approval → the user must confirm (`POST /ai/approvals/:id`) → one-time 5-minute grant → `POST /ai/hosts/:id/exec` runs a single command through `sshGuard`, using credentials stored on the host row (never sent to the model). Approval/exec/chat all go to `activity_logs` with `details.source = 'ai'`.

## AI chat (reserved)

- `POST /api/v1/ai/chat` accepts `{ messages: [{role, content}], system?, model?, temperature?, maxTokens?, stream? }`; `GET /api/v1/ai/status` reports configuration. OpenAI-compatible backend in `src/server/services/aiChat.ts`, configured via `AI_API_BASE`, `AI_API_KEY`, `AI_MODEL`, `AI_MAX_TOKENS`, `AI_TIMEOUT_MS`. Without `AI_API_KEY` the routes answer 503 with the env hint; nothing else in the app depends on them yet.

## Updates and releases

- `src/server/services/updateService.ts` polls GitHub releases (`UPDATE_GITHUB_REPO`, default `Kevindu2025/ip-manager`) at boot and every `UPDATE_CHECK_INTERVAL_HOURS` (default 6). `POST /api/v1/update/github/apply` downloads the `ip-manager-update-*.tgz` asset, checks GitHub's SHA-256 digest, then runs the same v2-signature pipeline as an uploaded package. Package one with `node scripts/build-update.js`.

## Formatting

- `npm run format` / `npm run format:check` (Prettier, `.prettierrc.json`). Vendored trees are excluded in `.prettierignore` (plugin `frontend/`, `src/server/lib`, `src/online-services/lib/data`). Re-sign plugins after formatting plugin code: `node scripts/sign-plugins-inplace.js <name>`.

## Database and migrations

- `src/server/schema.sql` is mounted into `docker-entrypoint-initdb.d`, so it runs only on a brand-new empty Postgres volume; editing it never updates an existing database.
- Existing databases are migrated at startup by additive statements (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`) in `src/server/server.ts`, plus `ensureApiTokensSchema` in `routes/tokens.ts` and `sessions`/`login_attempts` in `routes/auth.ts`. A schema change needs **both** places: `schema.sql` for fresh installs and a runtime migration for existing ones.
- `users` is not created in `schema.sql` (only `scripts/build-deb.js` postinstall creates it) — confirm where a table actually gets created before adding a foreign key to it.

## API conventions

- Every response is the envelope `{code, message, data}`, `code: 200` on success; `src/client/api/client.ts` throws when `code !== 200`.
- Auth header: `Authorization: Bearer <token>` — accepts the default API key (auto-created in `.api-key`, sudo role), a session token, or an API token. That key is the quickest way to exercise endpoints by hand.
- `app.use('/api/v1', requireAuth(pool))` sits mid-file in `server.ts`: routers mounted _above_ it (auth, signing, file download, onlyoffice, baidupan) must authenticate themselves; routers mounted below it are protected automatically. Mount new routers in the right zone, and put new route handlers in `src/server/routes/`.

## Plugins

- Any edit under `plugins/<name>/` invalidates that plugin's `plugin.sig.json`. The loader re-hashes every file at startup and refuses to register the backend when the signature mismatches (`插件签名验证失败`) — this is the first thing to check if a plugin "doesn't load" after a change. Re-sign in place: `node scripts/sign-plugins-inplace.js <name>` (requires the untracked `.keys/signing-key.pem`).
- `node scripts/sign-plugin.js <dir> [level]` builds a signed installable `.tgz` into `pkg/`; the install side only accepts `L3`. Format details: `SIGNED-PLUGIN-PKG-SPEC.md`.
- Signing goes through `scripts/lib/signed-manifest.js` (manifest v2: the per-file SHA-256 map is inside the ECDSA payload). Installs/updates reject v1 manifests; only already-installed plugins are loaded with a legacy warning. `codeSigning.buildManifestPayload` must stay byte-identical to the script-side helper.
- Plugin manifests and APIs are deployment-specific and not part of the stable core API.

## Integrity, packaging, sensitive files

- `dist/INTEGRITY-MANIFEST.json` (generate/verify with `node scripts/sign-dist.js [--verify]`) is checked at startup; mismatches are logged as errors but never abort startup, and `IPM_INTEGRITY_STRICT=true` only adds "manifest missing" to the failures. Rebuilding without re-signing leaves the manifest stale.
- Packaging scripts need `.keys/signing-key.pem` and a built `dist/`: `node scripts/package.js`, `node scripts/build-update.js` (re-runs `sign-dist.js` first), `node scripts/build-deb.js` (needs `dpkg-deb`). Run them only when packaging is requested.
- Never expose, commit, or hand-edit generated/local data: `.env`, `.api-key`, `.keys/signing-key.pem`, `.console-key`, `.main.pid`, `uploads/*`, `pkg/`, `dist/`, logs. `.keys/signing-key.pub` is intentionally tracked.

## Conventions worth matching

- User-facing text (React UI labels and API `message` strings) is Simplified Chinese; keep new strings consistent.
- `src/shared/types.js` / `types.d.ts` / `types.js.map` are checked-in build artifacts — edit `types.ts` only.
- `docs/*.md` and `PLAN.md` are prose that can lag the code (e.g. `docs/plugin-system.md` still describes old asset paths); trust `server.ts` / `pluginLoader.ts` over docs.
- Ports: 3000 main, 3001 admin console, 5173 React dev, 5174 Vue dev, 8095 online-services.
