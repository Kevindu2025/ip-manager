// 探测插件是否真的有前端界面: /plugins-content/:name 仅在 manifest
// 声明 hasFrontend + frontendEntry 时返回 200, 否则 404。
// 使用同源相对路径（预览环境由本地代理转发，生产同源直连），避免 CORS 问题。
const cache = new Map<string, Promise<boolean>>();

export function probePluginUi(name: string): Promise<boolean> {
  const hit = cache.get(name);
  if (hit) return hit;
  const token = localStorage.getItem('ipm_token') || '';
  const p = fetch(`/plugins-content/${name}?t=${encodeURIComponent(token)}`, { method: 'HEAD' })
    .then((r) => r.ok)
    .catch(() => false);
  cache.set(name, p);
  return p;
}
