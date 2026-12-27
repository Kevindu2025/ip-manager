/**
 * Build a standalone .deb for a single ip-manager plugin.
 *
 * Pure-Node implementation (no dpkg-deb / fpm required), so it runs on any
 * platform that has Node.js. Produces a real Debian binary package:
 *
 *   ar  archive:
 *     debian-binary   (2.0)
 *     control.tar.gz  (control, postinst, prerm, postrm, md5sums)
 *     data.tar.gz     (usr/share/ip-manager/plugins/<name>/*)
 *
 * postinst automatically:
 *   - fixes ownership to ip-manager:ip-manager
 *   - idempotently registers the plugin row in the ip_manager DB (plugins table)
 *   - restarts ip-manager
 *
 * Usage:  node scripts/build-plugin-deb.js <plugins/<name>|pkg/<name>-L3.tgz> [--arch amd64]
 * Output: pkg/<name>_<version>_<arch>.deb
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PKG_DIR = path.join(ROOT, 'pkg');

// ================================================================
//  tiny ustar tar writer (POSIX, no hardlinks / pax extensions)
// ================================================================
function tarHeader(name, size, mode, type) {
  const buf = Buffer.alloc(512);
  const nameBuf = Buffer.from(name, 'utf8');
  nameBuf.copy(buf, 0, 0, Math.min(nameBuf.length, 100));
  buf.write('0000644', 100, 8); // mode field, octal string
  if (mode) buf.write(mode.toString(8).padStart(7, '0'), 100, 7);
  buf.write('0000000', 108, 8); // uid
  buf.write('0000000', 116, 8); // gid
  buf.write(size.toString(8).padStart(11, '0'), 124, 11); // size
  buf.write('00000000000', 136, 12); // mtime
  buf.write('        ', 148, 8); // checksum placeholder
  buf.write(type || '0', 156, 1);
  buf.write('ustar', 257, 5);
  buf.write('00', 262, 2);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  buf.write(sum.toString(8).padStart(6, '0'), 148, 6);
  buf[154] = 0;
  buf[155] = 0x20;
  return buf;
}

function buildTar(entries) {
  // entries: [{name, mode, type:'file'|'dir', data?}]
  const chunks = [];
  for (const e of entries) {
    const data = e.type === 'dir' ? Buffer.alloc(0) : Buffer.from(e.data || '');
    const mode = e.type === 'dir' ? e.mode || 0o755 : e.mode || 0o644;
    chunks.push(tarHeader(e.name, data.length, mode, e.type === 'dir' ? '5' : '0'));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024)); // two zero blocks
  return Buffer.concat(chunks);
}

function gzip(buf) {
  return zlib.gzipSync(buf, { level: 9 });
}

function buildAr(members) {
  // members: [{name, data, mtime}]
  const padNum = (s, w) => (String(s).length >= w ? String(s) : String(s).padStart(w, ' '));
  const chunks = [Buffer.from('!<arch>\n')];
  for (const m of members) {
    const nameBuf = Buffer.from(m.name);
    const header = Buffer.alloc(60);
    nameBuf.copy(header, 0, 0, Math.min(nameBuf.length, 16));
    header.write(padNum(m.mtime || Math.floor(Date.now() / 1000), 12), 16, 12);
    header.write(padNum(0, 6), 28, 6);
    header.write(padNum(0, 6), 34, 6);
    header.write(padNum(100644, 8), 40, 8);
    header.write(padNum(m.data.length, 10), 48, 10);
    header.write('`\n', 58, 2);
    chunks.push(header);
    chunks.push(m.data);
    if (m.data.length % 2 === 1) chunks.push(Buffer.from('\n'));
  }
  return Buffer.concat(chunks);
}

// ================================================================
//  helpers
// ================================================================
function ensure(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}
function collectFiles(dir, prefix) {
  const out = [];
  const walk = (d, rel) => {
    if (rel) out.push({ name: rel, type: 'dir' });
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const name = (rel ? rel + '/' : '') + e.name;
      if (e.isDirectory()) {
        out.push({ name, type: 'dir' });
        walk(full, name);
      } else if (e.isFile()) {
        out.push({ name, type: 'file', data: fs.readFileSync(full) });
      }
    }
  };
  walk(dir, prefix);
  return out;
}

function shellQuote(s) {
  return "'" + String(s || '').replace(/'/g, "'\\''") + "'";
}

// ================================================================
//  main
// ================================================================
const argPlugin = process.argv[2];
if (!argPlugin) {
  console.error('用法: node scripts/build-plugin-deb.js <插件目录|L3包.tgz> [--arch amd64]');
  process.exit(1);
}
const archArg = process.argv[3] === '--arch' ? process.argv[4] : 'amd64';

// stage plugin dir
let pluginDir, pluginName;
const isTgz = /\.tgz$/.test(argPlugin);
if (isTgz) {
  const { execSync } = require('child_process');
  const tgzPath = path.resolve(argPlugin);
  const stage = path.join(PKG_DIR, '_deb_stage_' + Date.now());
  ensure(stage);
  execSync(`tar -xzf "${tgzPath}" -C "${stage}"`);
  const dirs = fs.readdirSync(stage).filter((n) => fs.statSync(path.join(stage, n)).isDirectory());
  if (dirs.length !== 1) {
    console.error('tgz 必须包含唯一根目录');
    process.exit(1);
  }
  pluginDir = path.join(stage, dirs[0]);
  pluginName = dirs[0];
} else {
  pluginDir = path.resolve(argPlugin);
  pluginName = path.basename(pluginDir);
}

const manifestPath = path.join(pluginDir, 'plugin.json');
if (!fs.existsSync(manifestPath)) {
  console.error('缺少 plugin.json');
  process.exit(1);
}
if (!fs.existsSync(path.join(pluginDir, 'plugin.sig.json'))) {
  console.error('缺少 plugin.sig.json — 请先运行: node scripts/sign-plugin.js ' + pluginName + ' L3');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const ver = manifest.version || '1.0.0';
const displayName = manifest.displayName || pluginName;
const description = (manifest.description || 'ip-manager plugin').slice(0, 200);
const menu = manifest.menuItem || {};

// ---- plugin files (data.tar.gz) ----
const dataEntries = [
  { name: 'usr', type: 'dir' },
  { name: 'usr/share', type: 'dir' },
  { name: 'usr/share/ip-manager', type: 'dir' },
  { name: 'usr/share/ip-manager/plugins', type: 'dir' },
  ...collectFiles(pluginDir, 'usr/share/ip-manager/plugins/' + pluginName),
];
const dataTar = buildTar(dataEntries);
const dataGz = gzip(dataTar);

// ---- control scripts ----
const postinst = `#!/bin/bash
set -e
NAME=${shellQuote(pluginName)}
APP_DIR="/usr/share/ip-manager"
PLUGIN_DIR="$APP_DIR/plugins/$NAME"
CONF_DIR="/etc/ip-manager"

log() { echo "  [plugin-deb] $*"; }

log "plugin: $NAME v${ver}"

# 1) ownership
if id ip-manager >/dev/null 2>&1; then
  chown -R ip-manager:ip-manager "$PLUGIN_DIR"
fi

# 2) idempotent DB registration (plugins table)
if command -v psql >/dev/null 2>&1 && [ -f "$CONF_DIR/.env" ]; then
  DB_NAME=$(grep -E '^DB_NAME=' "$CONF_DIR/.env" | tail -1 | cut -d= -f2-)
  DB_USER=$(grep -E '^DB_USER=' "$CONF_DIR/.env" | tail -1 | cut -d= -f2-)
  DB_PASS=$(grep -E '^DB_PASSWORD=' "$CONF_DIR/.env" | tail -1 | cut -d= -f2-)
  DB_NAME="\${DB_NAME:-ip_manager}"
  DB_USER="\${DB_USER:-ip_manager}"
  if [ -n "$DB_PASS" ]; then
    PGPASSWORD="$DB_PASS" psql -h localhost -U "$DB_USER" -d "$DB_NAME" -q -c "INSERT INTO plugins (name, display_name, version, description, menu_label, menu_icon, menu_path, settings) VALUES (${shellQuote(pluginName)}, ${shellQuote(displayName)}, ${shellQuote(ver)}, ${shellQuote(description)}, ${shellQuote(menu.label || '')}, ${shellQuote(menu.icon || '')}, ${shellQuote(menu.path || '')}, '{}'::jsonb) ON CONFLICT (name) DO UPDATE SET display_name = EXCLUDED.display_name, version = EXCLUDED.version, description = EXCLUDED.description, menu_label = EXCLUDED.menu_label, menu_icon = EXCLUDED.menu_icon, menu_path = EXCLUDED.menu_path, updated_at = NOW()" 2>/dev/null \
      && log "DB row upserted" \
      || log "DB upsert skipped (table missing or creds differ)"
  fi
else
  log "psql/.env not found — DB registration skipped (register via Web UI)"
fi

# 3) restart service
if systemctl list-units --type=service --all 2>/dev/null | grep -q ip-manager.service; then
  systemctl restart ip-manager 2>/dev/null && log "ip-manager restarted" || log "restart failed (service may be stopped)"
fi

log "done"
`;

const prerm = `#!/bin/bash
set -e
if systemctl is-active --quiet ip-manager 2>/dev/null; then
  systemctl stop ip-manager 2>/dev/null || true
fi
`;

const postrm = `#!/bin/bash
set -e
if [ "$1" = "purge" ]; then
  rm -rf "/usr/share/ip-manager/plugins/${pluginName}"
fi
systemctl restart ip-manager 2>/dev/null || true
exit 0
`;

// ---- control.tar.gz ----
const md5 = (() => {
  const lines = [];
  const walk = (list, rel) => {
    for (const e of list) {
      if (e.type === 'dir') continue;
      const name = e.name.replace(/^usr\//, 'usr/');
      lines.push(`${crypto.createHash('md5').update(e.data).digest('hex')}  ${name}`);
    }
  };
  walk(
    dataEntries.filter((e) => e.type === 'file'),
    '',
  );
  return lines.sort().join('\n') + '\n';
})();

const control =
  [
    'Package: ip-manager-plugin-' + pluginName,
    `Version: ${ver}`,
    'Section: admin',
    'Priority: optional',
    `Architecture: ${archArg}`,
    'Suggests: ip-manager',
    'Maintainer: Kevin Du <kevindu2025@users.noreply.github.com>',
    'Homepage: https://github.com/Kevindu2025/ip-manager',
    'Description: ip-manager plugin: ' + displayName,
    ' ' + description,
    ' Installed into /usr/share/ip-manager/plugins/' + pluginName,
    ' postinst registers the plugin in the ip_manager DB and restarts',
    ' the service. Remove with:  sudo apt purge ip-manager-plugin-' + pluginName,
    '',
  ].join('\n') + '\n';

const controlEntries = [
  { name: './control', type: 'file', mode: 0o644, data: control },
  { name: './postinst', type: 'file', mode: 0o755, data: postinst },
  { name: './prerm', type: 'file', mode: 0o755, data: prerm },
  { name: './postrm', type: 'file', mode: 0o755, data: postrm },
  { name: './md5sums', type: 'file', mode: 0o644, data: md5 },
];
const controlTar = buildTar(controlEntries.map((e) => ({ name: e.name.slice(1), type: e.type, data: e.data })));
const controlGz = gzip(controlTar);

// ---- ar archive ----
const ar = buildAr([
  { name: 'debian-binary', data: Buffer.from('2.0\n') },
  { name: 'control.tar.gz', data: controlGz },
  { name: 'data.tar.gz', data: dataGz },
]);

const outName = `ip-manager-plugin-${pluginName}_${ver}_${archArg}.deb`;
const outPath = path.join(PKG_DIR, outName);
ensure(PKG_DIR);
fs.writeFileSync(outPath, ar);
console.log(`✓ ${outName} (${(ar.length / 1024).toFixed(1)} KB)`);
console.log(`  安装:  sudo apt install ./${outName}   (或 dpkg -i ${outName})`);
console.log(`  卸载:  sudo apt purge ip-manager-plugin-${pluginName}`);
