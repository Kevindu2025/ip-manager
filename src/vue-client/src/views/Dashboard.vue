<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { get, getPaginated } from '../api/client';

const router = useRouter();

const stats = ref({ files: 0, hosts: 0, onlineHosts: 0, storage: 0 });
const recent = ref<any[]>([]);
const loading = ref(true);

interface Host {
  id: string;
  name: string;
  status: 'online' | 'offline' | 'unknown';
}

function fmtSize(s: number) {
  if (!s) return '—';
  if (s < 1024) return s + ' B';
  if (s < 1024 * 1024) return (s / 1024).toFixed(1) + ' KB';
  return (s / 1024 / 1024).toFixed(2) + ' MB';
}
function fmtTime(s: string) {
  return s ? new Date(s).toLocaleString('zh-CN') : '—';
}
function iconFor(f: any) {
  const n = (f.originalName || '').toLowerCase();
  if (n.match(/\.(png|jpg|jpeg|gif|webp|bmp)$/)) return '🖼️';
  if (n.match(/\.(mp4|webm|mov|mkv)$/)) return '🎬';
  if (n.match(/\.(mp3|wav|ogg|flac)$/)) return '🎵';
  if (n.match(/\.(txt|md|json|js|ts|vue|py|go|java|log)$/)) return '📝';
  return '📄';
}

async function load() {
  loading.value = true;
  try {
    const files: any[] = await get<any[]>('/files?parentId=').catch(() => []);
    stats.value.files = files.length;
    stats.value.storage = files.reduce((s, f) => s + (f.size || 0), 0);
    recent.value = files.slice(0, 6);
  } catch {
    /* ignore */
  }
  try {
    const r = await getPaginated<Host>('/hosts', { pageSize: 200 }).catch(() => ({ data: [] as Host[] }));
    stats.value.hosts = r.data.length;
    stats.value.onlineHosts = r.data.filter((h) => h.status === 'online').length;
  } catch {
    /* ignore */
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="fluent-page">
    <div>
      <h1 class="fluent-title">仪表盘</h1>
      <p class="fluent-subtitle">IP Manager 总览 · 文件与主机状态一览</p>
    </div>

    <div class="fluent-grid stats">
      <div class="fluent-card">
        <div class="card-icon">📄</div>
        <div class="card-label">文件总数</div>
        <div class="card-value">{{ stats.files }}</div>
      </div>
      <div class="fluent-card">
        <div class="card-icon">🖥️</div>
        <div class="card-label">主机数量</div>
        <div class="card-value">{{ stats.hosts }}</div>
        <div class="card-hint">{{ stats.onlineHosts }} 台在线</div>
      </div>
      <div class="fluent-card">
        <div class="card-icon">💾</div>
        <div class="card-label">存储用量</div>
        <div class="card-value">{{ fmtSize(stats.storage) }}</div>
      </div>
      <div class="fluent-card">
        <div class="card-icon">📦</div>
        <div class="card-label">百度网盘</div>
        <div class="card-value">—</div>
        <div class="card-hint">云端同步</div>
      </div>
    </div>

    <div>
      <h2 class="fluent-section-title">最近文件</h2>
      <div v-if="loading" class="fluent-note">加载中…</div>
      <div v-else-if="!recent.length" class="fluent-note">暂无文件</div>
      <div v-else class="fluent-list">
        <div
          v-for="f in recent"
          :key="f.id"
          class="fluent-list-item"
          @click="router.push('/files')"
        >
          <span class="li-icon">{{ iconFor(f) }}</span>
          <div class="li-main">
            <div class="li-title">{{ f.originalName }}</div>
            <div class="li-sub">{{ fmtSize(f.size) }} · {{ fmtTime(f.createdAt) }}</div>
          </div>
          <span v-if="f.hasPassword" class="fluent-badge">🔒 加密</span>
        </div>
      </div>
    </div>
  </div>
</template>
