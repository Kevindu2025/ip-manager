import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  makeStyles,
  tokens,
  Text,
  Button,
  Card,
  Badge,
  Spinner,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Input,
  Field,
  Switch,
  Select,
} from '@fluentui/react-components';
import {
  ArrowLeftRegular,
  EditRegular,
  DeleteRegular,
  GlobeRegular,
  WindowConsoleFilled,
  SearchRegular,
  AddCircleRegular,
  ShieldRegular,
} from '@fluentui/react-icons';
import { fetchHost, updateHost, deleteHost, checkHost, getWebuiUrl, updateHostSshAuth } from '../api/hosts';
import { fetchUsers, UserInfo } from '../api/users';
import { CpuRamChart } from '../components/Host/CpuRamChart';
import { SshTerminal } from '../components/Host/SshTerminal';
import { VncViewer } from '../components/Host/VncViewer';
import type { Host, WebuiEntry, VmEntry, HostCheckResult, Visibility } from '../../shared/types';

const useStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: '20px',
    maxWidth: '960px',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
  },
  infoGrid: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '12px',
  },
  infoCard: {
    padding: '20px',
  },
  infoRow: {
    display: 'flex',
    justifyContent: 'space-between',
    padding: '6px 0',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  infoLabel: {
    color: tokens.colorNeutralForeground2,
    fontSize: '13px',
  },
  infoValue: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '13px',
  },
  actions: {
    display: 'flex',
    gap: '8px',
    marginTop: '8px',
  },
  editContent: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  row: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '12px',
  },
  subRow: {
    display: 'flex',
    gap: '8px',
    alignItems: 'flex-end',
  },
  sectionTitle: {
    fontSize: '13px',
    fontWeight: 600,
    marginTop: '4px',
  },
  listItem: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    padding: '4px 0',
  },
});

export function HostDetailPage() {
  const styles = useStyles();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [host, setHost] = useState<Host | null>(null);
  const [loading, setLoading] = useState(true);
  const [editOpen, setEditOpen] = useState(false);

  const [editName, setEditName] = useState('');
  const [editIp, setEditIp] = useState('');
  const [editWebuis, setEditWebuis] = useState<WebuiEntry[]>([]);
  const [editVms, setEditVms] = useState<VmEntry[]>([]);
  const [editSshPort, setEditSshPort] = useState('');
  const [editSshUsername, setEditSshUsername] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<HostCheckResult | null>(null);
  const [sshOpen, setSshOpen] = useState(false);
  const [vncOpen, setVncOpen] = useState(false);
  const [vncVmIdx, setVncVmIdx] = useState(0);

  const [sshAuthOpen, setSshAuthOpen] = useState(false);
  const [sshAuthUsers, setSshAuthUsers] = useState<UserInfo[]>([]);
  const [sshAuthSettings, setSshAuthSettings] = useState<Record<string, string>>({});

  const [visOpen, setVisOpen] = useState(false);
  const [visValue, setVisValue] = useState<Visibility>('everyone');
  const [visUsers, setVisUsers] = useState<string[]>([]);
  const [allUsers, setAllUsers] = useState<UserInfo[]>([]);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    fetchHost(id)
      .then((h) => {
        setHost(h);
        populateEditForm(h);
      })
      .catch(() => navigate('/hosts'))
      .finally(() => setLoading(false));
  }, [id, navigate]);

  const populateEditForm = (h: Host) => {
    setEditName(h.name || '');
    setEditIp(h.ip);
    setEditWebuis(h.webuis.length > 0 ? [...h.webuis] : [{ name: '', port: 0 }]);
    setEditVms(h.vms.length > 0 ? [...h.vms] : []);
    setEditSshPort(h.sshPort.toString());
    setEditSshUsername(h.sshUsername);
  };

  const handleSave = async () => {
    if (!host || !id) return;
    try {
      await updateHost(id, {
        name: editName,
        ip: editIp,
        webuis: editWebuis.filter((w) => w.port > 0),
        vms: editVms.filter((v) => v.ip),
        sshPort: parseInt(editSshPort, 10),
        sshUsername: editSshUsername,
      });
      const updated = await fetchHost(id);
      setHost(updated);
      setEditOpen(false);
    } catch {
      /* ignore */
    }
  };

  const handleCheck = async () => {
    if (!id) return;
    setChecking(true);
    setCheckResult(null);
    try {
      const r = await checkHost(id);
      setCheckResult(r);
      const updated = await fetchHost(id);
      setHost(updated);
    } catch {
      /* ignore */
    }
    setChecking(false);
  };

  const handleWebuiOpen = async () => {
    if (!id || !host) return;
    try {
      const result = await getWebuiUrl(id);
      if (result.items.length > 0) {
        window.open(result.items[0].url, '_blank', 'noopener');
      }
    } catch {
      const w = host.webuis[0];
      if (w) {
        const url = w.domain ? `http://${w.domain}:${w.port}` : `http://${host.ip}:${w.port}`;
        window.open(url, '_blank', 'noopener');
      }
    }
  };

  const handleDelete = async () => {
    if (!id) return;
    try {
      await deleteHost(id);
      navigate('/hosts');
    } catch {
      /* ignore */
    }
  };

  if (loading) return <Spinner label="加载中..." />;
  if (!host) return <Text>主机不存在</Text>;

  const firstWebui = host.webuis[0];
  const hasVnc = host.vms.some((v) => v.hasVnc) || host.hasVnc;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <Button icon={<ArrowLeftRegular />} appearance="subtle" onClick={() => navigate('/hosts')} />
        <Text size={500} weight="semibold">
          {host.name || host.ip}
        </Text>
        <Badge
          appearance="filled"
          color={host.status === 'online' ? 'success' : host.status === 'offline' ? 'danger' : 'warning'}
        >
          {host.status}
        </Badge>
      </div>

      <Card className={styles.infoCard}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
          <Text weight="semibold" size={300}>
            基本信息
          </Text>
          <Button icon={<EditRegular />} size="small" onClick={() => setEditOpen(true)}>
            编辑
          </Button>
        </div>
        <div className={styles.infoGrid}>
          <div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>IP 地址</span>
              <span className={styles.infoValue}>{host.ip}</span>
            </div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>WebUI</span>
              <span className={styles.infoValue}>
                {host.webuis.map((w) => `${w.name}:${w.port}`).join(', ') || '-'}
              </span>
            </div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>虚拟机</span>
              <span className={styles.infoValue}>{host.vms.map((v) => `${v.name}(${v.ip})`).join(', ') || '-'}</span>
            </div>
          </div>
          <div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>SSH 端口</span>
              <span className={styles.infoValue}>{host.sshPort}</span>
            </div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>SSH 用户</span>
              <span className={styles.infoValue}>{host.sshUsername}</span>
            </div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>VNC</span>
              <span className={styles.infoValue}>{hasVnc ? '是' : '否'}</span>
            </div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>标签</span>
              <span className={styles.infoValue}>{(host.tags as string[])?.join(', ') || '-'}</span>
            </div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>可见性</span>
              <span className={styles.infoValue}>
                {host.visibility === 'everyone'
                  ? '所有人'
                  : host.visibility === 'specific_users'
                    ? '指定用户'
                    : '仅自己'}
              </span>
            </div>
            <div className={styles.infoRow}>
              <span className={styles.infoLabel}>SSH 密码</span>
              <span className={styles.infoValue}>
                {host.sshPasswordMode === 'save' ? '保存密码自动登录' : '每次询问'}
              </span>
            </div>
          </div>
        </div>

        <div className={styles.actions}>
          <Button
            size="small"
            icon={<ShieldRegular />}
            appearance="outline"
            onClick={() => {
              setVisValue(host.visibility);
              setVisUsers(host.visibleTo || []);
              fetchUsers()
                .then((r) => setAllUsers(r.data))
                .catch(() => {});
              setVisOpen(true);
            }}
          >
            修改可见性
          </Button>
          <Button
            size="small"
            icon={<ShieldRegular />}
            appearance="outline"
            onClick={() => {
              setSshAuthSettings(host.sshAuthMode || {});
              fetchUsers()
                .then((r) => setSshAuthUsers(r.data))
                .catch(() => {});
              setSshAuthOpen(true);
            }}
          >
            SSH 认证设置
          </Button>
          <Button icon={<WindowConsoleFilled />} appearance="primary" onClick={() => setSshOpen(true)}>
            SSH 连接
          </Button>
          <Button icon={<GlobeRegular />} onClick={handleWebuiOpen}>
            打开 WebUI
          </Button>
          {(() => {
            const vncVms = host.vms.filter((v) => v.hasVnc);
            if (vncVms.length === 0) return null;
            if (vncVms.length === 1)
              return (
                <Button
                  icon={<WindowConsoleFilled />}
                  appearance="outline"
                  onClick={() => {
                    setVncVmIdx(host.vms.indexOf(vncVms[0]));
                    setVncOpen(true);
                  }}
                >
                  VNC ({vncVms[0].name})
                </Button>
              );
            return vncVms.map((v, i) => (
              <Button
                key={i}
                icon={<WindowConsoleFilled />}
                appearance="outline"
                onClick={() => {
                  setVncVmIdx(host.vms.indexOf(v));
                  setVncOpen(true);
                }}
              >
                VNC: {v.name}
              </Button>
            ));
          })()}
          <Button icon={<SearchRegular />} appearance="outline" onClick={handleCheck} disabled={checking}>
            {checking ? '检测中...' : '连通检测'}
          </Button>
          <Button icon={<DeleteRegular />} appearance="subtle" onClick={handleDelete}>
            删除主机
          </Button>
        </div>
        {checkResult && (
          <div style={{ marginTop: '12px', display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '13px' }}>
            <Badge appearance="filled" color={checkResult.ping ? 'success' : 'danger'}>
              主机 {checkResult.ping ? '在线' : '离线'} ({checkResult.latencyMs}ms)
            </Badge>
            {checkResult.webuiPorts.map((w) => (
              <Badge key={w.name} appearance="filled" color={w.reachable ? 'success' : 'danger'}>
                {w.name}: {w.reachable ? '可达' : '不可达'}
              </Badge>
            ))}
            {checkResult.vmReachable.map((v) => (
              <Badge key={v.name} appearance="filled" color={v.reachable ? 'success' : 'severe'}>
                {v.name}: {v.reachable ? 'VNC可达' : 'VNC不可达'}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      <Text weight="semibold" size={300}>
        资源监控
      </Text>
      <CpuRamChart hostId={id!} />

      <Dialog
        open={editOpen}
        onOpenChange={(_, d) => {
          if (!d.open) setEditOpen(false);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>编辑主机</DialogTitle>
            <DialogContent className={styles.editContent}>
              <Field label="主机名称">
                <Input value={editName} onChange={(_, d) => setEditName(d.value)} />
              </Field>
              <Field label="IP 地址">
                <Input value={editIp} onChange={(_, d) => setEditIp(d.value)} />
              </Field>

              <div className={styles.sectionTitle}>WebUI 列表</div>
              {editWebuis.map((w, i) => (
                <div key={i} className={styles.subRow}>
                  <Field label="名称" style={{ flex: 1 }}>
                    <Input
                      size="small"
                      value={w.name}
                      onChange={(_, d) => {
                        const next = [...editWebuis];
                        next[i] = { ...next[i], name: d.value };
                        setEditWebuis(next);
                      }}
                    />
                  </Field>
                  <Field label="端口" style={{ flex: 1 }}>
                    <Input
                      size="small"
                      value={String(w.port)}
                      onChange={(_, d) => {
                        const next = [...editWebuis];
                        next[i] = { ...next[i], port: parseInt(d.value) || 0 };
                        setEditWebuis(next);
                      }}
                    />
                  </Field>
                  <Field label="域名" style={{ flex: 1.5 }}>
                    <Input
                      size="small"
                      value={w.domain || ''}
                      onChange={(_, d) => {
                        const next = [...editWebuis];
                        next[i] = { ...next[i], domain: d.value };
                        setEditWebuis(next);
                      }}
                    />
                  </Field>
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<DeleteRegular />}
                    onClick={() => setEditWebuis(editWebuis.filter((_, j) => j !== i))}
                    disabled={editWebuis.length <= 1}
                  />
                </div>
              ))}
              <Button
                size="small"
                icon={<AddCircleRegular />}
                appearance="outline"
                onClick={() => setEditWebuis([...editWebuis, { name: '', port: 0 }])}
              >
                添加 WebUI
              </Button>

              <div className={styles.sectionTitle}>虚拟机列表</div>
              {editVms.map((v, i) => (
                <div key={i} className={styles.subRow}>
                  <Field label="名称" style={{ flex: 1 }}>
                    <Input
                      size="small"
                      value={v.name}
                      onChange={(_, d) => {
                        const next = [...editVms];
                        next[i] = { ...next[i], name: d.value };
                        setEditVms(next);
                      }}
                    />
                  </Field>
                  <Field label="IP" style={{ flex: 1.2 }}>
                    <Input
                      size="small"
                      value={v.ip}
                      onChange={(_, d) => {
                        const next = [...editVms];
                        next[i] = { ...next[i], ip: d.value };
                        setEditVms(next);
                      }}
                    />
                  </Field>
                  <Field label="VNC 端口">
                    <Input
                      size="small"
                      value={String(v.vncPort || '')}
                      onChange={(_, d) => {
                        const next = [...editVms];
                        next[i] = { ...next[i], vncPort: parseInt(d.value) || 5900 };
                        setEditVms(next);
                      }}
                    />
                  </Field>
                  <Field label="VNC">
                    <Switch
                      checked={!!v.hasVnc}
                      onChange={(_, d) => {
                        const next = [...editVms];
                        next[i] = { ...next[i], hasVnc: d.checked };
                        setEditVms(next);
                      }}
                    />
                  </Field>
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<DeleteRegular />}
                    onClick={() => setEditVms(editVms.filter((_, j) => j !== i))}
                  />
                </div>
              ))}
              <Button
                size="small"
                icon={<AddCircleRegular />}
                appearance="outline"
                onClick={() => setEditVms([...editVms, { name: '', ip: '', hasVnc: false, vncPort: 5900 }])}
              >
                添加虚拟机
              </Button>

              <div className={styles.row}>
                <Field label="SSH 端口">
                  <Input value={editSshPort} onChange={(_, d) => setEditSshPort(d.value)} />
                </Field>
                <Field label="SSH 用户名">
                  <Input value={editSshUsername} onChange={(_, d) => setEditSshUsername(d.value)} />
                </Field>
              </div>
              <Field label="SSH 认证方式">
                <Select
                  value={(host?.sshPasswordMode || 'save') as string}
                  onChange={async (_, d) => {
                    if (!id) return;
                    try {
                      await updateHost(id, { sshPasswordMode: d.value as 'save' | 'prompt' });
                      const updated = await fetchHost(id);
                      setHost(updated);
                    } catch {}
                  }}
                >
                  <option value="save">保存密码，自动登录</option>
                  <option value="prompt">每次连接询问密码</option>
                </Select>
              </Field>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setEditOpen(false)}>
                取消
              </Button>
              <Button appearance="primary" onClick={handleSave}>
                保存
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog
        open={sshOpen}
        onOpenChange={(_, d) => {
          if (!d.open) {
            setSshOpen(false);
          }
        }}
      >
        <DialogSurface style={{ maxWidth: '90vw', minHeight: '60vh' }}>
          <DialogBody style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <DialogTitle>SSH 终端 - {host.name || host.ip}</DialogTitle>
            <DialogContent style={{ flex: 1, padding: 0, minHeight: '400px' }}>
              {sshOpen && <SshTerminal hostId={host.id} hostName={host.name || host.ip} />}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setSshOpen(false)}>
                关闭
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog
        open={vncOpen}
        onOpenChange={(_, d) => {
          if (!d.open) {
            setVncOpen(false);
          }
        }}
      >
        <DialogSurface style={{ maxWidth: '90vw', minHeight: '60vh' }}>
          <DialogBody style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <DialogTitle>VNC 查看器 - {host.name || host.ip}</DialogTitle>
            <DialogContent style={{ flex: 1, padding: 0, minHeight: '400px' }}>
              {vncOpen && <VncViewer hostId={host.id} vmIndex={vncVmIdx} />}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setVncOpen(false)}>
                关闭
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* SSH Auth Mode dialog */}
      <Dialog
        open={sshAuthOpen}
        onOpenChange={(_, d) => {
          if (!d.open) setSshAuthOpen(false);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>SSH 认证方式 - 每用户设置</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <Text size={200}>主机默认: {host.sshPasswordMode === 'save' ? '保存密码自动登录' : '每次询问密码'}</Text>
              <div style={{ borderTop: `1px solid ${tokens.colorNeutralStroke2}`, margin: '4px 0' }} />
              {sshAuthUsers.map((u) => {
                const currentMode = sshAuthSettings[u.id];
                return (
                  <div key={u.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text size={200}>{u.displayName || u.username}</Text>
                    <Select
                      value={currentMode || 'auto'}
                      onChange={(_, d) => {
                        const val = d.value;
                        updateHostSshAuth(host.id, u.id, val as 'prompt' | 'auto')
                          .then(() => {
                            setSshAuthSettings((prev) => {
                              const next = { ...prev };
                              if (val === 'auto') delete next[u.id];
                              else next[u.id] = val;
                              return next;
                            });
                          })
                          .catch(() => {});
                      }}
                    >
                      <option value="auto">跟随主机默认</option>
                      <option value="prompt">每次询问</option>
                    </Select>
                  </div>
                );
              })}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setSshAuthOpen(false)}>
                关闭
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* Visibility dialog */}
      <Dialog
        open={visOpen}
        onOpenChange={(_, d) => {
          if (!d.open) setVisOpen(false);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>修改可见性</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <Select value={visValue} onChange={(_, d) => setVisValue(d.value as Visibility)}>
                <option value="everyone">所有人可见</option>
                <option value="specific_users">指定用户可见</option>
                <option value="self">仅自己可见</option>
              </Select>
              {visValue === 'specific_users' && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', maxHeight: '200px', overflow: 'auto' }}>
                  {allUsers.map((u) => (
                    <span
                      key={u.id}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '4px 10px',
                        borderRadius: '14px',
                        fontSize: '12px',
                        cursor: 'pointer',
                        background: visUsers.includes(u.id)
                          ? tokens.colorBrandBackground
                          : tokens.colorNeutralBackground2,
                        color: visUsers.includes(u.id) ? tokens.colorNeutralForegroundOnBrand : undefined,
                        border: `1px solid ${tokens.colorNeutralStroke1}`,
                      }}
                      onClick={() =>
                        setVisUsers((prev) =>
                          prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                        )
                      }
                    >
                      {u.displayName || u.username}
                    </span>
                  ))}
                </div>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setVisOpen(false)}>
                取消
              </Button>
              <Button
                appearance="primary"
                onClick={async () => {
                  if (!id) return;
                  try {
                    await updateHost(id, { visibility: visValue, visibleTo: visUsers });
                    const updated = await fetchHost(id);
                    setHost(updated);
                    setVisOpen(false);
                  } catch {}
                }}
              >
                保存
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
