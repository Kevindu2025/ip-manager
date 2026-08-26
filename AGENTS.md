# Agent Guide

## Project shape

- The main app is a React/Vite frontend plus an Express/`ws` backend. Server entrypoint: `src/server/server.ts`; shared types: `src/shared/`; frontend: `src/client/`.
- `src/server/schema.sql` initializes PostgreSQL through Docker Compose. `src/server/server.ts` also creates plugin tables and runs additive runtime migrations; account for both when changing the schema.
- Plugins are installed and loaded from the root `plugins/` directory. Plugin backend routes are registered at server startup, and plugin frontend assets are served directly from disk.
- `signing-worker/` is a separate Cloudflare Worker package. Run its npm commands from that directory, not the repository root.

## Setup and commands

- Prerequisites are Node.js 18+, npm, and Docker. Start the database with `docker compose up -d`, then install with `npm install`.
- `npm run dev` starts the TypeScript server on port 3000 and Vite on port 5173. Vite proxies `/api` to port 3000; the server reads configuration from the root `.env`.
- `npm run build` must be run before `npm start`; it type-compiles the server to `dist/server/` and builds the client to `dist/client/`. `npm start` serves the built app on port 3000.
- `npm run typecheck` checks server and client TypeScript separately. Focused checks are `npx tsc --noEmit -p tsconfig.server.json` and `npx tsc --noEmit -p tsconfig.client.json`.
- There are currently no npm lint or test scripts and no repository test suite; do not invent a test command. Validate changes with the relevant typecheck/build and focused manual/API checks.
- The admin console is a separate localhost-only process on port 3001; use the existing console entrypoint when changing admin-process behavior.

## Sensitive and generated files

- `.env`, `.api-key`, `.keys/signing-key.pem`, uploads, logs, `dist/`, and packaging/temp output contain local or generated data. Do not expose, commit, or edit generated output as the source of truth.
- `node scripts/package.js` creates signed source, compiled, and plugin artifacts and requires the private signing key plus a built `dist/`; run it only when packaging is requested.
- `node scripts/build-update.js` creates and signs an update archive from `dist/`; `node scripts/build-deb.js` builds the Debian package and requires Debian packaging tools such as `dpkg-deb`.

## Separate worker commands

- From `signing-worker/`, use `npm install`, `npm run dev`, or `npm run deploy`. Worker secrets are managed with `npm run secret:key` and `npm run secret:pem`; never place them in tracked files.
