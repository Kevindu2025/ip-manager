import React, { useState, useRef, useEffect, useCallback } from 'react';
import { makeStyles, Card, CardPreview, Button, Badge, Text, tokens } from '@fluentui/react-components';
import {
  DeleteRegular,
  CopyRegular,
  EyeRegular,
  DocumentRegular,
  DocumentPdfRegular,
  ImageRegular,
  ArchiveRegular,
  CodeRegular,
  FolderRegular,
  ArrowDownloadRegular,
  LockClosedRegular,
} from '@fluentui/react-icons';
import { generateDownloadToken, downloadFolderUrl } from '../../api/files';
import { getAuthToken } from '../../api/tokenSafe';
import type { FileItem } from '../../../shared/types';

const useStyles = makeStyles({
  card: {
    width: '100%',
    cursor: 'pointer',
    transition: 'box-shadow 0.15s, transform 0.2s',
    ':hover': { boxShadow: tokens.shadow8, transform: 'scale(1.02)' },
    position: 'relative',
  },
  preview: {
    padding: '12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    alignItems: 'center',
    minHeight: '120px',
    justifyContent: 'center',
  },
  inner: { display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' },
  row: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '4px' },
  actions: { display: 'flex', gap: '2px', marginTop: '4px', justifyContent: 'center', width: '100%' },
  iconRow: { fontSize: '32px', textAlign: 'center', lineHeight: '1' },
  shaText: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '10px',
    wordBreak: 'break-all',
    textAlign: 'center',
  },
  nameText: {
    fontSize: '12px',
    fontWeight: 600,
    textAlign: 'center',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
  },
  infoText: { fontSize: '10px', color: tokens.colorNeutralForeground3, textAlign: 'center' },

  // Hover preview popup
  hoverPopup: {
    position: 'fixed',
    zIndex: 999,
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '8px',
    boxShadow: tokens.shadow64,
    padding: '12px',
    width: '280px',
    pointerEvents: 'none',
    transition: 'opacity 0.15s',
  },
  hoverTitle: {
    fontSize: '13px',
    fontWeight: 600,
    marginBottom: '4px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  hoverDesc: {
    fontSize: '12px',
    color: tokens.colorNeutralForeground3,
    marginBottom: '8px',
    display: '-webkit-box',
    WebkitLineClamp: 3,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden' as const,
  },
  hoverSlide: { width: '100%', height: '140px', objectFit: 'cover', borderRadius: '4px', marginBottom: '4px' },
  hoverDots: { display: 'flex', justifyContent: 'center', gap: '4px', marginBottom: '4px' },
  hoverDot: {
    width: '6px',
    height: '6px',
    borderRadius: '50%',
    background: tokens.colorNeutralStroke1,
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    pointerEvents: 'auto',
  },
  hoverDotActive: { background: tokens.colorBrandBackground },
  hoverFooter: {
    fontSize: '11px',
    color: tokens.colorNeutralForeground4,
    display: 'flex',
    justifyContent: 'space-between',
  },

  // Context menu
  contextMenu: {
    position: 'fixed',
    zIndex: 1002,
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '6px',
    boxShadow: tokens.shadow64,
    padding: '4px',
    minWidth: '160px',
  },
  ctxItem: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 12px',
    border: 'none',
    background: 'transparent',
    width: '100%',
    cursor: 'pointer',
    fontSize: '13px',
    borderRadius: '4px',
    color: tokens.colorNeutralForeground1,
    fontFamily: 'inherit',
    textAlign: 'left',
  },
  tokenBox: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px', wordBreak: 'break-all' },
  hashText: {
    fontFamily: '"JetBrains Mono", Consolas, monospace',
    fontSize: '12px',
    padding: '8px',
    backgroundColor: tokens.colorNeutralBackground2,
    borderRadius: '4px',
  },
});

const FILE_ICONS: Record<string, React.ReactElement> = {
  pdf: <DocumentPdfRegular fontSize={32} />,
  jpg: <ImageRegular fontSize={32} />,
  jpeg: <ImageRegular fontSize={32} />,
  png: <ImageRegular fontSize={32} />,
  gif: <ImageRegular fontSize={32} />,
  bmp: <ImageRegular fontSize={32} />,
  webp: <ImageRegular fontSize={32} />,
  svg: <ImageRegular fontSize={32} />,
  zip: <ArchiveRegular fontSize={32} />,
  rar: <ArchiveRegular fontSize={32} />,
  '7z': <ArchiveRegular fontSize={32} />,
  tar: <ArchiveRegular fontSize={32} />,
  gz: <ArchiveRegular fontSize={32} />,
  js: <CodeRegular fontSize={32} />,
  ts: <CodeRegular fontSize={32} />,
  py: <CodeRegular fontSize={32} />,
  java: <CodeRegular fontSize={32} />,
  html: <CodeRegular fontSize={32} />,
  css: <CodeRegular fontSize={32} />,
  json: <CodeRegular fontSize={32} />,
  xml: <CodeRegular fontSize={32} />,
};

interface FileCardProps {
  file: FileItem;
  onDelete?: (id: string) => void;
  onInfo?: (file: FileItem) => void;
  onOpen?: (file: FileItem) => void;
  onDownloadFolder?: (file: FileItem) => void;
  onSetFolderPassword?: (file: FileItem) => void;
}

export function FileCard({ file, onDelete, onInfo, onOpen, onDownloadFolder, onSetFolderPassword }: FileCardProps) {
  const styles = useStyles();
  const cardRef = useRef<HTMLDivElement>(null);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [tokenResult, setTokenResult] = useState<string | null>(null);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [tokenError, setTokenError] = useState('');
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null);
  const [slideIdx, setSlideIdx] = useState(0);
  const slideTimer = useRef<ReturnType<typeof setInterval>>();

  useEffect(() => {
    if (cardRef.current) {
      const w = cardRef.current.offsetWidth;
      if (w > 0) cardRef.current.style.height = w + 'px';
    }
  });

  // Image slideshow timer
  const authToken = React.useMemo(() => {
    try {
      return getAuthToken() || '';
    } catch {
      return '';
    }
  }, []);
  const imgUrls = (file.images || []).map(
    (img: string) => `/api/v1/files/file-images/${img}?t=${encodeURIComponent(authToken)}`,
  );

  useEffect(() => {
    if (hoverPos && imgUrls.length > 1) {
      slideTimer.current = setInterval(() => setSlideIdx((i) => (i + 1) % imgUrls.length), 3000);
      return () => clearInterval(slideTimer.current);
    }
  }, [hoverPos, imgUrls.length]);

  const showHover = useCallback((e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    let x = rect.right + 8;
    let y = rect.top;
    if (x + 280 > window.innerWidth) x = rect.left - 288;
    if (y + 260 > window.innerHeight) y = window.innerHeight - 270;
    setHoverPos({ x, y });
    setSlideIdx(0);
  }, []);

  const hideHover = useCallback(() => setHoverPos(null), []);

  const handleCtxMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    let x = e.clientX,
      y = e.clientY;
    if (x + 160 > window.innerWidth) x = window.innerWidth - 170;
    if (y + 140 > window.innerHeight) y = window.innerHeight - 150;
    setCtxPos({ x, y });
  };

  const ext = file.originalName.split('.').pop()?.toLowerCase() || '';
  const fileIcon = file.isFolder ? (
    <FolderRegular fontSize={40} style={{ color: tokens.colorBrandBackground }} />
  ) : (
    FILE_ICONS[ext] || <DocumentRegular fontSize={32} />
  );
  const sizeStr = (s: number) =>
    s > 1048576 ? `${(s / 1048576).toFixed(1)} MB` : s > 1024 ? `${(s / 1024).toFixed(1)} KB` : `${s} B`;

  const openOrInfo = () => {
    if (file.isFolder) {
      if (onOpen) return onOpen(file);
    }
    onInfo?.(file);
  };

  return (
    <>
      <Card
        className={styles.card}
        ref={cardRef}
        onMouseEnter={file.isFolder ? undefined : showHover}
        onMouseLeave={file.isFolder ? undefined : hideHover}
        onContextMenu={handleCtxMenu}
        onClick={openOrInfo}
      >
        <CardPreview className={styles.preview}>
          <div className={styles.iconRow}>{fileIcon}</div>
          <div className={styles.inner}>
            <div className={styles.nameText} title={file.originalName}>
              {file.originalName}
            </div>
            {file.isFolder ? (
              <div className={styles.infoText}>{file.childCount} 项</div>
            ) : (
              <>
                <div className={styles.infoText}>{sizeStr(file.size)}</div>
                <div className={styles.row}>
                  <Badge appearance="filled" color={file.hasPassword ? 'severe' : 'informative'}>
                    {file.hasPassword ? '已加密' : '明文'}
                  </Badge>
                  {file.expiresAt && <Text size={100}>{new Date(file.expiresAt).toLocaleDateString()}</Text>}
                </div>
              </>
            )}
          </div>
          {!file.isFolder && (
            <div className={styles.actions} onClick={(e) => e.stopPropagation()}>
              <Button icon={<EyeRegular />} size="small" appearance="transparent" onClick={() => setTokenOpen(true)} />
              {onDelete && (
                <Button
                  icon={<DeleteRegular />}
                  size="small"
                  appearance="transparent"
                  onClick={() => onDelete(file.id)}
                />
              )}
            </div>
          )}
        </CardPreview>
      </Card>

      {/* Hover preview */}
      {hoverPos && (file.description || imgUrls.length > 0) && (
        <div className={styles.hoverPopup} style={{ left: hoverPos.x, top: hoverPos.y }}>
          <div className={styles.hoverTitle}>{file.originalName}</div>
          {file.description && <div className={styles.hoverDesc}>{file.description}</div>}
          {imgUrls.length > 0 && (
            <>
              <img className={styles.hoverSlide} src={imgUrls[slideIdx]} alt="" />
              {imgUrls.length > 1 && (
                <div className={styles.hoverDots}>
                  {imgUrls.map((_, i) => (
                    <button
                      key={i}
                      className={`${styles.hoverDot} ${i === slideIdx ? styles.hoverDotActive : ''}`}
                      onClick={() => setSlideIdx(i)}
                    />
                  ))}
                </div>
              )}
            </>
          )}
          <div className={styles.hoverFooter}>
            <span>{sizeStr(file.size)}</span>
            <Badge appearance="filled" size="extra-small" color={file.hasPassword ? 'severe' : 'informative'}>
              {file.hasPassword ? '已加密' : '明文'}
            </Badge>
          </div>
        </div>
      )}

      {/* Context menu */}
      {ctxPos && (
        <>
          <div
            style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1001 }}
            onClick={() => setCtxPos(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxPos(null);
            }}
          />
          <div className={styles.contextMenu} style={{ left: ctxPos.x, top: ctxPos.y }}>
            <button
              className={styles.ctxItem}
              onClick={() => {
                setCtxPos(null);
                file.isFolder ? onOpen?.(file) : onInfo?.(file);
              }}
            >
              <EyeRegular fontSize={16} /> {file.isFolder ? '进入文件夹' : '查看详情'}
            </button>
            {file.isFolder && (
              <button
                className={styles.ctxItem}
                onClick={() => {
                  setCtxPos(null);
                  onInfo?.(file);
                }}
              >
                <DocumentRegular fontSize={16} /> 文件夹详情
              </button>
            )}
            {file.isFolder && (
              <>
                {file.canManage && (
                  <button
                    className={styles.ctxItem}
                    onClick={() => {
                      setCtxPos(null);
                      onSetFolderPassword?.(file);
                    }}
                  >
                    <LockClosedRegular fontSize={16} /> {file.hasFolderPassword ? '修改/清除访问密码' : '设置访问密码'}
                  </button>
                )}
                <button
                  className={styles.ctxItem}
                  onClick={() => {
                    setCtxPos(null);
                    onDownloadFolder?.(file);
                  }}
                >
                  <ArrowDownloadRegular fontSize={16} /> 下载文件夹（.tar 打包）
                </button>
              </>
            )}
            {!file.isFolder && (
              <>
                <button
                  className={styles.ctxItem}
                  onClick={() => {
                    setCtxPos(null);
                    setTokenOpen(true);
                  }}
                >
                  <CopyRegular fontSize={16} /> 生成下载链接
                </button>
                <button
                  className={styles.ctxItem}
                  onClick={() => {
                    navigator.clipboard.writeText(file.sha256);
                    setCtxPos(null);
                  }}
                >
                  <CopyRegular fontSize={16} /> 复制 SHA256
                </button>
              </>
            )}
            {onDelete && (
              <button
                className={styles.ctxItem}
                style={{ color: tokens.colorPaletteRedForeground1 }}
                onClick={() => {
                  setCtxPos(null);
                  onDelete(file.id);
                }}
              >
                <DeleteRegular fontSize={16} /> 删除
              </button>
            )}
          </div>
        </>
      )}

      {/* Token dialog */}
      {tokenOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.3)',
            zIndex: 1002,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
          onClick={() => {
            setTokenOpen(false);
            setTokenResult(null);
            setPassword('');
            setTokenError('');
          }}
        >
          <div
            style={{
              background: tokens.colorNeutralBackground1,
              borderRadius: '8px',
              padding: '24px',
              width: '380px',
              boxShadow: tokens.shadow64,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Text size={400} weight="semibold">
              生成下载链接
            </Text>
            <div style={{ margin: '12px 0', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <Text size={200}>{file.originalName}</Text>
              {file.hasPassword && (
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入文件密码"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: `1.5px solid ${tokens.colorNeutralStroke1}`,
                    borderRadius: '4px',
                    fontFamily: 'inherit',
                    fontSize: '14px',
                    outline: 'none',
                  }}
                />
              )}
              {tokenError && (
                <Text size={100} style={{ color: tokens.colorPaletteRedForeground1 }}>
                  {tokenError}
                </Text>
              )}
              {tokenLoading && <div>生成中...</div>}
              {tokenResult && (
                <div
                  style={{
                    display: 'flex',
                    gap: '6px',
                    alignItems: 'center',
                    background: tokens.colorNeutralBackground2,
                    padding: '8px',
                    borderRadius: '4px',
                  }}
                >
                  <span style={{ flex: 1, wordBreak: 'break-all', fontSize: '11px' }}>{tokenResult}</span>
                  <Button
                    icon={<CopyRegular />}
                    size="small"
                    appearance="subtle"
                    onClick={() => navigator.clipboard.writeText(tokenResult)}
                  />
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <Button
                appearance="secondary"
                onClick={() => {
                  setTokenOpen(false);
                  setTokenResult(null);
                }}
              >
                关闭
              </Button>
              {!tokenResult && (
                <Button
                  appearance="primary"
                  onClick={async () => {
                    setTokenLoading(true);
                    setTokenError('');
                    try {
                      const result = await generateDownloadToken(file.id, file.hasPassword ? password : undefined);
                      setTokenResult(`${window.location.origin}${result.downloadUrl}`);
                    } catch (e: unknown) {
                      setTokenError((e as Error).message || '生成失败');
                    } finally {
                      setTokenLoading(false);
                    }
                  }}
                  disabled={tokenLoading}
                >
                  {tokenLoading ? '生成中...' : '生成链接'}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
