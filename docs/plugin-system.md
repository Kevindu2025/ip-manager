# Plugin System

## Overview

IP-Manager supports extending functionality via tar.gz plugin packages. Plugins can add backend routes, frontend pages, and static assets.

## Plugin Format

A plugin is a `.tar.gz` archive with the following structure:

```
my-plugin-1.0.0.tar.gz
├── plugin.json          # Manifest
├── backend/
│   └── index.js         # Node.js module exporting (app, pool) => void
├── frontend/
│   └── index.html       # Optional standalone HTML page
└── assets/              # Optional static assets
```

### plugin.json

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "displayName": "My Plugin",
  "description": "What this plugin does",
  "menuItem": {
    "label": "My Plugin",
    "icon": "📦",
    "path": "/plugin/my-plugin"
  },
  "backendEntry": "backend/index.js",
  "frontendEntry": "frontend/index.html",
  "hasFrontend": true
}
```

- `name`: Unique plugin identifier (used as directory name)
- `version`: Semantic version
- `displayName`: Human-readable name shown in UI
- `description`: Brief description of plugin functionality
- `menuItem`: Optional nav menu registration
  - `label`: Menu label text
  - `icon`: Emoji or icon identifier
  - `path`: Frontend route path (e.g., `/plugin/my-plugin`)
- `backendEntry`: Path to backend entry module (relative to plugin root)
- `frontendEntry`: Path to frontend HTML file (relative to plugin root)
- `hasFrontend`: Whether plugin has a frontend page

## Backend Entry

The backend entry module must export a function:

```js
module.exports = function (app, pool) {
  app.get('/api/my-plugin/hello', (req, res) => {
    res.json({ message: 'Hello from plugin' });
  });
};
```

Or as default export:

```js
export default function (app, pool) {
  // Register routes using app (Express instance)
  // Access database via pool (pg.Pool)
}
```

The function receives:

- `app`: Express application instance
- `pool`: PostgreSQL connection pool

## Frontend

If `hasFrontend` is true and `frontendEntry` is specified, the plugin's HTML page is served at `/plugin/{pluginName}`.

Static assets in the `assets/` directory are served at `/plugins/{pluginName}/assets/*`.

## Installation

1. Go to **插件管理** page
2. Click **安装插件**
3. Select the `.tar.gz` file
4. Plugin is extracted to `plugins/{name}/` directory
5. Backend entry is loaded and routes are registered
6. Plugin metadata is stored in the `plugins` database table

## Uninstallation

1. Go to **插件管理** page
2. Click **卸载** on the plugin card
3. Plugin directory is removed from `plugins/{name}/`
4. Plugin record is deleted from the database

## Development

Create a plugin directory structure:

```
my-plugin/
├── plugin.json
├── backend/
│   └── index.js
├── frontend/
│   └── index.html
└── assets/
    └── style.css
```

During development, place the plugin directory directly in the `plugins/` folder. The plugin loader scans this directory on server start.

Package for distribution:

```bash
cd my-plugin
tar -czf ../my-plugin-1.0.0.tar.gz .
```

## API Endpoints

- `GET /api/v1/plugins` — List installed plugins
- `POST /api/v1/plugins/install` — Upload and install plugin (multipart)
- `POST /api/v1/plugins/:name/uninstall` — Uninstall plugin
- `GET /api/v1/plugins/:name/settings` — Get plugin settings
- `POST /api/v1/plugins/:name/settings` — Update plugin settings

## Database

Plugins are stored in the `plugins` table:

| Column       | Type             | Description                    |
| ------------ | ---------------- | ------------------------------ |
| name         | TEXT PRIMARY KEY | Plugin identifier              |
| display_name | TEXT             | Human-readable name            |
| version      | TEXT             | Plugin version                 |
| description  | TEXT             | Plugin description             |
| menu_label   | TEXT             | Nav menu label                 |
| menu_icon    | TEXT             | Nav menu icon                  |
| menu_path    | TEXT             | Nav menu route                 |
| menu_order   | INTEGER          | Sort order (default 100)       |
| enabled      | BOOLEAN          | Whether plugin is enabled      |
| settings     | JSONB            | Plugin settings (default `{}`) |
| installed_at | TIMESTAMPTZ      | Installation timestamp         |
| updated_at   | TIMESTAMPTZ      | Last update timestamp          |
