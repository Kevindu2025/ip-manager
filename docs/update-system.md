# Update System

## Overview

IP-Manager supports self-update via tar.gz update packages. The update system handles file replacement, database migrations, and automatic restart.

## Update Format

An update is a `.tar.gz` archive with the following structure:

```
update-v1.1.0.tar.gz
├── update.json          # Update manifest
├── files/               # Files to overwrite in the application root
└── migrate.js           # Optional database migration script
```

### update.json

```json
{
  "version": "1.1.0",
  "changelog": "What changed in this release",
  "migrationScript": "migrate.js"
}
```

- `version`: New application version (updates package.json)
- `changelog`: Description of changes
- `migrationScript`: Optional path to migration script (relative to archive root)

## GitHub Distribution (online updates)

Releases are published on GitHub (`Kevindu2025/ip-manager` by default) and the
server polls them on a schedule:

| Env var                       | Default                  | Meaning                                             |
| ----------------------------- | ------------------------ | --------------------------------------------------- |
| `UPDATE_GITHUB_REPO`          | `Kevindu2025/ip-manager` | `owner/repo` to poll                                |
| `UPDATE_CHECK_INTERVAL_HOURS` | `6`                      | Poll interval (first check runs at boot)            |
| `UPDATE_CHECK_ENABLED`        | `true`                   | Set `false` to disable the scheduler                |
| `UPDATE_CHANNEL`              | `stable`                 | `prerelease` also accepts prereleases               |
| `GITHUB_TOKEN`                | —                        | Optional, raises the API rate limit / private repos |

Endpoints:

- `GET /api/v1/update/github` — last known release state (no network call)
- `POST /api/v1/update/github/check` — force a fresh check (sudo)
- `POST /api/v1/update/github/apply` — download the newest `ip-manager-update-*.tgz`
  asset, verify the GitHub SHA-256 digest **and** the embedded v2 signature, then apply and restart (sudo)

Release asset naming is what selects the package: the updater prefers
`ip-manager-update-<version>-*-signed.tgz`. Build one with
`node scripts/build-update.js` (it signs at L2 and names it
`ip-manager-update-<package.json version>-L2-signed.tgz`).
Releases without a signed tgz are reported but cannot be applied in-app — install
the `.deb` instead.

## Update Process

1. **Upload / download**: A signed `.tgz` is uploaded via the system update page, or fetched from the GitHub release
2. **Extraction**: Archive is extracted to a temporary directory
3. **Signature**: the embedded `plugin.sig.json` must be manifest v2 and verify at L2 (the hash list is signed), otherwise the package is rejected before anything is written
4. **Validation**: `update.json` is validated
5. **Migration**: If `migrationScript` is specified, it is executed via `child_process.fork` and the system waits for completion
6. **File Copy**: All files from the `files/` directory are copied to the application root (`D:\tmp\ip-manager`), preserving directory structure
7. **Version Update**: `package.json` version is updated
8. **Restart**: After a 1-second delay, a new process is spawned and the old process exits

## Migration Script

The migration script is a Node.js file executed via `child_process.fork`. It receives no arguments but inherits the environment variables.

Example `migrate.js`:

```js
const { Pool } = require('pg');

async function migrate() {
  const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432'),
    database: process.env.DB_NAME || 'ip_manager',
    user: process.env.DB_USER || 'ipmanager',
    password: process.env.DB_PASSWORD || 'ipmanager_secret',
  });

  await pool.query(`
    ALTER TABLE hosts ADD COLUMN IF NOT EXISTS new_column TEXT;
  `);

  console.log('Migration completed');
  await pool.end();
}

migrate()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
```

## Creating an Update Package

```bash
# Build the application
npm run build

# Create update directory structure
mkdir -p update-v1.1.0/files
mkdir -p update-v1.1.0/files/dist/server
mkdir -p update-v1.1.0/files/dist/client

# Copy built files
cp -r dist/server/* update-v1.1.0/files/dist/server/
cp -r dist/client/* update-v1.1.0/files/dist/client/

# Create update.json
cat > update-v1.1.0/update.json <<EOF
{
  "version": "1.1.0",
  "changelog": "Bug fixes and performance improvements",
  "migrationScript": "migrate.js"
}
EOF

# Package
cd update-v1.1.0
tar -czf ../update-v1.1.0.tar.gz .
```

## API Endpoints

- `GET /api/v1/update/version` — Get current application version
- `POST /api/v1/update/upload` — Upload and apply update (multipart)

## Restart Mechanism

The restart uses `child_process.spawn` with `detached: true` to ensure the new process survives the old process exit:

```js
setTimeout(() => {
  spawn(process.argv[0], process.argv.slice(1), {
    cwd: process.cwd(),
    stdio: 'inherit',
    detached: true,
  });
  process.exit(0);
}, 1000);
```

The frontend auto-redirects to the root page after 3 seconds to allow for the restart.
