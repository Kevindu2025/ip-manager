<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { getPaginated, post, put, del } from '../api/client';
import { useToast } from '../composables/useToast';

const { show: toastShow } = useToast();

interface WebuiEntry {
  name: string;
  port: number;
  domain?: string;
}
interface VmEntry {
  name: string;
  ip: string;
  hasVnc?: boolean;
  vncPort?: number;
}
interface Host {
  id: string;
  name: string;
  ip: string;
  webuis: WebuiEntry[];
  vms: VmEntry[];
  hasVnc: boolean;
  sshPort: number;
  sshUsername: string;
  status: 'online' | 'offline' | 'unknown';
  tags: string[];
  lastCheckedAt: string | null;
}

const hosts = ref<Host[]>([]);
const loading = ref(true);
const search = ref('');
const tagFilter = ref<string[]>([]);
const deleteTarget = ref<Host | null>(null);
const formOpen = ref(false);
const editingId = ref<string | null>(null);
const checkingId = ref<string | null>(null);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);

const visibilityItems = [
  { value: 'everyone', label: '所有人可见' },
  { value: 'specific_users', label: '指定用户' },
  { value: 'self', label: '仅自己' },
];

const emptyForm = () => ({
  name: '',
  ip: '',
  sshPort: 22,
  sshUsername: '',
  sshPassword: '',
  tags: '',
  visibility: 'everyone',
  webuis: [] as { name: string; port: number; domain: string }[],
  vms: [] as { name: string; ip: string; hasVnc: boolean; vncPort: number }[],
});
const form = ref(emptyForm());

const allTags = computed(() =>
  [...new Set(hosts.value.flatMap((h) => h.tags || []))].sort()
);

async function load() {
  loading.value = true;
  info.value = null;
  try {
    const params: Record<string, string | number> = { search: search.value, pageSize: 200 };
    if (tagFilter.value.length) params.tags = tagFilter.value.join(',');
    const r = await getPaginated<Host>('/hosts', params);
    hosts.value = r.data;
  } catch (e: any) {
    info.value = { msg: e?.message || '加载失败', kind: 'error' };
  } finally {
    loading.value = false;
  }
}

const route = useRoute();
const router = useRouter();

function handleFabAction() {
  if (route.query.action === 'add') {
    openForm();
    router.replace({ query: {} });
  }
}

onMounted(() => {
  load();
  handleFabAction();
});
watch(() => route.query.action, handleFabAction);

function toggleTag(t: string) {
  tagFilter.value = tagFilter.value.includes(t)
    ? tagFilter.value.filter((x) => x !== t)
    : [...tagFilter.value, t];
  load();
}

function goDetail(h: Host) {
  router.push(`/hosts/${h.id}`);
}

function openForm(h?: Host) {
  if (h) {
    editingId.value = h.id;
    form.value = {
      name: h.name,
      ip: h.ip,
      sshPort: h.sshPort || 22,
      sshUsername: h.sshUsername || '',
      sshPassword: '',
      tags: (h.tags || []).join(', '),
      visibility: h.visibility || 'everyone',
      webuis: (h.webuis || []).map((w) => ({ name: w.name, port: w.port, domain: w.domain || '' })),
      vms: (h.vms || []).map((v) => ({ name: v.name, ip: v.ip, hasVnc: !!v.hasVnc, vncPort: v.vncPort || 5900 })),
    };
  } else {
    editingId.value = null;
    form.value = emptyForm();
  }
  formOpen.value = true;
}

function addWebui() {
  form.value.webuis.push({ name: '', port: 80, domain: '' });
}
function removeWebui(i: number) {
  form.value.webuis.splice(i, 1);
}
function addVm() {
  form.value.vms.push({ name: '', ip: '', hasVnc: false, vncPort: 5900 });
}
function removeVm(i: number) {
  form.value.vms.splice(i, 1);
}

async function submitForm() {
  if (!form.value.name || !form.value.ip) {
    info.value = { msg: '名称和 IP 必填', kind: 'error' };
    return;
  }
  const payload = {
    name: form.value.name,
    ip: form.value.ip,
    sshPort: Number(form.value.sshPort) || 22,
    sshUsername: form.value.sshUsername,
    sshPassword: form.value.sshPassword || undefined,
    tags: form.value.tags.split(',').map((s) => s.trim()).filter(Boolean),
    visibility: form.value.visibility,
    webuis: form.value.webuis
      .filter((w) => w.name && w.port)
      .map((w) => ({ name: w.name, port: Number(w.port), domain: w.domain || undefined })),
    vms: form.value.vms
      .filter((v) => v.name)
      .map((v) => ({ name: v.name, ip: v.ip, hasVnc: v.hasVnc, vncPort: Number(v.vncPort) || 5900 })),
  };
  try {
    if (editingId.value) {
      await put(`/hosts/${editingId.value}`, payload);
      info.value = { msg: '主机已更新', kind: 'success' };
      toastShow('', '主机已更新', { type: 'success' });
    } else {
      await post('/hosts', payload);
      info.value = { msg: '主机已添加', kind: 'success' };
      toastShow('', '主机已添加', { type: 'success' });
    }
    formOpen.value = false;
    load();
    router.replace({ query: {} });
  } catch (e: any) {
    info.value = { msg: e?.message || '保存失败', kind: 'error' };
  }
}

async function confirmDelete() {
  if (!deleteTarget.value) return;
  try {
    await del(`/hosts/${deleteTarget.value.id}`);
    deleteTarget.value = null;
    toastShow('', '主机已删除', { type: 'success' });
    load();
  } catch (e: any) {
    info.value = { msg: e?.message || '删除失败', kind: 'error' };
  }
}

async function checkHost(h: Host) {
  checkingId.value = h.id;
  try {
    const r = await post<{ ping: boolean; sshPort: boolean; latencyMs: number }>(`/hosts/${h.id}/check`);
    info.value = {
      msg: `${h.name}: ping ${r.ping ? '通' : '不通'}, SSH ${r.sshPort ? '可达' : '不可达'}, 延迟 ${r.latencyMs}ms`,
      kind: r.ping ? 'success' : 'error',
    };
  } catch (e: any) {
    info.value = { msg: e?.message || '检测失败', kind: 'error' };
  } finally {
    checkingId.value = null;
  }
}

function webuiUrl(h: Host, w: WebuiEntry) {
  return `http://${w.domain || h.ip}:${w.port}`;
}

const statusText: Record<Host['status'], string> = {
  online: '在线', offline: '离线', unknown: '未知',
};
</script>

<template>
  <div class="page">
    <div class="title-row">
      <WinTextBlock Text="主机管理" Style="Title" />
      <WinTextBlock :Text="`${hosts.length} 台主机`" Style="Caption" />
    </div>

    <div class="toolbar">
      <WinTextBox v-model:Text="search" placeholder="搜索名称或 IP…" class="search" @keyup.enter="load" />
      <WinButton Style="Accent" @click="openForm()">+ 添加主机</WinButton>
      <WinButton Style="Default" @click="load">刷新</WinButton>
    </div>

    <div v-if="allTags.length" class="tag-bar">
      <span class="tag-label">标签:</span>
      <button
        v-for="t in allTags"
        :key="t"
        class="tag-chip"
        :class="{ active: tagFilter.includes(t) }"
        @click="toggleTag(t)"
      >{{ t }}</button>
    </div>

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div v-if="loading" class="center-note">加载中…</div>
    <div v-else-if="!hosts.length" class="center-note">暂无主机</div>

    <div v-else class="grid">
      <div v-for="h in hosts" :key="h.id" class="card" @click="goDetail(h)">
        <div class="card-head">
          <div>
            <div class="host-name">{{ h.name }}</div>
            <div class="host-ip">{{ h.ip }}</div>
          </div>
          <span class="badge" :class="h.status">{{ statusText[h.status] }}</span>
        </div>

        <div class="meta">
          <span>SSH: {{ h.sshPort }} / {{ h.sshUsername || '—' }}</span>
        </div>

        <div v-if="h.webuis?.length" class="webui-list">
          <span class="mini-label">WebUI:</span>
          <a
            v-for="(w, i) in h.webuis"
            :key="i"
            class="webui-link"
            :href="webuiUrl(h, w)"
            target="_blank"
            rel="noopener"
            @click.stop
          >{{ w.name || w.port }}</a>
        </div>

        <div v-if="h.vms?.length" class="vm-list">
          <span class="mini-label">VM:</span>
          <span v-for="(v, i) in h.vms" :key="i" class="tag-mini">{{ v.name }}{{ v.hasVnc ? ' (VNC)' : '' }}</span>
        </div>

        <div v-if="h.tags?.length" class="tags">
          <span v-for="t in h.tags" :key="t" class="tag-mini">{{ t }}</span>
        </div>

        <div class="card-actions">
          <WinButton Style="Default" :IsEnabled="checkingId !== h.id" @click.stop="checkHost(h)">
            {{ checkingId === h.id ? '检测中…' : '检测' }}
          </WinButton>
          <WinButton Style="Default" @click.stop="openForm(h)">编辑</WinButton>
          <WinButton Style="Default" @click.stop="deleteTarget = h">删除</WinButton>
        </div>
      </div>
    </div>

    <!-- Add / edit host modal -->
    <div v-if="formOpen" class="overlay" @click.self="formOpen = false">
      <div class="modal">
        <WinTextBlock :Text="editingId ? '编辑主机' : '添加主机'" Style="Title" />
        <div class="form">
          <label>名称 *</label>
          <WinTextBox v-model:Text="form.name" placeholder="主机名称" />
          <label>IP / 域名 *</label>
          <WinTextBox v-model:Text="form.ip" placeholder="192.168.1.10" />
          <label>SSH 端口</label>
          <WinNumberBox v-model:Value="form.sshPort" :Min="1" :Max="65535" />
          <label>SSH 用户名</label>
          <WinTextBox v-model:Text="form.sshUsername" placeholder="root" />
          <label>SSH 密码</label>
          <WinPasswordBox v-model:Password="form.sshPassword" placeholder="留空则不修改" />
          <label>标签 (逗号分隔)</label>
          <WinTextBox v-model:Text="form.tags" placeholder="prod, web" />
          <label>可见性</label>
          <WinComboBox
            :ItemsSource="visibilityItems"
            SelectedValuePath="value"
            DisplayMemberPath="label"
            v-model:SelectedValue="form.visibility"
          />

          <div class="sub-head">
            <span>WebUI</span>
            <WinButton Style="Default" @click="addWebui">+ 添加</WinButton>
          </div>
          <div v-for="(w, i) in form.webuis" :key="i" class="kv-row">
            <WinTextBox v-model:Text="w.name" placeholder="名称" class="kv-name" />
            <WinNumberBox v-model:Value="w.port" :Min="1" :Max="65535" class="kv-port" />
            <WinTextBox v-model:Text="w.domain" placeholder="域名(可选)" class="kv-domain" />
            <button class="kv-del" @click="removeWebui(i)">✕</button>
          </div>

          <div class="sub-head">
            <span>虚拟机</span>
            <WinButton Style="Default" @click="addVm">+ 添加</WinButton>
          </div>
          <div v-for="(v, i) in form.vms" :key="i" class="kv-row">
            <WinTextBox v-model:Text="v.name" placeholder="名称" class="kv-name" />
            <WinTextBox v-model:Text="v.ip" placeholder="IP" class="kv-domain" />
            <label class="kv-vnc">
              <input type="checkbox" v-model="v.hasVnc" /> VNC
            </label>
            <WinNumberBox v-model:Value="v.vncPort" :Min="1" :Max="65535" class="kv-port" />
            <button class="kv-del" @click="removeVm(i)">✕</button>
          </div>
        </div>
        <div class="modal-actions">
          <WinButton Style="Default" @click="formOpen = false">取消</WinButton>
          <WinButton Style="Accent" @click="submitForm">保存</WinButton>
        </div>
      </div>
    </div>

    <!-- Delete confirm -->
    <div v-if="deleteTarget" class="overlay" @click.self="deleteTarget = null">
      <div class="modal small">
        <WinTextBlock Text="确认删除" Style="Title" />
        <WinTextBlock :Text="`确定删除主机「${deleteTarget.name}」吗？此操作不可恢复。`" Style="Body" />
        <div class="modal-actions">
          <WinButton Style="Default" @click="deleteTarget = null">取消</WinButton>
          <WinButton Style="Default" @click="confirmDelete">确认删除</WinButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: baseline; gap: 12px; }
.toolbar { display: flex; gap: 10px; align-items: center; }
.search { width: 280px; }
.tag-bar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.tag-label { color: var(--text-secondary); font-size: 13px; }
.tag-chip {
  border: 1px solid var(--card-stroke);
  background: var(--subtle-secondary);
  color: var(--text-primary);
  border-radius: 12px; padding: 2px 10px; font-size: 12px; cursor: pointer;
  transition: background-color var(--fast-duration) linear, color var(--fast-duration) linear, border-color var(--fast-duration) linear;
}
.tag-chip:hover { background: var(--subtle-tertiary); }
.tag-chip.active { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
.center-note { padding: 40px; text-align: center; color: var(--text-secondary); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 16px; }
.card {
  background: var(--card-bg);
  border: 1px solid var(--card-stroke);
  border-radius: 8px; padding: 14px; display: flex; flex-direction: column; gap: 10px;
  box-shadow: var(--ControlElevationBorderBrush) 0 0 0 inset;
  transition: background-color var(--fast-duration) linear, border-color var(--fast-duration) linear;
}
.card:hover { background: var(--card-bg-secondary); }
.card-head { display: flex; justify-content: space-between; align-items: flex-start; }
.host-name { font-weight: 600; font-size: 15px; color: var(--text-primary); }
.host-ip { color: var(--text-secondary); font-size: 12px; }
.badge { font-size: 12px; padding: 2px 8px; border-radius: 10px; background: var(--subtle-secondary); color: var(--text-secondary); }
.badge.online { background: var(--SystemFillColorSuccessBackgroundBrush); color: var(--SystemFillColorSuccessBrush); }
.badge.offline { background: var(--SystemFillColorCriticalBackgroundBrush); color: var(--SystemFillColorCriticalBrush); }
.badge.unknown { background: var(--subtle-secondary); color: var(--text-secondary); }
.meta { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--text-secondary); }
.mini-label { font-size: 11px; color: var(--text-secondary); margin-right: 4px; }
.webui-list, .vm-list { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; font-size: 12px; color: var(--text-secondary); }
.webui-link {
  font-size: 12px; color: var(--accent); text-decoration: none;
  background: var(--subtle-secondary); border-radius: 8px; padding: 1px 8px; cursor: pointer;
}
.webui-link:hover { background: var(--accent); color: var(--accent-text); }
.tags { display: flex; gap: 4px; flex-wrap: wrap; }
.tag-mini { font-size: 11px; background: var(--subtle-secondary); color: var(--text-secondary); border-radius: 8px; padding: 1px 7px; }
.card-actions { display: flex; gap: 8px; margin-top: 2px; flex-wrap: wrap; }
.overlay {
  position: fixed; inset: 0; background: var(--dialog-overlay);
  display: flex; align-items: center; justify-content: center; z-index: 100;
}
.modal {
  background: var(--dialog-background); border: 1px solid var(--flyout-border);
  border-radius: 8px; padding: 22px; width: 520px; max-width: 92vw; max-height: 88vh; overflow: auto;
  display: flex; flex-direction: column; gap: 12px;
  box-shadow: 0 32px 64px rgba(0, 0, 0, 0.28);
}
.modal.small { width: 380px; }
.form { display: flex; flex-direction: column; gap: 4px; }
.form label { font-size: 12px; color: var(--text-secondary); margin-top: 6px; }
.sub-head { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; font-size: 13px; font-weight: 600; color: var(--text-primary); }
.kv-row { display: flex; gap: 6px; align-items: center; }
.kv-name { flex: 1 1 100px; }
.kv-port { width: 90px; }
.kv-domain { flex: 1 1 120px; }
.kv-vnc { display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-secondary); white-space: nowrap; }
.kv-del { border: none; background: none; color: var(--SystemFillColorCriticalBrush); cursor: pointer; font-size: 14px; padding: 0 6px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 6px; }
</style>
