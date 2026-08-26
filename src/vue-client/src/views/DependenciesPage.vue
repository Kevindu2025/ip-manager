<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { get, getToken } from '../api/client';
import { useToast } from '../composables/useToast';

const { show: toastShow } = useToast();

interface Pkg { name: string; version: string; description?: string; source?: string }
interface DepData {
  nodeModules: Pkg[];
  systemPackages: Pkg[];
  sandbox: Record<string, string>;
  platform: string;
  nodeVersion: string;
}

const data = ref<DepData | null>(null);
const loading = ref(true);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);

const tab = ref<'node' | 'system'>('node');
const filter = ref('');

const filteredNode = computed(() => {
  const f = filter.value.trim().toLowerCase();
  if (!f || !data.value) return data.value?.nodeModules || [];
  return data.value.nodeModules.filter((p) => p.name.toLowerCase().includes(f));
});
const filteredSystem = computed(() => {
  const f = filter.value.trim().toLowerCase();
  if (!f || !data.value) return data.value?.systemPackages || [];
  return data.value.systemPackages.filter((p) => p.name.toLowerCase().includes(f));
});

// ---- 安装 ----
const typeOptions = [
  { v: 'npm', l: 'npm 包(生产)' },
  { v: 'npm-dev', l: 'npm 包(开发)' },
  { v: 'deb', l: 'Debian 系统包' },
];
const instType = ref('npm');
const instName = ref('');
const installing = ref(false);
const logLines = ref<string[]>([]);
const progress = ref(-1);

async function install() {
  const name = instName.value.trim();
  if (!name) {
    info.value = { msg: '请输入要安装的包名', kind: 'error' };
    return;
  }
  installing.value = true;
  progress.value = 0;
  logLines.value = [`$ 安装 ${name} (${instType.value})…`];
  try {
    const res = await fetch('/api/v1/dependencies/install', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getToken()}`,
      },
      body: JSON.stringify({ type: instType.value, name }),
    });
    if (!res.ok || !res.body) {
      let msg = `HTTP ${res.status}`;
      try { msg = (await res.json()).message || msg; } catch {}
      throw new Error(msg);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        let event = 'message';
        const dataParts: string[] = [];
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice(7).trim();
          else if (line.startsWith('data: ')) dataParts.push(line.slice(6));
        }
        if (!dataParts.length) continue;
        let payload: any;
        try { payload = JSON.parse(dataParts.join('\n')); } catch { continue; }
        handleSse(event, payload);
      }
    }
  } catch (e: any) {
    info.value = { msg: e?.message || '安装请求失败', kind: 'error' };
    logLines.value.push(`✗ ${e?.message || e}`);
  } finally {
    installing.value = false;
  }
}

function handleSse(event: string, p: any) {
  if (event === 'status') {
    logLines.value.push(`• ${p.message}`);
    if (typeof p.progress === 'number') progress.value = p.progress;
  } else if (event === 'output') {
    const text = String(p.text || '');
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) logLines.value.push(line);
    }
    if (logLines.value.length > 400) logLines.value.splice(0, logLines.value.length - 400);
  } else if (event === 'error') {
    logLines.value.push(`✗ ${p.message || ''}`);
    info.value = { msg: p.message || '安装失败', kind: 'error' };
  } else if (event === 'complete') {
    progress.value = 100;
    if (p.success) {
      logLines.value.push(`✔ ${p.name} 安装完成`);
      toastShow('', `${p.name} 安装成功`, { type: 'success' });
      load();
    } else {
      logLines.value.push(`✗ ${p.name} 安装失败${p.code !== undefined ? ` (退出码 ${p.code})` : ''}`);
    }
  }
}

async function load() {
  loading.value = true;
  try {
    data.value = await get<DepData>('/dependencies');
  } catch (e: any) {
    info.value = { msg: e?.message || '加载失败', kind: 'error' };
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="title-row">
      <WinTextBlock Text="依赖管理" Style="Title" />
      <span v-if="data" class="env-note">{{ data.platform }} · Node {{ data.nodeVersion }}</span>
    </div>

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div class="section">
      <div class="section-title">安装新依赖</div>
      <div class="install-row">
        <WinComboBox :ItemsSource="typeOptions" SelectedValuePath="v" DisplayMemberPath="l" v-model:SelectedValue="instType" />
        <WinTextBox v-model:Text="instName" Placeholder="例如: lodash / curl" @keyup.enter="install" />
        <WinButton Style="Accent" :IsEnabled="!installing" @click="install">{{ installing ? '安装中…' : '通过 Docker 安装' }}</WinButton>
      </div>

      <div v-if="logLines.length" class="log-box">
        <div class="log-head">安装日志</div>
        <div class="log-body">
          <div v-for="(l, i) in logLines" :key="i" class="log-line">{{ l }}</div>
        </div>
      </div>
    </div>

    <div v-if="loading" class="center-note">加载中…</div>
    <template v-else-if="data">
      <div class="tabs">
        <button class="tab" :class="{ active: tab === 'node' }" @click="tab = 'node'">Node 模块 ({{ data.nodeModules.length }})</button>
        <button class="tab" :class="{ active: tab === 'system' }" @click="tab = 'system'">系统包 ({{ data.systemPackages.length }})</button>
        <WinTextBox v-model:Text="filter" Placeholder="筛选…" />
      </div>

      <div class="pkg-list">
        <span v-for="p in tab === 'node' ? filteredNode : filteredSystem" :key="p.source + p.name" class="pkg-chip">{{ p.name }}</span>
        <div v-if="tab === 'node' && !filteredNode.length" class="center-note">无匹配项</div>
        <div v-if="tab === 'system' && !filteredSystem.length" class="center-note">无匹配项</div>
      </div>

      <details class="sandbox">
        <summary>沙箱环境信息</summary>
        <div class="sandbox-grid">
          <template v-for="(v, k) in data.sandbox" :key="k">
            <span class="sk">{{ k }}</span><span class="sv">{{ v }}</span>
          </template>
        </div>
      </details>
    </template>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: baseline; gap: 14px; }
.env-note { font-size: 12px; opacity: 0.6; }
.section-title { font-size: 13px; font-weight: 600; margin-bottom: 8px; }
.install-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.log-box { margin-top: 12px; border: 1px solid var(--flyout-border); border-radius: 8px; overflow: hidden; max-width: 860px; }
.log-head { font-size: 12px; opacity: 0.7; padding: 6px 10px; background: var(--subtle-secondary); }
.log-body { max-height: 220px; overflow: auto; padding: 8px 10px; font-family: Consolas, monospace; font-size: 12px; background: #111; color: #ccc; }
.log-line { white-space: pre-wrap; word-break: break-all; }
.tabs { display: flex; gap: 10px; align-items: center; }
.tab { border: none; background: transparent; color: var(--text-secondary); font-size: 13px; padding: 6px 10px; cursor: pointer; border-bottom: 2px solid transparent; }
.tab.active { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
.tabs > :last-child { margin-left: auto; max-width: 240px; }
.pkg-list { display: flex; flex-wrap: wrap; gap: 6px; max-height: 380px; overflow: auto; max-width: 860px; align-content: flex-start; }
.pkg-chip { font-size: 12px; font-family: Consolas, monospace; background: var(--subtle-secondary); color: var(--text-primary); border-radius: 6px; padding: 3px 9px; }
.center-note { padding: 30px; text-align: center; color: var(--text-secondary); }
.sandbox { max-width: 860px; font-size: 13px; }
.sandbox summary { cursor: pointer; opacity: 0.75; }
.sandbox-grid { display: grid; grid-template-columns: 200px 1fr; gap: 4px 16px; margin-top: 8px; }
.sk { opacity: 0.6; font-size: 12px; }
.sv { font-size: 12px; font-family: Consolas, monospace; }
</style>
