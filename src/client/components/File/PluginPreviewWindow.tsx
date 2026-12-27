import React, { useState, useRef, useEffect, useCallback } from 'react';
import { makeStyles, Text, Button, Input, Spinner, tokens } from '@fluentui/react-components';
import { DismissRegular, DocumentHeartPulseRegular } from '@fluentui/react-icons';
import type { FileItem } from '../../../shared/types';
import { createPreviewToken, getAuthToken, type PreviewPluginInfo } from '../../lib/pluginPreview';

const useStyles = makeStyles({
  window: {
    position: 'fixed',
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '10px',
    boxShadow: tokens.shadow64,
    width: 'min(720px, 60vw)',
    minWidth: '420px',
    height: 'min(560px, 70vh)',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    zIndex: 1500,
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '8px 12px',
    background: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    cursor: 'move',
    userSelect: 'none',
    flexShrink: 0,
  },
  title: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    minWidth: 0,
    overflow: 'hidden',
  },
  body: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    position: 'relative',
  },
  iframe: {
    width: '100%',
    height: '100%',
    border: 'none',
    background: tokens.colorNeutralBackground1,
  },
  pwdBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    padding: '24px',
    maxWidth: '360px',
  },
  note: {
    fontSize: '12px',
    color: tokens.colorNeutralForeground3,
    padding: '0 12px 10px',
  },
});

interface PluginPreviewWindowProps {
  file: FileItem;
  plugin: PreviewPluginInfo;
  onClose: () => void;
}

export function PluginPreviewWindow({ file, plugin, onClose }: PluginPreviewWindowProps) {
  const styles = useStyles();
  const [pos, setPos] = useState({ x: 40, y: 60 });
  const [pwd, setPwd] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const src = token
    ? `/plugins-content/${encodeURIComponent(plugin.name)}?t=${encodeURIComponent(getAuthToken())}&view=${encodeURIComponent(plugin.view)}&ext=${encodeURIComponent((file.originalName.split('.').pop() || '').toLowerCase())}&name=${encodeURIComponent(file.originalName)}&token=${token}&_=${Date.now()}`
    : '';
  const ext = (file.originalName.split('.').pop() || '').toLowerCase();

  const issueToken = useCallback(
    async (password?: string) => {
      setLoading(true);
      setError('');
      try {
        const r = await createPreviewToken(file.id, password);
        setToken(r.token);
      } catch (e: unknown) {
        setError((e as Error).message || '获取预览失败');
      } finally {
        setLoading(false);
      }
    },
    [file.id],
  );

  useEffect(() => {
    if (!file.hasPassword) issueToken();
  }, [file.hasPassword, issueToken]);

  const startDrag = (e: React.PointerEvent) => {
    dragRef.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDrag = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    setPos({
      x: Math.max(0, Math.min(window.innerWidth - 120, e.clientX - dragRef.current.dx)),
      y: Math.max(0, Math.min(window.innerHeight - 80, e.clientY - dragRef.current.dy)),
    });
  };
  const endDrag = () => {
    dragRef.current = null;
  };

  return (
    <div className={styles.window} style={{ left: pos.x, top: pos.y }}>
      <div
        className={styles.header}
        onPointerDown={startDrag}
        onPointerMove={onDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div className={styles.title}>
          <DocumentHeartPulseRegular fontSize={16} />
          <Text
            size={300}
            weight="semibold"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {plugin.displayName} — {file.originalName}
          </Text>
          <Text size={100} style={{ color: tokens.colorBrandForeground1, whiteSpace: 'nowrap' }}>
            .{ext}
          </Text>
        </div>
        <Button icon={<DismissRegular />} size="small" appearance="subtle" onClick={onClose} />
      </div>

      <div className={styles.body}>
        {file.hasPassword && !token && (
          <div className={styles.pwdBox}>
            <Text size={200}>该文件已加密，请输入密码后预览</Text>
            <Input type="password" placeholder="文件密码" value={pwd} onChange={(_, d) => setPwd(d.value)} autoFocus />
            {error && (
              <Text size={100} style={{ color: tokens.colorPaletteRedForeground1 }}>
                {error}
              </Text>
            )}
            <Button appearance="primary" disabled={loading} onClick={() => issueToken(pwd)}>
              {loading ? '解密中...' : '预览'}
            </Button>
          </div>
        )}

        {!file.hasPassword && !token && loading && <Spinner label="获取预览权限..." />}
        {!file.hasPassword && !token && error && (
          <div className={styles.pwdBox}>
            <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>
              {error}
            </Text>
            <Button appearance="secondary" onClick={() => issueToken()}>
              重试
            </Button>
          </div>
        )}

        {token && (
          <iframe
            className={styles.iframe}
            src={src}
            title={`${plugin.displayName} 插件预览`}
            sandbox="allow-scripts allow-forms allow-downloads"
          />
        )}
        {token && (
          <div className={styles.note}>
            插件预览运行于隔离沙箱，仅能访问当前文件（一次性短时令牌，5 分钟后自动失效）
          </div>
        )}
      </div>
    </div>
  );
}
