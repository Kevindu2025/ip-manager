// 用户个性化主题: 把某个面(明/暗)的配置应用为全局 CSS 变量 + 背景层 + 蒙版层 + Logo 层
// 颜色键直接覆盖 Fluent UI 的 CSS 变量, 实现“全面更改配色逻辑”

export interface SideTheme {
  colors?: Record<string, string | null> | null;
  backgroundImage?: string | null;
  backgroundImageProps?: {
    size?: string;
    position?: string;
    repeat?: string;
    opacity?: number;
    blur?: number;
  };
  logo?: string | null;
  logoProps?: {
    width?: number;
    height?: number;
    position?: string;
  };
  font?: { family?: string; size?: number };
  mask?: {
    type?: 'none' | 'overlay' | 'watermark';
    color?: string;
    opacity?: number;
    watermarkText?: string;
    watermarkImage?: string | null;
  };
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

const CSS_VARS = [
  '--colorNeutralBackground1',
  '--colorNeutralBackground2',
  '--colorNeutralForeground1',
  '--colorNeutralForeground2',
  '--colorNeutralForegroundDisabled',
  '--colorNeutralStroke1',
  '--colorBrandForeground1',
  '--colorBrandBackground1',
  '--colorBrandBackground2',
  '--colorSubtleBackground',
  '--bg-page',
  '--bg-card',
  '--text-primary',
  '--text-secondary',
  '--border-color',
  '--fontFamilyBase',
];

function setVar(name: string, val: string | null | undefined) {
  const root = document.documentElement.style;
  if (val) root.setProperty(name, val);
  else root.removeProperty(name);
}

function removeByClass(cls: string) {
  document.querySelectorAll('.' + cls).forEach((el) => el.remove());
}

function hexToRgba(hex: string, a: number): string {
  const h = (hex || '#000000').replace('#', '');
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${a})`;
}

function escapeXml(s: string): string {
  return (s || '').replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c] as string,
  );
}

function watermarkTextDataUri(text: string, color: string): string {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='220' height='140'>` +
    `<text x='50%' y='50%' transform='rotate(-30 110 70)' text-anchor='middle' dominant-baseline='middle' ` +
    `fill='${escapeXml(color)}' font-size='20' font-family='sans-serif'>${escapeXml(text)}</text></svg>`;
  return `url("data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}")`;
}

function applyBackground(side: SideTheme) {
  removeByClass('ipm-user-bg');
  const img = side.backgroundImage;
  if (!img || typeof img !== 'string') return;
  const p = side.backgroundImageProps || {};
  const blur = p.blur && p.blur > 0 ? `filter:blur(${p.blur}px);` : '';
  const layer = document.createElement('div');
  layer.className = 'ipm-user-bg';
  layer.style.cssText =
    `position:fixed;inset:0;z-index:-2;pointer-events:none;${blur}` +
    `background-color:var(--bg-page);` +
    `background-image:url("${img.replace(/"/g, "'")}");` +
    `background-size:${p.size || 'cover'};` +
    `background-position:${p.position || 'center'};` +
    `background-repeat:${p.repeat || 'no-repeat'};` +
    `background-blend-mode:multiply;` +
    `opacity:${p.opacity ?? 1};`;
  document.body.appendChild(layer);
}

function applyMask(side: SideTheme) {
  removeByClass('ipm-user-mask');
  const m = side.mask;
  if (!m || !m.type || m.type === 'none') return;
  const layer = document.createElement('div');
  layer.className = 'ipm-user-mask';
  layer.style.cssText = 'position:fixed;inset:0;z-index:9998;pointer-events:none;';
  if (m.type === 'overlay') {
    layer.style.background = hexToRgba(m.color || '#000000', m.opacity ?? 0.2);
  } else if (m.type === 'watermark') {
    if (m.watermarkImage && typeof m.watermarkImage === 'string') {
      layer.style.backgroundImage = `url("${m.watermarkImage.replace(/"/g, "'")}")`;
      layer.style.backgroundRepeat = 'repeat';
      layer.style.backgroundSize = 'auto';
    } else {
      layer.style.backgroundImage = watermarkTextDataUri(m.watermarkText || '机密', m.color || '#000000');
      layer.style.backgroundRepeat = 'repeat';
      layer.style.backgroundSize = '220px 140px';
    }
    layer.style.opacity = String(m.opacity ?? 0.2);
  }
  document.body.appendChild(layer);
}

function applyLogo(side: SideTheme) {
  removeByClass('ipm-user-logo');
  const img = side.logo;
  if (!img || typeof img !== 'string') return;
  const p = side.logoProps || {};
  const pos = p.position || 'top-left';
  const posStyle: Record<string, string> = {
    'top-left': 'top:12px;left:12px;',
    'top-right': 'top:12px;right:12px;',
    'bottom-left': 'bottom:12px;left:12px;',
    'bottom-right': 'bottom:12px;right:12px;',
    center: 'top:12px;left:50%;transform:translateX(-50%);',
    hidden: 'display:none;',
  };
  const layer = document.createElement('div');
  layer.className = 'ipm-user-logo';
  layer.style.cssText =
    `position:fixed;z-index:9999;pointer-events:none;${posStyle[pos] || posStyle['top-left']}` +
    `background-image:url("${img.replace(/"/g, "'")}");background-size:contain;background-repeat:no-repeat;` +
    `width:${p.width || 120}px;height:${p.height || 40}px;`;
  document.body.appendChild(layer);
}

let styleInjected = false;
function ensureThemeStyle() {
  if (styleInjected) return;
  const st = document.createElement('style');
  st.id = 'ipm-theme-style';
  st.textContent = '.ipm-user-bg-on .app-content{background:transparent !important;}';
  document.head.appendChild(st);
  styleInjected = true;
}

export function applyLayers(side: SideTheme | null | undefined) {
  if (!side) {
    clearLayers();
    return;
  }
  const colors = side.colors || {};
  // 仅设置全局 CSS 变量(非 Fluent 令牌): Fluent 令牌由 ThemeContext 合并进 FluentProvider 的主题对象,
  // FluentProvider 会在其包裹层上以更高的优先级覆盖 :root 的同名变量, 故这里写 :root 的 Fluent 令牌无效。
  setVar('--bg-page', colors.colorNeutralBackground1);
  setVar('--bg-card', colors.colorNeutralBackground2);
  setVar('--text-primary', colors.colorNeutralForeground1);
  setVar('--text-secondary', colors.colorNeutralForeground2);
  setVar('--border-color', colors.colorNeutralStroke1);
  if (side.font?.family) {
    setVar('--fontFamilyBase', side.font.family);
    document.body.style.fontFamily = side.font.family;
  } else {
    document.body.style.removeProperty('font-family');
  }
  if (side.font?.size) {
    document.body.style.fontSize = side.font.size + 'px';
  } else {
    document.body.style.removeProperty('font-size');
  }

  removeByClass('ipm-user-bg-on');
  if (side.backgroundImage) {
    ensureThemeStyle();
    document.body.classList.add('ipm-user-bg-on');
  }
  applyBackground(side);
  applyMask(side);
  applyLogo(side);
}

export function clearLayers() {
  CSS_VARS.forEach((n) => document.documentElement.style.removeProperty(n));
  document.body.style.removeProperty('font-family');
  document.body.style.removeProperty('font-size');
  removeByClass('ipm-user-bg');
  removeByClass('ipm-user-mask');
  removeByClass('ipm-user-logo');
  document.body.classList.remove('ipm-user-bg-on');
}
