import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  makeStyles,
  Button,
  Input,
  Textarea,
  Field,
  Text,
  Select,
  ProgressBar,
  tokens,
} from '@fluentui/react-components';
import { DismissRegular } from '@fluentui/react-icons';
import { uploadFile, createFolder, uploadChunk, getChunkStatus, completeChunkUpload } from '../../api/files';
import { fetchUsers, UserInfo } from '../../api/users';
import type { Visibility } from '../../../shared/types';

const useStyles = makeStyles({
  win: {
    position: 'fixed',
    zIndex: 1400,
    width: '460px',
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '10px',
    boxShadow: tokens.shadow64,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    maxWidth: '94vw',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '10px 14px',
    background: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    cursor: 'grab',
    userSelect: 'none',
  },
  body: { padding: '14px', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '70vh' },
  hashDisplay: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '12px',
    padding: '8px',
    backgroundColor: tokens.colorNeutralBackground2,
    borderRadius: '4px',
    wordBreak: 'break-all',
  },
  imgPreview: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' },
  imgThumb: {
    width: '64px',
    height: '64px',
    objectFit: 'cover',
    borderRadius: '4px',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
  },
  userTag: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    background: tokens.colorNeutralBackground2,
    padding: '2px 8px',
    borderRadius: '12px',
    fontSize: '12px',
    cursor: 'pointer',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
  },
  userTagSelected: {
    background: tokens.colorBrandBackground,
    color: tokens.colorNeutralForegroundOnBrand,
  },
  dirHint: {
    fontSize: '12px',
    color: tokens.colorNeutralForeground3,
    wordBreak: 'break-all',
    maxHeight: '110px',
    overflow: 'auto',
  },
  actionRow: { display: 'flex', gap: '6px', justifyContent: 'flex-end', padding: '0 14px 12px' },
  errText: { color: tokens.colorPaletteRedForeground1, fontSize: '13px' },
});

interface FileUploadProps {
  open: boolean;
  onClose: () => void;
  onUploaded?: () => void;
  mode?: 'file' | 'directory';
  parentId?: string;
  /** access password of the parent folder (unlock), kept in-session by the page */
  folderPassword?: string;
}

const CHUNK_SIZE = 4 * 1024 * 1024;

export function FileUpload({ open, onClose, onUploaded, mode = 'file', parentId, folderPassword }: FileUploadProps) {
  const styles = useStyles();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const [dirFiles, setDirFiles] = useState<File[]>([]);
  const [images, setImages] = useState<File[]>([]);
  const [description, setDescription] = useState('');
  const [password, setPassword] = useState('');
  const [expiresInHours, setExpiresInHours] = useState('72');
  const [visibility, setVisibility] = useState<Visibility>('everyone');
  const [visibleTo, setVisibleTo] = useState<string[]>([]);
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string; fraction: number } | null>(
    null,
  );
  const [totalSize, setTotalSize] = useState(0);
  const [winPos, setWinPos] = useState(() => ({ x: Math.max(12, window.innerWidth - 480), y: Math.max(12, 80) }));
  const dragging = useRef(false);
  const dragOffset = useRef({ x: 0, y: 0 });

  useEffect(() => {
    if (visibility === 'specific_users') {
      fetchUsers()
        .then((r) => setUsers(r.data))
        .catch(() => {});
    }
  }, [visibility]);

  const onDragStart = (e: React.MouseEvent) => {
    dragging.current = true;
    dragOffset.current = { x: e.clientX - winPos.x, y: e.clientY - winPos.y };
    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      setWinPos({ x: ev.clientX - dragOffset.current.x, y: ev.clientY - dragOffset.current.y });
    };
    const onUp = () => {
      dragging.current = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) {
      setDone(false);
      setError('');
      setDirFiles([f]);
    }
  };

  const handleDirChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const files = Array.from(e.target.files);
      setDirFiles(files);
      setDone(false);
      setError('');
      let total = 0;
      for (const f of files) {
        if (Number.isSafeInteger(total + f.size)) total += f.size;
        else {
          total = -1;
          break;
        }
      }
      setTotalSize(total);
    }
  };

  const handleImagesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const newFiles = Array.from(e.target.files);
      setImages((prev) => {
        const existing = new Set(prev.map((f) => f.name + f.size + f.lastModified));
        const dedup = newFiles.filter((f) => !existing.has(f.name + f.size + f.lastModified));
        return [...prev, ...dedup].slice(0, 10);
      });
    }
  };

  const reset = () => {
    setDirFiles([]);
    setImages([]);
    setDescription('');
    setPassword('');
    setExpiresInHours('72');
    setVisibility('everyone');
    setVisibleTo([]);
    setError('');
    setDone(false);
    setProgress(null);
    setTotalSize(0);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (dirInputRef.current) dirInputRef.current.value = '';
    if (imgInputRef.current) imgInputRef.current.value = '';
  };

  const dirNameOf = (rel: string) => rel.split('/').slice(0, -1).join('/');

  // ---------- resumable single-file upload ----------

  const uploadResumable = async (file: File) => {
    if (file.size <= CHUNK_SIZE) {
      const data = await uploadFile(
        file,
        password || undefined,
        expiresInHours ? parseInt(expiresInHours, 10) : undefined,
        description || undefined,
        images.length > 0 ? images : undefined,
        visibility,
        visibleTo.length > 0 ? visibleTo : undefined,
        parentId,
        folderPassword,
      );
      return data;
    }

    const uploadId = `${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)}-${file.size}-${file.lastModified}`;
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    const status = await getChunkStatus(uploadId);
    const uploaded = new Set(status.received);
    let current = 0;

    const run = async () => {
      while (current < totalChunks) {
        if (uploaded.has(current)) {
          current++;
          continue;
        }
        const start = current * CHUNK_SIZE;
        const chunk = file.slice(start, Math.min(file.size, start + CHUNK_SIZE));
        setProgress({
          done: Math.min(current + 1, totalChunks),
          total: totalChunks,
          current: file.name,
          fraction: current / totalChunks,
        });
        await uploadChunk(new File([chunk], file.name), uploadId, current);
        uploaded.add(current);
        current++;
        setProgress({
          done: current,
          total: totalChunks,
          current: file.name,
          fraction: current / totalChunks,
        });
      }
    };

    await run();
    const data = await completeChunkUpload({
      uploadId,
      name: file.name,
      totalChunks,
      password: password || undefined,
      parentId,
      expiresInHours: expiresInHours ? parseInt(expiresInHours, 10) : undefined,
      folderPassword,
    });
    return data;
  };

  const uploadDirectory = async () => {
    if (dirFiles.length === 0) {
      setError('请选择目录');
      return;
    }
    setBusy(true);
    setError('');
    setProgress({ done: 0, total: dirFiles.length, current: '准备目录结构...', fraction: 0 });

    const dirIdMap = new Map<string, string>();
    const ensureDir = async (rel: string): Promise<string | undefined> => {
      if (!rel) return parentId;
      if (dirIdMap.has(rel)) return dirIdMap.get(rel);
      const parts = rel.split('/').filter(Boolean);
      let cur = parentId;
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        if (!dirIdMap.has(acc)) {
          const folder = await createFolder(p, cur, folderPassword);
          dirIdMap.set(acc, folder.id);
        }
        cur = dirIdMap.get(acc);
      }
      return dirIdMap.get(rel);
    };

    try {
      const dirs = Array.from(new Set(dirFiles.map((f) => dirNameOf(f.webkitRelativePath))))
        .filter(Boolean)
        .sort((a, b) => a.split('/').length - b.split('/').length);
      for (const d of dirs) await ensureDir(d);

      for (let i = 0; i < dirFiles.length; i++) {
        const f = dirFiles[i];
        setProgress({
          done: i,
          total: dirFiles.length,
          current: f.webkitRelativePath || f.name,
          fraction: i / dirFiles.length,
        });
        const folderId = await ensureDir(dirNameOf(f.webkitRelativePath));
        await uploadFile(
          f,
          password || undefined,
          expiresInHours ? parseInt(expiresInHours, 10) : undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          folderId,
          folderPassword,
        );
      }
      setProgress(null);
      setDone(true);
      onUploaded?.();
    } catch (e: unknown) {
      setError(`第 ${(progress?.done || 0) + 1} 个文件上传失败: ${(e as Error).message || '未知错误'}`);
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async () => {
    if (mode === 'directory') return uploadDirectory();
    const file = dirFiles[0];
    if (!file) {
      setError('请选择文件');
      return;
    }
    setBusy(true);
    setError('');
    setDone(false);
    try {
      const data = await uploadResumable(file);
      setDone(true);
      onUploaded?.();
    } catch (e: unknown) {
      setError((e as Error).message || '上传失败');
    } finally {
      setBusy(false);
    }
  };

  const fmtSize = (s: number) =>
    s < 0
      ? '（总量超过 JS 安全整数范围，未统计）'
      : s > 1048576
        ? `${(s / 1048576).toFixed(1)} MB`
        : s > 1024
          ? `${(s / 1024).toFixed(1)} KB`
          : `${s} B`;

  if (!open) return null;

  const pct = progress && progress.total > 0 ? Math.round(progress.fraction * 100) : 0;

  return (
    <div className={styles.win} style={{ left: winPos.x, top: winPos.y }}>
      <div className={styles.header} onMouseDown={onDragStart}>
        <Text size={300} weight="semibold">
          {mode === 'directory' ? '上传目录' : '上传文件'}
        </Text>
        <Button icon={<DismissRegular />} size="small" appearance="subtle" onClick={onClose} />
      </div>
      <div className={styles.body}>
        {error && <div className={styles.errText}>{error}</div>}

        {mode === 'directory' ? (
          <Field label="选择目录（保留目录结构）">
            <input
              ref={dirInputRef}
              type="file"
              multiple
              onChange={handleDirChange}
              style={{ display: 'none' }}
              {...({ webkitdirectory: '' } as Record<string, string>)}
            />
            <Button appearance="outline" onClick={() => dirInputRef.current?.click()} disabled={busy}>
              {dirFiles.length > 0 ? `已选 ${dirFiles.length} 个文件（${fmtSize(totalSize)}）` : '点击选择目录...'}
            </Button>
            {dirFiles.length > 0 && (
              <div className={styles.dirHint}>
                {dirFiles
                  .filter((_, i) => i < 8)
                  .map((f, i) => (
                    <div key={i}>{f.webkitRelativePath || f.name}</div>
                  ))}
                {dirFiles.length > 8 && <div>... 等共 {dirFiles.length} 个文件</div>}
              </div>
            )}
          </Field>
        ) : (
          <>
            <Field label="选择文件">
              <input ref={fileInputRef} type="file" onChange={handleFileChange} style={{ display: 'none' }} />
              <Button appearance="outline" onClick={() => fileInputRef.current?.click()}>
                {dirFiles[0] ? dirFiles[0].name : '点击选择文件...'}
              </Button>
            </Field>
            {dirFiles[0] && (
              <Text size={200}>
                {dirFiles[0].name} ({fmtSize(dirFiles[0].size)})
                {dirFiles[0].size > CHUNK_SIZE && ' · 大文件分片上传，支持断点续传'}
              </Text>
            )}

            <Field label="描述（可选）">
              <Textarea value={description} onChange={(_, d) => setDescription(d.value)} placeholder="文件描述..." />
            </Field>

            <Field label="配图（可选，最多10张）">
              <input
                ref={imgInputRef}
                type="file"
                multiple
                accept="image/*"
                onChange={handleImagesChange}
                style={{ display: 'none' }}
              />
              <Button appearance="outline" onClick={() => imgInputRef.current?.click()}>
                {images.length > 0 ? `已选 ${images.length} 张图` : '选择图片...'}
              </Button>
              {images.length > 0 && (
                <div className={styles.imgPreview}>
                  {images.map((img, i) => (
                    <img key={i} className={styles.imgThumb} src={URL.createObjectURL(img)} alt="" />
                  ))}
                </div>
              )}
            </Field>
          </>
        )}

        <Field label={mode === 'directory' ? '加密密码（可选，将应用到目录内全部文件）' : '加密密码（可选）'}>
          <Input
            type="password"
            value={password}
            onChange={(_, d) => setPassword(d.value)}
            placeholder="留空则不加密"
          />
        </Field>

        <Field label="有效时间（小时）">
          <Input value={expiresInHours} onChange={(_, d) => setExpiresInHours(d.value)} placeholder="72" />
        </Field>

        <Field label="谁可以查看">
          <Select value={visibility} onChange={(_, d) => setVisibility(d.value as Visibility)}>
            <option value="everyone">所有人</option>
            <option value="specific_users">指定用户</option>
            <option value="self">仅自己</option>
          </Select>
        </Field>

        {visibility === 'specific_users' && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {users.map((u) => (
              <span
                key={u.id}
                className={`${styles.userTag} ${visibleTo.includes(u.id) ? styles.userTagSelected : ''}`}
                onClick={() =>
                  setVisibleTo((prev) => (prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id]))
                }
              >
                {u.displayName || u.username}
              </span>
            ))}
          </div>
        )}

        {busy && progress && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <Text size={100} style={{ wordBreak: 'break-all' }}>
              {progress.current}
            </Text>
            <ProgressBar value={pct / 100} max={1} thickness="medium" />
            <Text size={100}>
              {progress.done}/{progress.total} · {pct}%
            </Text>
          </div>
        )}
        {done && (
          <Text size={200} weight="semibold">
            上传完成
          </Text>
        )}
      </div>
      <div className={styles.actionRow}>
        {done ? (
          <Button
            appearance="primary"
            onClick={() => {
              reset();
              onClose();
            }}
          >
            完成
          </Button>
        ) : (
          <>
            <Button
              appearance="secondary"
              onClick={() => {
                reset();
                onClose();
              }}
            >
              取消
            </Button>
            <Button appearance="primary" onClick={handleUpload} disabled={busy || dirFiles.length === 0}>
              {busy ? '上传中...' : mode === 'directory' ? '上传目录' : '上传'}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
