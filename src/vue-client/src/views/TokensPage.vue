<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { get, post, patch, del } from '../api/client';
import { useToast } from '../composables/useToast';

const { show: toastShow } = useToast();

interface Token {
  id: string;
  name: string;
  description: string;
  tokenPrefix: string;
  permissions: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  neverExpires: boolean;
  isActive: boolean;
  createdAt: string;
}

const tokens = ref<Token[]>([]);
const loading = ref(true);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);
const createOpen = ref(false);
const createdToken = ref('');

const form = ref({ name: '', description: '', level: 'read', expiresInDays: '90', neverExpires: false });

const levelOptions = [
  { v: 'read', l: '只读 (read)' },
  { v: 'write', l: '读写 (write)' },
  { v: 'admin', l: '管理员 (admin)' },
];

async function load() {
  loading.value = true;
  try {
    tokens.value = await get<Token[]>('/tokens');
  } catch (e: any) {
    info.value = { msg: e?.message || '加载失败', kind: 'error' };
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  form.value = { name: '', description: '', level: 'read', expiresInDays: '90', neverExpires: false };
  createdToken.value = '';
  createOpen.value = true;
}

async function create() {
  if (!form.value.name.trim()) {
    info.value = { msg: '请输入令牌名称', kind: 'error' };
    return;
  }
  try {
    const res = await post<{ token: string }>('/tokens', {
      name: form.value.name.trim(),
      description: form.value.description.trim(),
      permissions: [form.value.level],
      expiresInDays: form.value.neverExpires ? 0 : Number(form.value.expiresInDays) || 90,
      neverExpires: form.value.neverExpires,
    });
    createdToken.value = res.token;
    toastShow('', '令牌已创建', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '创建失败', kind: 'error' };
  }
}

async function revoke(id: string) {
  if (!confirm('确定吊销该令牌? 吊销后不可恢复。')) return;
  try {
    await del(`/tokens/${id}`);
    toastShow('', '令牌已吊销', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '吊销失败', kind: 'error' };
  }
}

async function toggleActive(t: Token) {
  try {
    await patch(`/tokens/${t.id}`, { isActive: !t.isActive });
    toastShow('', t.isActive ? '令牌已停用' : '令牌已启用', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '操作失败', kind: 'error' };
  }
}

const editOpen = ref(false);
const editTarget = ref<Token | null>(null);
const editForm = ref({ name: '', description: '', level: 'read' });

function openEdit(t: Token) {
  editTarget.value = t;
  editForm.value = {
    name: t.name,
    description: t.description,
    level: t.permissions[0] || 'read',
  };
  editOpen.value = true;
}

async function applyEdit() {
  if (!editTarget.value) return;
  if (!editForm.value.name.trim()) {
    info.value = { msg: '请输入令牌名称', kind: 'error' };
    return;
  }
  try {
    await patch(`/tokens/${editTarget.value.id}`, {
      name: editForm.value.name.trim(),
      description: editForm.value.description.trim(),
      permissions: [editForm.value.level],
    });
    toastShow('', '令牌已更新', { type: 'success' });
    editOpen.value = false;
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '更新失败', kind: 'error' };
  }
}

async function copyToken() {
  try {
    await navigator.clipboard.writeText(createdToken.value);
    toastShow('', '已复制令牌', { type: 'success' });
  } catch {
    info.value = { msg: '复制失败', kind: 'error' };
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
      <WinTextBlock Text="API 令牌" Style="Title" />
      <WinButton Style="Accent" @click="openCreate">新建令牌</WinButton>
    </div>

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div v-if="loading" class="center-note">加载中…</div>
    <div v-else-if="!tokens.length" class="center-note">暂无令牌</div>

    <div v-else class="token-list">
      <div v-for="t in tokens" :key="t.id" class="token-item" :class="{ inactive: !t.isActive }">
        <div class="token-main">
          <div class="token-name">{{ t.name }}</div>
          <div class="token-desc" v-if="t.description">{{ t.description }}</div>
          <div class="token-meta">
            <span class="token-prefix">{{ t.tokenPrefix }}…</span>
            <span class="tag-mini" v-for="p in t.permissions" :key="p">{{ p }}</span>
            <span class="tag-mini" v-if="t.neverExpires">永不过期</span>
            <span v-else class="exp">过期: {{ fmtDate(t.expiresAt) }}</span>
          </div>
          <div class="token-sub">创建: {{ fmtDate(t.createdAt) }} · 最后使用: {{ fmtDate(t.lastUsedAt) }}</div>
        </div>
        <div class="token-actions">
          <WinButton Style="Default" @click="openEdit(t)">修改</WinButton>
          <WinButton Style="Default" @click="toggleActive(t)">{{ t.isActive ? '停用' : '启用' }}</WinButton>
          <WinButton Style="Default" :IsEnabled="t.isActive" @click="revoke(t.id)">吊销</WinButton>
        </div>
      </div>
    </div>

    <WinContentDialog :IsOpen="createOpen" @close="createOpen = false" Title="新建 API 令牌" CloseButtonText="关闭">
      <div class="tk-form" v-if="!createdToken">
        <label>名称 *</label>
        <WinTextBox v-model:Text="form.name" Placeholder="例如: 监控脚本" />

        <label>描述</label>
        <WinTextBox v-model:Text="form.description" Placeholder="可选" />

        <label>权限级别</label>
        <WinComboBox :ItemsSource="levelOptions" SelectedValuePath="v" DisplayMemberPath="l" v-model:SelectedValue="form.level" />

        <label>有效期(天)</label>
        <WinTextBox v-model:Text="form.expiresInDays" Placeholder="90" :IsEnabled="!form.neverExpires" />

        <label class="tk-check">
          <WinCheckBox v-model:IsChecked="form.neverExpires" />
          <span>永不过期</span>
        </label>

        <WinButton Style="Accent" @click="create">创建</WinButton>
      </div>

      <div class="tk-done" v-else>
        <WinInfoBar Message="令牌仅显示一次，请立即复制保存" Severity="Warning" />
        <code class="tk-full">{{ createdToken }}</code>
        <WinButton Style="Accent" @click="copyToken">复制令牌</WinButton>
        <WinButton Style="Default" @click="createOpen = false">完成</WinButton>
      </div>
    </WinContentDialog>

    <WinContentDialog :IsOpen="editOpen" @close="editOpen = false" Title="修改令牌" CloseButtonText="取消">
      <div class="tk-form">
        <label>名称 *</label>
        <WinTextBox v-model:Text="editForm.name" Placeholder="令牌名称" />

        <label>描述</label>
        <WinTextBox v-model:Text="editForm.description" Placeholder="可选" />

        <label>权限级别</label>
        <WinComboBox :ItemsSource="levelOptions" SelectedValuePath="v" DisplayMemberPath="l" v-model:SelectedValue="editForm.level" />

        <div class="tk-btnrow">
          <WinButton Style="Accent" @click="applyEdit">保存</WinButton>
          <WinButton Style="Default" @click="editOpen = false">取消</WinButton>
        </div>
      </div>
    </WinContentDialog>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; }
.title-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.center-note { padding: 40px; text-align: center; color: var(--text-secondary); }
.token-list { display: flex; flex-direction: column; gap: 10px; max-width: 720px; }
.token-item { display: flex; gap: 12px; align-items: center; justify-content: space-between; background: var(--subtle-secondary); border-radius: 8px; padding: 12px 14px; }
.token-item.inactive { opacity: 0.55; }
.token-name { font-weight: 600; font-size: 14px; }
.token-desc { font-size: 12px; opacity: 0.7; margin-top: 2px; }
.token-meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 6px; font-size: 12px; }
.token-prefix { font-family: monospace; }
.tag-mini { font-size: 11px; background: var(--card-bg); color: var(--text-secondary); border-radius: 8px; padding: 1px 7px; }
.exp { opacity: 0.7; }
.token-sub { font-size: 11px; opacity: 0.6; margin-top: 4px; }
.tk-form { display: flex; flex-direction: column; gap: 8px; min-width: 360px; }
.tk-btnrow { display: flex; gap: 10px; margin-top: 4px; }
.tk-form label { font-size: 12px; opacity: 0.7; }
.tk-check { display: flex; gap: 8px; align-items: center; opacity: 1 !important; }
.tk-done { display: flex; flex-direction: column; gap: 10px; min-width: 360px; }
.tk-full { font-family: monospace; font-size: 12px; background: var(--subtle-secondary); border-radius: 6px; padding: 10px; word-break: break-all; }
</style>
