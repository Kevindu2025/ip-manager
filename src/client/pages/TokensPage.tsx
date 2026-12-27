import React, { useState, useEffect, useCallback } from 'react';
import {
  makeStyles,
  Text,
  Button,
  Input,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Spinner,
  tokens,
  Badge,
  Tooltip,
  Checkbox,
  RadioGroup,
  Radio,
  Field,
  Textarea,
} from '@fluentui/react-components';
import {
  DeleteRegular,
  CopyRegular,
  AddRegular,
  EyeRegular,
  EyeOffRegular,
  InfoRegular,
  EditRegular,
} from '@fluentui/react-icons';
import {
  fetchTokens,
  createToken as apiCreateToken,
  revokeToken as apiRevokeToken,
  updateToken as apiUpdateToken,
  deleteTokenPermanently,
  fetchDefaultKey,
  type ApiToken,
  type CreateTokenInput,
} from '../api/tokens';

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '16px' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  card: {
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '8px',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  cardRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' },
  tokenPrefix: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '14px',
    fontWeight: 600,
    color: tokens.colorBrandForeground1,
    cursor: 'pointer',
    userSelect: 'all',
  },
  label: { fontSize: '11px', fontWeight: 600, color: tokens.colorNeutralForeground3, textTransform: 'uppercase' },
  value: { fontSize: '13px' },
  actions: { display: 'flex', gap: '4px' },
  newTokenBox: {
    background: tokens.colorNeutralBackground2,
    border: `1px solid ${tokens.colorBrandStroke1}`,
    borderRadius: '4px',
    padding: '12px',
    wordBreak: 'break-all',
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '13px',
  },
  fieldGroup: { display: 'flex', flexDirection: 'column', gap: '8px' },
  permissionBadgeRow: { display: 'flex', gap: '6px', flexWrap: 'wrap' as const },
  revokeBadge: { background: tokens.colorPaletteRedBackground2, color: tokens.colorPaletteRedForeground2 },
});

const PERMISSIONS: Array<{ key: string; label: string; desc: string }> = [
  { key: 'read', label: '只读', desc: '可调用 GET 接口（查询主机/文件/日志）' },
  { key: 'write', label: '读写', desc: '可调用 GET/POST/PATCH/DELETE（修改配置）' },
  { key: 'admin', label: '管理员', desc: '可执行所有操作，包括用户管理、插件安装' },
];

export function TokensPage() {
  const styles = useStyles();
  const [apiTokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [editingToken, setEditingToken] = useState<ApiToken | null>(null);
  const [form, setForm] = useState<CreateTokenInput>({
    name: '',
    description: '',
    permissions: ['read'],
    neverExpires: false,
    expiresInDays: 90,
  });
  const [creating, setCreating] = useState(false);
  const [newTokenDisplay, setNewTokenDisplay] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showDefaultKey, setShowDefaultKey] = useState(false);
  const [defaultKey, setDefaultKey] = useState('');
  const [visibleTokenIds, setVisibleTokenIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    try {
      const stored = localStorage.getItem('ipm-api-key');
      if (stored && !stored.includes('****')) {
        setDefaultKey(stored);
        return;
      }
      if (stored && stored.includes('****')) {
        localStorage.removeItem('ipm-api-key');
      }
      fetchDefaultKey()
        .then((key) => {
          if (key) {
            setDefaultKey(key);
            try {
              localStorage.setItem('ipm-api-key', key);
            } catch {}
          }
        })
        .catch(() => {});
    } catch {}
  }, []);

  const loadTokens = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchTokens();
      setTokens(data);
    } catch {}
    setLoading(false);
  }, []);

  useEffect(() => {
    loadTokens();
  }, [loadTokens]);

  const resetForm = () =>
    setForm({ name: '', description: '', permissions: ['read'], neverExpires: false, expiresInDays: 90 });

  const submitCreate = async () => {
    if (!form.name.trim()) {
      setError('请输入名称');
      return;
    }
    if (!form.neverExpires && (!form.expiresInDays || form.expiresInDays < 1)) {
      setError('有效天数必须 ≥ 1，或选择"永不过期"');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const result = await apiCreateToken(form);
      setNewTokenDisplay(result.token);
      resetForm();
      loadTokens();
    } catch (e: unknown) {
      setError((e as Error).message);
    }
    setCreating(false);
  };

  const submitEdit = async () => {
    if (!editingToken) return;
    setCreating(true);
    setError('');
    try {
      await apiUpdateToken(editingToken.id, {
        name: form.name,
        description: form.description,
        permissions: form.permissions,
      });
      setShowCreate(false);
      setEditingToken(null);
      resetForm();
      loadTokens();
    } catch (e: unknown) {
      setError((e as Error).message);
    }
    setCreating(false);
  };

  const handleRevoke = async (id: string) => {
    if (!confirm('确认吊销此令牌？吊销后可恢复，但不可再使用此令牌访问 API。')) return;
    try {
      await apiRevokeToken(id);
      loadTokens();
    } catch {}
  };

  const handlePermanentDelete = async (id: string, name: string) => {
    if (!confirm(`⚠️ 警告：将永久删除令牌 "${name}"，此操作不可恢复！\n\n确认永久删除？`)) return;
    if (!confirm(`最后一次确认：永久删除 "${name}"？`)) return;
    try {
      await deleteTokenPermanently(id);
      loadTokens();
    } catch (e: unknown) {
      alert('删除失败: ' + (e as Error).message);
    }
  };

  const togglePermission = (key: string) => {
    setForm((f) => ({
      ...f,
      permissions: f.permissions.includes(key) ? f.permissions.filter((p) => p !== key) : [...f.permissions, key],
    }));
  };

  const toggleTokenVisibility = (id: string) => {
    setVisibleTokenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openEdit = (t: ApiToken) => {
    setEditingToken(t);
    setForm({
      name: t.name,
      description: t.description || '',
      permissions: t.permissions,
      neverExpires: t.neverExpires,
      expiresInDays: t.expiresAt ? Math.ceil((new Date(t.expiresAt).getTime() - Date.now()) / 86400000) : 90,
    });
    setNewTokenDisplay(null);
    setError('');
    setShowCreate(true);
  };

  const closeDialog = () => {
    setShowCreate(false);
    setEditingToken(null);
    setNewTokenDisplay(null);
    setError('');
    resetForm();
  };

  const renderTokenDisplay = (t: ApiToken) => {
    if (visibleTokenIds.has(t.id)) {
      return (
        <span className={styles.tokenPrefix} title="再次点击隐藏" onClick={() => toggleTokenVisibility(t.id)}>
          {t.tokenPrefix}••••••••{/* masked — full token never returned by API */}
        </span>
      );
    }
    return (
      <span className={styles.tokenPrefix} title="点击显示" onClick={() => toggleTokenVisibility(t.id)}>
        {t.tokenPrefix}
      </span>
    );
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <Text size={500} weight="semibold">
          API 令牌管理
        </Text>
        <Button
          icon={<AddRegular />}
          appearance="primary"
          onClick={() => {
            setEditingToken(null);
            resetForm();
            setShowCreate(true);
          }}
        >
          创建令牌
        </Button>
      </div>

      {defaultKey && (
        <div className={styles.card}>
          <div className={styles.cardRow}>
            <span className={styles.label}>默认 API 密钥（网页会话用）</span>
            <Button
              icon={showDefaultKey ? <EyeOffRegular /> : <EyeRegular />}
              size="small"
              appearance="subtle"
              onClick={() => setShowDefaultKey(!showDefaultKey)}
            />
          </div>
          <div className={styles.cardRow}>
            <span
              style={{
                fontFamily: '"JetBrains Mono", Consolas, monospace',
                fontSize: '13px',
                wordBreak: 'break-all',
                color: showDefaultKey ? tokens.colorNeutralForeground1 : tokens.colorNeutralForeground3,
              }}
            >
              {showDefaultKey ? defaultKey : defaultKey.slice(0, 10) + '••••••••' + defaultKey.slice(-8)}
            </span>
            <Tooltip content="掩码显示（完整密钥仅存于服务器）" relationship="label">
              <Button
                icon={<CopyRegular />}
                size="small"
                appearance="subtle"
                onClick={() => navigator.clipboard.writeText(defaultKey)}
              />
            </Tooltip>
          </div>
        </div>
      )}

      {loading ? (
        <Spinner />
      ) : apiTokens.length === 0 ? (
        <Text style={{ color: tokens.colorNeutralForeground3, padding: '40px 0', textAlign: 'center' as const }}>
          暂无 API 令牌
        </Text>
      ) : (
        apiTokens.map((t) => (
          <div key={t.id} className={styles.card} style={{ opacity: t.isActive ? 1 : 0.5 }}>
            <div className={styles.cardRow}>
              <div>
                <Text weight="semibold">{t.name}</Text>
                {!t.isActive && (
                  <Badge appearance="filled" className={styles.revokeBadge} style={{ marginLeft: '8px' }}>
                    已吊销
                  </Badge>
                )}
              </div>
              <div className={styles.actions}>
                <Tooltip content="编辑" relationship="label">
                  <Button icon={<EditRegular />} size="small" appearance="subtle" onClick={() => openEdit(t)} />
                </Tooltip>
                {t.isActive && (
                  <Tooltip content="吊销" relationship="label">
                    <Button
                      icon={<DeleteRegular />}
                      size="small"
                      appearance="subtle"
                      onClick={() => handleRevoke(t.id)}
                    />
                  </Tooltip>
                )}
                <Tooltip content="永久删除" relationship="label">
                  <Button
                    icon={<DeleteRegular />}
                    size="small"
                    appearance="subtle"
                    style={{ color: tokens.colorPaletteRedForeground1 }}
                    onClick={() => handlePermanentDelete(t.id, t.name)}
                  />
                </Tooltip>
              </div>
            </div>

            {t.description && (
              <div className={styles.cardRow}>
                <span className={styles.label}>描述</span>
                <span className={styles.value} style={{ color: tokens.colorNeutralForeground2 }}>
                  {t.description}
                </span>
              </div>
            )}

            <div className={styles.cardRow}>
              <span className={styles.label}>令牌前缀</span>
              {renderTokenDisplay(t)}
              <Tooltip content="复制前缀" relationship="label">
                <Button
                  icon={<CopyRegular />}
                  size="small"
                  appearance="subtle"
                  onClick={() => navigator.clipboard.writeText(t.tokenPrefix)}
                />
              </Tooltip>
            </div>

            <div className={styles.cardRow}>
              <span className={styles.label}>权限</span>
              <div className={styles.permissionBadgeRow}>
                {t.permissions.map((p) => (
                  <Badge
                    key={p}
                    appearance="filled"
                    color={p === 'admin' ? 'danger' : p === 'write' ? 'warning' : 'informative'}
                  >
                    {p}
                  </Badge>
                ))}
              </div>
            </div>

            <div className={styles.cardRow}>
              <span className={styles.label}>创建时间</span>
              <span className={styles.value}>{new Date(t.createdAt).toLocaleString()}</span>
            </div>

            <div className={styles.cardRow}>
              <span className={styles.label}>过期</span>
              <span className={styles.value}>
                {t.neverExpires ? (
                  <Badge appearance="filled" color="success">
                    永不过期
                  </Badge>
                ) : t.expiresAt ? (
                  new Date(t.expiresAt).toLocaleString()
                ) : (
                  <span style={{ color: tokens.colorNeutralForeground3 }}>—</span>
                )}
              </span>
            </div>

            {t.lastUsedAt && (
              <div className={styles.cardRow}>
                <span className={styles.label}>最后使用</span>
                <span className={styles.value}>{new Date(t.lastUsedAt).toLocaleString()}</span>
              </div>
            )}
          </div>
        ))
      )}

      <Dialog
        open={showCreate}
        onOpenChange={(_, d) => {
          if (!d.open) closeDialog();
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{editingToken ? '编辑 API 令牌' : '创建 API 令牌'}</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '12px', minWidth: '500px' }}>
              {error && <Text style={{ color: tokens.colorPaletteRedForeground1 }}>⚠ {error}</Text>}

              {newTokenDisplay ? (
                <div>
                  <Text weight="semibold" style={{ color: tokens.colorPaletteGreenForeground1 }}>
                    ✔ 令牌已创建（仅显示一次，请立即复制保存）
                  </Text>
                  <div className={styles.newTokenBox} style={{ marginTop: '8px' }}>
                    {newTokenDisplay}
                  </div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                    <Button
                      icon={<CopyRegular />}
                      appearance="primary"
                      onClick={() => navigator.clipboard.writeText(newTokenDisplay)}
                    >
                      复制令牌
                    </Button>
                    <Button
                      onClick={() => {
                        navigator.clipboard.writeText(newTokenDisplay).catch(() => {});
                        closeDialog();
                      }}
                    >
                      已复制，关闭
                    </Button>
                  </div>
                  <Text style={{ fontSize: '12px', color: tokens.colorNeutralForeground3, marginTop: '8px' }}>
                    ⚠ 此令牌将以 sk- 开头，全长 67 个字符。丢失后无法再次查看，请妥善保管。
                  </Text>
                </div>
              ) : (
                <>
                  <Field label="名称" required>
                    <Input
                      placeholder="例如：CI 部署令牌"
                      value={form.name}
                      onChange={(_, d) => setForm((f) => ({ ...f, name: d.value }))}
                    />
                  </Field>

                  <Field label="描述（可选）">
                    <Textarea
                      placeholder="说明此令牌的用途，如：用于 Jenkins 自动化部署"
                      value={form.description}
                      onChange={(_, d) => setForm((f) => ({ ...f, description: d.value }))}
                      rows={2}
                    />
                  </Field>

                  <Field label="权限">
                    <div className={styles.fieldGroup}>
                      {PERMISSIONS.map((p) => (
                        <Checkbox
                          key={p.key}
                          label={
                            <span>
                              <strong>{p.label}</strong> —{' '}
                              <span style={{ color: tokens.colorNeutralForeground3 }}>{p.desc}</span>
                            </span>
                          }
                          checked={form.permissions.includes(p.key)}
                          onChange={() => togglePermission(p.key)}
                        />
                      ))}
                    </div>
                  </Field>

                  <Field label="有效期">
                    <RadioGroup
                      value={form.neverExpires ? 'never' : 'days'}
                      onChange={(_, d) => setForm((f) => ({ ...f, neverExpires: d.value === 'never' }))}
                    >
                      <Radio value="never" label="永不过期" />
                      <Radio
                        value="days"
                        label={
                          <span style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                            限定天数
                            {!form.neverExpires && (
                              <Input
                                type="number"
                                min={1}
                                max={3650}
                                value={String(form.expiresInDays)}
                                onChange={(_, d) => setForm((f) => ({ ...f, expiresInDays: parseInt(d.value) || 90 }))}
                                style={{ width: '80px' }}
                              />
                            )}
                            {!form.neverExpires && <span style={{ color: tokens.colorNeutralForeground3 }}>天</span>}
                          </span>
                        }
                      />
                    </RadioGroup>
                  </Field>

                  <div
                    style={{
                      background: tokens.colorNeutralBackground2,
                      padding: '8px 12px',
                      borderRadius: '4px',
                      fontSize: '12px',
                      color: tokens.colorNeutralForeground2,
                    }}
                  >
                    ℹ 创建后将生成一个 sk- 开头的 67 字符令牌（包含 32 字节随机熵），仅显示一次。
                  </div>
                </>
              )}
            </DialogContent>
            <DialogActions>
              {newTokenDisplay ? (
                <Button appearance="primary" onClick={closeDialog}>
                  完成
                </Button>
              ) : (
                <>
                  <Button appearance="secondary" onClick={closeDialog}>
                    取消
                  </Button>
                  <Button appearance="primary" onClick={editingToken ? submitEdit : submitCreate} disabled={creating}>
                    {creating ? '保存中...' : editingToken ? '保存' : '创建'}
                  </Button>
                </>
              )}
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
