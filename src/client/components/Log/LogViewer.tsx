import React from 'react';
import {
  makeStyles,
  tokens,
  Table,
  TableHeader,
  TableRow,
  TableHeaderCell,
  TableBody,
  TableCell,
  Text,
  Badge,
} from '@fluentui/react-components';
import type { ActivityLog } from '../../../shared/types';

const useStyles = makeStyles({
  table: {
    width: '100%',
  },
  mono: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '12px',
  },
});

const actionLabels: Record<
  string,
  { label: string; color: 'informative' | 'success' | 'danger' | 'warning' | 'severe' }
> = {
  host_create: { label: '创建主机', color: 'success' },
  host_delete: { label: '删除主机', color: 'danger' },
  ssh_blocked: { label: '拦截命令', color: 'severe' },
  file_upload: { label: '上传文件', color: 'informative' },
  file_download: { label: '下载文件', color: 'success' },
};

interface LogViewerProps {
  logs: ActivityLog[];
}

export function LogViewer({ logs }: LogViewerProps) {
  const styles = useStyles();

  return (
    <Table className={styles.table}>
      <TableHeader>
        <TableRow>
          <TableHeaderCell>时间</TableHeaderCell>
          <TableHeaderCell>操作类型</TableHeaderCell>
          <TableHeaderCell>目标</TableHeaderCell>
          <TableHeaderCell>详情</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {logs.map((log) => {
          const info = actionLabels[log.actionType] || { label: log.actionType, color: 'informative' as const };
          return (
            <TableRow key={log.id}>
              <TableCell>
                <Text size={100} className={styles.mono}>
                  {new Date(log.createdAt).toLocaleString()}
                </Text>
              </TableCell>
              <TableCell>
                <Badge appearance="filled" color={info.color}>
                  {info.label}
                </Badge>
              </TableCell>
              <TableCell>
                <Text size={200}>{log.targetType || '-'}</Text>
              </TableCell>
              <TableCell>
                <Text size={200} className={styles.mono}>
                  {JSON.stringify(log.details).slice(0, 60)}
                </Text>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
