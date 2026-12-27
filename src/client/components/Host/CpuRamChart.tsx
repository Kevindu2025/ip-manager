import React, { useEffect, useState, useCallback } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { makeStyles, tokens, Card, Text, Spinner, Button } from '@fluentui/react-components';
import { WindowConsoleFilled } from '@fluentui/react-icons';
import { fetchHostMetrics, collectHostMetrics } from '../../api/hosts';

const useStyles = makeStyles({
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '8px',
  },
  container: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '16px',
    marginTop: '16px',
  },
  card: {
    padding: '16px',
  },
  placeholder: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '240px',
    color: tokens.colorNeutralForeground2,
    fontSize: '13px',
  },
  liveLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontSize: '12px',
    padding: '2px 8px',
    borderRadius: '4px',
    backgroundColor: tokens.colorPaletteGreenBackground2,
    color: tokens.colorPaletteGreenForeground1,
    marginLeft: '8px',
  },
});

interface CpuRamChartProps {
  hostId: string;
}

export function CpuRamChart({ hostId }: CpuRamChartProps) {
  const styles = useStyles();
  const [cpuData, setCpuData] = useState<{ time: string; cpu: number }[]>([]);
  const [ramData, setRamData] = useState<{ time: string; ram: number }[]>([]);
  const [live, setLive] = useState<{ cpuPercent: number; ramPercent: number; collectedAt: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchHostMetrics(hostId);
      setCpuData(data.cpu);
      setRamData(data.ram);
      setLive(data.live || null);
    } catch {
      /* ignore */
    }
    setLoading(false);
  }, [hostId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCollect = async () => {
    setCollecting(true);
    setStatusMsg('');
    try {
      const data = await collectHostMetrics(hostId);
      setCpuData(data.cpu);
      setRamData(data.ram);
      if (data.live) {
        setLive(data.live);
        setStatusMsg('');
      } else {
        setStatusMsg('SSH 连接失败，未采集到真实数据');
      }
    } catch {
      setStatusMsg('采集失败');
    }
    setCollecting(false);
  };

  const chartLineProps = {
    strokeWidth: 2,
    dot: false as const,
    activeDot: { r: 4 },
  };

  if (loading) {
    return (
      <div className={styles.container}>
        <Card className={styles.card}>
          <div className={styles.placeholder}>
            <Spinner size="small" />
          </div>
        </Card>
        <Card className={styles.card}>
          <div className={styles.placeholder}>
            <Spinner size="small" />
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <div className={styles.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {live && (
            <span className={styles.liveLabel}>
              实时: CPU {live.cpuPercent}% / 内存 {live.ramPercent}%
            </span>
          )}
          {statusMsg && <span style={{ fontSize: '12px', color: tokens.colorPaletteRedForeground1 }}>{statusMsg}</span>}
        </div>
        <Button
          icon={<WindowConsoleFilled />}
          size="small"
          appearance="outline"
          onClick={handleCollect}
          disabled={collecting}
        >
          {collecting ? '采集中...' : '采集实时数据'}
        </Button>
      </div>
      <div className={styles.container}>
        <Card className={styles.card}>
          <Text weight="semibold" size={300}>
            CPU 使用率 (%)
          </Text>
          {cpuData.length > 0 ? (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={cpuData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e0e0e0" />
                <XAxis dataKey="time" fontSize={11} stroke="#888" />
                <YAxis domain={[0, 100]} fontSize={11} stroke="#888" />
                <Tooltip
                  contentStyle={{ background: '#fff', border: '1px solid #ddd', borderRadius: '4px', fontSize: '12px' }}
                />
                <Legend />
                <Line {...chartLineProps} type="monotone" dataKey="cpu" stroke="#0078d4" name="CPU" />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className={styles.placeholder}>暂无历史数据（后台每 10 分钟采样一次）</div>
          )}
        </Card>
        <Card className={styles.card}>
          <Text weight="semibold" size={300}>
            内存使用率 (%)
          </Text>
          {ramData.length > 0 ? (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={ramData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e0e0e0" />
                <XAxis dataKey="time" fontSize={11} stroke="#888" />
                <YAxis domain={[0, 100]} fontSize={11} stroke="#888" />
                <Tooltip
                  contentStyle={{ background: '#fff', border: '1px solid #ddd', borderRadius: '4px', fontSize: '12px' }}
                />
                <Legend />
                <Line {...chartLineProps} type="monotone" dataKey="ram" stroke="#107c10" name="RAM" />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className={styles.placeholder}>暂无历史数据（后台每 10 分钟采样一次）</div>
          )}
        </Card>
      </div>
    </div>
  );
}
