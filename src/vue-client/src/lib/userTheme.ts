// 用户个性化主题: 把明/暗面的配色应用为全局 CSS 变量; 并为插件 iframe 生成注入用变量串
export interface SideTheme {
  colors?: Record<string, string | null> | null;
}

export interface UserThemeConfig {
  version?: number;
  light?: SideTheme;
  dark?: SideTheme;
}

export const COLOR_FIELDS: { key: string; label: string }[] = [
  { key: 'colorNeutralBackground1', label: '应用背景' },
  { key: 'colorNeutralBackground2', label: '卡片背景' },
  { key: 'colorNeutralForeground1', label: '主文字' },
  { key: 'colorNeutralForeground2', label: '次文字' },
  { key: 'colorNeutralForegroundDisabled', label: '禁用文字' },
  { key: 'colorNeutralStroke1', label: '边框/分割线' },
  { key: 'colorBrandForeground1', label: '品牌/强调文字' },
  { key: 'colorBrandBackground1', label: '品牌按钮' },
  { key: 'colorBrandBackground2', label: '品牌按钮悬停' },
  { key: 'colorSubtleBackground', label: '次要背景/悬停' },
];

// 用户颜色键 → 本应用 CSS 变量
const APP_VAR_MAP: Record<string, string[]> = {
  colorNeutralBackground1: ['--app-bg'],
  colorNeutralBackground2: ['--card-bg'],
  colorNeutralForeground1: ['--text-primary'],
  colorNeutralForeground2: ['--text-secondary'],
  colorNeutralForegroundDisabled: ['--text-disabled'],
  colorNeutralStroke1: ['--ctrl-border', '--card-stroke', '--stroke-divider'],
  colorBrandForeground1: ['--accent-aa-fill'],
  colorBrandBackground1: ['--accent-base', '--accent'],
  colorBrandBackground2: ['--accent-hover'],
  colorSubtleBackground: ['--subtle-secondary'],
};

// 用户颜色键 → 插件 UI 约定的 CSS 变量（与 React 客户端 PluginPage 的变量集一致）
const PLUGIN_VAR_MAP: Record<string, string[]> = {
  colorNeutralBackground1: ['--bg-page'],
  colorNeutralBackground2: ['--bg-card'],
  colorNeutralForeground1: ['--text-primary'],
  colorNeutralForeground2: ['--text-secondary'],
  colorNeutralForegroundDisabled: ['--text-tertiary'],
  colorNeutralStroke1: ['--border'],
  colorBrandForeground1: ['--border-focus'],
  colorBrandBackground1: ['--accent'],
  colorBrandBackground2: ['--accent-hover'],
  colorSubtleBackground: ['--bg-hover'],
};

let appliedVars: string[] = [];

export function applySideTheme(side: SideTheme | null | undefined) {
  appliedVars.forEach((n) => document.documentElement.style.removeProperty(n));
  appliedVars = [];
  const colors = side?.colors || {};
  for (const [key, vars] of Object.entries(APP_VAR_MAP)) {
    const val = colors[key];
    if (!val) continue;
    for (const v of vars) {
      document.documentElement.style.setProperty(v, val);
      appliedVars.push(v);
    }
  }
}

export function clearUserTheme() {
  appliedVars.forEach((n) => document.documentElement.style.removeProperty(n));
  appliedVars = [];
}

export function applyUserTheme(theme: UserThemeConfig | null | undefined, isDark: boolean) {
  if (!theme) {
    clearUserTheme();
    return;
  }
  applySideTheme(isDark ? theme.dark : theme.light);
}

// 生成注入插件页面的 :root 变量串（用户自定义覆盖默认明暗变量）
export function buildPluginVarString(colors: Record<string, string> | null | undefined): string {
  if (!colors) return '';
  const parts: string[] = [];
  for (const [key, vars] of Object.entries(PLUGIN_VAR_MAP)) {
    const val = colors[key];
    if (!val) continue;
    for (const v of vars) parts.push(`${v}:${val}`);
  }
  return parts.join(';');
}
