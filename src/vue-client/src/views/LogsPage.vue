<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { getPaginated } from '../api/client';

interface LogEntry {
  id: string;
  actionType: string;
  targetType: string;
  targetId: string | null;
  details: unknown;
  userIp: string | null;
  createdAt: string;
}

const logs = ref<LogEntry[]>([]);
const loading = ref(true);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);

const actionType = ref('');
const targetType = ref('');
const page = ref(1);
const pageSize = 50;
const total = ref(0);
const totalPages = ref(1);

const expanded = ref<string | null>(null);

async function load() {
  loading.value = true;
  try {
    const r = await getPaginated<LogEntry>('/logs', {
      actionType: actionType.value.trim(),
      targetType: targetType.value.trim(),
      page: page.value,
      pageSize,
    });
    logs.value = r.data;
    total.value = r.pagination?.total ?? r.data.length;
    totalPages.value = r.pagination?.totalPages || Math.max(1, Math.ceil(total.value / pageSize));
  } catch (e: any) {
    info.value = { msg: e?.message || '加载失败（需要超级管理员权限）', kind: 'error' };
    logs.value = [];
  } finally {
    loading.value = false;
  }
}

function doFilter() {
  page.value = 1;
  load();
}
function goPage(p: number) {
  if (p < 1 || p > totalPages.value) return;
  page.value = p;
  load();
}

function toggleExpand(id: string) {
  expanded.value = expanded.value === id ? null : id;
}

function fmtDetails(d: unknown): string {
  if (d === null || d === undefined || d === '') return '—';
  if (typeof d === 'string') {
    try { return JSON.stringify(JSON.parse(d), null, 2); } catch { return d; }
  }
  try { return JSON.stringify(d, null, 2); } catch { return String(d); }
}

function fmtDate(s: string | null) {
  return s ? new Date(s).toLocaleString('zh-CN') : '—';
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="title-row">
      <WinTextBlock Text="系统日志" Style="Title" />
    </div>

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div class="toolbar">
      <WinTextBox v-model:Text="actionType" Placeholder="操作类型, 如 user_login / ssh_blocked" @keyup.enter="doFilter" />
      <WinTextBox v-model:Text="targetType" Placeholder="目标类型, 如 host / file" @keyup.enter="doFilter" />
      <WinButton Style="Default" @click="doFilter">筛选</WinButton>
    </div>

    <div v-if="loading" class="center-note">加载中…</div>
    <div v-else-if="!logs.length" class="center-note">暂无日志</div>

    <div v-else class="log-list">
      <div v-for="l in logs" :key="l.id" class="log-item" @click="toggleExpand(l.id)">
        <div class="log-row">
          <span class="log-time">{{ fmtDate(l.createdAt) }}</span>
          <span class="tag-mini">{{ l.actionType }}</span>
          <span class="log-target" v-if="l.targetType">{{ l.targetType }}<template v-if="l.targetId"> · {{ l.targetId.slice(0, 8) }}</template></span>
          <span class="log-ip">{{ l.userIp || '—' }}</span>
        </div>
        <pre v-if="expanded === l.id && fmtDetails(l.details) !== '—'" class="log-details">{{ fmtDetails(l.details) }}</pre>
        <div v-else-if="fmtDetails(l.details) !== '—'" class="log-preview">{{ fmtDetails(l.details).replace(/\s+/g, ' ').slice(0, 90) }}</div>
      </div>
    </div>

    <div class="pager" v-if="totalPages > 1">
      <WinButton Style="Default" :IsEnabled="page > 1" @click="goPage(page - 1)">上一页</WinButton>
      <span class="pager-info">第 {{ page }} / {{ totalPages }} 页 · 共 {{ total }} 条</span>
      <WinButton Style="Default" :IsEnabled="page < totalPages" @click="goPage(page + 1)">下一页</WinButton>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.toolbar { display: flex; gap: 10px; max-width: 720px; }
.center-note { padding: 40px; text-align: center; color: var(--text-secondary); }
.log-list { display: flex; flex-direction: column; gap: 6px; max-width: 900px; cursor: default; }
.log-item { background: var(--subtle-secondary); border-radius: 8px; padding: 9px 12px; cursor: pointer; }
.log-item:hover { outline: 1px solid var(--flyout-border); }
.log-row { display: flex; align-items: center; gap: 10px; font-size: 13px; min-width: 0; }
.log-time { opacity: 0.65; font-size: 12px; white-space: nowrap; }
.tag-mini { font-size: 11px; background: var(--card-bg); color: var(--accent); border-radius: 8px; padding: 1px 7px; white-space: nowrap; }
.log-target { font-size: 12px; opacity: 0.75; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.log-ip { margin-left: auto; font-size: 12px; opacity: 0.55; white-space: nowrap; }
.log-preview { font-size: 12px; opacity: 0.5; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.log-details { font-family: Consolas, monospace; font-size: 12px; background: var(--card-bg); border-radius: 6px; padding: 8px 10px; margin-top: 6px; white-space: pre-wrap; word-break: break-all; max-height: 260px; overflow: auto; }
.pager { display: flex; align-items: center; gap: 14px; }
.pager-info { font-size: 13px; color: var(--text-secondary); }
</style>
