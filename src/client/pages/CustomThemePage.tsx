import React, { useEffect, useState } from 'react';
import { makeStyles, tokens, Card, CardHeader, Text, Button, Spinner } from '@fluentui/react-components';
import {
  PaintBrushFilled,
  ArrowDownloadRegular,
  ArrowUploadRegular,
  EyeRegular,
  DeleteRegular,
  SaveRegular,
  WeatherSunnyRegular,
  WeatherMoonRegular,
} from '@fluentui/react-icons';
import { getTheme, saveTheme, importThemeFile, deleteTheme } from '../api/theme';
import { clearLayers, COLOR_FIELDS, type UserThemeConfig, type SideTheme } from '../lib/userTheme';
import { useTheme } from '../context/ThemeContext';

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '20px' },
  card: { padding: '16px' },
  row: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' },
  label: { fontSize: '13px', color: tokens.colorNeutralForeground2 },
  input: {
    padding: '6px 8px',
    borderRadius: '4px',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    background: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
  },
  actions: { display: 'flex', gap: '12px', flexWrap: 'wrap' },
  status: { fontSize: '13px', padding: '8px 0' },
  tabs: { display: 'flex', gap: '8px' },
});

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value?: string | null;
  onChange: (v: string | null) => void;
}) {
  const styles = useStyles();
  const current = value || '#ffffff';
  return (
    <div className={styles.row}>
      <input
        type="color"
        value={current}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: 40, height: 32, border: 'none', background: 'none', cursor: 'pointer' }}
      />
      <input
        className={styles.input}
        type="text"
        value={value || ''}
        placeholder="#RRGGBB"
        style={{ width: 130 }}
        onChange={(e) => {
          const v = e.target.value.trim();
          onChange(v === '' ? null : v);
        }}
      />
      <Text size={200}>{label}</Text>
      {value ? (
        <Button appearance="subtle" size="small" onClick={() => onChange(null)}>
          清除
        </Button>
      ) : null}
    </div>
  );
}

export function CustomThemePage() {
  const styles = useStyles();
  const { setUserConfig, setDark } = useTheme();
  const [config, setConfig] = useState<UserThemeConfig>({});
  const [editing, setEditing] = useState<'light' | 'dark'>('light');
  const [status, setStatus] = useState<string>('');
  const [busy, setBusy] = useState(false);

  // 通过 ThemeContext 应用整份配置, 让 FluentProvider 的合并主题生效(配色/文字/品牌等全量重着色);
  // 同时把明暗开关切到目标面, 以便预览该面。
  const applyToApp = (cfg: UserThemeConfig, side: 'light' | 'dark') => {
    setUserConfig(cfg);
    setDark(side === 'dark');
  };

  useEffect(() => {
    getTheme()
      .then((c) => {
        if (c) setConfig(c);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const side: SideTheme = config[editing] || {};
  const updateSide = (patch: Partial<SideTheme>) =>
    setConfig((prev) => ({ ...prev, [editing]: { ...prev[editing], ...patch } }));
  const updateColors = (k: string, v: string | null) => updateSide({ colors: { ...side.colors, [k]: v } });

  const onImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setBusy(true);
    try {
      const t = await importThemeFile(f);
      setConfig(t);
      applyToApp(t, editing);
      setStatus('导入成功并预览当前面');
    } catch (err: any) {
      setStatus('导入失败: ' + err.message);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const onExport = () => {
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'user-theme.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const onPreview = () => {
    applyToApp(config, editing);
    setStatus('已应用当前编辑面的预览');
  };

  const onSave = async () => {
    setBusy(true);
    try {
      const t = await saveTheme(config);
      setConfig(t);
      applyToApp(t, editing);
      setStatus('已保存并应用当前面(切换明暗开关即应用另一套)');
    } catch (err: any) {
      setStatus('保存失败: ' + err.message);
    } finally {
      setBusy(false);
    }
  };

  const onReset = async () => {
    setBusy(true);
    try {
      await deleteTheme();
      setUserConfig(null);
      clearLayers();
      setConfig({});
      setStatus('已重置为默认主题(明/暗均恢复为 Fluent 默认)');
    } catch (err: any) {
      setStatus('重置失败: ' + err.message);
    } finally {
      setBusy(false);
    }
  };

  const colors = side.colors || {};

  return (
    <div className={styles.container}>
      <div
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}
      >
        <Text size={500} weight="semibold">
          个性化主题(明暗两套配置)
        </Text>
        <div className={styles.tabs}>
          <Button
            appearance={editing === 'light' ? 'primary' : 'secondary'}
            icon={<WeatherSunnyRegular />}
            onClick={() => {
              setEditing('light');
              applyToApp(config, 'light');
            }}
          >
            明色配置
          </Button>
          <Button
            appearance={editing === 'dark' ? 'primary' : 'secondary'}
            icon={<WeatherMoonRegular />}
            onClick={() => {
              setEditing('dark');
              applyToApp(config, 'dark');
            }}
          >
            暗色配置
          </Button>
        </div>
      </div>
      <Text size={200}>
        同一份配置包含 light 与 dark 两套, 顶栏明暗开关会自动切换到对应的一套并全量重着色。可导出 JSON 分享给他人导入。
      </Text>

      <Card className={styles.card}>
        <CardHeader header={<Text weight="semibold">配色(Fluent 语义色, 全量覆盖)</Text>} />
        {COLOR_FIELDS.map((f) => (
          <ColorField key={f.key} label={f.label} value={colors[f.key]} onChange={(v) => updateColors(f.key, v)} />
        ))}
      </Card>

      <div className={styles.actions}>
        <Button appearance="primary" icon={<SaveRegular />} onClick={onSave} disabled={busy}>
          保存当前面
        </Button>
        <Button icon={<EyeRegular />} onClick={onPreview} disabled={busy}>
          预览当前面
        </Button>
        <Button
          icon={<ArrowUploadRegular />}
          onClick={() => document.getElementById('importThemeInput')?.click()}
          disabled={busy}
        >
          导入 JSON
        </Button>
        <input
          id="importThemeInput"
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={onImport}
        />
        <Button icon={<ArrowDownloadRegular />} onClick={onExport} disabled={busy}>
          导出 JSON
        </Button>
        <Button icon={<DeleteRegular />} onClick={onReset} disabled={busy}>
          重置
        </Button>
        {busy ? <Spinner size="small" /> : null}
      </div>

      {status ? (
        <div className={styles.status}>
          <PaintBrushFilled /> {status}
        </div>
      ) : null}
    </div>
  );
}
