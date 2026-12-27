import React, { useEffect, useState, useRef } from 'react';
import {
  makeStyles,
  Text,
  Card,
  CardHeader,
  tokens,
  Input,
  Button,
  Spinner,
  Dialog,
  DialogTrigger,
  DialogSurface,
  DialogTitle,
  DialogBody,
  DialogActions,
  DialogContent,
} from '@fluentui/react-components';
import { ShieldLockFilled, BoxFilled, CodeFilled, AddFilled } from '@fluentui/react-icons';
import { fetchDependencies, installDependency, type DependenciesData } from '../api/dependencies';
import { getAuthToken } from '../api/tokenSafe';

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '20px' },
  section: { display: 'flex', flexDirection: 'column', gap: '8px' },
  row: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '8px 12px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    fontSize: '13px',
  },
  header: { fontWeight: 600, color: tokens.colorNeutralForeground2 },
  card: { padding: '12px' },
  grid: { display: 'grid', gridTemplateColumns: '1fr 1fr 2fr', gap: '4px', fontSize: '13px' },
  console: {
    background: tokens.colorNeutralBackground2,
    color: tokens.colorNeutralForeground1,
    fontFamily: 'Consolas, monospace',
    fontSize: '12px',
    padding: '8px',
    borderRadius: '6px',
    maxHeight: '300px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    marginTop: '8px',
  },
  sandboxCard: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '8px', fontSize: '13px', padding: '12px' },
});

export function DependenciesPage() {
  const styles = useStyles();
  const [data, setData] = useState<DependenciesData | null>(null);
  const [loading, setLoading] = useState(true);
  const [installOpen, setInstallOpen] = useState(false);
  const [installType, setInstallType] = useState<'npm' | 'deb' | 'npm-dev'>('npm');
  const [installName, setInstallName] = useState('');
  const [installLog, setInstallLog] = useState<string[]>([]);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState(0);
  const consoleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchDependencies()
      .then((d) => {
        setData(d);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (consoleRef.current) consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
  }, [installLog]);

  async function doInstall() {
    if (!installName.trim()) return;
    setInstalling(true);
    setInstallLog([]);
    setProgress(0);

    try {
      const apiKey = (() => {
        try {
          return getAuthToken() || '';
        } catch {
          return '';
        }
      })();
      const resp = await fetch('/api/v1/dependencies/install', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ type: installType, name: installName.trim() }),
      });
      const reader = resp.body?.getReader();
      if (!reader) {
        setInstallLog((l) => [...l, '无法读取响应流']);
        setInstalling(false);
        return;
      }
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('event: ')) continue;
          if (!line.startsWith('data: ')) continue;
          try {
            const ev = JSON.parse(line.slice(6));
            if (ev.message) setInstallLog((l) => [...l, `> ${ev.message}`]);
            if (ev.text) setInstallLog((l) => [...l, ev.text]);
            if (ev.progress !== undefined) setProgress(ev.progress);
            if (ev.success) {
              setInstallLog((l) => [...l, `✓ 安装完成`]);
              setProgress(100);
            }
            if (ev.success === false) setInstallLog((l) => [...l, `✗ 安装失败`]);
          } catch {}
        }
      }
    } catch (e: any) {
      setInstallLog((l) => [...l, `请求失败: ${e.message}`]);
    }
    setInstalling(false);
  }

  if (loading)
    return (
      <div style={{ padding: '40px', textAlign: 'center' }}>
        <Spinner label="加载中..." />
      </div>
    );

  return (
    <div className={styles.container}>
      <Text size={500} weight="semibold">
        依赖管理
      </Text>

      <Card className={styles.card}>
        <CardHeader
          header={
            <Text weight="semibold">
              <ShieldLockFilled /> 沙箱隔离状态
            </Text>
          }
        />
        <div className={styles.sandboxCard}>
          {data?.sandbox &&
            Object.entries(data.sandbox).map(([k, v]) => (
              <React.Fragment key={k}>
                <Text style={{ color: tokens.colorNeutralForeground3 }}>{k}:</Text>
                <Text>{v}</Text>
              </React.Fragment>
            ))}
        </div>
      </Card>

      <div style={{ display: 'flex', gap: '16px' }}>
        <Card className={styles.card} style={{ flex: 1 }}>
          <CardHeader
            header={
              <Text weight="semibold">
                <CodeFilled /> Node 模块 ({data?.nodeModules.length || 0})
              </Text>
            }
            action={
              <Button
                icon={<AddFilled />}
                size="small"
                onClick={() => {
                  setInstallType('npm');
                  setInstallName('');
                  setInstallLog([]);
                  setProgress(0);
                  setInstallOpen(true);
                }}
              >
                安装
              </Button>
            }
          />
          {data?.nodeModules.slice(0, 50).map((m) => (
            <div key={m.name} className={styles.row}>
              <span>{m.name}</span>
              <span style={{ color: tokens.colorNeutralForeground3 }}>{m.version}</span>
            </div>
          ))}
          {(data?.nodeModules.length || 0) > 50 && (
            <div className={styles.row}>
              <Text style={{ color: tokens.colorNeutralForeground3 }}>
                ... 还有 {(data?.nodeModules.length || 0) - 50} 个
              </Text>
            </div>
          )}
        </Card>

        <Card className={styles.card} style={{ flex: 1 }}>
          <CardHeader
            header={
              <Text weight="semibold">
                <BoxFilled /> 系统依赖 ({data?.systemPackages.length || 0})
              </Text>
            }
            action={
              <Button
                icon={<AddFilled />}
                size="small"
                onClick={() => {
                  setInstallType('deb');
                  setInstallName('');
                  setInstallLog([]);
                  setProgress(0);
                  setInstallOpen(true);
                }}
              >
                安装
              </Button>
            }
          />
          {data?.systemPackages.slice(0, 50).map((m) => (
            <div key={m.name} className={styles.row}>
              <span>{m.name}</span>
              <span style={{ color: tokens.colorNeutralForeground3 }}>{m.version}</span>
              <span style={{ color: tokens.colorNeutralForeground4, fontSize: '11px' }}>{m.source}</span>
            </div>
          ))}
          {(data?.systemPackages.length || 0) > 50 && (
            <div className={styles.row}>
              <Text style={{ color: tokens.colorNeutralForeground3 }}>
                ... 还有 {(data?.systemPackages.length || 0) - 50} 个
              </Text>
            </div>
          )}
        </Card>
      </div>

      <Dialog open={installOpen} onOpenChange={(_e, o) => setInstallOpen(o.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>安装依赖</DialogTitle>
            <DialogContent>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 500, display: 'block', marginBottom: '4px' }}>
                    类型
                  </label>
                  <select
                    value={installType}
                    onChange={(e) => setInstallType(e.target.value as any)}
                    style={{
                      width: '100%',
                      padding: '6px 8px',
                      borderRadius: '4px',
                      border: `1px solid ${tokens.colorNeutralStroke1}`,
                      background: tokens.colorNeutralBackground1,
                      color: tokens.colorNeutralForeground1,
                    }}
                  >
                    <option value="npm">npm install --save</option>
                    <option value="npm-dev">npm install -D</option>
                    <option value="deb">apt-get install</option>
                  </select>
                </div>
                <Input value={installName} onChange={(e) => setInstallName(e.target.value)} placeholder="输入包名" />
                {installLog.length > 0 && (
                  <div className={styles.console} ref={consoleRef}>
                    {installLog.map((l, i) => (
                      <div key={i}>{l}</div>
                    ))}
                  </div>
                )}
                {installing && <Spinner label={`${progress}%`} />}
              </div>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setInstallOpen(false)} disabled={installing}>
                关闭
              </Button>
              <Button appearance="primary" onClick={doInstall} disabled={installing || !installName.trim()}>
                {installing ? '安装中...' : '安装'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
