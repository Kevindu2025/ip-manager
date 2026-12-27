import React, { useState, useCallback, useEffect, useRef } from 'react';
import { makeStyles, Text, Button, Input, Spinner, tokens } from '@fluentui/react-components';
import {
  DismissRegular,
  DocumentHeartPulseRegular,
  FolderRegular,
  DocumentRegular,
  ChevronRightRegular,
  CopyRegular,
} from '@fluentui/react-icons';
import { previewFile, streamUrlFor, generateDownloadToken, listArchive, readArchiveEntry } from '../../api/files';
import type { FileItem, PreviewResult, ArchiveEntry } from '../../../shared/types';
import { esc, renderMarkdown } from '../../lib/markdown';

const useStyles = makeStyles({
  overlay: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0,0,0,0.45)',
    zIndex: 1200,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  window: {
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '10px',
    boxShadow: tokens.shadow64,
    width: 'min(960px, 92vw)',
    maxHeight: '88vh',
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
  body: { flex: 1, overflow: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' },
  pre: {
    margin: 0,
    padding: '12px',
    background: tokens.colorNeutralBackground2,
    borderRadius: '6px',
    overflow: 'auto',
    maxHeight: '62vh',
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '12.5px',
    lineHeight: '1.65',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
  },
  mediaBox: { display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center' },
  media: { maxWidth: '100%', maxHeight: '62vh', borderRadius: '6px', background: '#000' },
  pdfFrame: { width: '100%', height: '62vh', border: `1px solid ${tokens.colorNeutralStroke1}`, borderRadius: '6px' },
  note: { fontSize: '12px', color: tokens.colorNeutralForeground3 },
  md: {
    lineHeight: '1.7',
    fontSize: '14px',
    wordBreak: 'break-word',
    '& h1': { fontSize: '22px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, paddingBottom: '6px' },
    '& h2': { fontSize: '19px' },
    '& h3': { fontSize: '16px' },
    '& h4': { fontSize: '14.5px' },
    '& th': { backgroundColor: tokens.colorNeutralBackground2 },
    '& pre': {
      background: tokens.colorNeutralBackground2,
      padding: '10px 12px',
      borderRadius: '6px',
      overflow: 'auto',
      fontFamily: '"JetBrains Mono", Consolas, monospace',
      fontSize: '12.5px',
    },
    '& code': { fontFamily: '"JetBrains Mono", Consolas, monospace', fontSize: '12.5px' },
    '& p > code, & li > code': {
      background: tokens.colorNeutralBackground2,
      padding: '1px 5px',
      borderRadius: '4px',
    },
    '& blockquote': {
      margin: '6px 0',
      padding: '4px 12px',
      borderLeft: `3px solid ${tokens.colorBrandBackground}`,
      background: tokens.colorNeutralBackground2,
      borderRadius: '0 6px 6px 0',
    },
    '& table': { borderCollapse: 'collapse', margin: '8px 0' },
    '& th, & td': { border: `1px solid ${tokens.colorNeutralStroke2}`, padding: '5px 10px', fontSize: '13px' },
    '& a': { color: tokens.colorBrandForeground1, textDecoration: 'none' },
  },
});

// ---------- minimal syntax highlight (operates on escaped text) ----------

const HIGHLIGHT_SRC = [
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/, // 1 string
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[^\n]*)/, // 2 comment
  /\b(\d+(?:\.\d+)?[eE]?[+-]?\d*)\b/, // 3 number
  /\b(var|let|const|function|return|import|from|export|default|if|else|for|while|do|switch|case|break|continue|class|new|extends|super|try|catch|finally|throw|async|await|yield|typeof|instanceof|in|of|this|null|undefined|true|false|void|delete|def|lambda|None|True|False|and|or|not|pass|with|as|print|raise|except|elif|require|module|exports|public|private|static|readonly|interface|type|enum|namespace|declare|string|number|boolean|any|void|int|float|bool|str|list|dict|set|tuple)\b/, // 4 keyword
]
  .map((r) => r.source)
  .join('|');
const HIGHLIGHT_RE = new RegExp(HIGHLIGHT_SRC, 'g');

function highlight(code: string): string {
  return esc(code).replace(
    HIGHLIGHT_RE,
    (_m, str: string | undefined, com: string | undefined, num: string | undefined, kw: string | undefined) => {
      if (str) return `<span style="color:#d14">${str}</span>`;
      if (com) return `<span style="color:#998;font-style:italic">${com}</span>`;
      if (num) return `<span style="color:#099">${num}</span>`;
      if (kw) return `<span style="color:#00a3cc;font-weight:600">${kw}</span>`;
      return _m;
    },
  );
}

const KIND_LABEL: Record<string, string> = {
  text: '文本',
  markdown: 'Markdown',
  json: 'JSON / 代码',
  image: '图片',
  video: '视频',
  audio: '音频',
  hls: 'HLS 播放列表',
  pdf: 'PDF',
  binary: '二进制',
  archive: '压缩包',
};

interface PreviewModalProps {
  file: FileItem;
  onClose: () => void;
}

export function PreviewModal({ file, onClose }: PreviewModalProps) {
  const styles = useStyles();
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [tryPlay, setTryPlay] = useState(false);

  // archive (zip/tar) browsing state
  const [archiveEntries, setArchiveEntries] = useState<ArchiveEntry[] | null>(null);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveError, setArchiveError] = useState('');
  const [selectedEntry, setSelectedEntry] = useState<string | null>(null);
  const [entryContent, setEntryContent] = useState<{ text: string; binary: boolean; truncated?: boolean } | null>(null);
  const [entryLoading, setEntryLoading] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const ext = file.originalName.split('.').pop()?.toLowerCase() || '';
  const isArchive = ['zip', 'tar', 'tgz'].includes(ext) || file.originalName.toLowerCase().endsWith('.tar.gz');

  const load = useCallback(
    async (pwd: string) => {
      setLoading(true);
      setError('');
      try {
        setPreview(await previewFile(file.id, pwd || undefined));
      } catch (e: unknown) {
        setPreview(null);
        setError((e as Error).message || '预览失败');
      } finally {
        setLoading(false);
      }
    },
    [file.id],
  );

  const loadArchive = useCallback(
    async (pwd: string) => {
      if (!isArchive) return;
      setArchiveLoading(true);
      setArchiveError('');
      setArchiveEntries(null);
      setSelectedEntry(null);
      setEntryContent(null);
      try {
        const r = await listArchive(file.id, pwd || undefined);
        setArchiveEntries(r.entries);
      } catch (e: unknown) {
        setArchiveError((e as Error).message || '压缩包解析失败');
      } finally {
        setArchiveLoading(false);
      }
    },
    [file.id, isArchive],
  );

  useEffect(() => {
    if (!file.hasPassword) {
      load('');
      loadArchive('');
    }
  }, [file.hasPassword, load, loadArchive]);

  const submitPassword = () => {
    load(password);
    loadArchive(password);
  };

  const openEntry = async (path: string) => {
    setSelectedEntry(path);
    setEntryLoading(true);
    setEntryContent(null);
    try {
      const r = await readArchiveEntry(file.id, path, password || undefined);
      setEntryContent({ text: r.content || '', binary: r.binary, truncated: r.truncated });
    } catch (e: unknown) {
      setArchiveError((e as Error).message || '条目读取失败');
    } finally {
      setEntryLoading(false);
    }
  };

  const downloadWithoutToken = () => {
    const a = document.createElement('a');
    a.href = streamUrlFor(file.id, file.hasPassword ? password : undefined);
    a.download = file.originalName;
    a.click();
  };

  const kind = preview?.type || '';
  const isMedia = kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf';
  const streamUrl = isMedia || kind === 'hls' ? streamUrlFor(file.id, file.hasPassword ? password : undefined) : '';
  const isTextKind = kind === 'text' || kind === 'json';
  const contentHtml = isTextKind && preview?.content != null ? highlight(preview.content) : '';

  const entryName = (p: string) => p.split('/').filter(Boolean).pop() || p;
  const entryDepth = (p: string) => p.split('/').filter(Boolean).length - 1;

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={styles.window} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            <DocumentHeartPulseRegular fontSize={18} />
            <Text
              size={300}
              weight="semibold"
              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {file.originalName}
            </Text>
            {kind && (
              <Text size={100} style={{ color: tokens.colorBrandForeground1, whiteSpace: 'nowrap' }}>
                {KIND_LABEL[kind]}
              </Text>
            )}
            {isArchive && !kind && (
              <Text size={100} style={{ color: tokens.colorBrandForeground1, whiteSpace: 'nowrap' }}>
                压缩包预览
              </Text>
            )}
          </div>
          <Button icon={<DismissRegular />} size="small" appearance="subtle" onClick={onClose} />
        </div>
        <div className={styles.body}>
          {file.hasPassword && !preview && !archiveEntries && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: '360px' }}>
              <Text size={200}>该文件已加密，请输入密码预览</Text>
              <Input
                type="password"
                placeholder="文件密码"
                value={password}
                onChange={(_, d) => setPassword(d.value)}
                autoFocus
              />
              {error && (
                <Text size={100} style={{ color: tokens.colorPaletteRedForeground1 }}>
                  {error}
                </Text>
              )}
              <Button appearance="primary" disabled={loading} onClick={submitPassword}>
                {loading ? '解密中...' : '预览'}
              </Button>
            </div>
          )}

          {!file.hasPassword && loading && <Spinner label="加载预览..." />}
          {!file.hasPassword && error && (
            <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>
              {error}
            </Text>
          )}

          {/* Archive browser view */}
          {archiveLoading && <Spinner label="解析压缩包..." />}
          {archiveError && archiveEntries === null && (
            <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>
              {archiveError}
            </Text>
          )}
          {archiveEntries && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                <Button size="small" appearance="primary" onClick={downloadWithoutToken}>
                  下载压缩包
                </Button>
                <Button
                  size="small"
                  appearance="outline"
                  onClick={async () => {
                    try {
                      const r = await generateDownloadToken(file.id, file.hasPassword ? password : undefined);
                      await navigator.clipboard.writeText(`${window.location.origin}${r.downloadUrl}`);
                    } catch {
                      /* ignore */
                    }
                  }}
                >
                  复制分享链接
                </Button>
                <Text size={100} className={styles.note}>
                  {archiveEntries.length} 项 · 点击文本文件可预览内容
                </Text>
              </div>
              {selectedEntry && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
                    paddingTop: '8px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontSize: '12px',
                      color: tokens.colorNeutralForeground3,
                    }}
                  >
                    <ChevronRightRegular fontSize={12} />
                    <Text size={200} style={{ wordBreak: 'break-all' }}>
                      {selectedEntry}
                    </Text>
                    {entryContent && (
                      <Button
                        size="small"
                        icon={<CopyRegular />}
                        appearance="subtle"
                        title="复制内容"
                        onClick={() => navigator.clipboard.writeText(entryContent.text)}
                      />
                    )}
                  </div>
                  {entryLoading && <Spinner size="tiny" label="读取条目..." />}
                  {entryContent && !entryContent.binary && (
                    <pre className={styles.pre} style={{ maxHeight: '40vh' }}>
                      {entryContent.text}
                    </pre>
                  )}
                  {entryContent && entryContent.binary && <Text size={200}>该条目为二进制文件，不支持在线预览</Text>}
                  {entryContent?.truncated && (
                    <Text size={100} className={styles.note}>
                      条目较大，已截断显示（完整内容请下载后查看）
                    </Text>
                  )}
                </div>
              )}
              <div style={{ maxHeight: '46vh', overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
                {archiveEntries.map((e) => (
                  <div
                    key={e.path}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '5px 8px',
                      borderRadius: '4px',
                      cursor: e.isDir ? 'default' : 'pointer',
                      paddingLeft: `${14 + entryDepth(e.path) * 18}px`,
                      color: e.isDir ? undefined : tokens.colorNeutralForeground1,
                      wordBreak: 'break-all',
                    }}
                    onClick={() => {
                      if (!e.isDir) openEntry(e.path);
                    }}
                    onMouseEnter={(ev) => {
                      ev.currentTarget.style.background = tokens.colorNeutralBackground2;
                    }}
                    onMouseLeave={(ev) => {
                      ev.currentTarget.style.background = 'transparent';
                    }}
                    title={e.isDir ? e.path : `${e.path} (${e.size} B)`}
                  >
                    {e.isDir ? <FolderRegular fontSize={15} /> : <DocumentRegular fontSize={15} />}
                    <span style={{ fontSize: '12.5px' }}>{entryName(e.path)}</span>
                    {!e.isDir && (
                      <span style={{ marginLeft: 'auto', fontSize: '11px', color: tokens.colorNeutralForeground3 }}>
                        {e.size} B
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {preview && (
            <>
              {isTextKind && preview.content != null && ext === 'html' && (
                <iframe
                  title={file.originalName}
                  sandbox="allow-scripts"
                  srcDoc={preview.content}
                  style={{ width: '100%', height: '70vh', border: 'none', background: '#fff', borderRadius: '6px' }}
                />
              )}
              {isTextKind && preview.content != null && ext !== 'html' && (
                <pre className={styles.pre} dangerouslySetInnerHTML={{ __html: contentHtml }} />
              )}
              {kind === 'markdown' && preview.content != null && (
                <div className={styles.md} dangerouslySetInnerHTML={{ __html: renderMarkdown(preview.content) }} />
              )}
              {kind === 'hls' && preview.content != null && (
                <>
                  {tryPlay && (
                    <div className={styles.mediaBox}>
                      <video className={styles.media} controls src={streamUrl} />
                      <Text size={200} className={styles.note}>
                        若此处无法播放（Chrome/Edge 不支持 HLS），请复制播放列表后使用 VLC/Safari 播放
                      </Text>
                    </div>
                  )}
                  {!tryPlay && (
                    <Button appearance="outline" onClick={() => setTryPlay(true)}>
                      尝试直接播放（Safari/Edge 可）
                    </Button>
                  )}
                  <pre className={styles.pre} dangerouslySetInnerHTML={{ __html: highlight(preview.content) }} />
                </>
              )}
              {kind === 'image' && (
                <div
                  className={styles.mediaBox}
                  style={{ overflow: 'hidden', cursor: zoom > 1 ? 'grab' : 'default', userSelect: 'none' }}
                  onWheel={(e) => {
                    e.preventDefault();
                    setZoom((z) => Math.min(8, Math.max(0.2, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))));
                  }}
                  onMouseDown={(e) => {
                    dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
                  }}
                  onMouseMove={(e) => {
                    const d = dragRef.current;
                    if (!d) return;
                    setPan({ x: d.px + (e.clientX - d.x), y: d.py + (e.clientY - d.y) });
                  }}
                  onMouseUp={() => {
                    dragRef.current = null;
                  }}
                  onMouseLeave={() => {
                    dragRef.current = null;
                  }}
                  onDoubleClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  <img
                    className={styles.media}
                    src={streamUrl}
                    alt={file.originalName}
                    draggable={false}
                    style={{
                      transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                      transition: dragRef.current ? 'none' : 'transform 120ms ease-out',
                    }}
                  />
                </div>
              )}
              {kind === 'video' && (
                <div className={styles.mediaBox}>
                  <video className={styles.media} controls preload="metadata" src={streamUrl} />
                  <Text size={200} className={styles.note}>
                    加密文件不支持拖动进度条
                  </Text>
                </div>
              )}
              {kind === 'audio' && (
                <div className={styles.mediaBox}>
                  <audio controls src={streamUrl} style={{ width: '100%' }} />
                </div>
              )}
              {kind === 'pdf' && <iframe className={styles.pdfFrame} src={streamUrl} title={file.originalName} />}
              {kind === 'binary' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', alignItems: 'flex-start' }}>
                  <Text size={200}>该文件类型暂不支持在线预览</Text>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <Button appearance="primary" onClick={downloadWithoutToken}>
                      下载文件
                    </Button>
                    <Button
                      appearance="outline"
                      onClick={async () => {
                        try {
                          const r = await generateDownloadToken(file.id, file.hasPassword ? password : undefined);
                          navigator.clipboard.writeText(`${window.location.origin}${r.downloadUrl}`);
                        } catch {
                          /* ignore */
                        }
                      }}
                    >
                      复制分享链接
                    </Button>
                  </div>
                </div>
              )}
              {preview.truncated && (
                <Text size={100} className={styles.note}>
                  文件较大，仅预览前 {(preview.limit || 0) / 1024 / 1024} MB（完整内容请下载查看）
                </Text>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
