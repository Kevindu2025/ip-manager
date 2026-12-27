import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Input,
  Field,
  Switch,
  Select,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { AddCircleRegular, DeleteRegular } from '@fluentui/react-icons';
import { createHost } from '../../api/hosts';
import { fetchUsers, UserInfo } from '../../api/users';
import type { WebuiEntry, VmEntry, Visibility } from '../../../shared/types';

const useStyles = makeStyles({
  content: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  row: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '12px',
  },
  sectionTitle: {
    fontSize: '13px',
    fontWeight: 600,
    marginTop: '4px',
  },
  subRow: {
    display: 'flex',
    gap: '8px',
    alignItems: 'flex-end',
  },
});

interface HostFormProps {
  open: boolean;
  onClose: () => void;
  onCreated?: () => void;
}

export function HostForm({ open, onClose, onCreated }: HostFormProps) {
  const styles = useStyles();
  const [name, setName] = useState('');
  const [ip, setIp] = useState('');
  const [webuis, setWebuis] = useState<WebuiEntry[]>([{ name: 'WebUI', port: 8080 }]);
  const [vms, setVms] = useState<VmEntry[]>([]);
  const [sshPort, setSshPort] = useState('22');
  const [sshUsername, setSshUsername] = useState('root');
  const [sshPassword, setSshPassword] = useState('');
  const [tags, setTags] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('everyone');
  const [visibleTo, setVisibleTo] = useState<string[]>([]);
  const [sshPasswordMode, setSshPasswordMode] = useState<'save' | 'prompt'>('save');
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visibility === 'specific_users') {
      fetchUsers()
        .then((r) => setUsers(r.data))
        .catch(() => {});
    }
  }, [visibility]);

  const reset = () => {
    setName('');
    setIp('');
    setWebuis([{ name: 'WebUI', port: 8080 }]);
    setVms([]);
    setSshPort('22');
    setSshUsername('root');
    setSshPassword('');
    setTags('');
    setVisibility('everyone');
    setVisibleTo([]);
    setSshPasswordMode('save');
    setError('');
  };

  const validate = (): string | null => {
    if (!name.trim()) return '请输入主机名称';
    const ipRegex = /^(\d{1,3}\.){3}\d{1,3}$/;
    if (!ipRegex.test(ip)) return 'IP 地址格式不正确';
    return null;
  };

  const handleSubmit = async () => {
    const err = validate();
    if (err) {
      setError(err);
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const hasVnc = vms.some((v) => v.hasVnc);
      await createHost({
        name: name.trim(),
        ip: ip.trim(),
        webuis: webuis.filter((w) => w.port > 0),
        vms: vms.filter((v) => v.ip),
        hasVnc,
        sshPort: parseInt(sshPort, 10),
        sshUsername: sshUsername.trim(),
        sshPassword: sshPassword || undefined,
        tags: tags
          ? tags
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
          : undefined,
        visibility,
        visibleTo: visibleTo.length > 0 ? visibleTo : undefined,
        sshPasswordMode,
      });
      reset();
      onCreated?.();
      onClose();
    } catch (e: unknown) {
      setError((e as Error).message || '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(_e, data) => {
        if (!data.open) {
          reset();
          onClose();
        }
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>注册主机</DialogTitle>
          <DialogContent className={styles.content}>
            {error && <div style={{ color: tokens.colorPaletteRedForeground1, fontSize: '13px' }}>{error}</div>}
            <Field label="主机名称 *">
              <Input value={name} onChange={(_, d) => setName(d.value)} placeholder="例如: Web服务器-01" />
            </Field>
            <Field label="IP 地址 *">
              <Input value={ip} onChange={(_, d) => setIp(d.value)} placeholder="192.168.1.100" />
            </Field>

            <div className={styles.sectionTitle}>WebUI 列表</div>
            {webuis.map((w, i) => (
              <div key={i} className={styles.subRow}>
                <Field label="名称" style={{ flex: 1 }}>
                  <Input
                    size="small"
                    value={w.name}
                    onChange={(_, d) => {
                      const next = [...webuis];
                      next[i] = { ...next[i], name: d.value };
                      setWebuis(next);
                    }}
                    placeholder="WebUI"
                  />
                </Field>
                <Field label="端口" style={{ flex: 1 }}>
                  <Input
                    size="small"
                    value={String(w.port)}
                    onChange={(_, d) => {
                      const next = [...webuis];
                      next[i] = { ...next[i], port: parseInt(d.value) || 0 };
                      setWebuis(next);
                    }}
                    placeholder="8080"
                  />
                </Field>
                <Field label="域名" style={{ flex: 1.5 }}>
                  <Input
                    size="small"
                    value={w.domain || ''}
                    onChange={(_, d) => {
                      const next = [...webuis];
                      next[i] = { ...next[i], domain: d.value };
                      setWebuis(next);
                    }}
                    placeholder="admin.internal.com（可选）"
                  />
                </Field>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<DeleteRegular />}
                  onClick={() => setWebuis(webuis.filter((_, j) => j !== i))}
                  disabled={webuis.length <= 1}
                />
              </div>
            ))}
            <Button
              size="small"
              icon={<AddCircleRegular />}
              appearance="outline"
              onClick={() => setWebuis([...webuis, { name: '', port: 0 }])}
            >
              添加 WebUI
            </Button>

            <div className={styles.sectionTitle}>虚拟机列表</div>
            {vms.map((v, i) => (
              <div key={i} className={styles.subRow}>
                <Field label="名称" style={{ flex: 1 }}>
                  <Input
                    size="small"
                    value={v.name}
                    onChange={(_, d) => {
                      const next = [...vms];
                      next[i] = { ...next[i], name: d.value };
                      setVms(next);
                    }}
                    placeholder="VM-1"
                  />
                </Field>
                <Field label="IP" style={{ flex: 1.2 }}>
                  <Input
                    size="small"
                    value={v.ip}
                    onChange={(_, d) => {
                      const next = [...vms];
                      next[i] = { ...next[i], ip: d.value };
                      setVms(next);
                    }}
                    placeholder="10.0.0.50"
                  />
                </Field>
                <Field label="VNC 端口">
                  <Input
                    size="small"
                    value={String(v.vncPort || '')}
                    onChange={(_, d) => {
                      const next = [...vms];
                      next[i] = { ...next[i], vncPort: parseInt(d.value) || 5900 };
                      setVms(next);
                    }}
                    placeholder="5900"
                  />
                </Field>
                <Field label="VNC">
                  <Switch
                    checked={!!v.hasVnc}
                    onChange={(_, d) => {
                      const next = [...vms];
                      next[i] = { ...next[i], hasVnc: d.checked };
                      setVms(next);
                    }}
                  />
                </Field>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<DeleteRegular />}
                  onClick={() => setVms(vms.filter((_, j) => j !== i))}
                />
              </div>
            ))}
            <Button
              size="small"
              icon={<AddCircleRegular />}
              appearance="outline"
              onClick={() => setVms([...vms, { name: '', ip: '', hasVnc: false, vncPort: 5900 }])}
            >
              添加虚拟机
            </Button>

            <div className={styles.row}>
              <Field label="SSH 端口">
                <Input value={sshPort} onChange={(_, d) => setSshPort(d.value)} placeholder="22" />
              </Field>
              <Field label="SSH 用户名">
                <Input value={sshUsername} onChange={(_, d) => setSshUsername(d.value)} placeholder="root" />
              </Field>
            </div>
            <Field label="SSH 密码">
              <Input
                type="password"
                value={sshPassword}
                onChange={(_, d) => setSshPassword(d.value)}
                placeholder="留空则不保存密码"
              />
            </Field>
            <Field label="SSH 认证方式">
              <Select value={sshPasswordMode} onChange={(_, d) => setSshPasswordMode(d.value as 'save' | 'prompt')}>
                <option value="save">保存密码，自动登录</option>
                <option value="prompt">每次连接询问密码</option>
              </Select>
            </Field>

            <Field label="谁可以查看此主机">
              <Select value={visibility} onChange={(_, d) => setVisibility(d.value as Visibility)}>
                <option value="everyone">所有人</option>
                <option value="specific_users">指定用户</option>
                <option value="self">仅自己</option>
              </Select>
            </Field>

            {visibility === 'specific_users' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', maxHeight: '150px', overflow: 'auto' }}>
                {users.map((u) => (
                  <span
                    key={u.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '2px 8px',
                      borderRadius: '12px',
                      fontSize: '12px',
                      cursor: 'pointer',
                      background: visibleTo.includes(u.id)
                        ? tokens.colorBrandBackground
                        : tokens.colorNeutralBackground2,
                      color: visibleTo.includes(u.id) ? tokens.colorNeutralForegroundOnBrand : undefined,
                      border: `1px solid ${tokens.colorNeutralStroke1}`,
                    }}
                    onClick={() =>
                      setVisibleTo((prev) => (prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id]))
                    }
                  >
                    {u.displayName || u.username}
                  </span>
                ))}
              </div>
            )}

            <Field label="标签（英文逗号分隔）">
              <Input value={tags} onChange={(_, d) => setTags(d.value)} placeholder="web, production" />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button
              appearance="secondary"
              onClick={() => {
                reset();
                onClose();
              }}
            >
              取消
            </Button>
            <Button appearance="primary" onClick={handleSubmit} disabled={submitting}>
              {submitting ? '保存中...' : '保存'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
