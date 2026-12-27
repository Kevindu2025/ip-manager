import React, { useCallback, useEffect, useState } from 'react';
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
  MessageBar,
  tokens,
} from '@fluentui/react-components';
import {
  HardDriveRegular,
  ArrowDownloadRegular,
  LinkRegular,
  CopyRegular,
  DeleteFilled,
  ArrowSyncFilled,
  FolderRegular,
  DocumentRegular,
  SignOutRegular,
  HomeRegular,
  ChevronRightRegular,
  DismissRegular,
} from '@fluentui/react-icons';
import { useNavigate } from 'react-router-dom';
import {
  getBaiduPanStatus,
  postBaiduPanAuth,
  deleteBaiduPanAuth,
  getBaiduPanList,
  getBaiduPanDownloadUrl,
  postBaiduPanShare,
  getBaiduPanShares,
  deleteBaiduPanShare,
  startBaiduPanQr,
  pollBaiduPanQr,
} from '../api/baiduPan';
import type { BaiduPanStatus, BaiduPanFile, BaiduPanShareRecord } from '../../shared/types';

const useStyles = makeStyles({
  container: { display: 'flex', flexDirection: 'column', gap: '16px', minHeight: '400px', position: 'relative' },
  toolbar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' },
  toolbarLeft: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
  quota: { fontSize: '12px', color: tokens.colorNeutralForeground2 },
  breadcrumbs: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' },
  crumb: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    cursor: 'pointer',
    color: tokens.colorBrandForeground1,
    '&:hover': { textDecoration: 'underline' },
  },
  crumbSep: { color: tokens.colorNeutralForeground3, fontSize: '12px' },
  table: { borderCollapse: 'collapse', width: '100%' },
  th: {
    textAlign: 'left',
    fontSize: '11px',
    fontWeight: 600,
    textTransform: 'uppercase',
    color: tokens.colorNeutralForeground3,
    padding: '8px 10px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  td: { fontSize: '13px', padding: '8px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  row: { '&:hover': { background: tokens.colorNeutralBackground2 } },
  nameCell: { cursor: 'pointer', '&:hover': { color: tokens.colorBrandForeground1 } },
  loginBox: {
    maxWidth: '640px',
    alignSelf: 'center',
    width: '100%',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: '10px',
    padding: '24px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  actions: { display: 'flex', gap: '6px' },
  hint: { fontSize: '12px', color: tokens.colorNeutralForeground3, lineHeight: 1.6 },
});

const PERIOD_OPTIONS = [
  { value: 1, label: '1 天' },
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: -1, label: '永久' },
];

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtBytes(n: number): string {
  if (n <= 0) return '?';
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function BaiduPanPage() {
  const styles = useStyles();
  const navigate = useNavigate();

  const [status, setStatus] = useState<BaiduPanStatus | null>(null);
  const [statusErr, setStatusErr] = useState('');

  const [cookies, setCookies] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState('');

  const [dir, setDir] = useState('/');
  const [dirs, setDirs] = useState<BaiduPanFile[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listErr, setListErr] = useState('');

  const [shareTarget, setShareTarget] = useState<BaiduPanFile | null>(null);
  const [sharePwd, setSharePwd] = useState('');
  const [sharePeriod, setSharePeriod] = useState(7);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareErr, setShareErr] = useState('');
  const [shareResult, setShareResult] = useState<{ link: string; pwd: string } | null>(null);

  const [sharesOpen, setSharesOpen] = useState(false);
  const [shares, setShares] = useState<BaiduPanShareRecord[]>([]);
  const [sharesBusy, setSharesBusy] = useState(false);
  const [sharesErr, setSharesErr] = useState('');

  const loadStatus = useCallback(async () => {
    setStatusErr('');
    try {
      const st = await getBaiduPanStatus();
      setStatus(st);
      if (st.connected) void loadList(dir);
    } catch (e: unknown) {
      setStatusErr((e as Error).message || '获取状态失败');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadList = useCallback(async (d: string) => {
    setListLoading(true);
    setListErr('');
    try {
      const res = await getBaiduPanList(d);
      setDirs(res.list);
    } catch (e: unknown) {
      setListErr((e as Error).message || '加载失败');
    }
    setListLoading(false);
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const [loginTab, setLoginTab] = useState<'qr' | 'cookie'>('qr');
  const [qrImg, setQrImg] = useState('');
  const [qrBusy, setQrBusy] = useState(false);
  const [qrState, setQrState] = useState(''); // waiting / ok / error text
  const qrTimerRef = React.useRef<number | null>(null);
  const qrSignRef = React.useRef<string | null>(null);

  const stopQrPolling = useCallback(() => {
    if (qrTimerRef.current !== null) {
      window.clearTimeout(qrTimerRef.current);
      qrTimerRef.current = null;
    }
  }, []);

  const startQr = useCallback(async () => {
    stopQrPolling();
    setQrBusy(true);
    setQrState('');
    setQrImg('');
    qrSignRef.current = null;
    try {
      const res = await startBaiduPanQr();
      setQrImg(res.img);
      qrSignRef.current = res.sign;
      setQrState('waiting');
      const poll = () => {
        if (!qrSignRef.current) return;
        void pollBaiduPanQr(qrSignRef.current)
          .then((st) => {
            if (st.state === 'ok') {
              stopQrPolling();
              setQrState('ok');
              setQrImg('');
              qrSignRef.current = null;
              void loadStatus();
            } else {
              qrTimerRef.current = window.setTimeout(poll, 2000);
            }
          })
          .catch((e: unknown) => {
            const msg = (e as Error).message || '轮询失败';
            if (msg.includes('已过期') || msg.includes('失效') || msg.includes('超时') || msg.includes('取消')) {
              stopQrPolling();
              setQrState(msg);
              setQrImg('');
              qrSignRef.current = null;
            } else {
              qrTimerRef.current = window.setTimeout(poll, 2000);
            }
          });
      };
      qrTimerRef.current = window.setTimeout(poll, 2000);
    } catch (e: unknown) {
      setQrState((e as Error).message || '获取二维码失败');
    }
    setQrBusy(false);
  }, [loadStatus, stopQrPolling]);

  React.useEffect(() => () => stopQrPolling(), [stopQrPolling]);

  const goDir = (d: string) => {
    setDir(d);
    void loadList(d);
  };

  const submitAuth = async () => {
    const c = cookies.trim();
    const rawin = c
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const cc = rawin.join('; ');
    if (!cc) {
      setAuthErr('请粘贴 Cookie');
      return;
    }
    setAuthBusy(true);
    setAuthErr('');
    try {
      await postBaiduPanAuth({ cookies: cc });
      setCookies('');
      await loadStatus();
    } catch (e: unknown) {
      setAuthErr((e as Error).message || '登录失败');
    }
    setAuthBusy(false);
  };

  const disconnect = async () => {
    await deleteBaiduPanAuth().catch(() => {});
    setStatus({ connected: false, username: null, quota: null });
    setDirs([]);
    setDir('/');
  };

  const doShare = async () => {
    if (!shareTarget) return;
    setShareBusy(true);
    setShareErr('');
    setShareResult(null);
    try {
      const res = await postBaiduPanShare(shareTarget.path, { password: sharePwd, period: sharePeriod });
      setShareResult({ link: res.link, pwd: res.pwd });
    } catch (e: unknown) {
      setShareErr((e as Error).message || '分享失败');
    }
    setShareBusy(false);
  };

  const openShares = async () => {
    setSharesOpen(true);
    setSharesBusy(true);
    setSharesErr('');
    setShares([]);
    try {
      const res = await getBaiduPanShares();
      setShares(res.list);
    } catch (e: unknown) {
      setSharesErr((e as Error).message || '获取分享列表失败');
    }
    setSharesBusy(false);
  };

  const cancelShare = async (shareid: number) => {
    await deleteBaiduPanShare(shareid).catch(() => {});
    setShares((s) => s.filter((x) => x.shareid !== shareid));
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* ignore */
    }
  };

  const crumbParts: { path: string; label: string }[] = [{ path: '/', label: '全部文件' }];
  if (dir !== '/') {
    const parts = dir.split('/').filter(Boolean);
    let acc = '';
    for (const p of parts) {
      acc += `/${p}`;
      crumbParts.push({ path: acc, label: p });
    }
  }

  const quota = status?.quota;

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <HardDriveRegular fontSize={22} />
          <Text size={400} weight="semibold">
            百度网盘
          </Text>
          {status?.connected && quota && (
            <span className={styles.quota}>
              已用 {fmtBytes(quota.used)} / 总 {fmtBytes(quota.total)}（剩余 {fmtBytes(quota.free)}）
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <Button size="small" icon={<HomeRegular />} onClick={() => navigate('/files')}>
            返回文件
          </Button>
          {status?.connected && (
            <>
              <Button size="small" icon={<LinkRegular />} onClick={openShares}>
                分享列表
              </Button>
              <Button size="small" icon={<ArrowSyncFilled />} onClick={() => void loadStatus()}>
                刷新
              </Button>
              <Button size="small" icon={<SignOutRegular />} appearance="secondary" onClick={() => void disconnect()}>
                断开连接
              </Button>
            </>
          )}
        </div>
      </div>

      {statusErr && <MessageBar intent="error">{statusErr}</MessageBar>}

      {!status?.connected ? (
        <div className={styles.loginBox}>
          <Text size={400} weight="semibold">
            连接百度网盘
          </Text>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <Button
              size="small"
              appearance={loginTab === 'qr' ? 'primary' : 'outline'}
              onClick={() => {
                setLoginTab('qr');
                stopQrPolling();
              }}
            >
              扫码登录
            </Button>
            <Button
              size="small"
              appearance={loginTab === 'cookie' ? 'primary' : 'outline'}
              onClick={() => {
                setLoginTab('cookie');
                stopQrPolling();
              }}
            >
              Cookie 登录
            </Button>
          </div>

          {loginTab === 'qr' && (
            <>
              {!qrImg && (qrState === 'waiting' || qrState === 'ok' || !qrState) && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', alignItems: 'center' }}>
                  {qrBusy && <Spinner label="获取二维码…" />}
                  {!qrBusy && !qrState && (
                    <Button appearance="primary" icon={<HardDriveRegular />} onClick={() => void startQr()}>
                      获取登录二维码
                    </Button>
                  )}
                  {qrState === 'ok' && <MessageBar intent="success">登录成功！正在加载网盘…</MessageBar>}
                </div>
              )}
              {qrImg && (
                <>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'center' }}>
                    <img
                      src={qrImg}
                      alt="百度网盘登录二维码"
                      style={{
                        width: 200,
                        height: 200,
                        border: `1px solid ${tokens.colorNeutralStroke2}`,
                        borderRadius: '8px',
                      }}
                    />
                    <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                      打开手机「百度网盘」App 扫一扫完成登录（3 分钟内有效）
                    </Text>
                  </div>
                  <Button size="small" icon={<ArrowSyncFilled />} onClick={() => void startQr()}>
                    刷新二维码
                  </Button>
                </>
              )}
              {qrState && qrState !== 'waiting' && qrState !== 'ok' && (
                <MessageBar intent="error">{qrState}</MessageBar>
              )}
            </>
          )}

          {loginTab === 'cookie' && (
            <>
              <p className={styles.hint}>
                在浏览器登录{' '}
                <a href="https://pan.baidu.com" target="_blank" rel="noreferrer">
                  pan.baidu.com
                </a>
                ， 按 F12 打开开发者工具 → Application/存储 → Cookies → pan.baidu.com → 复制 BDUSS（如需要再复制
                STOKEN）， 粘贴到下方输入框。（登录凭证仅保存在你本账号下，仅用于你自己的网盘操作，不会明文展示。）
              </p>
              <Input
                placeholder="BDUSS=xxx; STOKEN=yyy;（可粘贴完整 Cookie 串）"
                value={cookies}
                onChange={(_, d) => setCookies(d.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitAuth();
                }}
              />
              {authErr && <MessageBar intent="error">{authErr}</MessageBar>}
              <div style={{ display: 'flex', gap: '8px' }}>
                <Button
                  appearance="primary"
                  icon={<HardDriveRegular />}
                  disabled={authBusy}
                  onClick={() => void submitAuth()}
                >
                  连接
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          <div className={styles.breadcrumbs}>
            {crumbParts.map((c, i) => (
              <React.Fragment key={c.path}>
                {i > 0 && <ChevronRightRegular className={styles.crumbSep} fontSize={12} />}
                <span className={styles.crumb} onClick={() => goDir(c.path)}>
                  {c.label}
                </span>
              </React.Fragment>
            ))}
          </div>

          {listErr && <MessageBar intent="error">{listErr}</MessageBar>}

          {listLoading ? (
            <Spinner label="加载中…" />
          ) : dirs.length === 0 ? (
            <Text size={300} style={{ color: tokens.colorNeutralForeground3 }}>
              （空目录）
            </Text>
          ) : (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.th}>名称</th>
                  <th className={styles.th}>大小</th>
                  <th className={styles.th}>操作</th>
                </tr>
              </thead>
              <tbody>
                {dirs.map((f) => (
                  <tr key={String(f.fs_id ?? f.path)} className={styles.row}>
                    <td className={styles.td}>
                      <span
                        className={styles.nameCell}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                        onClick={() => {
                          if (f.isdir) goDir(f.path);
                        }}
                      >
                        {f.isdir ? <FolderRegular /> : <DocumentRegular />}
                        {f.name}
                      </span>
                    </td>
                    <td className={styles.td}>{f.isdir ? '—' : fmtSize(f.size)}</td>
                    <td className={styles.td}>
                      <div className={styles.actions}>
                        {!f.isdir && (
                          <>
                            <a href={getBaiduPanDownloadUrl(f.path)}>
                              <Button size="small" icon={<ArrowDownloadRegular />}>
                                下载
                              </Button>
                            </a>
                            <Button size="small" icon={<LinkRegular />} onClick={() => setShareTarget(f)}>
                              生成链接
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      <Dialog
        open={!!shareTarget}
        onOpenChange={(_e, d) => {
          if (!d.open) {
            setShareTarget(null);
            setShareResult(null);
            setShareErr('');
          }
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>生成分享链接</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <Text size={300}>{shareTarget?.name}</Text>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <Input
                  placeholder="提取码（可选，留空为公开）"
                  value={sharePwd}
                  onChange={(_, d) => setSharePwd(d.value)}
                  style={{ maxWidth: '180px' }}
                />
                <select
                  style={{ padding: '4px 8px', borderRadius: '4px', border: `1px solid ${tokens.colorNeutralStroke1}` }}
                  value={sharePeriod}
                  onChange={(e) => setSharePeriod(Number(e.target.value))}
                >
                  {PERIOD_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              {shareErr && <MessageBar intent="error">{shareErr}</MessageBar>}
              {shareResult && (
                <MessageBar intent="success">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <span>
                      链接：{shareResult.link} {shareResult.pwd ? `（提取码 ${shareResult.pwd}）` : ''}
                    </span>
                    <Button
                      size="small"
                      icon={<CopyRegular />}
                      onClick={() =>
                        void copyText(`${shareResult.link}${shareResult.pwd ? ` 提取码 ${shareResult.pwd}` : ''}`)
                      }
                    >
                      复制
                    </Button>
                  </div>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" icon={<LinkRegular />} disabled={shareBusy} onClick={() => void doShare()}>
                生成链接
              </Button>
              <Button icon={<DismissRegular />} onClick={() => setShareTarget(null)}>
                关闭
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog
        open={sharesOpen}
        onOpenChange={(_e, d) => {
          if (!d.open) setSharesOpen(false);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>我的分享</DialogTitle>
            <DialogContent>
              {sharesBusy && <Spinner label="加载中…" />}
              {sharesErr && <MessageBar intent="error">{sharesErr}</MessageBar>}
              {!sharesBusy && shares.length === 0 && !sharesErr && (
                <Text size={300} style={{ color: tokens.colorNeutralForeground3 }}>
                  暂无分享记录
                </Text>
              )}
              {shares.map((s) => (
                <div
                  key={s.shareid}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '8px 0',
                    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
                  }}
                >
                  <div>
                    <Text size={300}>{s.link}</Text>
                    {s.pwd && (
                      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                        （提取码 {s.pwd}）
                      </Text>
                    )}
                  </div>
                  <Button
                    size="small"
                    icon={<CopyRegular />}
                    onClick={() => void copyText(`${s.link}${s.pwd ? ` 提取码 ${s.pwd}` : ''}`)}
                  >
                    复制
                  </Button>
                  <Button
                    size="small"
                    icon={<DeleteFilled />}
                    appearance="subtle"
                    onClick={() => void cancelShare(s.shareid)}
                  >
                    取消
                  </Button>
                </div>
              ))}
            </DialogContent>
            <DialogActions>
              <Button icon={<DismissRegular />} onClick={() => setSharesOpen(false)}>
                关闭
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
