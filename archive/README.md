# Archive

Retired code kept for reference only. Nothing here is built, served, or tested by the project.

## vue-client-2026-12-23.tar.gz

The experimental Vue 3 client that lived in `src/vue-client/` (Vue 3 + Vite, dev port 5174).
It was removed from the tree on 2026-12-23 in favour of the React client in `src/client/`.

Archived commit: `e2afe94` — `feat(vue-client): 新增 Vue 3 客户端初始版本`.

Contents exclude `node_modules/` and `dist/`.

Restore:

```bash
tar -xzf archive/vue-client-2026-12-23.tar.gz -C src   # recreates src/vue-client/
cd src/vue-client && npm install && npm run dev        # http://localhost:5174
```

To restore straight from git history instead:

```bash
git checkout e2afe94 -- src/vue-client
```
