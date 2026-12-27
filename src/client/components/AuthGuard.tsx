import React, { useEffect, useState } from 'react';
import { Spinner } from '@fluentui/react-components';
import { getAuthToken, clearAuth } from '../api/tokenSafe';

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const token = getAuthToken();
    if (!token) {
      window.location.href = '/login';
      return;
    }
    // Validate the token against the server — a forged/expired localStorage
    // entry must NOT grant access to the admin UI.
    fetch('/api/v1/auth/default-key', {
      headers: { Authorization: 'Bearer ' + token },
    })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          setReady(true);
        } else {
          try {
            clearAuth();
          } catch {
            /* ignore */
          }
          window.location.href = '/login';
        }
      })
      .catch(() => {
        if (cancelled) return;
        try {
          clearAuth();
        } catch {
          /* ignore */
        }
        window.location.href = '/login';
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!ready) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
        <Spinner label="验证身份..." />
      </div>
    );
  }

  return <>{children}</>;
}
