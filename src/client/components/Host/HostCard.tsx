import React, { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { makeStyles, tokens, Card, CardHeader, CardPreview, Button, Badge, Text } from '@fluentui/react-components';
import { WindowConsoleFilled, GlobeRegular, DeleteRegular } from '@fluentui/react-icons';
import type { Host } from '../../../shared/types';

const useStyles = makeStyles({
  card: {
    width: '100%',
    cursor: 'pointer',
    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
    '&:hover': {
      transform: 'translateY(-4px)',
      boxShadow: tokens.shadow8,
    },
  },
  preview: {
    padding: '12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  row: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  actions: {
    display: 'flex',
    gap: '4px',
    marginTop: '8px',
  },
  ipText: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '13px',
  },
});

interface HostCardProps {
  host: Host;
  onDelete?: (id: string) => void;
}

export function HostCard({ host, onDelete }: HostCardProps) {
  const styles = useStyles();
  const navigate = useNavigate();

  const statusColor = host.status === 'online' ? 'success' : host.status === 'offline' ? 'danger' : 'warning';
  const webuiLabel =
    host.webuis.length > 0
      ? `${host.webuis[0].name}:${host.webuis[0].port}${host.webuis.length > 1 ? ` +${host.webuis.length - 1}` : ''}`
      : '-';
  const vmLabel = host.vms.length > 0 ? host.vms.map((v) => v.ip).join(', ') : '-';
  const hasVnc = host.vms.some((v) => v.hasVnc) || host.hasVnc;

  const handleSsh = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      navigate(`/hosts/${host.id}`);
    },
    [navigate, host.id],
  );

  const handleWebui = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (host.webuis.length > 0) {
        const w = host.webuis[0];
        const url = w.domain ? `http://${w.domain}:${w.port}` : `http://${host.ip}:${w.port}`;
        window.open(url, '_blank', 'noopener');
      }
    },
    [host.ip, host.webuis],
  );

  return (
    <Card className={styles.card} onClick={() => navigate(`/hosts/${host.id}`)}>
      <CardHeader
        header={<Text weight="semibold">{host.name || host.ip}</Text>}
        description={<Text className={styles.ipText}>{host.ip}</Text>}
      />
      <CardPreview className={styles.preview}>
        <div className={styles.row}>
          <Text size={200}>WebUI: {webuiLabel}</Text>
          <Text size={200}>VM: {vmLabel}</Text>
        </div>
        <div className={styles.row}>
          <Badge appearance="filled" color={statusColor}>
            {host.status}
          </Badge>
          {hasVnc && <Badge appearance="filled">VNC</Badge>}
        </div>
        <div className={styles.actions} onClick={(e) => e.stopPropagation()}>
          <Button icon={<WindowConsoleFilled />} size="small" title="SSH 连接" onClick={handleSsh}>
            SSH
          </Button>
          <Button icon={<GlobeRegular />} size="small" title="打开 WebUI" onClick={handleWebui}>
            WebUI
          </Button>
          {onDelete && (
            <Button icon={<DeleteRegular />} size="small" appearance="subtle" onClick={() => onDelete(host.id)} />
          )}
        </div>
      </CardPreview>
    </Card>
  );
}
