<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { get, post, put, del, getCurrentUserId } from '../api/client';
import { useToast } from '../composables/useToast';
import SshTerminalWindow from '../components/SshTerminalWindow.vue';

const { show: toastShow } = useToast();
const route = useRoute();
const router = useRouter();

interface WebuiEntry { name: string; port: number; domain?: string }
interface VmEntry { name: string; ip: string; hasVnc?: boolean; vncPort?: number }
interface UserEntry { id: string; username: string; displayName?: string }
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
  visibility: string;
  visibleTo?: string[];
  ownerId: string | null;
  sshAuthMode?: Record<string, string>;
}

const host = ref<Host | null>(null);
const loading = ref(true);
const checking = ref(false);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);
const users = ref<UserEntry[]>([]);

const sshCommand = computed(() => {
  if (!host.value) return '';
  return `ssh -p ${host.value.sshPort || 22} ${host.value.sshUsername || 'root'}@${host.value.ip}`;
});

// ---- SSH 终端窗口 ----
const termOpen = ref(false);
function openTerminal() {
  termOpen.value = true;
}

// ---- 可见性 ----
const visOptions = [
  { v: 'everyone', l: '所有人可见' },
  { v: 'specific_users', l: '指定用户可见' },
  { v: 'private', l: '仅自己可见' },
];
const visMode = ref('everyone');
const visUsers = ref<string[]>([]);
const savingVis = ref(false);

function userLabel(id: string) {
  const u = users.value.find((x) => x.id === id);
  return u ? (u.displayName || u.username) : id.slice(0, 8);
}

async function saveVisibility() {
  if (!host.value) return;
  if (visMode.value === 'specific_users' && visUsers.value.length === 0) {
    info.value = { msg: '请至少选择一个可见用户', kind: 'error' };
    return;
  }
  savingVis.value = true;
  try {
    await put(`/hosts/${host.value.id}`, {
      visibility: visMode.value,
      visibleTo: visMode.value === 'specific_users' ? visUsers.value : [],
    });
    toastShow('', '可见性已更新', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '保存失败', kind: 'error' };
  } finally {
    savingVis.value = false;
  }
}

// ---- 认证方式（可针对特殊用户）----
const authModeOptions = [
  { v: 'save', l: '使用保存的密码' },
  { v: 'prompt', l: '每次连接时询问密码' },
];
const authMode = ref('save');
const authTargetUser = ref('');
const authTargetOptions = computed(() => {
  const opts = [{ v: '', l: '我自己（默认）' }];
  for (const u of users.value) {
    if (u.id !== getCurrentUserId()) opts.push({ v: u.id, l: u.displayName || u.username });
  }
  return opts;
});
const authOverrideText = computed(() => {
  const sam = host.value?.sshAuthMode || {};
  const entries = Object.entries(sam).filter(([, m]) => m === 'prompt');
  if (!entries.length) return '';
  return entries.map(([uid]) => userLabel(uid)).join('、');
});

function syncAuthMode() {
  const uid = authTargetUser.value || getCurrentUserId();
  authMode.value = host.value?.sshAuthMode?.[uid || ''] === 'prompt' ? 'prompt' : 'save';
}

async function applyAuthMode() {
  if (!host.value) return;
  const userId = authTargetUser.value || getCurrentUserId();
  if (!userId) {
    toastShow('', '请先登录', { type: 'error' });
    return;
  }
  const mode = authMode.value === 'prompt' ? 'prompt' : 'auto';
  try {
    await post(`/hosts/${host.value.id}/ssh-auth`, { userId, mode });
    toastShow(
      '',
      mode === 'prompt'
        ? `已设置 ${userLabel(userId)} 连接时需输入密码`
        : `已恢复 ${userLabel(userId)} 使用保存的密码`,
      { type: 'success' },
    );
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '更新失败', kind: 'error' };
  }
}

async function copySsh() {
  try {
    await navigator.clipboard.writeText(sshCommand.value);
    toastShow('', '已复制 SSH 命令', { type: 'success' });
  } catch {
    info.value = { msg: '复制失败，请手动复制', kind: 'error' };
  }
}

const visText: Record<string, string> = {
  everyone: '所有人',
  specific_users: '指定用户',
  private: '仅自己',
};

const statusText: Record<Host['status'], string> = {
  online: '在线', offline: '离线', unknown: '未知',
};

function webuiUrl(h: Host, w: WebuiEntry) {
  return `http://${w.domain || h.ip}:${w.port}`;
}

async function load() {
  loading.value = true;
  try {
    host.value = await get<Host>(`/hosts/${route.params.id}`);
    visMode.value = host.value.visibility || 'everyone';
    visUsers.value = [...(host.value.visibleTo || [])];
    syncAuthMode();
  } catch (e: any) {
    info.value = { msg: e?.message || '加载失败', kind: 'error' };
  } finally {
    loading.value = false;
  }
}

async function loadUsers() {
  try {
    users.value = await get<UserEntry[]>('/users');
  } catch {
    users.value = [];
  }
}

async function check() {
  if (!host.value) return;
  checking.value = true;
  try {
    const r = await post<{ ping: boolean; sshPort: boolean; latencyMs: number }>(`/hosts/${host.value.id}/check`);
    info.value = {
      msg: `ping ${r.ping ? '通' : '不通'}, SSH ${r.sshPort ? '可达' : '不可达'}, 延迟 ${r.latencyMs}ms`,
      kind: r.ping ? 'success' : 'error',
    };
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '检测失败', kind: 'error' };
  } finally {
    checking.value = false;
  }
}

async function remove() {
  if (!host.value) return;
  if (!confirm(`确定删除主机「${host.value.name}」?`)) return;
  try {
    await del(`/hosts/${host.value.id}`);
    toastShow('', '主机已删除', { type: 'success' });
    router.push('/hosts');
  } catch (e: any) {
    info.value = { msg: e?.message || '删除失败', kind: 'error' };
  }
}

function goBack() {
  router.push('/hosts');
}

onMounted(() => {
  load();
  loadUsers();
});
</script>

<template>
  <div class="page">
    <div class="title-row">
      <WinButton Style="Default" @click="goBack">← 返回</WinButton>
      <WinTextBlock v-if="host" :Text="host.name" Style="Title" />
      <WinTextBlock v-if="host" :Text="host.ip" Style="Caption" />
    </div>

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div v-if="loading" class="center-note">加载中…</div>
    <div v-else-if="!host" class="center-note">主机不存在</div>

    <div v-else class="detail">
      <div class="row"><label>状态</label><span class="badge" :class="host.status">{{ statusText[host.status] }}</span></div>
      <div class="row"><label>IP / 域名</label><span>{{ host.ip }}</span></div>
      <div class="row"><label>SSH</label><span>{{ host.sshPort }} / {{ host.sshUsername || '—' }}</span></div>

      <div class="section">
        <div class="section-title">SSH 连接</div>
        <div class="ssh-cmd">
          <code>{{ sshCommand }}</code>
          <WinButton Style="Default" @click="copySsh">复制命令</WinButton>
          <WinButton Style="Accent" @click="openTerminal">打开终端</WinButton>
        </div>
        <div class="ssh-auth">
          <label>认证方式</label>
          <WinComboBox
            :ItemsSource="authTargetOptions"
            SelectedValuePath="v"
            DisplayMemberPath="l"
            v-model:SelectedValue="authTargetUser"
            @update:SelectedValue="syncAuthMode" />
          <WinComboBox
            :ItemsSource="authModeOptions"
            SelectedValuePath="v"
            DisplayMemberPath="l"
            v-model:SelectedValue="authMode" />
          <WinButton Style="Default" @click="applyAuthMode">应用</WinButton>
        </div>
        <div class="ssh-note" v-if="authOverrideText">特殊用户（每次询问密码）：{{ authOverrideText }}</div>
      </div>

      <div class="row">
        <label>可见性</label>
        <span>{{ visText[host.visibility] || host.visibility }}
          <template v-if="host.visibility === 'specific_users' && host.visibleTo?.length">
            （{{ host.visibleTo.map(userLabel).join('、') }}）
          </template>
        </span>
      </div>

      <div class="section">
        <div class="section-title">修改可见性</div>
        <div class="vis-edit">
          <WinComboBox
            :ItemsSource="visOptions"
            SelectedValuePath="v"
            DisplayMemberPath="l"
            v-model:SelectedValue="visMode" />
        </div>
        <div class="vis-users" v-if="visMode === 'specific_users'">
          <label class="vis-check" v-for="u in users" :key="u.id">
            <input type="checkbox" :value="u.id" v-model="visUsers" />
            <span>{{ u.displayName || u.username }}</span>
          </label>
          <div v-if="!users.length" class="ssh-note">无法获取用户列表（需要管理员权限）</div>
        </div>
        <WinButton Style="Accent" :IsEnabled="!savingVis" @click="saveVisibility">保存可见性</WinButton>
      </div>
      <div class="row"><label>最后检测</label><span>{{ host.lastCheckedAt ? new Date(host.lastCheckedAt).toLocaleString('zh-CN') : '从未' }}</span></div>
      <div class="row" v-if="host.tags?.length"><label>标签</label><span><span v-for="t in host.tags" :key="t" class="tag-mini">{{ t }}</span></span></div>

      <div class="section" v-if="host.webuis?.length">
        <div class="section-title">WebUI</div>
        <div class="links">
          <a v-for="(w, i) in host.webuis" :key="i" class="webui-link" :href="webuiUrl(host, w)" target="_blank" rel="noopener">{{ w.name || w.port }} ({{ w.port }})</a>
        </div>
      </div>

      <div class="section" v-if="host.vms?.length">
        <div class="section-title">虚拟机</div>
        <div class="vm-list">
          <div v-for="(v, i) in host.vms" :key="i" class="vm-item">
            <span class="vm-name">{{ v.name }}</span>
            <span class="vm-ip">{{ v.ip }}</span>
            <span v-if="v.hasVnc" class="tag-mini">VNC {{ v.vncPort || 5900 }}</span>
          </div>
        </div>
      </div>

      <div class="actions">
        <WinButton Style="Accent" :IsEnabled="!checking" @click="check">{{ checking ? '检测中…' : '检测' }}</WinButton>
        <WinButton Style="Default" @click="remove">删除</WinButton>
      </div>
    </div>

    <SshTerminalWindow
      :open="termOpen"
      :host-id="host?.id || ''"
      :title="host ? `${host.name} (${host.ip})` : ''"
      @close="termOpen = false"
    />
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.center-note { padding: 40px; text-align: center; color: var(--text-secondary); }
.detail { display: flex; flex-direction: column; gap: 10px; max-width: 640px; }
.row { display: flex; gap: 12px; font-size: 14px; align-items: center; }
.row label { width: 80px; opacity: 0.6; font-size: 12px; }
.badge { font-size: 12px; padding: 2px 8px; border-radius: 10px; background: var(--subtle-secondary); color: var(--text-secondary); }
.badge.online { background: var(--SystemFillColorSuccessBackgroundBrush); color: var(--SystemFillColorSuccessBrush); }
.badge.offline { background: var(--SystemFillColorCriticalBackgroundBrush); color: var(--SystemFillColorCriticalBrush); }
.badge.unknown { background: var(--subtle-secondary); color: var(--text-secondary); }
.tag-mini { font-size: 11px; background: var(--subtle-secondary); color: var(--text-secondary); border-radius: 8px; padding: 1px 7px; margin-right: 4px; }
.section { margin-top: 8px; }
.section-title { font-size: 13px; font-weight: 600; color: var(--text-primary); margin-bottom: 6px; }
.ssh-cmd { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.ssh-cmd code { font-size: 13px; background: var(--subtle-secondary); border-radius: 6px; padding: 6px 10px; color: var(--text-primary); }
.ssh-auth { display: flex; gap: 12px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
.ssh-auth label { width: 80px; opacity: 0.6; font-size: 12px; }
.ssh-note { font-size: 12px; opacity: 0.65; margin-top: 6px; }
.vis-edit { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; }
.vis-users { display: flex; gap: 10px 16px; flex-wrap: wrap; margin-bottom: 10px; }
.vis-check { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
.links { display: flex; gap: 8px; flex-wrap: wrap; }
.webui-link { font-size: 13px; color: var(--accent); text-decoration: none; background: var(--subtle-secondary); border-radius: 8px; padding: 4px 10px; cursor: pointer; }
.webui-link:hover { background: var(--accent); color: var(--accent-text); }
.vm-list { display: flex; flex-direction: column; gap: 6px; }
.vm-item { display: flex; gap: 10px; align-items: center; font-size: 13px; background: var(--subtle-secondary); border-radius: 8px; padding: 6px 10px; }
.vm-name { font-weight: 600; }
.vm-ip { opacity: 0.7; }
.actions { display: flex; gap: 10px; margin-top: 12px; }
</style>
