import React, { useEffect, useState } from 'react';
import { makeStyles, Text, Button, Spinner, tokens, Badge } from '@fluentui/react-components';
import { DismissRegular, HistoryRegular, ArrowSyncFilled, DocumentRegular } from '@fluentui/react-icons';
import type { FileItem, FileVersionMeta, DiffHunk } from '../../../shared/types';
import { listFileVersions, getFileVersion, getFileDiff, revertFileVersion } from '../../api/files';

const useStyles = makeStyles({
  overlay: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0,0,0,0.4)',
    zIndex: 1400,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  window: {
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '10px',
    boxShadow: tokens.shadow64,
    width: 'min(860px, 94vw)',
    height: 'min(640px, 88vh)',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '10px 16px',
    background: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
  },
  body: { flex: 1, overflow: 'hidden', display: 'flex', minHeight: 0 },
  list: {
    width: '300px',
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: 'auto',
    padding: '8px',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    flexShrink: 0,
  },
  item: {
    padding: '8px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
    border: '1px solid transparent',
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
  },
  itemActive: { background: tokens.colorNeutralBackground2, border: '1px solid ' + tokens.colorNeutralStroke2 },
  content: { flex: 1, overflow: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px' },
  pre: {
    margin: 0,
    padding: '12px',
    background: tokens.colorNeutralBackground2,
    borderRadius: '6px',
    overflow: 'auto',
    flex: 1,
    minHeight: 0,
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '12.5px',
    lineHeight: '1.6',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
  },
  diffLine: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '12.5px',
    lineHeight: '1.6',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
    borderRadius: '3px',
    padding: '0 6px',
  },
  del: { background: 'rgba(255,80,80,0.13)', color: '#c05555' },
  ins: { background: 'rgba(80,200,120,0.13)', color: '#2f8f57' },
  row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  meta: { fontSize: '12px', color: tokens.colorNeutralForeground3 },
});

const TYPE_LABEL: Record<string, string> = { edit: '编辑', revert: '回滚', 'save-as': '另存为' };

interface FileHistoryModalProps {
  file: FileItem;
  onClose: () => void;
  onReverted: () => void;
}

export function FileHistoryModal({ file, onClose, onReverted }: FileHistoryModalProps) {
  const styles = useStyles();
  const [versions, setVersions] = useState<FileVersionMeta[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<FileVersionMeta | null>(null);
  const [viewContent, setViewContent] = useState('');
  const [viewLoading, setViewLoading] = useState(false);
  const [diffTo, setDiffTo] = useState<number | null>(null);
  const [hunks, setHunks] = useState<DiffHunk[]>([]);
  const [diffLoading, setDiffLoading] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [confirmRevert, setConfirmRevert] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const v = await listFileVersions(file.id);
      setVersions(v);
      if (v.length > 0) {
        setSelected(v[0]);
        await openVersion(v[0].version);
      }
    } catch (e: unknown) {
      setError((e as Error).message || '加载版本历史失败');
    } finally {
      setLoading(false);
    }
  };

  const openVersion = async (v: number) => {
    setViewLoading(true);
    setHunks([]);
    setDiffTo(null);
    try {
      const r = await getFileVersion(file.id, v);
      setViewContent(r.content);
    } catch (e: unknown) {
      setViewContent('');
      setError((e as Error).message || '读取版本失败');
    } finally {
      setViewLoading(false);
    }
  };

  const pick = async (meta: FileVersionMeta) => {
    setSelected(meta);
    setHunks([]);
    setDiffTo(null);
    await openVersion(meta.version);
  };

  const showDiff = async (to: number) => {
    if (!selected) return;
    setDiffTo(to);
    setDiffLoading(true);
    setViewContent('');
    try {
      const r = await getFileDiff(file.id, selected.version, to);
      setHunks(r.hunks);
    } catch (e: unknown) {
      setError((e as Error).message || 'diff 失败');
    } finally {
      setDiffLoading(false);
    }
  };

  const doRevert = async () => {
    if (!selected) return;
    setReverting(true);
    setError('');
    try {
      await revertFileVersion(file.id, selected.version);
      onReverted();
      onClose();
    } catch (e: unknown) {
      setError((e as Error).message || '回滚失败');
    } finally {
      setReverting(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const fmt = (iso: string) => {
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  };

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={styles.window} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <HistoryRegular fontSize={18} />
            <Text size={300} weight="semibold">
              版本历史 — {file.originalName}
            </Text>
            {versions && versions.length > 0 && (
              <Text size={100} className={styles.meta}>
                {versions.length} 个版本
              </Text>
            )}
          </div>
          <Button icon={<DismissRegular />} size="small" appearance="subtle" onClick={onClose} />
        </div>

        <div className={styles.body}>
          <div className={styles.list}>
            {loading && <Spinner size="small" label="加载版本..." />}
            {error && (
              <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>
                {error}
              </Text>
            )}
            {!loading && versions && versions.length === 0 && (
              <Text size={200} className={styles.meta}>
                暂无版本记录（首次编辑保存后生成 v1）
              </Text>
            )}
            {versions?.map((v) => (
              <div
                key={v.version}
                className={`${styles.item} ${selected?.version === v.version ? styles.itemActive : ''}`}
                onClick={() => pick(v)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Text size={300} weight="semibold">
                    v{v.version}
                  </Text>
                  <Badge
                    appearance="tint"
                    color={v.editType === 'revert' ? 'warning' : v.editType === 'save-as' ? 'informative' : 'brand'}
                    size="small"
                  >
                    {TYPE_LABEL[v.editType] || v.editType}
                  </Badge>
                </div>
                <Text size={200}>{v.editorName || v.editorUsername || '未知'}</Text>
                <Text size={100} className={styles.meta}>
                  {fmt(v.createdAt)}
                </Text>
                {v.changeLines > 0 && (
                  <Text size={100} className={styles.meta}>
                    变更 {v.changeLines} 行
                  </Text>
                )}
              </div>
            ))}
          </div>

          <div className={styles.content}>
            {selected && (
              <>
                <div className={styles.row}>
                  <Text size={300} weight="semibold">
                    v{selected.version}
                  </Text>
                  <Text size={200} className={styles.meta}>
                    {selected.editorName || selected.editorUsername || '未知'} · {fmt(selected.createdAt)}
                    {selected.baseVersion != null ? ` · 基于 v${selected.baseVersion}` : ''}
                  </Text>
                  {versions && versions.length > 1 && (
                    <>
                      <Button
                        size="small"
                        appearance="outline"
                        disabled={diffLoading}
                        onClick={() => {
                          const other =
                            selected.version === versions[0].version ? versions[1].version : versions[0].version;
                          setDiffTo(other);
                          showDiff(other);
                        }}
                      >
                        对比相邻版本
                      </Button>
                      {diffTo != null && (
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => {
                            setHunks([]);
                            setDiffTo(null);
                            openVersion(selected.version);
                          }}
                        >
                          返回查看内容
                        </Button>
                      )}
                    </>
                  )}
                </div>
                {diffTo != null && diffLoading && <Spinner size="small" label="计算差异..." />}
                {diffTo != null && !diffLoading && hunks.length === 0 && (
                  <Text size={200} className={styles.meta}>
                    两个版本内容一致
                  </Text>
                )}
                {diffTo != null &&
                  hunks.map((h, idx) => (
                    <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
                      {h.oldLines.map((l, i) => (
                        <div key={'d' + i} className={`${styles.diffLine} ${styles.del}`}>
                          - {l}
                        </div>
                      ))}
                      {h.newLines.map((l, i) => (
                        <div key={'i' + i} className={`${styles.diffLine} ${styles.ins}`}>
                          + {l}
                        </div>
                      ))}
                    </div>
                  ))}
                {diffTo == null && viewLoading && <Spinner size="small" label="读取版本内容..." />}
                {diffTo == null && !viewLoading && <pre className={styles.pre}>{viewContent}</pre>}
                <div className={styles.row} style={{ justifyContent: 'flex-end' }}>
                  {confirmRevert ? (
                    <>
                      <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>
                        确认恢复到 v{selected.version}？将生成新版本记录
                      </Text>
                      <Button
                        appearance="primary"
                        style={{ background: tokens.colorPaletteRedBackground1 }}
                        disabled={reverting}
                        onClick={doRevert}
                      >
                        {reverting ? '回滚中...' : '确认恢复'}
                      </Button>
                      <Button appearance="secondary" onClick={() => setConfirmRevert(false)}>
                        取消
                      </Button>
                    </>
                  ) : (
                    <Button
                      appearance="primary"
                      icon={<ArrowSyncFilled />}
                      disabled={reverting}
                      onClick={() => setConfirmRevert(true)}
                    >
                      恢复到 v{selected.version}
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
