import React, { useState, useEffect, useCallback } from 'react';
import {
  makeStyles,
  Text,
  Button,
  Card,
  CardHeader,
  Spinner,
  Dialog,
  DialogTrigger,
  DialogSurface,
  DialogTitle,
  DialogBody,
  DialogActions,
  DialogContent,
  Textarea,
  Field,
  MessageBar,
  MessageBarBody,
  tokens,
} from '@fluentui/react-components';
import {
  BoxFilled,
  DeleteFilled,
  AddFilled,
  SettingsFilled,
  ArrowSyncFilled,
} from '@fluentui/react-icons';
import { get, post, del } from '../api/client';

const useStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: '24px',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
    gap: '16px',
  },
  card: {
    padding: '16px',
  },
  cardActions: {
    display: 'flex',
    gap: '8px',
    marginTop: '12px',
  },
  badge: {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '4px',
    fontSize: '12px',
    fontWeight: 600,
  },
  enabledBadge: {
    backgroundColor: tokens.colorPaletteGreenBackground1,
    color: tokens.colorPaletteGreenForeground1,
  },
  disabledBadge: {
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground3,
  },
});

interface PluginInfo {
  name: string;
  displayName: string;
  version: string;
  description: string;
  menuLabel: string | null;
  menuIcon: string | null;
  menuPath: string | null;
  enabled: boolean;
  settings: Record<string, unknown>;
  installedAt: string;
}

export function PluginsPage() {
  const styles = useStyles();
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [installDialogOpen, setInstallDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [selectedPlugin, setSelectedPlugin] = useState<PluginInfo | null>(null);
  const [settingsText, setSettingsText] = useState('');
  const [installing, setInstalling] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const loadPlugins = useCallback(async () => {
    setLoading(true);
    try {
      const data = await get<PluginInfo[]>('/plugins');
      setPlugins(data || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '加载插件列表失败');
    }
    setLoading(false);
  }, []);

  useEffect(() => { loadPlugins(); }, [loadPlugins]);

  const handleInstall = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setInstalling(true);
    setStatusMsg('');
    const formData = new FormData();
    formData.append('plugin', file);
    try {
      await post('/plugins/install', formData);
      setStatusMsg('插件安装成功');
      setInstallDialogOpen(false);
      loadPlugins();
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : '安装失败');
    }
    setInstalling(false);
    e.target.value = '';
  };

  const handleUninstall = async (name: string) => {
    if (!confirm(`确定卸载插件 "${name}" 吗？`)) return;
    try {
      await post(`/plugins/${name}/uninstall`);
      setPlugins(prev => prev.filter(p => p.name !== name));
      setStatusMsg(`插件 ${name} 已卸载`);
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : '卸载失败');
    }
  };

  const handleToggle = async (name: string, enabled: boolean) => {
    try {
      await post(`/plugins/${name}/toggle`, { enabled: !enabled });
      loadPlugins();
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleReload = async () => {
    try {
      await post('/plugins/reload');
      loadPlugins();
      setStatusMsg('插件已重新加载');
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : '重新加载失败');
    }
  };

  const handleUpdate = async (name: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setInstalling(true);
    setStatusMsg('');
    const formData = new FormData();
    formData.append('plugin', file);
    try {
      await post(`/plugins/${name}/update`, formData);
      setStatusMsg(`插件 ${name} 已更新`);
      loadPlugins();
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : '更新失败');
    }
    setInstalling(false);
    e.target.value = '';
  };

  const openSettings = (plugin: PluginInfo) => {
    setSelectedPlugin(plugin);
    setSettingsText(JSON.stringify(plugin.settings, null, 2));
    setSettingsDialogOpen(true);
  };

  const saveSettings = async () => {
    if (!selectedPlugin) return;
    try {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(settingsText);
      } catch {
        setStatusMsg('设置格式无效，请输入有效的 JSON');
        return;
      }
      await post(`/plugins/${selectedPlugin.name}/settings`, { settings: parsed });
      setStatusMsg('设置已保存');
      setSettingsDialogOpen(false);
      loadPlugins();
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : '保存失败');
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <Text size={500} weight="semibold">插件管理</Text>
        <div style={{ display: 'flex', gap: '8px' }}>
          <Button icon={<ArrowSyncFilled />} onClick={handleReload}>重载</Button>
          <Button appearance="primary" icon={<AddFilled />} onClick={() => setInstallDialogOpen(true)}>
            安装插件
          </Button>
        </div>
      </div>

      {statusMsg && (
        <MessageBar intent={statusMsg.includes('成功') ? 'success' : 'error'}>
          <MessageBarBody>{statusMsg}</MessageBarBody>
        </MessageBar>
      )}

      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}

      {loading ? (
        <Spinner label="加载中..." />
      ) : plugins.length === 0 ? (
        <Text size={300}>暂无已安装的插件</Text>
      ) : (
        <div className={styles.grid}>
          {plugins.map((plugin) => (
            <Card key={plugin.name} className={styles.card}>
              <CardHeader
                header={
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <BoxFilled />
                    <Text weight="semibold">{plugin.displayName}</Text>
                    <span className={`${styles.badge} ${plugin.enabled ? styles.enabledBadge : styles.disabledBadge}`}>
                      {plugin.version}
                    </span>
                  </div>
                }
              />
              <Text size={200}>{plugin.description || '暂无描述'}</Text>
              <div className={styles.cardActions}>
                <Button
                  size="small"
                  icon={<SettingsFilled />}
                  onClick={() => openSettings(plugin)}
                >
                  设置
                </Button>
                  <Button
                    size="small"
                    onClick={() => handleToggle(plugin.name, plugin.enabled)}
                  >
                    {plugin.enabled ? '禁用' : '启用'}
                  </Button>
                  <Button size="small" appearance="subtle" icon={<ArrowSyncFilled />}
                    onClick={() => {
                      const input = document.createElement('input');
                      input.type = 'file';
                      input.accept = '.tar.gz,.tgz';
                      input.onchange = (ev) => {
                        const files = (ev.target as HTMLInputElement).files;
                        if (files?.[0]) {
                          const customEvent = { target: { files: [files[0]], value: '' } } as unknown as React.ChangeEvent<HTMLInputElement>;
                          handleUpdate(plugin.name, customEvent);
                        }
                      };
                      input.click();
                    }}>
                    更新
                  </Button>
                  <Button
                    size="small"
                    appearance="outline"
                    icon={<DeleteFilled />}
                    onClick={() => handleUninstall(plugin.name)}
                  >
                    卸载
                  </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Install Dialog */}
      <Dialog open={installDialogOpen} onOpenChange={(_, d) => setInstallDialogOpen(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>安装插件</DialogTitle>
            <DialogContent>
              <Text>选择 .tar.gz 插件包文件</Text>
              <input
                type="file"
                accept=".tar.gz,.tgz"
                onChange={handleInstall}
                disabled={installing}
                style={{ display: 'block', marginTop: '12px' }}
              />
              {installing && <Spinner label="正在安装..." />}
            </DialogContent>
            <DialogActions>
              <DialogTrigger disableButtonEnhancement>
                <Button appearance="secondary">取消</Button>
              </DialogTrigger>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* Settings Dialog */}
      <Dialog open={settingsDialogOpen} onOpenChange={(_, d) => setSettingsDialogOpen(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>
              {selectedPlugin ? `${selectedPlugin.displayName} 设置` : '插件设置'}
            </DialogTitle>
            <DialogContent>
              <Field label="设置 (JSON 格式)">
                <Textarea
                  value={settingsText}
                  onChange={(e) => setSettingsText(e.target.value)}
                  rows={10}
                  style={{ width: '100%', fontFamily: 'monospace' }}
                />
              </Field>
            </DialogContent>
            <DialogActions>
              <DialogTrigger disableButtonEnhancement>
                <Button appearance="secondary">取消</Button>
              </DialogTrigger>
              <Button appearance="primary" onClick={saveSettings}>保存</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
