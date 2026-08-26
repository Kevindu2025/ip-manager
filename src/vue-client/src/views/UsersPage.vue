<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { get, post, put, del, getPaginated } from '../api/client';
import { useToast } from '../composables/useToast';

const { show: toastShow } = useToast();

interface User {
  id: string;
  username: string;
  role: string;
  displayName: string | null;
  email: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

const users = ref<User[]>([]);
const loading = ref(true);
const info = ref<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(null);
const me = ref<{ id: string; role: string } | null>(null);
const isSudo = ref(false);

const search = ref('');
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const totalPages = ref(1);

const createOpen = ref(false);
const createForm = ref({ username: '', password: '', role: 'user', displayName: '', email: '' });

const editOpen = ref(false);
const editTarget = ref<User | null>(null);
const editForm = ref({ displayName: '', email: '', role: 'user', password: '' });

const roleOptions = [
  { v: 'user', l: '普通用户 (user)' },
  { v: 'sudo', l: '超级管理员 (sudo)' },
];

async function load() {
  loading.value = true;
  try {
    const r = await getPaginated<User>('/users', { search: search.value.trim(), page: page.value, pageSize });
    users.value = r.data;
    total.value = r.pagination?.total ?? r.data.length;
    totalPages.value = r.pagination?.totalPages || Math.max(1, Math.ceil(total.value / pageSize));
  } catch (e: any) {
    info.value = { msg: e?.message || '加载失败', kind: 'error' };
  } finally {
    loading.value = false;
  }
}

async function loadMe() {
  try {
    me.value = await get<{ id: string; role: string }>('/users/me');
    isSudo.value = me.value.role === 'sudo';
  } catch {
    isSudo.value = false;
  }
}

function doSearch() {
  page.value = 1;
  load();
}
function goPage(p: number) {
  if (p < 1 || p > totalPages.value) return;
  page.value = p;
  load();
}

function openCreate() {
  createForm.value = { username: '', password: '', role: 'user', displayName: '', email: '' };
  createOpen.value = true;
}

async function create() {
  const f = createForm.value;
  if (!f.username.trim() || f.password.length < 6) {
    info.value = { msg: '请填写用户名，密码至少 6 位', kind: 'error' };
    return;
  }
  try {
    await post('/users', {
      username: f.username.trim(),
      password: f.password,
      role: f.role,
      displayName: f.displayName.trim(),
      email: f.email.trim(),
    });
    toastShow('', '用户已创建', { type: 'success' });
    createOpen.value = false;
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '创建失败', kind: 'error' };
  }
}

function openEdit(u: User) {
  editTarget.value = u;
  editForm.value = {
    displayName: u.displayName || '',
    email: u.email || '',
    role: u.role,
    password: '',
  };
  editOpen.value = true;
}

async function applyEdit() {
  if (!editTarget.value) return;
  const body: Record<string, unknown> = {
    displayName: editForm.value.displayName.trim(),
    email: editForm.value.email.trim(),
  };
  if (isSudo.value && editTarget.value.id !== me.value?.id) {
    body.role = editForm.value.role;
    if (editForm.value.password) body.password = editForm.value.password;
  }
  try {
    await put(`/users/${editTarget.value.id}`, body);
    toastShow('', '用户信息已更新', { type: 'success' });
    editOpen.value = false;
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '更新失败', kind: 'error' };
  }
}

async function toggleActive(u: User) {
  try {
    await put(`/users/${u.id}/toggle-active`, {});
    toastShow('', u.isActive ? '用户已禁用' : '用户已启用', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '操作失败', kind: 'error' };
  }
}

async function removeUser(u: User) {
  if (!confirm(`确定删除用户「${u.username}」? 该操作不可恢复。`)) return;
  try {
    await del(`/users/${u.id}`);
    toastShow('', '用户已删除', { type: 'success' });
    await load();
  } catch (e: any) {
    info.value = { msg: e?.message || '删除失败', kind: 'error' };
  }
}

function fmtDate(s: string | null) {
  return s ? new Date(s).toLocaleString('zh-CN') : '—';
}

onMounted(() => {
  loadMe();
  load();
});
</script>

<template>
  <div class="page">
    <div class="title-row">
      <WinTextBlock Text="用户管理" Style="Title" />
      <WinButton v-if="isSudo" Style="Accent" @click="openCreate">新建用户</WinButton>
    </div>

    <WinInfoBar
      v-if="info"
      :Message="info.msg"
      :Severity="info.kind === 'error' ? 'Error' : info.kind === 'success' ? 'Success' : 'Informational'"
    />

    <div class="toolbar">
      <WinTextBox v-model:Text="search" Placeholder="搜索用户名 / 显示名 / 邮箱" @keyup.enter="doSearch" />
      <WinButton Style="Default" @click="doSearch">搜索</WinButton>
    </div>

    <div v-if="loading" class="center-note">加载中…</div>
    <div v-else-if="!users.length" class="center-note">暂无用户</div>

    <div v-else class="user-list">
      <div v-for="u in users" :key="u.id" class="user-item" :class="{ inactive: !u.isActive }">
        <div class="user-main">
          <div class="user-name">
            {{ u.displayName || u.username }}
            <span class="username">@{{ u.username }}</span>
            <span class="tag-mini" :class="{ sudo: u.role === 'sudo' }">{{ u.role === 'sudo' ? '超级管理员' : '用户' }}</span>
            <span v-if="!u.isActive" class="tag-mini danger">已禁用</span>
          </div>
          <div class="user-meta">
            <span v-if="u.email">{{ u.email }}</span>
            <span>创建: {{ fmtDate(u.createdAt) }}</span>
            <span>最后登录: {{ fmtDate(u.lastLoginAt) }}</span>
          </div>
        </div>
        <div class="user-actions">
          <WinButton Style="Default" @click="openEdit(u)">修改</WinButton>
          <WinButton
            v-if="isSudo && u.id !== me?.id"
            Style="Default"
            @click="toggleActive(u)"
          >{{ u.isActive ? '禁用' : '启用' }}</WinButton>
          <WinButton
            v-if="isSudo && u.id !== me?.id"
            Style="Default"
            @click="removeUser(u)"
          >删除</WinButton>
        </div>
      </div>
    </div>

    <div class="pager" v-if="totalPages > 1">
      <WinButton Style="Default" :IsEnabled="page > 1" @click="goPage(page - 1)">上一页</WinButton>
      <span class="pager-info">第 {{ page }} / {{ totalPages }} 页 · 共 {{ total }} 人</span>
      <WinButton Style="Default" :IsEnabled="page < totalPages" @click="goPage(page + 1)">下一页</WinButton>
    </div>

    <WinContentDialog :IsOpen="createOpen" @close="createOpen = false" Title="新建用户" CloseButtonText="取消">
      <div class="usr-form">
        <label>用户名 *</label>
        <WinTextBox v-model:Text="createForm.username" Placeholder="登录名" />

        <label>初始密码 *</label>
        <WinPasswordBox v-model:Password="createForm.password" Placeholder="至少 6 位" />

        <label>角色</label>
        <WinComboBox :ItemsSource="roleOptions" SelectedValuePath="v" DisplayMemberPath="l" v-model:SelectedValue="createForm.role" />

        <label>显示名</label>
        <WinTextBox v-model:Text="createForm.displayName" Placeholder="可选" />

        <label>邮箱</label>
        <WinTextBox v-model:Text="createForm.email" Placeholder="可选" />

        <WinButton Style="Accent" @click="create">创建</WinButton>
      </div>
    </WinContentDialog>

    <WinContentDialog :IsOpen="editOpen" @close="editOpen = false" Title="修改用户" CloseButtonText="取消">
      <div class="usr-form" v-if="editTarget">
        <div class="edit-head">{{ editTarget.username }}</div>

        <label>显示名</label>
        <WinTextBox v-model:Text="editForm.displayName" Placeholder="可选" />

        <label>邮箱</label>
        <WinTextBox v-model:Text="editForm.email" Placeholder="可选" />

        <template v-if="isSudo && editTarget.id !== me?.id">
          <label>角色</label>
          <WinComboBox :ItemsSource="roleOptions" SelectedValuePath="v" DisplayMemberPath="l" v-model:SelectedValue="editForm.role" />

          <label>重置密码</label>
          <WinPasswordBox v-model:Password="editForm.password" Placeholder="留空表示不修改" />
        </template>

        <div class="btn-row">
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
.toolbar { display: flex; gap: 10px; max-width: 480px; }
.center-note { padding: 40px; text-align: center; color: var(--text-secondary); }
.user-list { display: flex; flex-direction: column; gap: 10px; max-width: 760px; }
.user-item { display: flex; gap: 12px; align-items: center; justify-content: space-between; background: var(--subtle-secondary); border-radius: 8px; padding: 12px 14px; }
.user-item.inactive { opacity: 0.55; }
.user-name { font-weight: 600; font-size: 14px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.username { font-weight: 400; font-size: 12px; opacity: 0.6; }
.tag-mini { font-size: 11px; background: var(--card-bg); color: var(--text-secondary); border-radius: 8px; padding: 1px 7px; }
.tag-mini.sudo { color: var(--accent); }
.tag-mini.danger { color: var(--SystemFillColorCriticalBrush, #d13438); }
.user-meta { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 5px; font-size: 12px; opacity: 0.65; }
.user-actions { display: flex; gap: 8px; flex-shrink: 0; }
.pager { display: flex; align-items: center; gap: 14px; }
.pager-info { font-size: 13px; color: var(--text-secondary); }
.usr-form { display: flex; flex-direction: column; gap: 8px; min-width: 360px; }
.usr-form label { font-size: 12px; opacity: 0.7; }
.edit-head { font-size: 15px; font-weight: 600; margin-bottom: 4px; }
.btn-row { display: flex; gap: 10px; margin-top: 4px; }
</style>
