# IP-Manager

Internal network IP management tool with Fluent Design 2 UI.

## Overview

IP-Manager is a web-based platform for managing internal network assets. It provides host inventory tracking, remote access (SSH/VNC/WebUI), encrypted file sharing, plugin extensibility, and real-time resource monitoring - all in a modern Fluent Design 2 interface.

## Features

### Host Management

- Full CRUD with soft delete
- Ping + TCP port connectivity checks (ICMP, SSH, HTTP, VNC)
- Multiple WebUIs and VMs per host with tags
- Status tracking: `online` / `offline` / `unknown`
- Search and tag filtering

### Remote Access

- **SSH Web Terminal** - interactive terminal via `ssh2` + xterm.js with dangerous command blocking (rm -rf, mkfs, dd, and 10 more patterns)
- **VNC Proxy** - WebSocket-based TCP tunnel to VM VNC ports, compatible with noVNC
- **WebUI shortcuts** - direct links to host web interfaces

### Encrypted File Sharing

- AES-256-GCM encryption at rest for all uploaded files
- Optional password protection (PBKDF2 with 100k iterations)
- SHA-256 integrity verification
- One-time download tokens (12h expiry)
- Auto-expiry (default 72h, configurable)
- File preview images (PNG, JPG, GIF, WebP, BMP, SVG)

### Monitoring

- SSH-based CPU/RAM collection via `top` + `free`
- 24-hour trend visualization with Recharts
- 2-minute cache for live metrics

### Authentication

- Three auth methods: API key, session login, API tokens
- Progressive IP-based login lockout
- Rate limiting on login
- User roles: `sudo` (admin) / `user`
- bcrypt password hashing with SHA-256 legacy upgrade

### Plugin System

- Signed `.tar.gz` plugin packages (EC P-384)
- Backend route registration + frontend iframe embedding
- Hot-reload without server restart
- Dynamic sidebar navigation

Most plugins in `plugins/` are deployment-specific. Their manifests and APIs are not part of the stable core API unless documented separately.

#### Included Plugins

| Plugin            | Description                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **utils-toolkit** | Character map, encoding conversion, code signing, self-signed cert generation, AES encrypt/decrypt, base-N calculator (with scientific mode), checksum/hash, translation (LibreTranslate) |
| **web-search**    | Web search proxy (Bing, Google, DuckDuckGo, Baidu, Sogou, 360) with private IP blocking and script stripping                                                                              |

### Self-Update System

- Signed update packages
- Optional DB migration scripts
- Critical file protection
- Automatic restart after update

### Admin Console

- Standalone process on port 3001 (localhost-only)
- Start/stop/restart the main server
- SSL certificate upload
- System status monitoring

## Tech Stack

| Layer                 | Technology                                                                          |
| --------------------- | ----------------------------------------------------------------------------------- |
| Frontend              | React 18, TypeScript, Fluent UI React Components 9, Vite, Recharts, xterm.js, noVNC |
| Experimental frontend | Vue 3, TypeScript, Vue Router, Vite                                                 |
| Backend               | Node.js, Express, TypeScript, ws (WebSocket), ssh2                                  |
| Database              | PostgreSQL 16 (via Docker)                                                          |
| Security              | AES-256-GCM, bcrypt, EC P-384 code signing, PBKDF2                                  |
| Packaging             | .tar.gz (source + dist), .deb (Debian package), code-signed packages                |

## Quick Start

### Prerequisites

- Node.js 18+
- Docker (for PostgreSQL)
- npm

### Setup

```bash
# 1. Start PostgreSQL
docker compose up -d

# 2. Install dependencies
npm install

# 3. Build
npm run build

# 4. Start
npm start
```

The server runs on **http://localhost:3000**.  
The admin console runs on **http://127.0.0.1:3001**.

### Development

```bash
# Start both server (ts-node) and client (Vite dev server with HMR)
npm run dev
```

Client dev server at `http://localhost:5173`, proxies `/api` to port 3000.

## Project Structure

```text
src/
|-- client/              # React client used by root build scripts
|-- server/              # Express and WebSocket backend
`-- shared/              # Shared TypeScript types
plugins/                 # Installed deployment-specific plugins
scripts/                 # Build, signing, update and packaging tools
signing-worker/          # Separate Cloudflare Worker package
docs/                    # Project documentation
docker-compose.yml       # PostgreSQL container
```

## API Endpoints

### Authentication

| Method | Path                  | Description                  |
| ------ | --------------------- | ---------------------------- |
| POST   | `/api/v1/auth/login`  | Login with username/password |
| POST   | `/api/v1/auth/logout` | Logout                       |
| GET    | `/api/v1/users/me`    | Current user info            |

### Hosts

| Method | Path                      | Description             |
| ------ | ------------------------- | ----------------------- |
| GET    | `/api/v1/hosts`           | List hosts              |
| POST   | `/api/v1/hosts`           | Create host             |
| GET    | `/api/v1/hosts/:id`       | Get host                |
| PUT    | `/api/v1/hosts/:id`       | Update host             |
| DELETE | `/api/v1/hosts/:id`       | Delete host (soft)      |
| POST   | `/api/v1/hosts/:id/check` | Check host connectivity |
| GET    | `/api/v1/metrics/:hostId` | Host metrics (24h)      |

### Files

| Method | Path                               | Description                    |
| ------ | ---------------------------------- | ------------------------------ |
| POST   | `/api/v1/files/upload`             | Upload file (encrypted)        |
| GET    | `/api/v1/files`                    | List files                     |
| GET    | `/api/v1/files/download/:token`    | Download with a one-time token |
| POST   | `/api/v1/files/:id/download-token` | Generate download token        |
| DELETE | `/api/v1/files/:id`                | Delete file                    |

### SSH / VNC (WebSocket)

| Path                    | Description              |
| ----------------------- | ------------------------ |
| `/ssh/:hostId`          | Interactive SSH terminal |
| `/vnc/:hostId/:vmIndex` | VNC proxy                |

### Plugins

| Method | Path                              | Description            |
| ------ | --------------------------------- | ---------------------- |
| GET    | `/api/v1/plugins`                 | List plugins           |
| POST   | `/api/v1/plugins/install`         | Install plugin package |
| POST   | `/api/v1/plugins/reload`          | Reload all plugins     |
| POST   | `/api/v1/plugins/:name/update`    | Update plugin package  |
| GET    | `/api/v1/plugins/:name/settings`  | Get plugin settings    |
| POST   | `/api/v1/plugins/:name/settings`  | Update plugin settings |
| POST   | `/api/v1/plugins/:name/uninstall` | Uninstall plugin       |

### Update

| Method | Path                     | Description           |
| ------ | ------------------------ | --------------------- |
| POST   | `/api/v1/update/upload`  | Upload update package |
| GET    | `/api/v1/update/version` | Get current version   |

### Code Signing

| Method | Path                         | Description      |
| ------ | ---------------------------- | ---------------- |
| GET    | `/api/v1/signing/public-key` | Get public key   |
| POST   | `/api/v1/signing/sign`       | Sign data        |
| POST   | `/api/v1/signing/verify`     | Verify signature |

## Packaging

### Source Package

```bash
node scripts/package.js       # Creates pkg/ip-manager-source.tar.gz
```

### Debian Package

```bash
node scripts/build-deb.js     # Creates _deb/ directory
dpkg-deb --build --root-owner-group _deb ip-manager_1.0.0_amd64.deb
```

### Signing

```bash
node scripts/sign-file.js <file> [level] [algorithm]
```

## Security

- Files are encrypted with AES-256-GCM at rest
- SSH credentials stored in PostgreSQL (use strong passwords)
- Code signing ensures package integrity (EC P-384)
- Dangerous SSH commands are intercepted server-side
- Brute-force protection with progressive lockout
- Revocable API tokens with optional expiration
- Update system protects critical configuration files

## License

GNU General Public License v3.0. See `LICENSE`.
