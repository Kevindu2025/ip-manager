<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { get, post, apiUpload } from '../api/client';
import { useRouter } from 'vue-router';
import { useToast } from '../composables/useToast';
import { probePluginUi } from '../lib/pluginUi';

const { show: toastShow } = useToast();
const router = useRouter();

interface Plugin {
  name: string;
  displayName: string;
  version: string;
  description: string | null;
  menuLabel: string | null;
  menuPath: string | null;
  enabled: boolean;
  backendLoaded: boolean;
  error: string | null;
  installedAt: string | null;
  updatedAt: string | null;
}

const plugins = ref<Plugin[]>([]);
const loading = ref(true);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);
const installing = ref(false);

// 有 UI 的插件: 声明了菜单项的视为带前端界面
const uiPlugins = computed(() => plugins.value.filter((p) => p.enabled && (p.menuLabel || p.menuPath)));

function openPlugin(p: Plugin) {
  router.push(`/plugin/${p.name}`);
}

async function load() {
  loading.value = true;
  try {
    const list = await get<Plugin[]>('/plugins');
    // 只显示真正有前端界面的插件（探测 /plugins-content 是否可访问）
    const probes = await Promise.all((list || []).map((p) => probePluginUi(p.name)));
    plugins.value = (list || []).filter((_, i) => probes[i]);
  } catch (e: any) {
    info.value = { msg: e?.message || '加载失败', kind: 'error' };
  } finally {
    loading.value = false;
  }
}

async function toggle(p: Plugin) {
  try {
    await post(`/plugins/${p.name}/toggle`, { enabled: !p.enabled });
    toastShow('', p.enabled ? '插件已禁用' : '插件已启用', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '操作失败', kind: 'error' };
  }
}

async function uninstall(p: Plugin) {
  if (!confirm(`确定卸载插件「${p.displayName || p.name}」? 该操作不可恢复。`)) return;
  try {
    await post(`/plugins/${p.name}/uninstall`, {});
    toastShow('', '插件已卸载', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '卸载失败', kind: 'error' };
  }
}

async function reloadAll() {
  try {
    const r = await post<{ length: number }>('/plugins/reload', {});
    toastShow('', `已重新加载 ${r.length ?? '?'} 个插件`, { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '重载失败', kind: 'error' };
  }
}

const fileInput = ref<HTMLInputElement | null>(null);

function pickInstall() {
  fileInput.value?.click();
}

async function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  installing.value = true;
  info.value = { msg: `正在安装 ${f.name}…`, kind: 'info' };
  try {
    const fd = new FormData();
    fd.append('plugin', f);
    const r = await apiUpload<Plugin>('/plugins/install', fd);
    toastShow('', `插件 ${r.displayName || r.name} 已安装`, { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '安装失败', kind: 'error' };
  } finally {
    installing.value = false;
  }
}

function fmtDate(s: string | null) {
  return s ? new Date(s).toLocaleString('zh-CN') : '—';
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="title-row">
      <WinTextBlock Text="插件管理" Style="Title" />
      <div class="title-actions">
        <WinButton Style="Default" @click="reloadAll">重新加载</WinButton>
        <WinButton Style="Accent" :IsEnabled="!installing" @click="pickInstall">{{ installing ? '安装中…' : '安装插件' }}</WinButton>
      </div>
    </div>

    <input ref="fileInput" type="file" accept=".tgz,.tar.gz,application/gzip" class="hidden-input" @change="onFileChange" />

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />
    <WinInfoBar Message="安装包需为 L3 签名的 .tgz；声明了菜单项的插件会出现在左侧「插件」下拉栏中。" Severity="Informational" />

    <div v-if="loading" class="center-note">加载中…</div>
    <div v-else-if="!plugins.length" class="center-note">暂无插件</div>

    <div v-else class="plugin-list">
      <div v-for="p in plugins" :key="p.name" class="plugin-item" :class="{ disabled: !p.enabled }">
        <div class="plugin-main">
          <div class="plugin-name">
            {{ p.displayName || p.name }}
            <span class="ver">v{{ p.version }}</span>
            <span class="tag-mini" v-if="uiPlugins.includes(p)">有界面</span>
            <span class="tag-mini danger" v-if="!p.backendLoaded">后端未加载</span>
          </div>
          <div class="plugin-desc" v-if="p.description">{{ p.description }}</div>
          <div class="plugin-err" v-if="p.error">{{ p.error }}</div>
          <div class="plugin-sub">更新: {{ fmtDate(p.updatedAt) }}</div>
        </div>
        <div class="plugin-actions">
          <WinButton v-if="uiPlugins.includes(p)" Style="Accent" @click="openPlugin(p)">打开</WinButton>
          <WinButton Style="Default" @click="toggle(p)">{{ p.enabled ? '禁用' : '启用' }}</WinButton>
          <WinButton Style="Default" @click="uninstall(p)">卸载</WinButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.title-actions { display: flex; gap: 8px; align-items: center; }
.hidden-input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.center-note { padding: 40px; text-align: center; color: var(--text-secondary); }
.plugin-list { display: flex; flex-direction: column; gap: 10px; max-width: 760px; }
.plugin-item { display: flex; gap: 12px; align-items: center; justify-content: space-between; background: var(--subtle-secondary); border-radius: 8px; padding: 12px 14px; }
.plugin-item.disabled { opacity: 0.55; }
.plugin-name { font-weight: 600; font-size: 14px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ver { font-weight: 400; font-size: 12px; opacity: 0.6; font-family: Consolas, monospace; }
.tag-mini { font-size: 11px; background: var(--card-bg); color: var(--accent); border-radius: 8px; padding: 1px 7px; }
.tag-mini.danger { color: var(--SystemFillColorCriticalBrush, #d13438); }
.plugin-desc { font-size: 12px; opacity: 0.7; margin-top: 3px; }
.plugin-err { font-size: 12px; color: var(--SystemFillColorCriticalBrush, #d13438); margin-top: 3px; word-break: break-all; }
.plugin-sub { font-size: 11px; opacity: 0.55; margin-top: 4px; }
.plugin-actions { display: flex; gap: 8px; flex-shrink: 0; }
</style>
