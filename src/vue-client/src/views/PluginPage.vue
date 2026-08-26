<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { get, getWsBase, getToken } from '../api/client';
import { useTheme } from '../composables/useTheme';
import { buildPluginVarString, type UserThemeConfig } from '../lib/userTheme';

const route = useRoute();
const router = useRouter();
const { isDark } = useTheme();

const name = ref(String(route.params.name || ''));
const loading = ref(true);
const failed = ref(false);
const slow = ref(false);
const iframeRef = ref<HTMLIFrameElement | null>(null);
const frameKey = ref(0);

function buildSrc(pluginName: string) {
  // 预览环境(8080/5173)时插件内容在 218 后端上; 其余同源走代理
  const port = window.location.port;
  const base = port === '8080' || port === '5173'
    ? 'http://192.168.31.218:3000'
    : window.location.origin;
  return `${base}/plugins-content/${pluginName}?t=${encodeURIComponent(getToken())}&_=${Date.now()}`;
}

const src = ref(buildSrc(name.value));

let slowTimer: number | undefined;
function armSlowTimer() {
  window.clearTimeout(slowTimer);
  slow.value = false;
  slowTimer = window.setTimeout(() => { slow.value = loading.value; }, 8000);
}

function openInNewWindow() {
  window.open(src.value, '_blank');
}

// 切换插件时强制重建 iframe
function reloadPlugin() {
  loading.value = true;
  failed.value = false;
  armSlowTimer();
  src.value = buildSrc(name.value);
  frameKey.value++;
}

watch(
  () => route.params.name,
  (v) => {
    const n = String(v || '');
    if (n && n !== name.value) {
      name.value = n;
      reloadPlugin();
    }
  },
);

let userColorsLight: Record<string, string> | null = null;
let userColorsDark: Record<string, string> | null = null;

async function loadUserTheme() {
  try {
    const t = await get<UserThemeConfig | null>('/users/me/theme');
    userColorsLight = t?.light?.colors || null;
    userColorsDark = t?.dark?.colors || null;
  } catch {
    userColorsLight = null;
    userColorsDark = null;
  }
}

function currentVarString(): string {
  const colors = isDark.value ? userColorsDark : userColorsLight;
  const custom = buildPluginVarString(colors);
  const base = isDark.value ? DARK_VARS : LIGHT_VARS;
  if (!custom) return base;
  return base + ';' + custom;
}

const LIGHT_VARS = `--bg-page:#f0f0f0;--bg-card:#ffffff;--bg-input:#ffffff;--bg-hover:#f3f2f1;--bg-active:#edebe9;--text-primary:#1a1a1a;--text-secondary:#616161;--text-tertiary:#8a8a8a;--border:#d1d1d1;--border-focus:#0078d4;--accent:#0078d4;--accent-hover:#106ebe;--accent-active:#005a9e;--danger:#d13438;--danger-hover:#b02e30;--success:#107c10;--warning:#d97e00;--shadow-sm:0 1.6px 3.6px rgba(0,0,0,0.08),0 0.3px 0.9px rgba(0,0,0,0.06);--shadow-md:0 3.2px 7.2px rgba(0,0,0,0.1),0 0.6px 1.8px rgba(0,0,0,0.08)`;
const DARK_VARS = `--bg-page:#1b1b1f;--bg-card:#2b2b2f;--bg-input:#3b3b3f;--bg-hover:#3b3b3f;--bg-active:#4b4b4f;--text-primary:#e0e0e0;--text-secondary:#a0a0a0;--text-tertiary:#707070;--border:#4b4b4f;--border-focus:#60a8ff;--accent:#60a8ff;--accent-hover:#4090e0;--accent-active:#3080d0;--danger:#ff5151;--danger-hover:#d83b3b;--success:#6ccb5f;--warning:#f7b955;--shadow-sm:0 1.6px 3.6px rgba(0,0,0,0.3),0 0.3px 0.9px rgba(0,0,0,0.2);--shadow-md:0 3.2px 7.2px rgba(0,0,0,0.4),0 0.6px 1.8px rgba(0,0,0,0.3)`;

function injectTheme() {
  const iframe = iframeRef.value;
  const css = `:root{${currentVarString()}}`;
  // 同源时直接写 style
  try {
    const doc = iframe?.contentDocument;
    if (doc && doc.head) {
      let styleEl = doc.getElementById('ipm-theme-override') as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = 'ipm-theme-override';
        doc.head.appendChild(styleEl);
      }
      styleEl.textContent = css;
    }
  } catch { /* 跨域 */ }
  try {
    iframe?.contentWindow?.postMessage({ type: 'theme', isDark: isDark.value }, '*');
    iframe?.contentWindow?.postMessage({ type: 'ipm-theme-vars', css, isDark: isDark.value }, '*');
  } catch { /* ignore */ }
}

// 把令牌写进插件自己的 localStorage（同源时），并 postMessage 兜底。
// 插件无论用哪种方式取令牌都能拿到，避免反复弹出 API Key 输入框。
function pushAuth() {
  const win = iframeRef.value?.contentWindow;
  if (!win) return;
  const token = getToken();
  // 同源：直接写入插件 localStorage 的常见键名
  try {
    win.localStorage.setItem('ipm_token', token);
    win.localStorage.setItem('ipm-token', token);
    win.localStorage.setItem('ipm-dark', isDark.value ? 'true' : 'false');
    win.dispatchEvent(new Event('storage'));
  } catch { /* 跨域 */ }
  try {
    win.postMessage({ type: 'ipm-auth', token, version: '1' }, '*');
    win.postMessage({ type: 'theme', isDark: isDark.value }, '*');
  } catch { /* ignore */ }
}

async function triggerDownload(url: string, win: Window | null) {
  const ack = () => {
    try { win?.postMessage({ type: 'ipm-download-ack' }, '*'); } catch { /* ignore */ }
  };
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    const disp = res.headers.get('Content-Disposition') || '';
    const m = /filename\*?=(?:UTF-8''|")?([^";]+)"/i.exec(disp);
    const fname = m ? decodeURIComponent(m[1]) : 'download';
    const obj = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = obj;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(obj), 60000);
    ack();
  } catch {
    const w = window.open(url, '_blank');
    if (w) { try { w.opener = null; } catch { /* ignore */ } }
    ack();
  }
}

function onMessage(e: MessageEvent) {
  if (!e.data || typeof e.data !== 'object') return;
  const win = iframeRef.value?.contentWindow;
  if (e.data.type === 'theme-request') {
    win?.postMessage({ type: 'theme', isDark: isDark.value }, '*');
    win?.postMessage({ type: 'ipm-theme-vars', css: `:root{${currentVarString()}}`, isDark: isDark.value }, '*');
  } else if (e.data.type === 'ipm-auth-request' || e.data.type === 'auth-request') {
    pushAuth();
  } else if (e.data.type === 'ipm-download' && typeof e.data.url === 'string' && e.data.url.startsWith('/')) {
    triggerDownload(e.data.url, win);
  }
}

watch(isDark, () => injectTheme());

function goBack() {
  router.push('/plugins');
}

onMounted(async () => {
  armSlowTimer();
  await loadUserTheme();
  window.addEventListener('message', onMessage);
});

onBeforeUnmount(() => {
  window.clearTimeout(slowTimer);
  window.removeEventListener('message', onMessage);
});
</script>

<template>
  <div class="plugin-page">
    <div class="pp-toolbar">
      <WinButton Style="Default" @click="goBack">← 返回</WinButton>
      <WinTextBlock :Text="`插件：${name}`" Style="Subtitle" />
      <WinButton Style="Default" @click="reloadPlugin">重新加载</WinButton>
    </div>
    <div class="pp-frame-wrap">
      <div v-if="loading" class="pp-loading">加载插件 {{ name }}…</div>
      <div v-if="slow && loading" class="pp-slow-hint">
        插件加载时间较长或无响应。可能该插件没有前端界面，或者后端不可达。
        <button class="pp-link" @click="openInNewWindow">在新窗口打开</button>
      </div>
      <iframe
        v-if="!failed"
        :key="frameKey"
        ref="iframeRef"
        class="pp-iframe"
        :src="src"
        :title="name"
        sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-downloads"
        @load="loading = false; injectTheme(); pushAuth()"
      ></iframe>
      <div v-else class="pp-loading">插件 {{ name }} 没有可用的前端界面。</div>
    </div>
  </div>
</template>

<style scoped>
.plugin-page {
  width: 100%;
  height: calc(100vh - 0px);
  display: flex;
  flex-direction: column;
}
.pp-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px 6px;
}
.pp-frame-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
}
.pp-iframe {
  width: 100%;
  height: 100%;
  border: none;
  display: block;
}
.pp-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  font-size: 14px;
  pointer-events: none;
}
.pp-slow-hint {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2;
  background: var(--card-bg, #fff);
  border: 1px solid var(--ctrl-border);
  border-radius: 8px;
  padding: 8px 14px;
  font-size: 13px;
  color: var(--text-primary);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.15);
}
.pp-link {
  border: none;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
  font-size: 13px;
  text-decoration: underline;
  margin-left: 6px;
}
</style>
