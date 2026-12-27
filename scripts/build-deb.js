/**
 * Build a Debian package (.deb) for IP-Manager.
 *
 * FHS layout:
 *   /usr/share/ip-manager/    — application files
 *   /etc/ip-manager/          — configuration (conffiles)
 *   /var/lib/ip-manager/      — runtime data (uploads, file_images)
 *   /var/log/ip-manager/      — application logs
 *   /usr/bin/                 — CLI wrappers
 *   /lib/systemd/system/      — systemd service units
 *
 * Usage:  node scripts/build-deb.js
 * Output: pkg/ip-manager_<version>_amd64.deb
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG_DIR = path.join(ROOT, 'pkg');
const DEB_DIR = path.join(PKG_DIR, '_deb');
const DEBIAN = path.join(DEB_DIR, 'DEBIAN');
const SHARE = path.join(DEB_DIR, 'usr', 'share', 'ip-manager');
const ETC = path.join(DEB_DIR, 'etc', 'ip-manager');
const KEYS = path.join(ETC, '.keys');
const SYSTEMD = path.join(DEB_DIR, 'lib', 'systemd', 'system');
const BIN = path.join(DEB_DIR, 'usr', 'bin');
const DOC = path.join(DEB_DIR, 'usr', 'share', 'doc', 'ip-manager');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
const VER = process.env.IPM_DEB_VERSION || pkg.version || '1.0.0';
const ARCH = 'amd64';
const DEB_DEPENDS =
  process.env.IPM_DEB_DEPENDS ||
  'docker-ce (>= 20.10) | docker.io (>= 20.10), nodejs (>= 20.19.0), npm, postgresql (>= 13), postgresql-client (>= 13), openssl, tar, adduser, dpkg-dev, build-essential';

const mkdir = (p) => {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
};
// 写入前统一换行为 LF —— Windows 工作区里 CRLF 文本一旦进入 deb,
// 公钥/脚本/清单在 Linux 端校验就会失败(首次安装看似正常、签名校验不过)
const write = (p, c) => {
  mkdir(path.dirname(p));
  fs.writeFileSync(p, String(c).replace(/\r\n/g, '\n'), 'utf-8');
};
// 二进制安全的文本拷贝: 拷贝后强制把 CRLF 规范成 LF(用于公钥等校验敏感文件)
const copyTextSafe = (src, dst) => {
  mkdir(path.dirname(dst));
  const buf = fs.readFileSync(src);
  fs.writeFileSync(dst, Buffer.from(buf.toString('utf-8').replace(/\r\n/g, '\n'), 'utf-8'));
};
const copy = (src, dst) => {
  mkdir(path.dirname(dst));
  fs.copyFileSync(src, dst);
};
const chmod = (p, m) => {
  fs.chmodSync(p, m);
};

function copyDir(src, dst, filter = () => true) {
  if (!fs.existsSync(src)) return;
  mkdir(dst);
  // Skip noise: .git, node_modules, obj, bin, publish output, signing tools
  const skip = (name) =>
    [
      '.git',
      'node_modules',
      'obj',
      'bin',
      'publish-x86',
      'signing-server',
      'signing-worker',
      '.vscode',
      '.bak',
    ].includes(name) || name.endsWith('.bak');
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (!filter(s, e)) continue;
    e.isDirectory() ? copyDir(s, d, filter) : fs.copyFileSync(s, d);
  }
}

console.log(`\n=== Building .deb  (v${VER}) ===`);

// ---- scratch ----
if (fs.existsSync(DEB_DIR)) fs.rmSync(DEB_DIR, { recursive: true, force: true });
mkdir(DEBIAN);
mkdir(SHARE);
mkdir(ETC);
mkdir(KEYS);
mkdir(SYSTEMD);
mkdir(BIN);
mkdir(DOC);

// ================================================================
//  DEBIAN/control
// ================================================================
write(
  path.join(DEBIAN, 'control'),
  [
    'Package: ip-manager',
    `Version: ${VER}`,
    'Section: net',
    'Priority: optional',
    `Architecture: ${ARCH}`,
    `Depends: ${DEB_DEPENDS}`,
    'Maintainer: Kevin Du <kevindu2025@users.noreply.github.com>',
    'Homepage: https://github.com/Kevindu2025/ip-manager',
    'License: GPL-3.0+',
    'Description: IP-Manager - internal network asset and file management platform',
    ' Self-hosted web platform for managing internal network assets and',
    ' encrypted file sharing, featuring Fluent Design 2 dual front-ends.',
    ' .',
    ' Main features:',
    '   * Host inventory with ping / TCP / SSH / VNC / WebUI reachability checks',
    '   * Interactive SSH web terminal (xterm.js + WebSocket, dangerous-command',
    '     guard) and VNC browser viewer per host',
    '   * Encrypted (AES-256-GCM) file upload, download, sharing and versioning',
    '   * Folder packaging download (.tar), SHA-256 verification, one-time direct',
    '     download links with expiry',
    '   * Online preview for images / video / audio / PDF / text / code',
    '   * ONLYOFFICE Document Server integration for office document editing',
    '   * API tokens with permission levels, disable and revocation',
    '   * Per-user SSH authentication mode and host visibility control',
    '   * Plugin system with signed packages (L3) and embedded plugin frontends',
    '   * Operation audit logs, user management with role-based access',
    '   * System update channel with signed update archives (L2)',
    ' .',
    ' Ships the compiled server (Node.js/Express/TypeScript), two web clients',
    ' (React UI and Vue 3 Fluent UI), the admin console, systemd units and the',
    ' full source code of both front-ends. First install interactively asks for',
    ' the service port and PostgreSQL connection settings (debconf), writes',
    ' /etc/ip-manager/.env, bootstraps the database and starts the services.',
  ].join('\n') + '\n',
);

// ================================================================
//  DEBIAN/conffiles
// ================================================================
write(path.join(DEBIAN, 'conffiles'), '/etc/ip-manager/.env\n/etc/ip-manager/.keys/signing-key.pub\n');

// ================================================================
//  DEBIAN/templates — debconf 交互问题
// ================================================================
write(
  path.join(DEBIAN, 'templates'),
  [
    'Template: ipm/server_port',
    'Type: string',
    'Default: 3000',
    'Description: Web 服务监听端口:',
    ' IP-Manager 主服务(HTTP, 同时提供 Web UI 与 API)监听的 TCP 端口。',
    '',
    'Template: ipm/db_host',
    'Type: string',
    'Default: localhost',
    'Description: PostgreSQL 主机地址:',
    '',
    'Template: ipm/db_port',
    'Type: string',
    'Default: 5432',
    'Description: PostgreSQL 端口:',
    '',
    'Template: ipm/db_name',
    'Type: string',
    'Default: ip_manager',
    'Description: 数据库名称:',
    ' 若数据库不存在, postinst 会自动创建用户与数据库并导入 schema。',
    '',
    'Template: ipm/db_user',
    'Type: string',
    'Default: ip_manager',
    'Description: 数据库用户名:',
    '',
    'Template: ipm/db_password',
    'Type: password',
    'Description: 数据库密码:',
    '',
  ].join('\n') + '\n',
);

// ================================================================
//  default .env  (placed at /etc/ip-manager/ so dpkg-deb finds it)
// ================================================================
write(
  path.join(ETC, '.env'),
  [
    '# IP-Manager configuration  (conffile — preserved on upgrade)',
    'DB_HOST=localhost',
    'DB_PORT=5432',
    'DB_NAME=ip_manager',
    'DB_USER=ip_manager',
    'DB_PASSWORD=changeme',
    'SERVER_PORT=3000',
    'CONSOLE_PORT=3001',
    'UPLOAD_DIR=/var/lib/ip-manager/uploads',
    '# LIBRETRANSLATE_URL=https://libretranslate.com',
    '# LIBRETRANSLATE_API_KEY=',
    '',
    '# Docker dependency management (plugin deps install via Docker containers)',
    'DEP_MANAGER=docker',
    'DOCKER_NODE_IMAGE=node:18-alpine',
    'DOCKER_DEB_IMAGE=debian:bookworm-slim',
    'DOCKER_HOST=unix:///var/run/docker.sock',
    '',
    '# Multi-layer integrity verification',
    '# strict mode: refuse to start if manifest missing or files tampered',
    '# periodic mode: re-hash files every IPM_INTEGRITY_INTERVAL_MS ms',
    'IPM_INTEGRITY_STRICT=true',
    'IPM_PERIODIC_INTEGRITY=false',
    'IPM_INTEGRITY_INTERVAL_MS=300000',
  ].join('\n') + '\n',
);

// Copy public key into deb (for plugin/update verification)
// 使用文本安全拷贝: 公钥若带 CRLF, Linux 端签名校验将失败
copyTextSafe(path.join(ROOT, '.keys', 'signing-key.pub'), path.join(KEYS, 'signing-key.pub'));

// ================================================================
//  DEBIAN/preinst — stop old service, remove old user
// ================================================================
write(
  path.join(DEBIAN, 'preinst'),
  `#!/bin/bash
set -e

# Stop any running instance
for svc in ip-manager ip-manager-console; do
  if systemctl is-active --quiet "$svc" 2>/dev/null; then
    systemctl stop "$svc"
  fi
done

# On first install, create system user
if [ "$1" = "install" ] || [ "$1" = "upgrade" ]; then
  if ! getent passwd ip-manager >/dev/null 2>&1; then
    adduser --system --group --no-create-home --home /usr/share/ip-manager ip-manager
  fi
fi
`,
);
chmod(path.join(DEBIAN, 'preinst'), '755');

// ================================================================
//  DEBIAN/postinst — install deps, configure, start
// ================================================================
write(
  path.join(DEBIAN, 'postinst'),
  `#!/bin/bash
set -e

APP_DIR="/usr/share/ip-manager"
CONF_DIR="/etc/ip-manager"
DATA_DIR="/var/lib/ip-manager"
LOG_DIR="/var/log/ip-manager"

# ---- 交互式配置 (debconf): 仅首次安装时询问并写入; 升级保留现有配置 ----
if [ "$1" = "configure" ] && [ -z "$2" ]; then
  if [ -f /usr/share/debconf/confmodule ] && [ "$DEBIAN_FRONTEND" != "noninteractive" ]; then
    . /usr/share/debconf/confmodule
    db_input medium ipm/server_port || true
    db_input medium ipm/db_host    || true
    db_input medium ipm/db_port    || true
    db_input medium ipm/db_name    || true
    db_input medium ipm/db_user    || true
    db_input medium ipm/db_password || true
    db_go || true
    P_PORT=3000; P_DBH=localhost; P_DBP=5432; P_DBN=ip_manager; P_DBUSER=ip_manager; P_PASS=''
    db_get ipm/server_port && [ -n "$RET" ] && P_PORT=$RET || true
    db_get ipm/db_host    && [ -n "$RET" ] && P_DBH=$RET   || true
    db_get ipm/db_port    && [ -n "$RET" ] && P_DBP=$RET   || true
    db_get ipm/db_name    && [ -n "$RET" ] && P_DBN=$RET   || true
    db_get ipm/db_user    && [ -n "$RET" ] && P_DBUSER=$RET || true
    db_get ipm/db_password && P_PASS=$RET || true
    sed -i \\
      -e "s|^SERVER_PORT=.*|SERVER_PORT=\$P_PORT|" \\
      -e "s|^DB_HOST=.*|DB_HOST=\$P_DBH|" \\
      -e "s|^DB_PORT=.*|DB_PORT=\$P_DBP|" \\
      -e "s|^DB_NAME=.*|DB_NAME=\$P_DBN|" \\
      -e "s|^DB_USER=.*|DB_USER=\$P_DBUSER|" \\
      -e "s|^DB_PASSWORD=.*|DB_PASSWORD=\$P_PASS|" \\
      "$CONF_DIR/.env"
  fi
fi

# ---- log helper with timestamp ----
log_step() { echo "  ├─ [$((++STEP))/$TOTAL] $1"; }

STEP=0; TOTAL=12

# ---- data & log dirs ----
log_step "creating data & log directories..."
mkdir -p "$DATA_DIR/uploads" "$DATA_DIR/file_images" "$LOG_DIR"

# ---- signing keys ----
# The .pub shipped with this deb is the maintainer's verification key.
# NEVER generate a new keypair here: that would break the signature chain
# for every signed artifact (update archives, plugin packages), which are
# signed with the maintainer's private key.
log_step "checking signing keys..."
mkdir -p "$CONF_DIR/.keys"
if [ ! -f "$CONF_DIR/.keys/signing-key.pub" ]; then
  cp -n "$APP_DIR/.keys/signing-key.pub" "$CONF_DIR/.keys/signing-key.pub" 2>/dev/null || true
fi
chmod 640 "$CONF_DIR/.keys/signing-key.pub" 2>/dev/null || true
if [ -f "$CONF_DIR/.keys/signing-key.pem" ]; then
  echo "  │   └→ NOTE: local signing key exists — dev-signed updates/plugins will NOT verify;"
  echo "  │        remove it to use the maintainer key: rm /etc/ip-manager/.keys/signing-key.pem"
else
  echo "  │   └→ verification public key in place"
fi

# ---- symlink config & keys into app dir ----
log_step "linking configuration..."
ln -sfn "$CONF_DIR/.env"    "$APP_DIR/.env"
ln -sfn "$CONF_DIR/.keys"   "$APP_DIR/.keys"

# ---- npm install (always run on install/upgrade) ----
log_step "installing all dependencies (including devDeps for build)..."

cd "$APP_DIR"
rm -rf node_modules
echo "  │   ┌─────────────────────────────────────────────"
echo "  │   │ npm install output (may take 30-90 seconds):"
echo "  │   └─────────────────────────────────────────────"
if npm install --legacy-peer-deps --no-audit --no-fund --include=optional 2>&1; then
  echo "  │   └→ ✓ npm install complete"
else
  echo "  │   └→ ⚠ npm install failed (no network?)"
  echo "  │        Run manually: cd /usr/share/ip-manager && sudo npm install --legacy-peer-deps"
fi

# ---- build from source (this is a pure-source deb) ----
log_step "compiling TypeScript + Vite client..."
if [ ! -f "$APP_DIR/dist/server/server.js" ] || [ ! -f "$APP_DIR/dist/client/index.html" ]; then
  if npx --yes tsc -p tsconfig.server.json 2>&1 && npx --yes vite build 2>&1; then
    echo "  │   └→ ✓ build OK"
  else
    echo "  │   └→ ⚠ build failed — server will not start"
  fi
else
  echo "  │   └→ pre-built dist exists, skipping build"
fi

# ---- integrity manifest (multi-layer verification) ----
# Re-sign ONLY if the maintainer private key is present (e.g. imported by the
# admin); otherwise keep the pre-signed manifest that shipped with the deb.
log_step "generating integrity manifest (multi-layer verification)..."
if [ -f "$APP_DIR/.keys/signing-key.pem" ] && [ -f "$APP_DIR/scripts/sign-dist.js" ]; then
  if node "$APP_DIR/scripts/sign-dist.js" 2>&1; then
    echo "  │   └→ ✓ INTEGRITY-MANIFEST.json written"
    node "$APP_DIR/scripts/sign-dist.js" --verify 2>&1 | sed 's/^/  │     /'
  else
    echo "  │   └→ ⚠ manifest generation failed"
  fi
else
  echo "  │   └→ skip re-sign (no private key — keeping shipped manifest)"
fi

# ---- re-sign bundled plugins (only if the private key is present) ----
if [ -f "$APP_DIR/.keys/signing-key.pem" ] && [ -f "$APP_DIR/scripts/sign-plugins-inplace.js" ]; then
  log_step "re-signing bundled plugins (local key)..."
  for p in "$APP_DIR"/plugins/*/; do
    if [ -d "$p" ]; then
      node "$APP_DIR/scripts/sign-plugins-inplace.js" "$(basename "$p")" 2>&1 | sed 's/^/  │     /'
    fi
  done
else
  echo "  │   └→ skip plugin re-sign (no private key — keeping shipped signatures)"
fi

# ---- prune production-only ----
log_step "pruning production dependencies..."
npm prune --production 2>/dev/null || true

# ---- migrate old files from default upload dir to DATA_DIR ----
if [ -d "$APP_DIR/uploads" ] && [ "$(ls -A "$APP_DIR/uploads" 2>/dev/null)" ]; then
  echo "  → migrating uploaded files to $DATA_DIR/uploads..."
  mv "$APP_DIR/uploads"/* "$DATA_DIR/uploads/" 2>/dev/null || true
  rm -rf "$APP_DIR/uploads"
fi

# ---- database bootstrap ----
log_step "bootstrapping database (user + schema)..."
su - postgres -c "psql -tc \\"SELECT 1 FROM pg_roles WHERE rolname='ip_manager'\\" | grep -q 1 || psql -c \\"CREATE USER ip_manager WITH PASSWORD 'changeme';\\"" 2>/dev/null || true
su - postgres -c "psql -tc \\"SELECT 1 FROM pg_database WHERE datname='ip_manager'\\" | grep -q 1 || psql -c \\"CREATE DATABASE ip_manager OWNER ip_manager;\\"" 2>/dev/null || true
su - postgres -c "psql -c \\"GRANT ALL PRIVILEGES ON DATABASE ip_manager TO ip_manager;\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -f $APP_DIR/scripts/schema.sql" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"CREATE TABLE IF NOT EXISTS users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), username VARCHAR(100) UNIQUE NOT NULL, password_hash TEXT NOT NULL, role VARCHAR(20) NOT NULL DEFAULT 'user', display_name VARCHAR(200), email VARCHAR(200), is_active BOOLEAN DEFAULT true, last_login_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"CREATE TABLE IF NOT EXISTS sessions (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, token VARCHAR(128) UNIQUE NOT NULL, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"CREATE TABLE IF NOT EXISTS login_attempts (id SERIAL PRIMARY KEY, client_ip VARCHAR(45) NOT NULL UNIQUE, attempt_count INTEGER NOT NULL DEFAULT 1, locked_until TIMESTAMPTZ, last_attempt_at TIMESTAMPTZ DEFAULT NOW(), created_at TIMESTAMPTZ DEFAULT NOW())\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"CREATE TABLE IF NOT EXISTS api_tokens (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name VARCHAR(100) UNIQUE NOT NULL, description TEXT, token VARCHAR(128) UNIQUE NOT NULL, token_prefix VARCHAR(20), permissions JSONB DEFAULT '[\"read\"]', last_used_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, never_expires BOOLEAN DEFAULT false, is_active BOOLEAN DEFAULT true, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS description TEXT\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS never_expires BOOLEAN DEFAULT false\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS token_prefix VARCHAR(20)\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"UPDATE api_tokens SET token_prefix = LEFT(token, 12) WHERE token_prefix IS NULL\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"CREATE TABLE IF NOT EXISTS host_metrics_cache (host_id UUID PRIMARY KEY REFERENCES hosts(id) ON DELETE CASCADE, cpu REAL, memory REAL, disk REAL, net_rx BIGINT, net_tx BIGINT, checked_at TIMESTAMPTZ, updated_at TIMESTAMPTZ DEFAULT NOW())\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"CREATE TABLE IF NOT EXISTS plugins (name TEXT PRIMARY KEY, display_name TEXT NOT NULL, version TEXT NOT NULL, description TEXT, menu_label TEXT, menu_icon TEXT, menu_path TEXT, menu_order INTEGER DEFAULT 100, enabled BOOLEAN DEFAULT true, settings JSONB DEFAULT '{}', installed_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE plugins ADD COLUMN IF NOT EXISTS description TEXT\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE plugins ADD COLUMN IF NOT EXISTS menu_label TEXT\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE plugins ADD COLUMN IF NOT EXISTS menu_icon TEXT\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE plugins ADD COLUMN IF NOT EXISTS menu_path TEXT\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"ALTER TABLE plugins ADD COLUMN IF NOT EXISTS menu_order INTEGER DEFAULT 100\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ip_manager;\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\"GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ip_manager;\\"" 2>/dev/null || true
# Tables are created by the postgres superuser; transfer ownership so the app
# user can run additive runtime migrations (ALTER TABLE needs ownership).
su - postgres -c "psql -d ip_manager -c \\\"DO \\\$\\\$ DECLARE t TEXT; BEGIN FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP EXECUTE format('ALTER TABLE %I OWNER TO ip_manager', t); END LOOP; END \\\$\\\$;\\\"" 2>/dev/null || true
su - postgres -c "psql -d ip_manager -c \\\"DO \\\$\\\$ DECLARE s TEXT; BEGIN FOR s IN SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema='public' LOOP EXECUTE format('ALTER SEQUENCE %I OWNER TO ip_manager', s); END LOOP; END \\\$\\\$;\\\"" 2>/dev/null || true
echo "  │   └→ table ownership transferred to ip_manager"
echo "  │   (admin password randomly generated on first server start)"

# Plugins are installed via Web UI: 系统管理 → 插件 → 上传

# ---- docker integration ----
log_step "configuring Docker for plugin dependency management..."
usermod -aG docker ip-manager 2>/dev/null || true
echo "  │   └→ ip-manager user added to docker group"
# Async pull base images
(docker pull node:18-alpine 2>/dev/null; docker pull debian:bookworm-slim 2>/dev/null) &
echo "  │   └→ pulling node:18-alpine + debian:bookworm-slim (background)"
# Register Docker env
DOCKER_ENV="$CONF_DIR/docker.env"
cat > "$DOCKER_ENV" << EOF
# Docker dependency management
DEP_MANAGER=docker
DOCKER_NODE_IMAGE=node:18-alpine
DOCKER_DEB_IMAGE=debian:bookworm-slim
DOCKER_HOST=unix:///var/run/docker.sock
EOF
chown ip-manager:ip-manager "$DOCKER_ENV"
chmod 640 "$DOCKER_ENV"

# ---- systemd ----
log_step "registering systemd services..."
systemctl daemon-reload
systemctl enable ip-manager ip-manager-console
systemctl start ip-manager ip-manager-console

# ---- set ownership (must be after npm install & db bootstrap) ----
log_step "setting file ownership..."
chown -R ip-manager:ip-manager "$APP_DIR" "$DATA_DIR" "$LOG_DIR" "$CONF_DIR/.keys" "$CONF_DIR/.env"

# ---- print usage guide ----
echo ""
echo "╔═══════════════════════════════════════════════════════════════╗"
echo "║              IP-Manager  安装完成                             ║"
echo "╠═══════════════════════════════════════════════════════════════╣"
echo "║                                                               ║"
echo "║  Web UI   : http://\$(hostname -I 2>/dev/null | awk '{print \$1}'):3000"
echo "║  管理控制台 : http://127.0.0.1:3001  (本机专用)                ║"
echo "║                                                               ║"
echo "║  用户名 : admin                                                ║"
echo "║  密码   : 首次启动时自动生成（见日志）                         ║"
echo "║                                                               ║"
echo "║  配置文件 : /etc/ip-manager/.env                               ║"
echo "║  数据目录 : /var/lib/ip-manager/                               ║"
echo "║  日志目录 : /var/log/ip-manager/                               ║"
echo "║                                                               ║"
echo "║  常用命令:                                                     ║"
echo "║    systemctl status ip-manager        — 查看主服务状态         ║"
echo "║    journalctl -u ip-manager -n 50     — 查看最近 50 条日志     ║"
echo "║    ip-manager-console                 — 管理控制台             ║"
echo "║                                                               ║"
echo "╚═══════════════════════════════════════════════════════════════╝"
`,
);
chmod(path.join(DEBIAN, 'postinst'), '755');

// ================================================================
//  DEBIAN/prerm — stop before removal
// ================================================================
write(
  path.join(DEBIAN, 'prerm'),
  `#!/bin/bash
set -e
for svc in ip-manager ip-manager-console; do
  if systemctl is-active --quiet "$svc" 2>/dev/null; then
    systemctl stop "$svc"
  fi
done
`,
);
chmod(path.join(DEBIAN, 'prerm'), '755');

// ================================================================
//  DEBIAN/postrm — cleanup on purge
// ================================================================
write(
  path.join(DEBIAN, 'postrm'),
  `#!/bin/bash
set -e
if [ "$1" = "purge" ]; then
  rm -rf /var/lib/ip-manager /var/log/ip-manager
  userdel -r ip-manager 2>/dev/null || true
  groupdel ip-manager 2>/dev/null || true
fi
systemctl daemon-reload 2>/dev/null || true
`,
);
chmod(path.join(DEBIAN, 'postrm'), '755');

// ================================================================
//  systemd — ip-manager.service
// ================================================================
write(
  path.join(SYSTEMD, 'ip-manager.service'),
  [
    '[Unit]',
    'Description=IP-Manager Main Service (multi-layer integrity)',
    'Documentation=https://github.com/Kevindu2025/ip-manager',
    'After=network.target postgresql.service',
    'Wants=postgresql.service',
    '',
    '[Service]',
    'Type=simple',
    'User=ip-manager',
    'Group=ip-manager',
    'WorkingDirectory=/usr/share/ip-manager',
    'ExecStart=/usr/bin/node /usr/share/ip-manager/dist/server/server.js',
    'Restart=always',
    'RestartSec=5',
    'Environment=NODE_ENV=production',
    'Environment=IPM_INTEGRITY_STRICT=true',
    'Environment=IPM_PERIODIC_INTEGRITY=false',
    'EnvironmentFile=-/etc/ip-manager/.env',
    'StandardOutput=append:/var/log/ip-manager/ip-manager.log',
    'StandardError=append:/var/log/ip-manager/ip-manager-error.log',
    'LimitNOFILE=65536',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
  ].join('\n') + '\n',
);

// ================================================================
//  systemd — ip-manager-console.service
// ================================================================
write(
  path.join(SYSTEMD, 'ip-manager-console.service'),
  [
    '[Unit]',
    'Description=IP-Manager Admin Console (localhost only)',
    'Documentation=https://github.com/Kevindu2025/ip-manager',
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    'User=ip-manager',
    'Group=ip-manager',
    'WorkingDirectory=/usr/share/ip-manager',
    'ExecStart=/usr/bin/node /usr/share/ip-manager/dist/server/console.js',
    'Restart=always',
    'RestartSec=5',
    'Environment=NODE_ENV=production',
    'EnvironmentFile=-/etc/ip-manager/.env',
    'StandardOutput=append:/var/log/ip-manager/ip-manager-console.log',
    'StandardError=append:/var/log/ip-manager/ip-manager-console-error.log',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
  ].join('\n'),
);

// ================================================================
//  /usr/bin/ip-manager CLI wrappers
// ================================================================
write(
  path.join(BIN, 'ip-manager'),
  `#!/bin/bash
exec /usr/bin/node /usr/share/ip-manager/dist/server/server.js "$@"
`,
);
chmod(path.join(BIN, 'ip-manager'), '755');

write(
  path.join(BIN, 'ip-manager-console'),
  `#!/bin/bash
exec /usr/bin/node /usr/share/ip-manager/dist/server/console.js "$@"
`,
);
chmod(path.join(BIN, 'ip-manager-console'), '755');

// ================================================================
//  Copy compiled application  (/usr/share/ip-manager/)
// ================================================================
console.log('  → copying dist...');
copyDir(path.join(ROOT, 'dist'), path.join(SHARE, 'dist'));

console.log('  → copying package.json...');
copy(path.join(ROOT, 'package.json'), path.join(SHARE, 'package.json'));

console.log('  → copying scripts (filtering SignTool + obj/bin)...');
copyDir(path.join(ROOT, 'scripts'), path.join(SHARE, 'scripts'), (src) => {
  const n = path.basename(src);
  return !['SignTool', 'build-deb.js'].includes(n);
});

// Copy schema.sql for database bootstrap
// Copy plugins — the standard deb ships WITHOUT bundled plugins;
// they are installed at runtime via Web UI (系统管理 → 插件 → 上传).
// Set INCLUDE_PLUGINS=1 to bundle them (legacy behavior).
const INCLUDE_PLUGINS = process.env.INCLUDE_PLUGINS === '1';
if (INCLUDE_PLUGINS) {
  console.log('  → copying plugins...');
  copyDir(path.join(ROOT, 'plugins'), path.join(SHARE, 'plugins'));
} else {
  console.log('  → plugins skipped (standard deb ships without plugins; INCLUDE_PLUGINS=1 to bundle)');
}

console.log('  → copying schema.sql...');
copy(path.join(ROOT, 'src', 'server', 'schema.sql'), path.join(SHARE, 'scripts', 'schema.sql'));

// Copy integrity manifest into dist/ (if generated) — for verify-on-startup
const manifestSrc = path.join(ROOT, 'dist', 'INTEGRITY-MANIFEST.json');
if (fs.existsSync(manifestSrc)) {
  copy(manifestSrc, path.join(SHARE, 'dist', 'INTEGRITY-MANIFEST.json'));
  console.log('  → copying integrity manifest');
}

// Copy TypeScript source (so postinst can rebuild / verify / run tsc to regenerate integrity manifest)
console.log('  → copying src/ (TypeScript source)');
copyDir(path.join(ROOT, 'src'), path.join(SHARE, 'src'));

// Copy root config files (needed for build)
const rootFiles = [
  'tsconfig.json',
  'tsconfig.server.json',
  'tsconfig.client.json',
  'vite.config.ts',
  '.gitignore',
  'docker-compose.yml',
  'install.sh',
];
for (const f of rootFiles) {
  const src = path.join(ROOT, f);
  if (fs.existsSync(src)) copy(src, path.join(SHARE, f));
}

// ---- node_modules — NOT bundled, installed via postinst ----

// ================================================================
//  Debian packaging extras  (/usr/share/doc/ip-manager/)
// ================================================================
copy(path.join(ROOT, 'README.md'), path.join(DOC, 'README.md'));

write(
  path.join(DOC, 'copyright'),
  [
    'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/',
    'Upstream-Name: ip-manager',
    'Upstream-Contact: Kevin Du <kevindu2025@users.noreply.github.com>',
    'Source: https://github.com/Kevindu2025/ip-manager',
    '',
    'Files: *',
    'Copyright: 2026 Kevin Du',
    'License: GPL-3.0+',
    ' This program is free software: you can redistribute it and/or modify',
    ' it under the terms of the GNU General Public License as published by',
    ' the Free Software Foundation, either version 3 of the License, or',
    ' (at your option) any later version.',
    ' .',
    ' This program is distributed in the hope that it will be useful,',
    ' but WITHOUT ANY WARRANTY; without even the implied warranty of',
    ' MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the',
    ' GNU General Public License for more details.',
    ' .',
    ' The complete text of the GNU General Public License version 3',
    ' is available at /usr/share/common-licenses/GPL-3 and in',
    '/usr/share/doc/ip-manager/LICENSE on this system.',
  ].join('\n'),
);

// 完整 GPL-3.0 许可证文本
const licenseSrc = path.join(ROOT, 'LICENSE');
if (fs.existsSync(licenseSrc)) {
  copyTextSafe(licenseSrc, path.join(DOC, 'LICENSE'));
}

write(
  path.join(DOC, 'changelog'),
  [
    'ip-manager (' + VER + ') stable; urgency=medium',
    '',
    '  * Initial Debian package.',
    '',
    ' -- Kevin Du <kevindu2025@users.noreply.github.com>  ' + new Date().toUTCString(),
    '',
  ].join('\n'),
);

write(path.join(DOC, 'changelog.Debian.gz'), 'placeholder — gzip on build\n');

// ================================================================
//  Real gzip for changelog.Debian.gz (Debian policy: must be gzipped)
// ================================================================
const changelogDebian = [
  'ip-manager (' + VER + ') stable; urgency=medium',
  '',
  '  * Initial Debian package.',
  '',
  ' -- Kevin Du <kevindu2025@users.noreply.github.com>  ' + new Date().toUTCString(),
  '',
  '',
].join('\n');
const changelogGzPath = path.join(DOC, 'changelog.Debian.gz');
fs.writeFileSync(changelogGzPath, zlib.gzipSync(changelogDebian, { level: 9 }));
console.log('  → changelog.Debian.gz (gzipped)');

// ================================================================
//  DEBIAN/md5sums — standard, generated after all files are staged
// ================================================================
const DEB_CONTENT_ROOTS = ['usr', 'etc', 'lib'];
function buildMd5sums() {
  const lines = [];
  for (const root of DEB_CONTENT_ROOTS) {
    const base = path.join(DEB_DIR, root);
    if (!fs.existsSync(base)) continue;
    (function walk(dir) {
      const rel = path.relative(DEB_DIR, dir);
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        const relPath = rel ? path.join(rel, e.name).replace(/\\/g, '/') : e.name;
        if (e.isDirectory()) {
          walk(full);
        } else if (e.isFile()) {
          const hash = crypto.createHash('md5').update(fs.readFileSync(full)).digest('hex');
          lines.push(`${hash}  ${relPath}`);
        }
      }
    })(base);
  }
  return lines.sort().join('\n') + '\n';
}
{
  const md5 = buildMd5sums();
  write(path.join(DEBIAN, 'md5sums'), md5);
  console.log(`  → md5sums written (${md5.trim().split('\n').length} files)`);
}

// ================================================================
//  Install script (for postinst npm install)
// ================================================================
write(
  path.join(SHARE, 'install-deps.sh'),
  `#!/bin/bash
cd "$(dirname "$0")"
npm install --production --no-audit --no-fund
echo "dependencies installed"
`,
);
chmod(path.join(SHARE, 'install-deps.sh'), '755');

// ================================================================
//  Build .deb
// ================================================================
console.log('  → building .deb...');
const debPath = path.join(PKG_DIR, `ip-manager_${VER}_${ARCH}.deb`);

try {
  execSync('dpkg-deb --version', { stdio: 'pipe' });
  execSync(`dpkg-deb --build --root-owner-group "${DEB_DIR}" "${debPath}"`, { stdio: 'inherit' });
  console.log(`  ✓ ${path.basename(debPath)}`);
} catch {
  console.log('  ⚠ dpkg-deb not available — directory ready at:');
  console.log('     pkg/_deb/');
  console.log('  Run on Debian:');
  console.log('     dpkg-deb --build --root-owner-group _deb ip-manager.deb');
}
