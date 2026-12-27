#!/usr/bin/env node
/**
 * Package the update tgz WITHOUT embedding a signature.
 * The user runs sign-file.js (or the WPF SignTool) afterwards to attach
 * their own L3 signature.
 *
 * Differences from build-update.js:
 *   - skips node scripts/embed-update-sig.js at the end
 *   - explicit `--unsigned` flag printed in console
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'tmp-update');
const OUT = path.join(ROOT, 'ip-manager-update-1.0.1-unsigned.tgz');

console.log('Generating integrity manifest...');
try {
  execSync(`node "${path.join(ROOT, 'scripts', 'sign-dist.js')}"`, { stdio: 'inherit', cwd: ROOT });
} catch (e) {
  console.error('  warning: integrity manifest generation failed:', e.message);
}

if (fs.existsSync(TMP)) fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(path.join(TMP, 'files'), { recursive: true });

copyDir(path.join(ROOT, 'dist'), path.join(TMP, 'files', 'dist'));
copyDir(path.join(ROOT, 'scripts'), path.join(TMP, 'files', 'scripts'));
if (fs.existsSync(path.join(ROOT, 'schema.sql')))
  fs.copyFileSync(path.join(ROOT, 'schema.sql'), path.join(TMP, 'files', 'schema.sql'));
if (fs.existsSync(path.join(ROOT, '.env.example')))
  fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(TMP, 'files', '.env.example'));

const manifestSrc = path.join(ROOT, 'dist', 'INTEGRITY-MANIFEST.json');
if (fs.existsSync(manifestSrc)) {
  fs.copyFileSync(manifestSrc, path.join(TMP, 'files', 'dist', 'INTEGRITY-MANIFEST.json'));
  console.log('  • integrity manifest included');
}

const manifest = {
  version: '1.0.1',
  changelog: `版本 1.0.1 更新

新功能:
- 多层完整性校验：启动校验主程序、加载时校验被加载程序、主程序周期性自校验
- VMP 虚拟化保护模块（字符串加密 / 反调试 / 调用栈守卫 / 常量时间比较）
- 依赖管理改为 Docker 底层，所有插件依赖通过 Docker 容器安装
- Docker 自动配置镜像加速站和用户组
- 安装脚本交互式依赖检查与安装
- API 令牌管理：description 字段、permissions 复选、永久 Radio、真正硬删除

改进:
- 插件系统：reloadPlugins() 通过 app._router.stack 清理旧路由
- 插件路由默认经 requireAuth() 校验；manifest 可声明 requireAuth=false 或 publicRoutes
- 重载插件时清空 require.cache
- 更新包附带 INTEGRITY-MANIFEST.json，启动时自动校验

修复:
- API 令牌认证完全失效：auth.ts / wsAuth.ts 查询 is_revoked 但表字段是 is_active
- DependenciesPage POST 缺少 Authorization 头
- dpkg-deb 解析失败（control 文件含 UTF-8 BOM + CRLF）`,
};
fs.writeFileSync(path.join(TMP, 'update.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

if (fs.existsSync(OUT)) fs.unlinkSync(OUT);
execSync(`tar -czf "${OUT}" -C "${TMP}" update.json files`, { stdio: 'pipe', cwd: ROOT });
console.log(`✓ unsigned update tgz created: ${path.relative(ROOT, OUT)}`);
console.log('  (no signature embedded — run sign-file.js or WPF SignTool to sign)');

fs.rmSync(TMP, { recursive: true, force: true });

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (['bin', 'obj', 'publish-x86', 'node_modules'].includes(e.name) && e.isDirectory()) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}
