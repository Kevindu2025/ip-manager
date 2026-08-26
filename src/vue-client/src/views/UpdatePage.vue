<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { get, getToken } from '../api/client';

const version = ref('');
const loading = ref(true);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);

const file = ref<File | null>(null);
const fileName = ref('');
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

function pickFile() {
  fileInput.value?.click();
}

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0] || null;
  file.value = f;
  fileName.value = f ? f.name : '';
}

async function applyUpdate() {
  if (!file.value) {
    info.value = { msg: '请先选择更新包 (.tgz)', kind: 'error' };
    return;
  }
  if (!confirm(`确定应用更新包「${file.value.name}」? 应用后服务将自动重启。`)) return;
  uploading.value = true;
  info.value = { msg: '正在上传并应用更新，请勿关闭页面…', kind: 'info' };
  try {
    const fd = new FormData();
    fd.append('update', file.value);
    const res = await fetch('/api/v1/update/upload', {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken()}` },
      body: fd,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.code !== 200) {
      throw new Error(json.message || `HTTP ${res.status}`);
    }
    const d = json.data || {};
    version.value = d.version || version.value;
    info.value = {
      msg: `已更新到 v${d.version}，服务正在重启…${d.changelog ? `\n更新说明: ${d.changelog}` : ''}`,
      kind: 'success',
    };
    file.value = null;
    fileName.value = '';
    if (fileInput.value) fileInput.value.value = '';
    setTimeout(() => {
      load();
    }, 5000);
  } catch (e: any) {
    info.value = { msg: e?.message || '更新失败', kind: 'error' };
  } finally {
    uploading.value = false;
  }
}

async function load() {
  loading.value = true;
  try {
    const r = await get<{ version: string }>('/update/version');
    version.value = r.version;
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
      <WinTextBlock Text="系统更新" Style="Title" />
      <span v-if="!loading && version" class="ver-badge">当前版本 v{{ version }}</span>
    </div>

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div class="card">
      <div class="section-title">上传更新包</div>
      <WinInfoBar
        Message="更新包必须经过 L2 签名。应用成功后服务将自动重启，期间页面可能短暂失联。"
        Severity="Warning"
      />
      <div class="upload-row">
        <input
          ref="fileInput"
          type="file"
          accept=".tgz,.tar.gz,application/gzip"
          class="up-hidden"
          @change="onFileChange"
        />
        <WinTextBox :Text="fileName || ''" Placeholder="未选择更新包" :IsEnabled="false" />
        <WinButton Style="Default" :IsEnabled="!uploading" @click="pickFile">选择文件</WinButton>
        <WinButton Style="Accent" :IsEnabled="!!file && !uploading" @click="applyUpdate">
          {{ uploading ? '上传应用中…' : '应用更新' }}
        </WinButton>
      </div>
    </div>

    <div class="card">
      <div class="section-title">说明</div>
      <ul class="notes">
        <li>更新包格式：<code>.tgz</code>(gzip 压缩的 tar 归档)，内含 <code>update.json</code> 与 <code>files/</code> 目录。</li>
        <li>上传后会自动校验 gzip 完整性、路径安全与嵌入式签名(需 L2 级别)。</li>
        <li>若包含 <code>migrationScript</code>,将在受限环境下执行数据库迁移(60 秒超时)。</li>
        <li><code>package.json / .env / .api-key</code> 等关键文件受保护，不会被覆盖。</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: baseline; gap: 14px; }
.ver-badge { font-size: 12px; background: var(--subtle-secondary); color: var(--accent); border-radius: 10px; padding: 2px 10px; font-weight: 600; }
.card { display: flex; flex-direction: column; gap: 10px; max-width: 760px; background: var(--subtle-secondary); border-radius: 8px; padding: 14px 16px; }
.section-title { font-size: 13px; font-weight: 600; }
.upload-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.up-hidden { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.notes { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; font-size: 13px; opacity: 0.8; }
.notes code { font-family: Consolas, monospace; font-size: 12px; background: var(--card-bg); border-radius: 4px; padding: 1px 5px; }
</style>
