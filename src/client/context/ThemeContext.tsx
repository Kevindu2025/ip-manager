import React, { createContext, useContext, useState, useCallback, useMemo, useEffect } from 'react';
import { webLightTheme, webDarkTheme, type Theme } from '@fluentui/react-components';
import { get } from '../api/client';
import { getAuthToken } from '../api/tokenSafe';
import { applyLayers, clearLayers, type UserThemeConfig, type SideTheme } from '../lib/userTheme';

interface ThemeContextValue {
  theme: Theme;
  isDark: boolean;
  toggle: () => void;
  setDark: (v: boolean) => void;
  userConfig: UserThemeConfig | null;
  setUserConfig: (c: UserThemeConfig | null) => void;
}

const ThemeCtx = createContext<ThemeContextValue>({
  theme: webLightTheme,
  isDark: false,
  toggle: () => {},
  setDark: () => {},
  userConfig: null,
  setUserConfig: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [isDark, setIsDark] = useState(() => localStorage.getItem('ipm-dark') === 'true');
  const [userConfig, setUserConfigState] = useState<UserThemeConfig | null>(null);

  // 登录后拉取当前用户的明暗配置
  useEffect(() => {
    let cancelled = false;
    if (!getAuthToken()) return;
    get<UserThemeConfig | null>('/users/me/theme')
      .then((c) => {
        if (!cancelled) setUserConfigState(c);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // 当前激活的面: 随明暗切换在 light/dark 之间切换
  const activeSide: SideTheme | undefined = userConfig ? (isDark ? userConfig.dark : userConfig.light) : undefined;

  // 将用户配色合并进 Fluent 基础主题, 实现全量重着色(忽略 null/undefined)
  const theme = useMemo(() => {
    const base: Theme = isDark ? webDarkTheme : webLightTheme;
    const raw = activeSide?.colors;
    const overrides = raw ? Object.fromEntries(Object.entries(raw).filter(([, v]) => !!v)) : undefined;
    return overrides && Object.keys(overrides).length ? ({ ...base, ...overrides } as Theme) : base;
  }, [isDark, activeSide]);

  // 应用背景图 / 模糊 / 蒙版 / Logo 层
  useEffect(() => {
    if (activeSide) applyLayers(activeSide);
    else clearLayers();
  }, [activeSide]);

  const setDark = useCallback((v: boolean) => {
    localStorage.setItem('ipm-dark', String(v));
    document.documentElement.setAttribute('data-theme', v ? 'dark' : 'light');
    setIsDark(v);
  }, []);

  const toggle = useCallback(() => {
    setDark(document.documentElement.getAttribute('data-theme') !== 'dark');
  }, [setDark]);

  const setUserConfig = useCallback((c: UserThemeConfig | null) => {
    setUserConfigState(c);
  }, []);

  const value = useMemo(
    () => ({ theme, isDark, toggle, setDark, userConfig, setUserConfig }),
    [theme, isDark, toggle, setDark, userConfig, setUserConfig],
  );

  return <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>;
}

export function useTheme() {
  return useContext(ThemeCtx);
}
