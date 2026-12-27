import React, { useState, useEffect, useCallback } from 'react';
import { makeStyles, Text, Select, Spinner, Button } from '@fluentui/react-components';
import { ArrowSyncFilled, AddFilled, DeleteFilled } from '@fluentui/react-icons';
import { LogViewer } from '../components/Log/LogViewer';
import { fetchLogs } from '../api/logs';
import type { ActivityLog } from '../../shared/types';
import { ContextMenu } from '../components/ContextMenu';
import { useContextMenu } from '../hooks/useContextMenu';

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '16px' },
  toolbar: { display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' },
});

export function LogsPage() {
  const styles = useStyles();
  const { ctxTarget, onContextMenu, closeContextMenu } = useContextMenu();
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionType, setActionType] = useState('');
  const [targetType, setTargetType] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string | number> = { page, pageSize: 50 };
      if (actionType) params.actionType = actionType;
      if (targetType) params.targetType = targetType;
      const result = await fetchLogs(params);
      setLogs(result.data);
      setTotalPages(result.pagination.totalPages);
    } catch {
      /* ignore */
    }
    setLoading(false);
  }, [page, actionType, targetType]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  return (
    <div className={styles.container} onContextMenu={onContextMenu}>
      <Text size={500} weight="semibold">
        操作日志
      </Text>
      <div className={styles.toolbar}>
        <Select
          value={actionType}
          onChange={(_, d) => {
            setActionType(d.value);
            setPage(1);
          }}
        >
          <option value="">全部操作</option>
          <option value="host_create">创建主机</option>
          <option value="host_update">更新主机</option>
          <option value="host_delete">删除主机</option>
          <option value="host_check">连通性检查</option>
          <option value="ssh_connect">SSH 连接</option>
          <option value="ssh_command">执行命令</option>
          <option value="ssh_blocked">拦截命令</option>
          <option value="vnc_connect">VNC 连接</option>
          <option value="webui_access">WebUI 访问</option>
          <option value="file_upload">上传文件</option>
          <option value="file_download">下载文件</option>
          <option value="file_delete">删除文件</option>
        </Select>
        <Select
          value={targetType}
          onChange={(_, d) => {
            setTargetType(d.value);
            setPage(1);
          }}
        >
          <option value="">全部目标</option>
          <option value="host">主机</option>
          <option value="file">文件</option>
        </Select>
        <Text size={200} style={{ marginLeft: 'auto' }}>
          第 {page}/{totalPages} 页
        </Text>
      </div>
      {loading ? <Spinner /> : <LogViewer logs={logs} />}
      <div style={{ display: 'flex', justifyContent: 'center', gap: '8px' }}>
        <Button disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
          上一页
        </Button>
        <Button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
          下一页
        </Button>
      </div>

      <ContextMenu
        items={[
          { key: 'refresh', label: '刷新', icon: <ArrowSyncFilled />, onClick: () => loadLogs() },
          {
            key: 'clear',
            label: '清除',
            icon: <DeleteFilled />,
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
