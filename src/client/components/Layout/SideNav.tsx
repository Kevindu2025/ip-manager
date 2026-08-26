import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  makeStyles,
  tokens,
  Tree,
  TreeItem,
  TreeItemLayout,
  Switch,
  Text,
} from '@fluentui/react-components';
import {
  HomeFilled,
  DesktopFilled,
  DocumentFilled,
  HistoryFilled,
  WeatherMoonFilled,
  BoxFilled,
  ArrowSyncFilled,
  PuzzlePieceFilled,
  KeyRegular,
  PeopleFilled,
  SignOutFilled,
  PaintBrushFilled,
} from '@fluentui/react-icons';
import { useTheme } from '../../context/ThemeContext';
import { get, post } from '../../api/client';
import { clearAuth } from '../../api/tokenSafe';

const useStyles = makeStyles({
  nav: {
    width: '260px',
    height: '100vh',
    backgroundColor: tokens.colorNeutralBackground1,
    borderRight: `1px solid ${tokens.colorNeutralStroke1}`,
    display: 'flex',
    flexDirection: 'column',
    position: 'fixed',
    left: 0,
    top: 0,
    zIndex: 100,
    transition: 'background-color 0.2s',
  },
  header: {
    padding: '20px 16px',
    fontSize: '18px',
    fontWeight: '600',
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    color: tokens.colorNeutralForeground1,
  },
  menu: {
    padding: '8px',
    flex: 1,
    overflowY: 'auto',
  },
  footer: {
    padding: '12px 16px',
    borderTop: `1px solid ${tokens.colorNeutralStroke1}`,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});

const menuItems = [
  { path: '/dashboard', label: '仪表盘', icon: HomeFilled },
  { path: '/hosts', label: '主机管理', icon: DesktopFilled },
  { path: '/files', label: '文件管理', icon: DocumentFilled },
  { path: '/logs', label: '操作日志', icon: HistoryFilled },
  { path: '/custom', label: '个性化', icon: PaintBrushFilled },
];

const sysMenuItems = [
  { path: '/plugins', label: '插件管理', icon: PuzzlePieceFilled },
  { path: '/dependencies', label: '依赖管理', icon: BoxFilled },
  { path: '/users', label: '用户管理', icon: PeopleFilled },
  { path: '/update', label: '系统更新', icon: ArrowSyncFilled },
  { path: '/tokens', label: 'API 令牌', icon: KeyRegular },
];

interface PluginNavItem {
  menuLabel?: string;
  menuIcon?: string;
  menuPath?: string;
}

export function SideNav() {
  const styles = useStyles();
  const navigate = useNavigate();
  const location = useLocation();
  const { isDark, toggle } = useTheme();
  const [pluginItems, setPluginItems] = useState<PluginNavItem[]>([]);

  useEffect(() => {
    get<Record<string, unknown>[]>('/plugins')
      .then(data => {
        setPluginItems(
          data.filter((p: Record<string, unknown>) => p.menuLabel && p.menuPath && p.enabled)
        );
      })
      .catch(() => {});
  }, []);

  return (
    <nav className={styles.nav}>
      <div className={styles.header}>IP-Manager</div>
      <div className={styles.menu}>
        <Tree>
          {menuItems.map((item) => {
            const Icon = item.icon;
            const isActive = location.pathname === item.path;
            return (
              <TreeItem
                key={item.path}
                itemType="leaf"
                onClick={() => navigate(item.path)}
              >
                <TreeItemLayout
                  style={{
                    backgroundColor: isActive ? tokens.colorNeutralBackground1Hover : undefined,
                    borderRadius: '4px',
                  }}
                  iconBefore={<Icon />}
                >
                  {item.label}
                </TreeItemLayout>
              </TreeItem>
            );
          })}

          <TreeItem itemType="branch">
            <TreeItemLayout iconBefore={<BoxFilled />}>插件</TreeItemLayout>
            <Tree>
              {pluginItems.map((item) => {
                const isActive = location.pathname === item.menuPath;
                return (
                  <TreeItem
                    key={item.menuPath}
                    itemType="leaf"
                    onClick={() => navigate(item.menuPath)}
                  >
                    <TreeItemLayout
                      style={{
                        backgroundColor: isActive ? tokens.colorNeutralBackground1Hover : undefined,
                        borderRadius: '4px',
                      }}
                    >
                      {item.menuLabel}
                    </TreeItemLayout>
                  </TreeItem>
                );
              })}
            </Tree>
          </TreeItem>

          {sysMenuItems.map((item) => {
            const Icon = item.icon;
            const isActive = location.pathname === item.path;
            return (
              <TreeItem
                key={item.path}
                itemType="leaf"
                onClick={() => navigate(item.path)}
              >
                <TreeItemLayout
                  style={{
                    backgroundColor: isActive ? tokens.colorNeutralBackground1Hover : undefined,
                    borderRadius: '4px',
                  }}
                  iconBefore={<Icon />}
                >
                  {item.label}
                </TreeItemLayout>
              </TreeItem>
            );
          })}

          <TreeItem
            itemType="leaf"
            onClick={() => {
              post('/auth/logout').catch(() => {});
              clearAuth();
              window.location.href = '/login';
            }}
          >
            <TreeItemLayout iconBefore={<SignOutFilled />}>
              退出登录
            </TreeItemLayout>
          </TreeItem>
        </Tree>
      </div>
      <div className={styles.footer}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <WeatherMoonFilled />
          <Text size={200}>暗色模式</Text>
        </div>
        <Switch checked={isDark} onChange={toggle} />
      </div>
    </nav>
  );
}
