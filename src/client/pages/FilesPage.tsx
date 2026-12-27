import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { makeStyles, Text, Input, Spinner, Button, Badge, Select, tokens } from '@fluentui/react-components';
import {
  SearchRegular,
  DismissRegular,
  CopyRegular,
  ArrowSyncFilled,
  AddFilled,
  DeleteFilled,
  ShieldRegular,
  FolderAddRegular,
  FolderRegular,
  PlayRegular,
  HomeRegular,
  ArrowDownloadRegular,
  LockClosedRegular,
  LockOpenRegular,
  EditRegular,
  SaveRegular,
  HistoryRegular,
  HardDriveRegular,
} from '@fluentui/react-icons';
import { FileList } from '../components/File/FileList';
import { FileUpload } from '../components/File/FileUpload';
import { PreviewModal } from '../components/File/PreviewModal';
import { PluginPreviewWindow } from '../components/File/PluginPreviewWindow';
import { OnlyOfficeWindow } from '../components/File/OnlyOfficeWindow';
import { getPreviewPluginForExt, type PreviewPluginInfo } from '../lib/pluginPreview';
import { isOnlyOfficeExt } from '../lib/onlyOffice';
import {
  fetchFiles,
  deleteFile,
  generateDownloadToken,
  updateFileVisibility,
  createFolder,
  setFolderPassword,
  encryptFile,
  previewFile,
  saveFileContent,
  downloadFolderUrl,
  getVersionStatus,
  getFileBlame,
  listFileVersions,
} from '../api/files';
import { FileHistoryModal } from '../components/File/FileHistoryModal';
import { conflictMarkedText, acceptTheirs } from '../lib/lineDiff';
import { fetchUsers, UserInfo } from '../api/users';
import type { FileItem, Visibility, BlameLine } from '../../shared/types';
import { ContextMenu } from '../components/ContextMenu';
import { useContextMenu } from '../hooks/useContextMenu';
import { getAuthToken, getSessionToken } from '../api/tokenSafe';

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '16px', position: 'relative', minHeight: '400px' },
  toolbar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  searchBox: { maxWidth: '320px' },
  detailOverlay: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0,0,0,0.3)',
    zIndex: 1000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailWindow: {
    position: 'fixed',
    zIndex: 1001,
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '8px',
    boxShadow: tokens.shadow64,
    width: '440px',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    minWidth: '320px',
  },
  detailHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '12px 16px',
    background: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    cursor: 'grab',
    userSelect: 'none',
  },
  detailBody: {
    padding: '16px',
    overflow: 'auto',
    maxHeight: '60vh',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  detailRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' },
  detailLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: tokens.colorNeutralForeground3,
    textTransform: 'uppercase',
    letterSpacing: '0.3px',
    whiteSpace: 'nowrap',
  },
  detailValue: {
    fontSize: '13px',
    wordBreak: 'break-all',
    textAlign: 'right',
    fontFamily: '"JetBrains Mono", Consolas, monospace',
  },
  detailValueNormal: { fontSize: '13px', wordBreak: 'break-all', textAlign: 'right' },
  tokenBox: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    wordBreak: 'break-all',
    background: tokens.colorNeutralBackground2,
    padding: '8px',
    borderRadius: '4px',
    fontSize: '12px',
  },
  actionRow: { display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' },
});

function detectClientKind(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const text = [
    'txt',
    'log',
    'md',
    'markdown',
    'yaml',
    'yml',
    'toml',
    'ini',
    'conf',
    'cfg',
    'env',
    'properties',
    'xml',
    'html',
    'htm',
    'css',
    'scss',
    'less',
    'js',
    'mjs',
    'cjs',
    'ts',
    'tsx',
    'jsx',
    'vue',
    'svelte',
    'py',
    'rb',
    'php',
    'go',
    'rs',
    'java',
    'kt',
    'c',
    'h',
    'cpp',
    'hpp',
    'cs',
    'sh',
    'bash',
    'zsh',
    'bat',
    'cmd',
    'ps1',
    'sql',
    'csv',
    'svg',
    'gitignore',
    'dockerfile',
    'makefile',
    'lock',
    'json',
    'json5',
  ];
  return text.includes(ext) ? 'text' : 'other';
}

export function FilesPage() {
  const styles = useStyles();
  const { ctxTarget, onContextMenu, closeContextMenu } = useContextMenu();
  const [files, setFiles] = useState<FileItem[]>([]);
  const [sortBy, setSortBy] = useState<'name' | 'size' | 'time'>('time');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null);
  const [detailPos, setDetailPos] = useState({ x: 0, y: 0 });
  const [detailSize, setDetailSize] = useState({ w: 440, h: 0 });
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadMode, setUploadMode] = useState<'file' | 'directory'>('file');
  const [folderStack, setFolderStack] = useState<FileItem[]>([]);
  const [previewTarget, setPreviewTarget] = useState<FileItem | null>(null);
  const [pluginPreviewTarget, setPluginPreviewTarget] = useState<{ file: FileItem; plugin: PreviewPluginInfo } | null>(
    null,
  );
  const [ooTarget, setOoTarget] = useState<FileItem | null>(null);
  const dragging = useRef(false);
  const dragOffset = useRef({ x: 0, y: 0 });
  const detailRef = useRef<HTMLDivElement>(null);

  // folder access-password unlocks, kept per session
  const [unlockTarget, setUnlockTarget] = useState<FileItem | null>(null);
  const [unlockPwd, setUnlockPwd] = useState('');
  const [unlockErr, setUnlockErr] = useState('');
  const [unlockVerifying, setUnlockVerifying] = useState(false);
  const unlockMapRef = useRef<Record<string, string>>({});
  const [, forceUnlockTick] = useState(0);
  const [loadError, setLoadError] = useState('');

  const [detailPassword, setDetailPassword] = useState('');
  const [detailTokenResult, setDetailTokenResult] = useState<string | null>(null);
  const [detailTokenLoading, setDetailTokenLoading] = useState(false);
  const [detailTokenError, setDetailTokenError] = useState('');

  const [encryptOpen, setEncryptOpen] = useState(false);
  const [encryptPwd, setEncryptPwd] = useState('');
  const [encryptPwd2, setEncryptPwd2] = useState('');
  const [encrypting, setEncrypting] = useState(false);
  const [encryptErr, setEncryptErr] = useState('');

  const [editOpen, setEditOpen] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [editLoaded, setEditLoaded] = useState(false);
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editPwd, setEditPwd] = useState('');
  const [editSaveAsOpen, setEditSaveAsOpen] = useState(false);
  const [editSaveAsName, setEditSaveAsName] = useState('');
  const [editNewPwd, setEditNewPwd] = useState('');
  const [editErr, setEditErr] = useState('');
  const [editBaseVersion, setEditBaseVersion] = useState(0);
  const [editStatusText, setEditStatusText] = useState('');
  const [editBlame, setEditBlame] = useState<BlameLine[]>([]);
  const [editConflict, setEditConflict] = useState<{
    currentVersion: number;
    baseVersion: number;
    editorName?: string;
    createdAt?: string;
  } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const blameGutterRef = useRef<HTMLDivElement>(null);

  // stable color per editor for blame gutter
  const blameColor = (name: string) => {
    const palette = ['#7cd0ff', '#b8e6a1', '#f6c177', '#c792ea', '#f78c6c', '#82aaff', '#80cbc4', '#ffcb6b'];
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return palette[h % palette.length];
  };
  const shortName = (name: string) => {
    const clean = name || '?';
    return clean.length > 3 ? clean.slice(0, 3) : clean;
  };

  const [folderPwdSetTarget, setFolderPwdSetTarget] = useState<FileItem | null>(null);
  const [folderPwdSetVal, setFolderPwdSetVal] = useState('');

  const currentParentId = folderStack.length > 0 ? folderStack[folderStack.length - 1].id : undefined;
  const folderPwd = (id?: string) => (id ? unlockMapRef.current[id] : undefined);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const params: Record<string, string | number> = { search, pageSize: 100 };
      if (currentParentId) {
        params.parentId = currentParentId;
        const p = folderPwd(currentParentId);
        if (p) params.password = p;
      }
      const result = await fetchFiles(params);
      setFiles(result.data);
    } catch (e: unknown) {
      // e.g. 449 wrong folder password: keep prior list but surface the reason
      setLoadError((e as Error).message || '加载失败');
    }
    setLoading(false);
  }, [search, currentParentId, folderStack]);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.type === 'file') loadFiles();
    };
    window.addEventListener('ipm:refresh', handler);
    return () => window.removeEventListener('ipm:refresh', handler);
  }, [loadFiles]);

  useEffect(() => {
    if (selectedFile && detailRef.current) {
      const rect = detailRef.current.getBoundingClientRect();
      setDetailSize({ w: rect.width, h: rect.height });
    }
  }, [selectedFile]);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteFile(deleteTarget);
      setDeleteTarget(null);
      loadFiles();
    } catch {
      /* ignore */
    }
  };

  const doEnterFolder = (folder: FileItem) => {
    setFolderStack((prev) => [...prev, folder]);
    setSearch('');
  };

  const enterFolder = (folder: FileItem) => {
    if (folder.hasFolderPassword && !folderPwd(folder.id)) {
      setUnlockTarget(folder);
      setUnlockPwd('');
      return;
    }
    doEnterFolder(folder);
  };

  const submitUnlock = async () => {
    if (!unlockTarget) return;
    setUnlockVerifying(true);
    setUnlockErr('');
    try {
      // verify the password before entering (throws on 449 / wrong password)
      await fetchFiles({ parentId: unlockTarget.id, password: unlockPwd, pageSize: 1 });
      unlockMapRef.current[unlockTarget.id] = unlockPwd;
      forceUnlockTick((t) => t + 1);
      doEnterFolder(unlockTarget);
      setUnlockTarget(null);
    } catch (e: unknown) {
      unlockMapRef.current[unlockTarget.id] = '';
      forceUnlockTick((t) => t + 1);
      setUnlockErr((e as Error).message || '密码错误');
    } finally {
      setUnlockVerifying(false);
    }
  };

  const goToCrumb = (idx: number) => {
    setFolderStack((prev) => prev.slice(0, idx + 1));
    setSearch('');
  };

  const goToRoot = () => {
    setFolderStack([]);
    setSearch('');
  };

  const handleNewFolder = async () => {
    const name = window.prompt('输入文件夹名称');
    if (!name || !name.trim()) return;
    try {
      await createFolder(name.trim(), currentParentId, folderPwd(currentParentId));
      loadFiles();
    } catch (e: unknown) {
      window.alert((e as Error).message || '创建失败');
    }
  };

  const onDragStart = (e: React.MouseEvent) => {
    dragging.current = true;
    dragOffset.current = { x: e.clientX - detailPos.x, y: e.clientY - detailPos.y };
    const header = e.currentTarget as HTMLElement;
    header.style.cursor = 'grabbing';
    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      setDetailPos({ x: ev.clientX - dragOffset.current.x, y: ev.clientY - dragOffset.current.y });
    };
    const onUp = () => {
      dragging.current = false;
      header.style.cursor = 'grab';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  const openDetail = (file: FileItem) => {
    setSelectedFile(file);
    setDetailPos({ x: Math.max(20, (window.innerWidth - 440) / 2), y: Math.max(20, window.innerHeight / 6) });
    setDetailPassword('');
    setDetailTokenResult(null);
    setDetailTokenError('');
  };

  const handleGenerateDetailToken = async () => {
    if (!selectedFile) return;
    setDetailTokenLoading(true);
    setDetailTokenError('');
    try {
      const result = await generateDownloadToken(
        selectedFile.id,
        selectedFile.hasPassword ? detailPassword : undefined,
      );
      setDetailTokenResult(`${window.location.origin}${result.downloadUrl}`);
    } catch (e: unknown) {
      setDetailTokenError((e as Error).message || '生成失败');
    } finally {
      setDetailTokenLoading(false);
    }
  };

  const [editVisOpen, setEditVisOpen] = useState(false);
  const [editVisValue, setEditVisValue] = useState<Visibility>('everyone');
  const [editVisUsers, setEditVisUsers] = useState<string[]>([]);
  const [allUsers, setAllUsers] = useState<UserInfo[]>([]);
  const [savingVis, setSavingVis] = useState(false);

  const openVisEditor = (file: FileItem) => {
    setEditVisValue(file.visibility);
    setEditVisUsers(file.visibleTo || []);
    setEditVisOpen(true);
    fetchUsers()
      .then((r) => setAllUsers(r.data))
      .catch(() => {});
  };

  const saveVisibility = async () => {
    if (!selectedFile) return;
    setSavingVis(true);
    try {
      await updateFileVisibility(selectedFile.id, editVisValue, editVisUsers);
      setEditVisOpen(false);
      loadFiles();
    } catch {}
    setSavingVis(false);
  };

  const openEncrypt = () => {
    setEncryptPwd('');
    setEncryptPwd2('');
    setEncryptErr('');
    setEncryptOpen(true);
  };

  const submitEncrypt = async () => {
    if (!selectedFile) return;
    if (encryptPwd.length < 6) {
      setEncryptErr('密码至少 6 位');
      return;
    }
    if (encryptPwd !== encryptPwd2) {
      setEncryptErr('两次输入的密码不一致');
      return;
    }
    setEncrypting(true);
    setEncryptErr('');
    try {
      await encryptFile(selectedFile.id, encryptPwd, encryptPwd2);
      setEncryptOpen(false);
      loadFiles();
      setSelectedFile({ ...selectedFile, hasPassword: true });
    } catch (e: unknown) {
      setEncryptErr((e as Error).message || '加密失败');
    } finally {
      setEncrypting(false);
    }
  };

  const openPreview = async (file: FileItem) => {
    if (isOnlyOfficeExt(file.originalName)) {
      setOoTarget(file);
      return;
    }
    const ext = (file.originalName.split('.').pop() || '').toLowerCase();
    try {
      const plugin = ext ? await getPreviewPluginForExt(ext) : null;
      if (plugin && plugin.view) {
        setPluginPreviewTarget({ file, plugin });
        return;
      }
    } catch {
      /* fall back to built-in preview */
    }
    setPreviewTarget(file);
  };

  const openEditor = async (file: FileItem) => {
    setEditOpen(true);
    setEditLoading(!file.hasPassword);
    setEditErr('');
    setEditContent('');
    setEditLoaded(false);
    setEditPwd('');
    setEditSaveAsName('');
    setEditNewPwd('');
    setEditConflict(null);
    setEditStatusText('');
    setEditBlame([]);
    setEditBaseVersion(file.editVersion || 0);
    if (!file.hasPassword) {
      try {
        await loadEditorContext(file);
        setEditLoaded(true);
      } catch (e: unknown) {
        setEditErr((e as Error).message || '加载内容失败');
      } finally {
        setEditLoading(false);
      }
    }
  };

  const loadEditorContext = async (file: FileItem, pwd?: string) => {
    const [p, st] = await Promise.all([previewFile(file.id, pwd), getVersionStatus(file.id)]);
    setEditContent(p.content || '');
    setEditBaseVersion(st.editVersion || 0);
    setEditStatusText(
      st.last
        ? `v${st.last.version} · 最后编辑 ${st.last.editorName} · ${new Date(st.last.createdAt).toLocaleString()}`
        : 'v0 · 尚未编辑过',
    );
    try {
      const b = await getFileBlame(file.id);
      setEditBlame(b.lines);
    } catch {
      setEditBlame([]);
    }
  };

  const loadEditContent = async () => {
    if (!selectedFile) return;
    setEditLoading(true);
    setEditErr('');
    setEditConflict(null);
    try {
      await loadEditorContext(selectedFile, editPwd || undefined);
      setEditLoaded(true);
    } catch (e: unknown) {
      setEditErr((e as Error).message || '加载内容失败');
    } finally {
      setEditLoading(false);
    }
  };

  const doSaveContent = async (saveAs: boolean, forceBaseVersion?: number) => {
    if (!selectedFile) return;
    setEditSaving(true);
    setEditErr('');
    try {
      if (saveAs) {
        if (!editSaveAsName.trim()) {
          setEditErr('请输入另存为文件名');
          setEditSaving(false);
          return;
        }
        await saveFileContent(selectedFile.id, editContent, {
          saveAsName: editSaveAsName.trim(),
          newPassword: editNewPwd || undefined,
          password: selectedFile.hasPassword ? editPwd || undefined : undefined,
        });
      } else {
        const base = forceBaseVersion ?? (editBaseVersion > 0 ? editBaseVersion : selectedFile.editVersion || 0);
        const r = await saveFileContent(selectedFile.id, editContent, {
          password: selectedFile.hasPassword ? editPwd || undefined : undefined,
          baseVersion: base,
        });
        const savedVersion = (r as { version?: number })?.version;
        if (savedVersion != null) setEditBaseVersion(savedVersion);
      }
      setEditOpen(false);
      loadFiles();
    } catch (e: unknown) {
      const err = e as { code?: number; message?: string; data?: { currentVersion?: number; baseVersion?: number } };
      if (!saveAs && err?.code === 409) {
        setEditConflict({
          currentVersion: err.data?.currentVersion ?? (selectedFile.editVersion || 0) + 1,
          baseVersion: err.data?.baseVersion ?? editBaseVersion,
        });
      }
      setEditErr(err?.message || '保存失败');
    } finally {
      setEditSaving(false);
    }
  };

  const submitFolderPwdSet = async () => {
    if (!folderPwdSetTarget) return;
    try {
      await setFolderPassword(folderPwdSetTarget.id, folderPwdSetVal || undefined);
      setFolderPwdSetTarget(null);
      setFolderPwdSetVal('');
      loadFiles();
    } catch (e: unknown) {
      window.alert((e as Error).message || '设置失败');
    }
  };

  const visLabel: Record<Visibility, string> = {
    everyone: '所有人可见',
    specific_users: '指定用户可见',
    self: '仅自己可见',
  };

  const sizeStr = (s: number) =>
    s > 1048576 ? `${(s / 1048576).toFixed(1)} MB` : s > 1024 ? `${(s / 1024).toFixed(1)} KB` : `${s} B`;


  const sortedFiles = useMemo(() => {
    const list = [...files];
    list.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      let cmp = 0;
      if (sortBy === 'name') cmp = a.originalName.localeCompare(b.originalName, 'zh-Hans-CN');
      else if (sortBy === 'size') cmp = a.size - b.size;
      else cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [files, sortBy, sortDir]);

  return (
    <div className={styles.container} onContextMenu={onContextMenu}>
      <Text size={500} weight="semibold">
        文件管理
      </Text>
      <div className={styles.toolbar}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flex: 1, minWidth: 0 }}>
          <Input
            className={styles.searchBox}
            contentBefore={<SearchRegular />}
            placeholder="搜索文件名..."
            value={search}
            onChange={(_, d) => setSearch(d.value)}
          />
          {folderStack.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '2px', minWidth: 0, flexWrap: 'wrap' }}>
              <Button size="small" appearance="subtle" icon={<HomeRegular />} title="回到分享根目录" onClick={goToRoot}>
                根目录
              </Button>
              {folderStack.map((f, i) => (
                <React.Fragment key={f.id}>
                  <Text size={200} style={{ color: tokens.colorNeutralStroke2 }}>
                    /
                  </Text>
                  <Button
                    size="small"
                    appearance="transparent"
                    onClick={() => goToCrumb(i)}
                    style={{ maxWidth: 220, minWidth: 0 }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {f.originalName}
                      {f.hasFolderPassword && (
                        <LockClosedRegular fontSize={11} style={{ verticalAlign: 'middle', marginLeft: 3 }} />
                      )}
                    </span>
                  </Button>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
          <Text size={200}>{files.length} 项</Text>
          <Button
            size="small"
            icon={<AddFilled />}
            appearance="primary"
            onClick={() => {
              setUploadMode('file');
              setUploadOpen(true);
            }}
          >
            上传文件
          </Button>
          <Button
            size="small"
            icon={<FolderAddRegular />}
            appearance="outline"
            onClick={() => {
              setUploadMode('directory');
              setUploadOpen(true);
            }}
          >
            上传目录
          </Button>
          <Button size="small" icon={<FolderRegular />} appearance="outline" onClick={handleNewFolder}>
            新建文件夹
          </Button>
          <Button size="small" icon={<ArrowSyncFilled />} appearance="outline" onClick={loadFiles} />
        </div>
      </div>
      {loading ? (
        <Spinner />
      ) : (
        <>
          {!currentParentId && getAuthToken() && (
            <div
              onClick={() => window.location.assign('/baidupan')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                cursor: 'pointer',
                padding: '10px 14px',
                borderRadius: '8px',
                border: `1px solid ${tokens.colorNeutralStroke2}`,
                background: tokens.colorNeutralBackground2,
                marginBottom: '4px',
              }}
            >
              <HardDriveRegular fontSize={20} style={{ color: tokens.colorBrandForeground1 }} />
              <Text size={300} weight="semibold">
                百度网盘
              </Text>
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                （仅自己可见 · 浏览 / 下载 / 生成分享链接）
              </Text>
            </div>
          )}
          <FileList
            files={sortedFiles}
            onDelete={(id) => setDeleteTarget(id)}
            onInfo={openDetail}
            onOpen={enterFolder}
            onDownloadFolder={(f) => {
              window.open(downloadFolderUrl(f.id), '_blank');
            }}
            onSetFolderPassword={(f) => {
              setFolderPwdSetTarget(f);
              setFolderPwdSetVal('');
            }}
          />
        </>
      )}
      {loadError && (
        <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>
          {loadError}
        </Text>
      )}

      {/* Delete dialog */}
      {!!deleteTarget && (
        <div className={styles.detailOverlay} onClick={() => setDeleteTarget(null)}>
          <div
            style={{
              background: tokens.colorNeutralBackground1,
              borderRadius: '8px',
              padding: '24px',
              width: '360px',
              boxShadow: tokens.shadow64,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Text size={400} weight="semibold">
              确认删除
            </Text>
            <div style={{ margin: '12px 0' }}>
              {files.find((f) => f.id === deleteTarget)?.isFolder
                ? '文件夹及其全部内容将被隐藏，48小时后彻底删除。确定要删除吗？'
                : '文件将被隐藏，48小时后彻底删除。确定要删除吗？'}
            </div>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <Button appearance="secondary" onClick={() => setDeleteTarget(null)}>
                取消
              </Button>
              <Button appearance="primary" onClick={confirmDelete}>
                确认删除
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Folder unlock dialog (access password) */}
      {unlockTarget && (
        <div className={styles.detailOverlay}>
          <div
            style={{
              background: tokens.colorNeutralBackground1,
              borderRadius: '8px',
              padding: '24px',
              width: '380px',
              boxShadow: tokens.shadow64,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Text size={400} weight="semibold">
              受保护的文件夹
            </Text>
            <Text size={200}>文件夹「{unlockTarget.originalName}」设置了访问密码，请输入密码进入</Text>
            <Input
              type="password"
              placeholder="访问密码"
              value={unlockPwd}
              onChange={(_, d) => setUnlockPwd(d.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitUnlock();
              }}
            />
            {unlockErr && (
              <Text size={100} style={{ color: tokens.colorPaletteRedForeground1 }}>
                {unlockErr}
              </Text>
            )}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <Button appearance="secondary" onClick={() => setUnlockTarget(null)}>
                取消
              </Button>
              <Button appearance="primary" onClick={submitUnlock} disabled={unlockVerifying}>
                {unlockVerifying ? '验证中...' : '进入'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Draggable detail window */}
      {selectedFile && (
        <div
          className={styles.detailWindow}
          ref={detailRef}
          style={{
            left: detailPos.x || Math.max(20, (window.innerWidth - 440) / 2),
            top: detailPos.y || Math.max(20, window.innerHeight / 6),
          }}
        >
          <div className={styles.detailHeader} onMouseDown={onDragStart}>
            <Text
              size={300}
              weight="semibold"
              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '360px' }}
            >
              {selectedFile.originalName}
            </Text>
            <Button icon={<DismissRegular />} size="small" appearance="subtle" onClick={() => setSelectedFile(null)} />
          </div>
          <div className={styles.detailBody}>
            <div className={styles.detailRow}>
              <span className={styles.detailLabel}>文件名</span>
              <span className={styles.detailValueNormal}>{selectedFile.originalName}</span>
            </div>
            {selectedFile.isFolder ? (
              <>
                <div className={styles.detailRow}>
                  <span className={styles.detailLabel}>类型</span>
                  <span className={styles.detailValueNormal}>文件夹</span>
                </div>
                <div className={styles.detailRow}>
                  <span className={styles.detailLabel}>子项数量</span>
                  <span className={styles.detailValueNormal}>{selectedFile.childCount} 项</span>
                </div>
                <div className={styles.detailRow}>
                  <span className={styles.detailLabel}>访问密码</span>
                  <Badge appearance="filled" color={selectedFile.hasFolderPassword ? 'warning' : 'informative'}>
                    {selectedFile.hasFolderPassword ? '已设置' : '未设置'}
                  </Badge>
                </div>
              </>
            ) : (
              <>
                <div className={styles.detailRow}>
                  <span className={styles.detailLabel}>大小</span>
                  <span className={styles.detailValueNormal}>{sizeStr(selectedFile.size)}</span>
                </div>
                <div className={styles.detailRow}>
                  <span className={styles.detailLabel}>加密</span>
                  <Badge appearance="filled" color={selectedFile.hasPassword ? 'severe' : 'informative'}>
                    {selectedFile.hasPassword ? '已加密 (密码保护)' : '明文存储'}
                  </Badge>
                </div>
                <div className={styles.detailRow}>
                  <span className={styles.detailLabel}>SHA256</span>
                  <span className={styles.detailValue} style={{ fontSize: '11px' }}>
                    {selectedFile.sha256}
                  </span>
                </div>
              </>
            )}
            {selectedFile.description && (
              <div className={styles.detailRow}>
                <span className={styles.detailLabel}>描述</span>
                <span className={styles.detailValueNormal} style={{ fontSize: '12px' }}>
                  {selectedFile.description}
                </span>
              </div>
            )}
            {!selectedFile.isFolder && selectedFile.images && selectedFile.images.length > 0 && (
              <div style={{ margin: '4px 0' }}>
                <span className={styles.detailLabel} style={{ display: 'block', marginBottom: '4px' }}>
                  图片
                </span>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {selectedFile.images.map((img: string, i: number) => (
                    <img
                      key={i}
                      src={`/api/v1/files/file-images/${img}?t=${encodeURIComponent(getAuthToken())}`}
                      alt=""
                      style={{
                        width: '80px',
                        height: '80px',
                        objectFit: 'cover',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                      onClick={() =>
                        window.open(
                          `/api/v1/files/file-images/${img}?t=${encodeURIComponent(getAuthToken())}`,
                          '_blank',
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            )}
            {!selectedFile.isFolder && (
              <div className={styles.detailRow}>
                <span className={styles.detailLabel}>SHA256</span>
                <span className={styles.detailValue} style={{ fontSize: '11px' }}>
                  {selectedFile.sha256}
                </span>
              </div>
            )}
            <div className={styles.detailRow}>
              <span className={styles.detailLabel}>下载次数</span>
              <span className={styles.detailValueNormal}>{selectedFile.downloadCount} 次</span>
            </div>
            <div className={styles.detailRow}>
              <span className={styles.detailLabel}>上传时间</span>
              <span className={styles.detailValueNormal}>{new Date(selectedFile.createdAt).toLocaleString()}</span>
            </div>
            {selectedFile.expiresAt && (
              <div className={styles.detailRow}>
                <span className={styles.detailLabel}>过期时间</span>
                <span className={styles.detailValueNormal}>{new Date(selectedFile.expiresAt).toLocaleString()}</span>
              </div>
            )}

            <div className={styles.detailRow}>
              <span className={styles.detailLabel}>可见性</span>
              <span className={styles.detailValueNormal}>
                <Badge
                  appearance="filled"
                  color={
                    selectedFile.visibility === 'everyone'
                      ? 'informative'
                      : selectedFile.visibility === 'self'
                        ? 'severe'
                        : 'warning'
                  }
                >
                  {visLabel[selectedFile.visibility] || selectedFile.visibility}
                </Badge>
              </span>
            </div>
            {selectedFile.visibility === 'specific_users' &&
              selectedFile.visibleTo &&
              selectedFile.visibleTo.length > 0 && (
                <div className={styles.detailRow}>
                  <span className={styles.detailLabel}>可见用户</span>
                  <span className={styles.detailValueNormal} style={{ fontSize: '11px' }}>
                    {selectedFile.visibleTo.join(', ')}
                  </span>
                </div>
              )}

            <div className={styles.actionRow}>
              {selectedFile.isFolder ? (
                <>
                  <Button
                    size="small"
                    icon={<FolderRegular />}
                    appearance="primary"
                    onClick={() => enterFolder(selectedFile)}
                  >
                    进入文件夹
                  </Button>
                  {selectedFile.canManage && (
                    <Button
                      size="small"
                      icon={<LockClosedRegular />}
                      appearance="outline"
                      onClick={() => {
                        setFolderPwdSetTarget(selectedFile);
                        setFolderPwdSetVal('');
                      }}
                    >
                      {selectedFile.hasFolderPassword ? '修改/清除访问密码' : '设置访问密码'}
                    </Button>
                  )}
                  <Button
                    size="small"
                    icon={<ArrowDownloadRegular />}
                    appearance="outline"
                    onClick={() => {
                      window.open(downloadFolderUrl(selectedFile.id), '_blank');
                    }}
                  >
                    下载文件夹
                  </Button>
                </>
              ) : (
                <Button
                  size="small"
                  icon={<PlayRegular />}
                  appearance="primary"
                  onClick={() => openPreview(selectedFile)}
                >
                  预览
                </Button>
              )}
              <Button
                size="small"
                icon={<ShieldRegular />}
                appearance="outline"
                onClick={() => openVisEditor(selectedFile)}
              >
                修改权限
              </Button>
              {selectedFile.canManage && !selectedFile.isFolder && !selectedFile.hasPassword && (
                <Button size="small" icon={<LockClosedRegular />} appearance="outline" onClick={openEncrypt}>
                  加密
                </Button>
              )}
              {selectedFile.canManage &&
                !selectedFile.isFolder &&
                detectClientKind(selectedFile.originalName) === 'text' && (
                  <Button
                    size="small"
                    icon={<EditRegular />}
                    appearance="outline"
                    onClick={() => openEditor(selectedFile)}
                  >
                    修改内容
                  </Button>
                )}
              {!selectedFile.isFolder && isOnlyOfficeExt(selectedFile.originalName) && (
                <Button
                  size="small"
                  icon={<EditRegular />}
                  appearance="outline"
                  onClick={() => setOoTarget(selectedFile)}
                >
                  用 ONLYOFFICE 编辑
                </Button>
              )}
            </div>

            {!selectedFile.isFolder && (
              <>
                <div style={{ borderTop: `1px solid ${tokens.colorNeutralStroke1}`, margin: '4px 0' }} />
                <Text size={200} weight="semibold">
                  生成下载链接
                </Text>
                {selectedFile.hasPassword && (
                  <Input
                    type="password"
                    placeholder="输入文件密码"
                    value={detailPassword}
                    onChange={(_, d) => setDetailPassword(d.value)}
                    size="small"
                  />
                )}
                <div className={styles.actionRow}>
                  <Button
                    size="small"
                    appearance="primary"
                    onClick={handleGenerateDetailToken}
                    disabled={detailTokenLoading}
                  >
                    {detailTokenLoading ? '生成中...' : '生成链接'}
                  </Button>
                  {detailTokenResult && (
                    <Button
                      size="small"
                      icon={<CopyRegular />}
                      onClick={() => navigator.clipboard.writeText(detailTokenResult)}
                    >
                      复制链接
                    </Button>
                  )}
                </div>
                {detailTokenError && (
                  <Text size={100} style={{ color: tokens.colorPaletteRedForeground1 }}>
                    {detailTokenError}
                  </Text>
                )}
                {detailTokenResult && (
                  <div className={styles.tokenBox}>
                    <span style={{ flex: 1, wordBreak: 'break-all', fontSize: '11px' }}>{detailTokenResult}</span>
                    <Button
                      icon={<CopyRegular />}
                      size="small"
                      appearance="subtle"
                      onClick={() => navigator.clipboard.writeText(detailTokenResult)}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Encrypt dialog */}
      {encryptOpen && (
        <div className={styles.detailOverlay}>
          <div
            style={{
              background: tokens.colorNeutralBackground1,
              borderRadius: '8px',
              padding: '24px',
              width: '380px',
              boxShadow: tokens.shadow64,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Text size={400} weight="semibold">
              加密文件
            </Text>
            <Text size={200}>为「{selectedFile?.originalName}」设置加密密码</Text>
            <Input
              type="password"
              placeholder="加密密码（至少 6 位）"
              value={encryptPwd}
              onChange={(_, d) => setEncryptPwd(d.value)}
            />
            <Input
              type="password"
              placeholder="确认密码"
              value={encryptPwd2}
              onChange={(_, d) => setEncryptPwd2(d.value)}
            />
            {encryptErr && (
              <Text size={100} style={{ color: tokens.colorPaletteRedForeground1 }}>
                {encryptErr}
              </Text>
            )}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <Button appearance="secondary" onClick={() => setEncryptOpen(false)}>
                取消
              </Button>
              <Button appearance="primary" onClick={submitEncrypt} disabled={encrypting}>
                {encrypting ? '加密中...' : '加密'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Text editor dialog */}
      {editOpen && (
        <div className={styles.detailOverlay}>
          <div
            style={{
              background: tokens.colorNeutralBackground1,
              borderRadius: '8px',
              padding: '20px',
              width: '760px',
              maxWidth: '96vw',
              boxShadow: tokens.shadow64,
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, overflow: 'hidden' }}>
                <Text
                  size={400}
                  weight="semibold"
                  style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                >
                  {selectedFile?.originalName || '编辑内容'}
                </Text>
                {editStatusText && (
                  <Badge
                    appearance="tint"
                    color={editConflict ? 'danger' : 'informative'}
                    size="small"
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    {editConflict ? `冲突：服务端已到 v${editConflict.currentVersion}` : editStatusText}
                  </Badge>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Button
                  size="small"
                  appearance="outline"
                  icon={<HistoryRegular />}
                  onClick={() => setHistoryOpen(true)}
                >
                  历史
                </Button>
                <Button icon={<DismissRegular />} size="small" appearance="subtle" onClick={() => setEditOpen(false)} />
              </div>
            </div>
            {!editLoaded && (
              <>
                <Input
                  type="password"
                  placeholder="文件密码（加密文件需先输入密码加载）"
                  value={editPwd}
                  onChange={(_, d) => setEditPwd(d.value)}
                />
                <Button appearance="primary" disabled={editLoading} onClick={loadEditContent}>
                  {editLoading ? '加载中...' : '加载内容'}
                </Button>
              </>
            )}
            {editLoading ? (
              <Spinner label="加载内容..." />
            ) : editLoaded ? (
              <>
                {editConflict ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                      border: `1.5px solid ${tokens.colorPaletteRedBorder1}`,
                      borderRadius: '8px',
                      padding: '12px',
                    }}
                  >
                    <Text size={200} weight="semibold" style={{ color: tokens.colorPaletteRedForeground1 }}>
                      检测到并发修改：文件已被其他人保存为 v{editConflict.currentVersion}（你基于 v
                      {editConflict.baseVersion}）
                    </Text>
                    <Text size={200}>你的修改仍保留在下方的编辑区。请选择处理方式：</Text>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <Button
                        size="small"
                        appearance="primary"
                        icon={<SaveRegular />}
                        onClick={async () => {
                          await doSaveContent(false, editConflict!.currentVersion);
                        }}
                      >
                        以我的版本覆盖（新 v{editConflict!.currentVersion + 1}）
                      </Button>
                      <Button
                        size="small"
                        appearance="outline"
                        onClick={async () => {
                          try {
                            const latest = await previewFile(
                              selectedFile!.id,
                              selectedFile!.hasPassword ? editPwd : undefined,
                            );
                            const merged = conflictMarkedText(
                              editContent.split('\n'),
                              (latest.content || '').split('\n'),
                            );
                            setEditContent(merged.text);
                            setEditBaseVersion(editConflict!.currentVersion);
                            setEditConflict(null);
                          } catch (e: unknown) {
                            setEditErr((e as Error).message || '加载最新版本失败');
                          }
                        }}
                      >
                        合并编辑（冲突标记）
                      </Button>
                      <Button
                        size="small"
                        appearance="outline"
                        onClick={async () => {
                          try {
                            const latest = await previewFile(
                              selectedFile!.id,
                              selectedFile!.hasPassword ? editPwd : undefined,
                            );
                            setEditContent(latest.content || '');
                            setEditBaseVersion(editConflict!.currentVersion);
                            setEditConflict(null);
                          } catch (e: unknown) {
                            setEditErr((e as Error).message || '加载最新版本失败');
                          }
                        }}
                      >
                        放弃我的修改，加载最新
                      </Button>
                    </div>
                    <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
                      {
                        '提示：覆盖会保留对方的历史版本（可随时在「历史」中找回）；合并模式使用 git 风格冲突标记 <<<<<<< 我的 / ======= / >>>>>>> 服务端最新，手动解决后保存即可。'
                      }
                    </Text>
                  </div>
                ) : null}
                <div
                  style={{
                    display: 'flex',
                    gap: '8px',
                    alignItems: 'flex-start',
                    border: `1.5px solid ${tokens.colorNeutralStroke1}`,
                    borderRadius: '6px',
                    overflow: 'hidden',
                  }}
                >
                  {editBlame.length > 0 && (
                    <div
                      ref={blameGutterRef}
                      style={{
                        width: '110px',
                        flexShrink: 0,
                        overflow: 'hidden',
                        height: '400px',
                        background: tokens.colorNeutralBackground3,
                        fontSize: '11px',
                        fontFamily: '"JetBrains Mono", Consolas, monospace',
                        lineHeight: '20px',
                        padding: '10px 4px 10px 8px',
                        boxSizing: 'border-box',
                        userSelect: 'none',
                        color: tokens.colorNeutralForeground3,
                        cursor: 'default',
                      }}
                    >
                      <div
                        style={{
                          fontWeight: 600,
                          marginBottom: '4px',
                          color: tokens.colorNeutralForeground2,
                          fontSize: '10.5px',
                        }}
                      >
                        最后编辑（v·者）
                      </div>
                      {editBlame.map((b) => (
                        <div key={b.lineNo} title={`第 ${b.lineNo} 行 · ${b.editorName} · v${b.version}`}>
                          <span style={{ color: blameColor(b.editorName) }}>v{b.version > 0 ? b.version : '?'}</span>{' '}
                          {shortName(b.editorName)}
                        </div>
                      ))}
                    </div>
                  )}
                  <textarea
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                    onScroll={(e) => {
                      if (blameGutterRef.current) blameGutterRef.current.scrollTop = e.currentTarget.scrollTop;
                    }}
                    spellCheck={false}
                    style={{
                      width: '100%',
                      height: '400px',
                      resize: 'vertical',
                      fontFamily: '"JetBrains Mono", Consolas, monospace',
                      fontSize: '12.5px',
                      lineHeight: '20px',
                      padding: '10px',
                      border: 'none',
                      outline: 'none',
                      background: tokens.colorNeutralBackground2,
                      color: tokens.colorNeutralForeground1,
                      boxSizing: 'border-box',
                    }}
                  />
                </div>
              </>
            ) : null}
            {editErr && !editConflict && (
              <Text size={100} style={{ color: tokens.colorPaletteRedForeground1 }}>
                {editErr}
              </Text>
            )}
            {editSaveAsOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <Input
                  placeholder="另存为文件名（含扩展名）"
                  value={editSaveAsName}
                  onChange={(_, d) => setEditSaveAsName(d.value)}
                />
                <Input
                  type="password"
                  placeholder="新文件名加密密码（可选）"
                  value={editNewPwd}
                  onChange={(_, d) => setEditNewPwd(d.value)}
                />
              </div>
            )}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              {!editSaveAsOpen && (
                <Button appearance="outline" icon={<SaveRegular />} onClick={() => setEditSaveAsOpen(true)}>
                  另存为...
                </Button>
              )}
              <Button appearance="secondary" onClick={() => setEditOpen(false)}>
                取消
              </Button>
              {editSaveAsOpen ? (
                <Button
                  appearance="primary"
                  icon={<SaveRegular />}
                  disabled={editSaving}
                  onClick={() => doSaveContent(true)}
                >
                  {editSaving ? '保存中...' : '另存为'}
                </Button>
              ) : (
                <Button
                  appearance="primary"
                  icon={<SaveRegular />}
                  disabled={editSaving || editLoading}
                  onClick={() => doSaveContent(false)}
                >
                  {editSaving ? '保存中...' : '保存'}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {historyOpen && selectedFile && (
        <FileHistoryModal file={selectedFile} onClose={() => setHistoryOpen(false)} onReverted={() => loadFiles()} />
      )}

      {/* Folder password set dialog */}
      {folderPwdSetTarget && (
        <div className={styles.detailOverlay}>
          <div
            style={{
              background: tokens.colorNeutralBackground1,
              borderRadius: '8px',
              padding: '24px',
              width: '380px',
              boxShadow: tokens.shadow64,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Text size={400} weight="semibold">
              文件夹访问密码
            </Text>
            <Text size={200}>
              {folderPwdSetTarget.hasFolderPassword
                ? `「${folderPwdSetTarget.originalName}」已设置访问密码，输入新密码可修改，留空并提交可清除。`
                : `为「${folderPwdSetTarget.originalName}」设置访问密码（至少 4 位，进入文件夹时需输入）`}
            </Text>
            <Input
              type="password"
              placeholder={folderPwdSetTarget.hasFolderPassword ? '新密码（留空清除）' : '访问密码'}
              value={folderPwdSetVal}
              onChange={(_, d) => setFolderPwdSetVal(d.value)}
            />
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <Button appearance="secondary" onClick={() => setFolderPwdSetTarget(null)}>
                取消
              </Button>
              <Button appearance="primary" onClick={submitFolderPwdSet}>
                {folderPwdSetTarget.hasFolderPassword ? (folderPwdSetVal ? '修改密码' : '清除密码') : '设置密码'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {uploadOpen && (
        <FileUpload
          open={uploadOpen}
          mode={uploadMode}
          parentId={currentParentId}
          folderPassword={folderPwd(currentParentId)}
          onClose={() => setUploadOpen(false)}
          onUploaded={() => {
            setUploadOpen(false);
            loadFiles();
          }}
        />
      )}

      {previewTarget && <PreviewModal file={previewTarget} onClose={() => setPreviewTarget(null)} />}

      {pluginPreviewTarget && (
        <PluginPreviewWindow
          file={pluginPreviewTarget.file}
          plugin={pluginPreviewTarget.plugin}
          onClose={() => setPluginPreviewTarget(null)}
        />
      )}

      {ooTarget && (
        <OnlyOfficeWindow
          file={ooTarget}
          onClose={() => {
            const closedId = ooTarget.id;
            setOoTarget(null);
            loadFiles();
            getVersionStatus(closedId)
              .then((r) => {
                setSelectedFile((f) => (f && f.id === closedId ? { ...f, editVersion: r.editVersion } : f));
              })
              .catch(() => {});
          }}
        />
      )}

      {/* Visibility edit dialog */}
      {editVisOpen && (
        <div className={styles.detailOverlay} onClick={() => setEditVisOpen(false)}>
          <div
            style={{
              background: tokens.colorNeutralBackground1,
              borderRadius: '8px',
              padding: '24px',
              width: '400px',
              boxShadow: tokens.shadow64,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Text size={400} weight="semibold">
              修改文件权限
            </Text>
            <Select value={editVisValue} onChange={(_, d) => setEditVisValue(d.value as Visibility)}>
              <option value="everyone">所有人可见</option>
              <option value="specific_users">指定用户可见</option>
              <option value="self">仅自己可见</option>
            </Select>
            {editVisValue === 'specific_users' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', maxHeight: '200px', overflow: 'auto' }}>
                {allUsers.map((u) => (
                  <span
                    key={u.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '4px 10px',
                      borderRadius: '14px',
                      fontSize: '12px',
                      cursor: 'pointer',
                      background: editVisUsers.includes(u.id)
                        ? tokens.colorBrandBackground
                        : tokens.colorNeutralBackground2,
                      color: editVisUsers.includes(u.id) ? tokens.colorNeutralForegroundOnBrand : undefined,
                      border: `1px solid ${tokens.colorNeutralStroke1}`,
                    }}
                    onClick={() =>
                      setEditVisUsers((prev) =>
                        prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                      )
                    }
                  >
                    {u.displayName || u.username}
                  </span>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <Button appearance="secondary" onClick={() => setEditVisOpen(false)}>
                取消
              </Button>
              <Button appearance="primary" onClick={saveVisibility} disabled={savingVis}>
                {savingVis ? '保存中...' : '保存'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Page-level context menu */}
      <ContextMenu
        items={[
          {
            key: 'upload',
            label: '上传文件',
            icon: <AddFilled />,
            onClick: () => {
              setUploadMode('file');
              setUploadOpen(true);
            },
          },
          {
            key: 'uploadDir',
            label: '上传目录',
            icon: <FolderAddRegular />,
            onClick: () => {
              setUploadMode('directory');
              setUploadOpen(true);
            },
          },
          { key: 'folder', label: '新建文件夹', icon: <FolderRegular />, onClick: handleNewFolder },
          folderStack.length > 0
            ? { key: 'root', label: '回到分享根目录', icon: <HomeRegular />, onClick: goToRoot }
            : null,
          { key: 'refresh', label: '刷新', icon: <ArrowSyncFilled />, onClick: () => loadFiles() },
          { key: 'divider', label: '', onClick: () => {} },
          ...[
            { by: 'time' as const, dir: 'desc' as const, label: '排序：时间（新→旧）' },
            { by: 'time' as const, dir: 'asc' as const, label: '排序：时间（旧→新）' },
            { by: 'name' as const, dir: 'asc' as const, label: '排序：名称（A→Z）' },
            { by: 'name' as const, dir: 'desc' as const, label: '排序：名称（Z→A）' },
            { by: 'size' as const, dir: 'desc' as const, label: '排序：大小（大→小）' },
            { by: 'size' as const, dir: 'asc' as const, label: '排序：大小（小→大）' },
          ].map((opt) => ({
            key: `sort-${opt.by}-${opt.dir}`,
            label: (sortBy === opt.by && sortDir === opt.dir ? '✓ ' : '') + opt.label,
            onClick: () => {
              setSortBy(opt.by);
              setSortDir(opt.dir);
            },
          })),
        ].filter((x): x is NonNullable<typeof x> => !!x)}
        target={ctxTarget}
        onClose={closeContextMenu}
      />
    </div>
  );
}
