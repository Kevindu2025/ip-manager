// ONLYOFFICE Document Server 接入
const OO_EXTS = new Set([
  'doc', 'docx', 'docm', 'dot', 'dotx', 'odt', 'ott', 'rtf', 'html', 'htm',
  'csv', 'fods', 'ods', 'ots', 'xls', 'xlsm', 'xlsx', 'xlt', 'xltx',
  'odp', 'otp', 'pot', 'potm', 'potx', 'pps', 'ppsm', 'ppsx', 'ppt', 'pptm', 'pptx',
]);

export function isOnlyOfficeExt(name: string): boolean {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return OO_EXTS.has(ext);
}

export function onlyOfficeExt(name: string): string {
  return (name.split('.').pop() || '').toLowerCase();
}

const API_LOAD_TIMEOUT_MS = 25000;

// 注入 DocsAPI 脚本（单次），带看门狗避免无限等待
export function loadDocsApi(dsUrl: string): Promise<void> {
  const base = dsUrl.replace(/\/+$/, '');
  const apiUrl = `${base}/web-apps/apps/api/documents/api.js`;
  return new Promise((resolve, reject) => {
    const w = window as unknown as { DocsAPI?: unknown };
    if (w.DocsAPI) {
      resolve();
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>(`script[data-ooapi="${apiUrl}"]`);
    if (existing) {
      const t = window.setInterval(() => {
        if (w.DocsAPI) {
          window.clearInterval(t);
          resolve();
        }
      }, 200);
      window.setTimeout(() => {
        window.clearInterval(t);
        reject(new Error('ONLYOFFICE API 加载超时，请刷新页面后重试'));
      }, API_LOAD_TIMEOUT_MS);
      return;
    }
    const script = document.createElement('script');
    script.src = apiUrl;
    script.dataset.ooapi = apiUrl;
    const watchdog = window.setTimeout(() => {
      reject(new Error(`ONLYOFFICE API 加载超时（${apiUrl} 无响应）`));
    }, API_LOAD_TIMEOUT_MS);
    script.onload = () => {
      window.clearTimeout(watchdog);
      if (w.DocsAPI) resolve();
      else reject(new Error('ONLYOFFICE API 加载失败（脚本已执行但 DocsAPI 未出现）'));
    };
    script.onerror = () => {
      window.clearTimeout(watchdog);
      reject(new Error('ONLYOFFICE API 加载失败，请检查 Document Server 是否可用'));
    };
    document.head.appendChild(script);
  });
}
