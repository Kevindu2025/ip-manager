import React, { useEffect, useRef, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { makeStyles, Spinner, Text } from '@fluentui/react-components';
import { useTheme } from '../context/ThemeContext';
import { getAuthToken } from '../api/tokenSafe';

const useStyles = makeStyles({
  container: {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
  },
  iframe: {
    width: '100%',
    height: '100%',
    border: 'none',
    flex: 1,
  },
  loading: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '400px',
    gap: '12px',
  },
});

const LIGHT_VARS = `--bg-page:#f0f0f0;--bg-card:#ffffff;--bg-input:#ffffff;--bg-hover:#f3f2f1;--bg-active:#edebe9;--text-primary:#1a1a1a;--text-secondary:#616161;--text-tertiary:#8a8a8a;--border:#d1d1d1;--border-focus:#0078d4;--accent:#0078d4;--accent-hover:#106ebe;--accent-active:#005a9e;--danger:#d13438;--danger-hover:#b02e30;--success:#107c10;--warning:#d97e00;--shadow-sm:0 1.6px 3.6px rgba(0,0,0,0.08),0 0.3px 0.9px rgba(0,0,0,0.06);--shadow-md:0 3.2px 7.2px rgba(0,0,0,0.1),0 0.6px 1.8px rgba(0,0,0,0.08)`;
const DARK_VARS = `--bg-page:#1b1b1f;--bg-card:#2b2b2f;--bg-input:#3b3b3f;--bg-hover:#3b3b3f;--bg-active:#4b4b4f;--text-primary:#e0e0e0;--text-secondary:#a0a0a0;--text-tertiary:#707070;--border:#4b4b4f;--border-focus:#60a8ff;--accent:#60a8ff;--accent-hover:#4090e0;--accent-active:#3080d0;--danger:#ff5151;--danger-hover:#d83b3b;--success:#6ccb5f;--warning:#f7b955;--shadow-sm:0 1.6px 3.6px rgba(0,0,0,0.3),0 0.3px 0.9px rgba(0,0,0,0.2);--shadow-md:0 3.2px 7.2px rgba(0,0,0,0.4),0 0.6px 1.8px rgba(0,0,0,0.3)`;

function getAuthTokenValue(): string {
  return getAuthToken();
}

export function PluginPage() {
  const { name } = useParams<{ name: string }>();
  const styles = useStyles();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loading, setLoading] = React.useState(true);
  const { isDark } = useTheme();
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  const injectTheme = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const doc = iframe.contentDocument;
    if (!doc) return;
    let styleEl = doc.getElementById('ipm-theme-override') as HTMLStyleElement;
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.id = 'ipm-theme-override';
      doc.head.appendChild(styleEl);
    }
    styleEl.textContent = `:root{${isDarkRef.current ? DARK_VARS : LIGHT_VARS}}`;
  }, []);

  const pushTheme = useCallback(() => {
    const w = iframeRef.current?.contentWindow;
    if (!w) return;
    const dark = isDarkRef.current;
    w.postMessage({ type: 'theme', isDark: dark }, '*');
    try {
      localStorage.setItem('ipm-dark', dark ? 'true' : 'false');
    } catch {}
  }, []);

  const pushToken = useCallback(() => {
    const w = iframeRef.current?.contentWindow;
    if (!w) return;
    w.postMessage(
      {
        type: 'ipm-auth',
        token: getAuthTokenValue(),
        version: '1',
      },
      '*',
    );
  }, []);

  const triggerDownload = useCallback(async (url: string, win: Window) => {
    const ack = () => {
      try {
        win.postMessage({ type: 'ipm-download-ack' }, '*');
      } catch {}
    };
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const m = /filename\*?=(?:UTF-8''|")?([^";]+)"/i.exec(disp);
      const name = m ? decodeURIComponent(m[1]) : 'download';
      const obj = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = obj;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(obj), 60000);
      ack();
    } catch (err) {
      const w = window.open(url, '_blank');
      if (w) {
        try {
          w.opener = null;
        } catch {}
      }
      ack();
    }
  }, []);

  useEffect(() => {
    const handler = (e: MessageEvent) => {
      if (!e.data || typeof e.data !== 'object') return;
      const win = iframeRef.current?.contentWindow;
      if (!win) return;

      if (e.data.type === 'theme-request') {
        win.postMessage({ type: 'theme', isDark: isDarkRef.current }, '*');
      } else if (e.data.type === 'ipm-auth-request') {
        win.postMessage({ type: 'ipm-auth', token: getAuthTokenValue(), version: '1' }, '*');
      } else if (e.data.type === 'ipm-download' && typeof e.data.url === 'string' && e.data.url.startsWith('/')) {
        triggerDownload(e.data.url, win);
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  useEffect(() => {
    pushTheme();
    injectTheme();
  }, [isDark, pushTheme, injectTheme]);

  if (!name) {
    return <Text>插件名称无效</Text>;
  }

  return (
    <div className={styles.container}>
      {loading && (
        <div className={styles.loading}>
          <Spinner />
          <Text>加载插件 {name}...</Text>
        </div>
      )}
      <iframe
        ref={iframeRef}
        className={styles.iframe}
        src={`/plugins-content/${name}?t=${encodeURIComponent(getAuthTokenValue())}&_=${Date.now()}`}
        title={name}
        sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-downloads"
        onLoad={() => {
          setLoading(false);
          pushTheme();
          injectTheme();
          pushToken();
        }}
        style={{ display: loading ? 'none' : 'block' }}
      />
    </div>
  );
}
