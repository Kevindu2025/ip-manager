import React, { useCallback, useEffect, useRef, useState } from 'react';
import { makeStyles, Text, Button, Input, Spinner, MessageBar, tokens } from '@fluentui/react-components';
import { DismissRegular, DocumentRegular, LockClosedRegular, OpenRegular } from '@fluentui/react-icons';
import type { FileItem } from '../../../shared/types';
import { getOnlyOfficeConfig } from '../../api/files';
import { loadDocsApi, onlyOfficeExt } from '../../lib/onlyOffice';

type Phase = 'pwd' | 'loading' | 'error' | 'ready';

const useStyles = makeStyles({
  overlay: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0,0,0,0.45)',
    zIndex: 1300,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  window: {
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '10px',
    boxShadow: tokens.shadow64,
    width: 'min(1280px, 96vw)',
    height: '94vh',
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
  body: { flex: 1, minHeight: 0, position: 'relative' },
  editorBox: { position: 'absolute', inset: 0 },
  centerBox: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '12px',
  },
  pwdBox: { display: 'flex', flexDirection: 'column', gap: '10px', alignItems: 'center' },
  badge: {
    fontSize: '11px',
    padding: '2px 8px',
    borderRadius: '999px',
    background: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
  },
});

export function OnlyOfficeWindow(props: { file: FileItem; onClose: () => void }) {
  const { file, onClose } = props;
  const styles = useStyles();
  const editorRef = useRef<HTMLDivElement>(null);
  const createdRef = useRef(false);
  const [phase, setPhase] = useState<Phase>(file.hasPassword ? 'pwd' : 'loading');
  const [pwd, setPwd] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [mode, setMode] = useState<'edit' | 'view'>('view');

  const startEditor = useCallback(
    async (password?: string) => {
      setPhase('loading');
      setErrMsg('');
      try {
        const res = await Promise.race([
          getOnlyOfficeConfig(file.id, password),
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error('获取编辑配置超时（20 秒）')), 20000),
          ),
        ]);
        await loadDocsApi(res.dsUrl);
        if (!editorRef.current) throw new Error('编辑器容器未挂载');
        setMode(res.mode);
        const w = window as unknown as { DocsAPI?: any };
        if (createdRef.current && w.DocsAPI?.destroyEditor) {
          try {
            w.DocsAPI.destroyEditor(editorRef.current.id);
          } catch {
            /* ignore */
          }
          createdRef.current = false;
        }
        if (!w.DocsAPI) throw new Error('ONLYOFFICE API 不可用');
        const DocEditor = w.DocsAPI.DocEditor;
        new DocEditor(editorRef.current.id, {
          ...res.config,
          token: res.token,
          events: {
            onRequestClose: () => onClose(),
          },
        });
        createdRef.current = true;
        setPhase('ready');
      } catch (e: unknown) {
        // eslint-disable-next-line no-console
        console.error('[onlyoffice] startEditor failed:', e);
        const msg = (e as Error).message || '加载失败';
        if (msg.includes('密码')) {
          setPhase('pwd');
          setErrMsg('');
        } else {
          setPhase('error');
          setErrMsg(msg);
        }
      }
    },
    [file.id, onClose],
  );

  useEffect(() => {
    if (!file.hasPassword) {
      void startEditor();
    }
    return () => {
      const w = window as unknown as { DocsAPI?: any };
      if (createdRef.current && w.DocsAPI?.destroyEditor && editorRef.current) {
        try {
          w.DocsAPI.destroyEditor(editorRef.current.id);
        } catch {
          /* ignore */
        }
        createdRef.current = false;
      }
    };
  }, [file.hasPassword, startEditor]);

  return (
    <div className={styles.overlay}>
      <div className={styles.window}>
        <div className={styles.header}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <DocumentRegular />
            <Text size={300} weight="semibold">
              {file.originalName}
            </Text>
            <span className={styles.badge}>{mode === 'edit' ? '可编辑' : '只读预览'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className={styles.badge}>ONLYOFFICE ({onlyOfficeExt(file.originalName)})</span>
            <Button size="small" icon={<DismissRegular />} appearance="subtle" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
        <div className={styles.body}>
          {/*
            The editor container must stay mounted from the start: DocEditor
            binds to it, and the loading phase hides it with opacity until ready.
          */}
          <div
            ref={editorRef}
            id={`oo-editor-${file.id}`}
            className={styles.editorBox}
            style={phase === 'ready' ? undefined : { opacity: 0, pointerEvents: 'none' }}
          />
          {phase === 'pwd' && (
            <div className={styles.centerBox}>
              <div className={styles.pwdBox}>
                <LockClosedRegular fontSize={28} style={{ color: tokens.colorNeutralForeground3 }} />
                <Text size={300} weight="semibold">
                  该文件已加密，输入密码后打开
                </Text>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <Input
                    type="password"
                    placeholder="文件密码"
                    value={pwd}
                    onChange={(_, d) => setPwd(d.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void startEditor(pwd || undefined);
                    }}
                  />
                  <Button
                    appearance="primary"
                    icon={<OpenRegular />}
                    onClick={() => void startEditor(pwd || undefined)}
                  >
                    打开
                  </Button>
                </div>
                {errMsg && <MessageBar intent="error">{errMsg}</MessageBar>}
              </div>
            </div>
          )}
          {phase === 'loading' && (
            <div className={styles.centerBox}>
              <Spinner label="正在打开文档编辑器…" size="large" />
            </div>
          )}
          {phase === 'error' && (
            <div className={styles.centerBox}>
              <MessageBar intent="error" style={{ maxWidth: 520 }}>
                {errMsg}
              </MessageBar>
              <Button appearance="primary" onClick={() => void startEditor(pwd || undefined)}>
                重试
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
