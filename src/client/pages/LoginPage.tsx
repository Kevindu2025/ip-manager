import React, { useState, useEffect } from 'react';
import { makeStyles, tokens, Input, Button, Text, Spinner } from '@fluentui/react-components';
import { ShieldLockFilled } from '@fluentui/react-icons';
import { getSessionToken, setSessionToken } from '../api/tokenSafe';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '100vh',
    background: tokens.colorNeutralBackground2,
  },
  card: {
    background: tokens.colorNeutralBackground1,
    borderRadius: '12px',
    boxShadow: tokens.shadow64,
    padding: '40px',
    width: '380px',
    display: 'flex',
    flexDirection: 'column',
    gap: '20px',
  },
  title: { textAlign: 'center', fontSize: '22px', fontWeight: 600 },
  field: { display: 'flex', flexDirection: 'column', gap: '6px' },
  label: { fontSize: '13px', fontWeight: 500, color: tokens.colorNeutralForeground3 },
  error: { fontSize: '13px', color: tokens.colorPaletteRedForeground1, textAlign: 'center' },
  lockout: { fontSize: '13px', color: tokens.colorPaletteDarkOrangeForeground1, textAlign: 'center' },
  footer: { textAlign: 'center', fontSize: '12px', color: tokens.colorNeutralForeground4, marginTop: '8px' },
});

function getClientId(): string {
  try {
    let id = localStorage.getItem('ipm-client-id');
    if (!id) {
      id = crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem('ipm-client-id', id);
    }
    return id;
  } catch {
    return '';
  }
}

export function LoginPage() {
  const styles = useStyles();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [lockout, setLockout] = useState('');
  const [loading, setLoading] = useState(false);
  const [clientId] = useState(getClientId);

  useEffect(() => {
    if (getSessionToken()) window.location.href = '/';
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) {
      setError('请输入用户名和密码');
      return;
    }
    setLoading(true);
    setError('');
    setLockout('');
    try {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': clientId,
        },
        body: JSON.stringify({ username, password }),
      });
      const json = await res.json();
      if (json.code === 200 && json.data?.token) {
        setSessionToken(json.data.token);
        window.location.href = '/';
      } else if (json.code === 429) {
        setLockout(json.message || '登录过于频繁');
      } else {
        setError(json.message || '登录失败');
      }
    } catch {
      setError('网络错误，请稍后重试');
    }
    setLoading(false);
  };

  return (
    <div className={styles.root}>
      <form className={styles.card} onSubmit={handleLogin}>
        <div className={styles.title}>
          <ShieldLockFilled style={{ fontSize: '28px', verticalAlign: 'middle', marginRight: '8px' }} />
          IP-Manager
        </div>
        <Text size={200} style={{ textAlign: 'center', color: tokens.colorNeutralForeground3 }}>
          请登录以继续
        </Text>

        {error && <div className={styles.error}>{error}</div>}
        {lockout && <div className={styles.lockout}>{lockout}</div>}

        <div className={styles.field}>
          <span className={styles.label}>用户名</span>
          <Input
            value={username}
            onChange={(_, d) => setUsername(d.value)}
            placeholder="username"
            autoFocus
            disabled={loading}
          />
        </div>

        <div className={styles.field}>
          <span className={styles.label}>密码</span>
          <Input
            type="password"
            value={password}
            onChange={(_, d) => setPassword(d.value)}
            placeholder="••••••"
            disabled={loading}
          />
        </div>

        <Button appearance="primary" type="submit" disabled={loading} style={{ width: '100%' }}>
          {loading ? <Spinner size="tiny" /> : '登录'}
        </Button>

        <div className={styles.footer}>IP-Manager v1.0</div>
      </form>
    </div>
  );
}
