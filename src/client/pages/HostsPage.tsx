import React, { useState, useEffect, useCallback } from 'react';
import {
  makeStyles,
  Text,
  Input,
  Button,
  Spinner,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Tag,
  TagGroup,
} from '@fluentui/react-components';
import { SearchRegular, DeleteRegular, ArrowSyncFilled, AddFilled, DeleteFilled } from '@fluentui/react-icons';
import { HostList } from '../components/Host/HostList';
import { HostForm } from '../components/Host/HostForm';
import { fetchHosts, deleteHost } from '../api/hosts';
import type { Host } from '../../shared/types';
import { ContextMenu } from '../components/ContextMenu';
import { useContextMenu } from '../hooks/useContextMenu';

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '16px' },
  toolbar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' },
  searchBox: { maxWidth: '320px' },
  tagBar: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
  tag: { cursor: 'pointer' },
});

export function HostsPage() {
  const styles = useStyles();
  const { ctxTarget, onContextMenu, closeContextMenu } = useContextMenu();
  const [hosts, setHosts] = useState<Host[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [hostFormOpen, setHostFormOpen] = useState(false);

  const loadHosts = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string | number> = { search, pageSize: 100 };
      if (tagFilter.length > 0) params.tags = tagFilter.join(',');
      const result = await fetchHosts(params);
      setHosts(result.data);
    } catch {
      /* ignore */
    }
    setLoading(false);
  }, [search, tagFilter]);

  useEffect(() => {
    loadHosts();
  }, [loadHosts]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.type === 'host') loadHosts();
    };
    window.addEventListener('ipm:refresh', handler);
    return () => window.removeEventListener('ipm:refresh', handler);
  }, [loadHosts]);

  const allTags = [...new Set(hosts.flatMap((h) => h.tags || []))].sort();

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteHost(deleteTarget);
      setDeleteTarget(null);
      loadHosts();
    } catch {
      /* ignore */
    }
  };

  const toggleTag = (t: string) => {
    setTagFilter((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  return (
    <div className={styles.container} onContextMenu={onContextMenu}>
      <Text size={500} weight="semibold">
        主机管理
      </Text>
      <div className={styles.toolbar}>
        <Input
          className={styles.searchBox}
          contentBefore={<SearchRegular />}
          placeholder="搜索 IP 或名称..."
          value={search}
          onChange={(_, d) => setSearch(d.value)}
        />
        <Text size={200}>{hosts.length} 台主机</Text>
      </div>
      {allTags.length > 0 && (
        <div className={styles.tagBar}>
          <Text size={200}>标签:</Text>
          <TagGroup>
            {allTags.map((t) => (
              <Tag
                key={t}
                className={styles.tag}
                appearance={tagFilter.includes(t) ? 'filled' : 'outline'}
                onClick={() => toggleTag(t)}
                size="small"
              >
                {t}
              </Tag>
            ))}
          </TagGroup>
        </div>
      )}
      {loading ? <Spinner /> : <HostList hosts={hosts} onDelete={(id) => setDeleteTarget(id)} />}

      <Dialog
        open={!!deleteTarget}
        onOpenChange={(_, d) => {
          if (!d.open) setDeleteTarget(null);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>确认删除</DialogTitle>
            <DialogContent>删除后将不可恢复，确定要删除此主机吗？</DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setDeleteTarget(null)}>
                取消
              </Button>
              <Button appearance="primary" onClick={confirmDelete}>
                确认删除
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {hostFormOpen && (
        <HostForm
          open={hostFormOpen}
          onClose={() => setHostFormOpen(false)}
          onCreated={() => {
            setHostFormOpen(false);
            loadHosts();
          }}
        />
      )}

      <ContextMenu
        items={[
          { key: 'refresh', label: '刷新', icon: <ArrowSyncFilled />, onClick: () => window.location.reload() },
          { key: 'add', label: '添加主机', icon: <AddFilled />, onClick: () => setHostFormOpen(true) },
        ]}
        target={ctxTarget}
        onClose={closeContextMenu}
      />
    </div>
  );
}
