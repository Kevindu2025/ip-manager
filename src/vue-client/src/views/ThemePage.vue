<script setup lang="ts">
import { ref, watch, onMounted } from 'vue';
import { get, put, del, apiUpload } from '../api/client';
import { useTheme } from '../composables/useTheme';
import { useToast } from '../composables/useToast';
import { COLOR_FIELDS, applyUserTheme, type UserThemeConfig } from '../lib/userTheme';

const { isDark, toggleTheme } = useTheme();
const { show: toastShow } = useToast();

const loading = ref(true);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);
const dirty = ref(false);

const theme = ref<UserThemeConfig>({});
const sideTab = ref<'light' | 'dark'>('light');
const currentColors = ref<Record<string, string>>({});

function syncCurrentSide() {
  const t = theme.value as any;
  if (!t[sideTab.value] || typeof t[sideTab.value] !== 'object') t[sideTab.value] = {};
  if (!t[sideTab.value].colors) t[sideTab.value].colors = {};
  currentColors.value = t[sideTab.value].colors;
}

watch(sideTab, syncCurrentSide);

function preview() {
  dirty.value = true;
  applyUserTheme(theme.value, isDark.value);
}

watch(isDark, () => applyUserTheme(theme.value, isDark.value));

function setColor(key: string, value: string) {
  currentColors.value[key] = value;
  preview();
}

function clearColor(key: string) {
  delete currentColors.value[key];
  preview();
}

async function load() {
  loading.value = true;
  try {
    const t = await get<UserThemeConfig | null>('/users/me/theme');
    theme.value = t || {};
  } catch (e: any) {
    info.value = { msg: e?.message || '加载主题失败', kind: 'error' };
    theme.value = {};
  } finally {
    syncCurrentSide();
    applyUserTheme(theme.value, isDark.value);
    loading.value = false;
  }
}

async function save() {
  try {
    const clean = JSON.parse(JSON.stringify(theme.value));
    await put('/users/me/theme', clean);
    dirty.value = false;
    toastShow('', '主题已保存', { type: 'success' });
  } catch (e: any) {
    info.value = { msg: e?.message || '保存失败', kind: 'error' };
  }
}

async function reset() {
  if (!confirm('确定恢复默认主题? 已保存的自定义配色将被清除。')) return;
  try {
    await del('/users/me/theme');
    theme.value = {};
    syncCurrentSide();
    applyUserTheme(null, isDark.value);
    dirty.value = false;
    info.value = { msg: '已重置为默认主题', kind: 'success' };
  } catch (e: any) {
    info.value = { msg: e?.message || '重置失败', kind: 'error' };
  }
}

function exportJson() {
  const blob = new Blob([JSON.stringify(theme.value, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'ipm-theme.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

const importInput = ref<HTMLInputElement | null>(null);

function pickImport() {
  importInput.value?.click();
}

async function onImportFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  try {
    const fd = new FormData();
    fd.append('file', f);
    const imported = await apiUpload<typeof theme.value>('/users/me/theme/import', fd);
    theme.value = imported || {};
    syncCurrentSide();
    applyUserTheme(theme.value, isDark.value);
    dirty.value = false;
    toastShow('', '主题已导入', { type: 'success' });
  } catch (e: any) {
    info.value = { msg: e?.message || '导入失败', kind: 'error' };
  }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="title-row">
      <WinTextBlock Text="个性化" Style="Title" />
      <div class="title-actions">
        <WinButton Style="Default" @click="pickImport">导入 JSON</WinButton>
        <WinButton Style="Default" @click="exportJson">导出 JSON</WinButton>
        <WinButton Style="Default" @click="reset">恢复默认</WinButton>
        <WinButton Style="Accent" :IsEnabled="dirty" @click="save">{{ dirty ? '保存主题' : '已保存' }}</WinButton>
      </div>
    </div>

    <input ref="importInput" type="file" accept=".json,application/json" class="hidden-input" @change="onImportFile" />

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div v-if="loading" class="center-note">加载中…</div>

    <template v-else>
      <div class="card row-card">
        <WinTextBlock Text="深色模式" Style="Body" />
        <WinToggleSwitch :IsOn="isDark" @Toggled="toggleTheme" />
      </div>

      <div class="card">
        <div class="side-tabs">
          <button class="stab" :class="{ active: sideTab === 'light' }" @click="sideTab = 'light'">浅色外观</button>
          <button class="stab" :class="{ active: sideTab === 'dark' }" @click="sideTab = 'dark'">深色外观</button>
        </div>

        <div class="section-title">配色（实时预览，保存后持久化到账号）</div>
        <div class="color-grid">
          <label v-for="c in COLOR_FIELDS" :key="c.key" class="color-row">
            <input
              type="color"
              :value="currentColors[c.key] || '#000000'"
              @input="setColor(c.key, ($event.target as HTMLInputElement).value)"
            />
            <span class="color-label">{{ c.label }}</span>
            <code>{{ currentColors[c.key] || '默认' }}</code>
            <button
              v-if="currentColors[c.key]"
              class="mini-btn"
              title="清除"
              @click.prevent="clearColor(c.key)"
            >✕</button>
          </label>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.title-actions { display: flex; gap: 8px; align-items: center; }
.center-note { padding: 40px; text-align: center; color: var(--text-secondary); }
.card { max-width: 720px; background: var(--subtle-secondary); border-radius: 8px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.row-card { flex-direction: row; align-items: center; justify-content: space-between; }
.hidden-input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.side-tabs { display: flex; gap: 10px; }
.stab { border: none; background: transparent; color: var(--text-secondary); font-size: 13px; padding: 6px 10px; cursor: pointer; border-bottom: 2px solid transparent; }
.stab.active { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
.section-title { font-size: 13px; font-weight: 600; margin-top: 4px; }
.color-grid { display: grid; grid-template-columns: repeat(2, minmax(240px, 1fr)); gap: 6px 18px; }
.color-row { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
.color-row input[type='color'] { width: 30px; height: 24px; border: 1px solid var(--ctrl-border); border-radius: 4px; background: transparent; padding: 0; cursor: pointer; }
.color-label { min-width: 96px; }
.color-row code { font-size: 11px; opacity: 0.55; font-family: Consolas, monospace; }
.mini-btn { border: none; background: transparent; color: var(--text-secondary); cursor: pointer; font-size: 11px; padding: 0 4px; margin-left: auto; }
.mini-btn:hover { color: var(--SystemFillColorCriticalBrush, #d13438); }
</style>
