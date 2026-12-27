import React, { useState, useEffect, useCallback } from 'react';
import {
  makeStyles,
  Text,
  Button,
  Input,
  Card,
  CardHeader,
  Badge,
  Spinner,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Field,
  Select,
  tokens,
  Tooltip,
  Switch,
} from '@fluentui/react-components';
import {
  DeleteRegular,
  AddRegular,
  EditRegular,
  ArrowSyncFilled,
  PersonFilled,
  SearchRegular,
  KeyRegular,
  DismissRegular,
  LockClosedFilled,
} from '@fluentui/react-icons';
import { get, post, del, put } from '../api/client';
import { getAuthToken } from '../api/tokenSafe';
import { ContextMenu } from '../components/ContextMenu';
import { useContextMenu } from '../hooks/useContextMenu';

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

interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '16px' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' },
  headerActions: { display: 'flex', gap: '8px', alignItems: 'center' },
  profileCard: {
    display: 'flex',
    alignItems: 'center',
    gap: '16px',
    padding: '16px',
    borderRadius: '8px',
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
  },
  profileInfo: { display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '12px' },
  card: { padding: '16px' },
  cardRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginTop: '6px' },
  label: { fontSize: '11px', fontWeight: 600, color: tokens.colorNeutralForeground3, textTransform: 'uppercase' },
  value: { fontSize: '13px' },
  actions: { display: 'flex', gap: '4px', marginTop: '8px', flexWrap: 'wrap' },
  searchBar: { display: 'flex', gap: '8px', alignItems: 'center' },
  pagination: { display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', marginTop: '8px' },
  empty: { textAlign: 'center', padding: '40px', color: tokens.colorNeutralForeground3 },
});

const roleColor = (r: string) =>
  r === 'admin' ? ('severe' as const) : r === 'sudo' ? ('danger' as const) : ('informative' as const);

export function UsersPage() {
  const styles = useStyles();
  const { ctxTarget, onContextMenu, closeContextMenu } = useContextMenu();
  const [users, setUsers] = useState<User[]>([]);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pwdDialogOpen, setPwdDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<User | null>(null);
  const [form, setForm] = useState({ username: '', password: '', role: 'user', displayName: '', email: '' });
  const [pwdForm, setPwdForm] = useState({ oldPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  const [ctxUserId, setCtxUserId] = useState<string | null>(null);

  const loadUsers = useCallback(
    async (s?: string, p?: number) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        const searchVal = s ?? search;
        const pageVal = p ?? page;
        if (searchVal) params.set('search', searchVal);
        params.set('page', String(pageVal));
        params.set('pageSize', '20');
        const res = await fetch(`/api/v1/users?${params}`, {
          headers: { Authorization: `Bearer ${getAuthToken() || ''}` },
        });
        const json = await res.json();
        if (json.code === 200) {
          setUsers(json.data || []);
          setPagination(json.pagination || null);
        }
      } catch {}
      setLoading(false);
    },
    [search, page],
  );

  const loadCurrentUser = useCallback(async () => {
    try {
      const d = await get<User>('/users/me');
      setCurrentUser(d);
    } catch {}
  }, []);

  useEffect(() => {
    loadCurrentUser();
  }, [loadCurrentUser]);
  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const doSearch = () => {
    setSearch(searchInput);
    setPage(1);
  };

  const openCreate = () => {
    setEditTarget(null);
    setForm({ username: '', password: '', role: 'user', displayName: '', email: '' });
    setDialogOpen(true);
  };

  const openEdit = (u: User) => {
    setEditTarget(u);
    setForm({
      username: u.username,
      password: '',
      role: u.role,
      displayName: u.displayName || '',
      email: u.email || '',
    });
    setDialogOpen(true);
  };

  const save = async () => {
    if (!form.username) return;
    if (!editTarget && !form.password) return;
    setSaving(true);
    try {
      if (editTarget) {
        const body: Record<string, unknown> = { displayName: form.displayName || null, email: form.email || null };
        if (canManage) {
          body.role = form.role;
          if (form.password) body.password = form.password;
        }
        if (isSelf(editTarget.id) && !canManage) {
          await put(`/users/me`, body);
        } else {
          await put(`/users/${editTarget.id}`, body);
        }
      } else {
        await post('/users', form);
      }
      setDialogOpen(false);
      loadUsers();
      loadCurrentUser();
    } catch {}
    setSaving(false);
  };

  const remove = async (id: string) => {
    if (!confirm('确定删除此用户？')) return;
    try {
      await del(`/users/${id}`);
      loadUsers();
    } catch {}
  };

  const toggleActive = async (id: string) => {
    try {
      await put(`/users/${id}/toggle-active`, {});
      loadUsers();
    } catch {}
  };

  const changePassword = async () => {
    if (!pwdForm.oldPassword || !pwdForm.newPassword) return;
    if (pwdForm.newPassword.length < 6) {
      alert('新密码至少 6 位');
      return;
    }
    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      alert('两次密码不一致');
      return;
    }
    setSaving(true);
    try {
      await put('/users/me/password', { oldPassword: pwdForm.oldPassword, newPassword: pwdForm.newPassword });
      setPwdDialogOpen(false);
      setPwdForm({ oldPassword: '', newPassword: '', confirmPassword: '' });
      alert('密码已修改');
    } catch {}
    setSaving(false);
  };

  const isSelf = (id: string) => currentUser?.id === id;
  const isSudo = currentUser?.role === 'sudo';
  const canManage = isSudo;
  const canEditUser = (u: User) => isSudo || isSelf(u.id);

  return (
    <div className={styles.container}>
      {/* Current user profile */}
      {currentUser && (
        <div className={styles.profileCard}>
          <PersonFilled style={{ fontSize: '32px', color: tokens.colorBrandForeground1 }} />
          <div className={styles.profileInfo}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Text weight="semibold">{currentUser.displayName || currentUser.username}</Text>
              <Badge appearance="filled" color={roleColor(currentUser.role)}>
                {currentUser.role}
              </Badge>
            </div>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              {currentUser.username}
              {currentUser.email ? ` · ${currentUser.email}` : ''}
            </Text>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <Button icon={<EditRegular />} onClick={() => openEdit(currentUser)}>
              编辑我的信息
            </Button>
            <Button icon={<LockClosedFilled />} onClick={() => setPwdDialogOpen(true)}>
              修改密码
            </Button>
          </div>
        </div>
      )}

      {/* Header */}
      <div className={styles.header}>
        <Text size={500} weight="semibold">
          用户管理
        </Text>
        <div className={styles.headerActions}>
          <div className={styles.searchBar}>
            <Input
              placeholder="搜索用户名/名称/邮箱..."
              value={searchInput}
              onChange={(_, v) => setSearchInput(v.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') doSearch();
              }}
              contentBefore={<SearchRegular />}
              style={{ width: '220px' }}
            />
            {search && (
              <Button
                size="small"
                icon={<DismissRegular />}
                onClick={() => {
                  setSearchInput('');
                  setSearch('');
                  setPage(1);
                }}
              />
            )}
          </div>
          <Button icon={<ArrowSyncFilled />} onClick={() => loadUsers()}>
            刷新
          </Button>
          {canManage && (
            <Button icon={<AddRegular />} appearance="primary" onClick={openCreate}>
              添加用户
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <Spinner />
      ) : users.length === 0 ? (
        <div className={styles.empty}>暂无用户</div>
      ) : (
        <>
          <div className={styles.grid}>
            {users.map((u) => {
              const self = isSelf(u.id);
              return (
                <Card
                  key={u.id}
                  className={styles.card}
                  style={{ opacity: u.isActive ? 1 : 0.6 }}
                  onContextMenu={(e) => {
                    onContextMenu(e);
                    setCtxUserId(u.id);
                  }}
                >
                  <CardHeader
                    header={
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Text weight="semibold">{u.displayName || u.username}</Text>
                        <Badge appearance="filled" color={roleColor(u.role)}>
                          {u.role}
                        </Badge>
                        {!u.isActive && (
                          <Badge appearance="filled" color="danger">
                            已禁用
                          </Badge>
                        )}
                        {self && (
                          <Badge appearance="filled" color="brand">
                            当前
                          </Badge>
                        )}
                      </div>
                    }
                  />
                  <div className={styles.cardRow}>
                    <span className={styles.label}>用户名</span>
                    <span className={styles.value}>{u.username}</span>
                  </div>
                  {u.email && (
                    <div className={styles.cardRow}>
                      <span className={styles.label}>邮箱</span>
                      <span className={styles.value}>{u.email}</span>
                    </div>
                  )}
                  {u.lastLoginAt && (
                    <div className={styles.cardRow}>
                      <span className={styles.label}>最后登录</span>
                      <span className={styles.value}>{new Date(u.lastLoginAt).toLocaleString()}</span>
                    </div>
                  )}
                  <div className={styles.cardRow}>
                    <span className={styles.label}>创建时间</span>
                    <span className={styles.value}>{new Date(u.createdAt).toLocaleString()}</span>
                  </div>
                  <div className={styles.actions}>
                    {canEditUser(u) && (
                      <Tooltip content={isSelf(u.id) ? '编辑我的信息' : '编辑'} relationship="label">
                        <Button size="small" icon={<EditRegular />} onClick={() => openEdit(u)} />
                      </Tooltip>
                    )}
                    {canManage && (
                      <Tooltip content={u.isActive ? '禁用' : '启用'} relationship="label">
                        <Button size="small" onClick={() => toggleActive(u.id)} disabled={self}>
                          {u.isActive ? '禁用' : '启用'}
                        </Button>
                      </Tooltip>
                    )}
                    {canManage && (
                      <Tooltip content="删除" relationship="label">
                        <Button
                          size="small"
                          appearance="outline"
                          icon={<DeleteRegular />}
                          onClick={() => remove(u.id)}
                          disabled={self}
                        />
                      </Tooltip>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Pagination */}
          {pagination && pagination.totalPages > 1 && (
            <div className={styles.pagination}>
              <Button size="small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                上一页
              </Button>
              <Text size={200}>
                {page} / {pagination.totalPages} (共 {pagination.total} 条)
              </Text>
              <Button size="small" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>
                下一页
              </Button>
            </div>
          )}
        </>
      )}

      <ContextMenu
        items={[
          {
            key: 'edit',
            label:
              ctxUserId && users.find((x) => x.id === ctxUserId) && isSelf(ctxUserId) ? '编辑我的信息' : '编辑用户',
            icon: <EditRegular />,
            onClick: () => {
              const u = users.find((x) => x.id === ctxUserId);
              if (u && canEditUser(u)) openEdit(u);
            },
          },
          ...(canManage
            ? [
                {
                  key: 'toggle' as const,
                  label: users.find((x) => x.id === ctxUserId)?.isActive ? '禁用' : '启用',
                  icon: <LockClosedFilled />,
                  onClick: () => {
                    if (ctxUserId) toggleActive(ctxUserId);
                  },
                },
                {
                  key: 'delete' as const,
                  label: '删除用户',
                  icon: <DeleteRegular />,
                  danger: true,
                  onClick: () => {
                    if (ctxUserId) remove(ctxUserId);
                  },
                },
              ]
            : []),
        ]}
        target={ctxTarget}
        onClose={closeContextMenu}
      />

      {/* Create/Edit dialog */}
      <Dialog
        open={dialogOpen}
        onOpenChange={(_, d) => {
          if (!d.open) setDialogOpen(false);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{editTarget ? (isSelf(editTarget.id) ? '编辑我的信息' : '编辑用户') : '添加用户'}</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <Field label="用户名">
                <Input
                  value={form.username}
                  onChange={(_, v) => setForm((p) => ({ ...p, username: v.value }))}
                  disabled={!!editTarget}
                />
              </Field>
              {canManage && editTarget && (
                <Field label="新密码（留空不修改，至少 6 位）">
                  <Input
                    type="password"
                    value={form.password}
                    onChange={(_, v) => setForm((p) => ({ ...p, password: v.value }))}
                  />
                </Field>
              )}
              {!editTarget && (
                <Field label="密码（至少 6 位）">
                  <Input
                    type="password"
                    value={form.password}
                    onChange={(_, v) => setForm((p) => ({ ...p, password: v.value }))}
                  />
                </Field>
              )}
              {canManage && (
                <Field label="角色">
                  <Select value={form.role} onChange={(_, d) => setForm((p) => ({ ...p, role: d.value }))}>
                    <option value="user">普通用户</option>
                    <option value="admin">管理员</option>
                    <option value="sudo">超级用户</option>
                  </Select>
                </Field>
              )}
              <Field label="显示名称">
                <Input value={form.displayName} onChange={(_, v) => setForm((p) => ({ ...p, displayName: v.value }))} />
              </Field>
              <Field label="邮箱">
                <Input value={form.email} onChange={(_, v) => setForm((p) => ({ ...p, email: v.value }))} />
              </Field>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setDialogOpen(false)}>
                取消
              </Button>
              <Button appearance="primary" onClick={save} disabled={saving}>
                {saving ? '保存中...' : '保存'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* Change password dialog */}
      <Dialog
        open={pwdDialogOpen}
        onOpenChange={(_, d) => {
          if (!d.open) {
            setPwdDialogOpen(false);
            setPwdForm({ oldPassword: '', newPassword: '', confirmPassword: '' });
          }
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>修改密码</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <Field label="当前密码">
                <Input
                  type="password"
                  value={pwdForm.oldPassword}
                  onChange={(_, v) => setPwdForm((p) => ({ ...p, oldPassword: v.value }))}
                />
              </Field>
              <Field label="新密码（至少 6 位）">
                <Input
                  type="password"
                  value={pwdForm.newPassword}
                  onChange={(_, v) => setPwdForm((p) => ({ ...p, newPassword: v.value }))}
                />
              </Field>
              <Field label="确认新密码">
                <Input
                  type="password"
                  value={pwdForm.confirmPassword}
                  onChange={(_, v) => setPwdForm((p) => ({ ...p, confirmPassword: v.value }))}
                />
              </Field>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setPwdDialogOpen(false)}>
                取消
              </Button>
              <Button appearance="primary" onClick={changePassword} disabled={saving}>
                {saving ? '修改中...' : '修改'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
