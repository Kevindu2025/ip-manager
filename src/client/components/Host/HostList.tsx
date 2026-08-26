import React from 'react';
import { makeStyles, tokens } from '@fluentui/react-components';
import type { Host } from '../../../shared/types';
import { HostCard } from './HostCard';

const useStyles = makeStyles({
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
    gap: '16px',
  },
});

interface HostListProps {
  hosts: Host[];
  onDelete?: (id: string) => void;
}

export function HostList({ hosts, onDelete }: HostListProps) {
  const styles = useStyles();

  return (
    <div className={styles.grid}>
      {hosts.map((host) => (
        <HostCard key={host.id} host={host} onDelete={onDelete} />
      ))}
    </div>
  );
}
