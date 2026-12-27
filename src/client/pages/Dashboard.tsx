import React from 'react';
import { makeStyles, Text, tokens, Card } from '@fluentui/react-components';
import { ArrowSyncFilled, SettingsFilled } from '@fluentui/react-icons';
import { ContextMenu } from '../components/ContextMenu';
import { useContextMenu } from '../hooks/useContextMenu';

const useStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: '24px',
  },
  statsRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    gap: '16px',
  },
  statCard: {
    padding: '20px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  statValue: {
    fontSize: '32px',
    fontWeight: '600',
    color: tokens.colorBrandForeground1,
  },
});

export function Dashboard() {
  const styles = useStyles();
  const { ctxTarget, onContextMenu, closeContextMenu } = useContextMenu();

  return (
    <div className={styles.container} onContextMenu={onContextMenu}>
      <Text size={500} weight="semibold">
        仪表盘
      </Text>

      <div className={styles.statsRow}>
        <Card className={styles.statCard}>
          <Text size={200}>主机总数</Text>
          <Text className={styles.statValue}>0</Text>
        </Card>
        <Card className={styles.statCard}>
          <Text size={200}>在线主机</Text>
          <Text className={styles.statValue}>0</Text>
        </Card>
        <Card className={styles.statCard}>
          <Text size={200}>文件总数</Text>
          <Text className={styles.statValue}>0</Text>
        </Card>
        <Card className={styles.statCard}>
          <Text size={200}>今日日志</Text>
          <Text className={styles.statValue}>0</Text>
        </Card>
      </div>
      <ContextMenu
        items={[
          { key: 'refresh', label: '刷新', icon: <ArrowSyncFilled />, onClick: () => window.location.reload() },
          {
            key: 'settings',
            label: '系统设置',
            icon: <SettingsFilled />,
            onClick: () => {
              /* placeholder */
            },
          },
        ]}
        target={ctxTarget}
        onClose={closeContextMenu}
      />
    </div>
  );
}
