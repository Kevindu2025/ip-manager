<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useTheme } from '../composables/useTheme';
import { get, clearToken } from '../api/client';
import { applyUserTheme, type UserThemeConfig } from '../lib/userTheme';
import { probePluginUi } from '../lib/pluginUi';

const router = useRouter();
const route = useRoute();
const { isDark, toggleTheme } = useTheme();
const fabOpen = ref(false);
const compact = ref(false);
const footerHiding = ref(false);

interface UiPlugin { name: string; displayName: string; menuLabel: string | null; enabled: boolean }
const uiPlugins = ref<UiPlugin[]>([]);

async function loadPlugins() {
  try {
    const list = await get<UiPlugin[]>('/plugins');
    const enabled = (list || []).filter((p) => p.enabled);
    // 逐个探测是否真的有前端界面, 没有页面的插件不出现在下拉栏
    const probes = await Promise.all(enabled.map((p) => probePluginUi(p.name)));
    uiPlugins.value = enabled.filter((_, i) => probes[i]);
  } catch {
    uiPlugins.value = [];
  }
}

interface MenuItem { value: string; Content: string; icon: string; children?: { value: string; Content: string }[] }

const staticMenu: MenuItem[] = [
  { value: '/', Content: '仪表盘', icon: 'ico:/icons/nav/dashboard.ico' },
  { value: '/hosts', Content: '主机管理', icon: 'ico:/icons/nav/hosts.ico' },
  { value: '/files', Content: '文件管理', icon: 'ico:/icons/nav/files.ico' },
  { value: '/tokens', Content: 'API 令牌', icon: 'ico:/icons/nav/tokens.ico' },
  { value: '/users', Content: '用户管理', icon: 'ico:/icons/nav/users.ico' },
  { value: '/logs', Content: '系统日志', icon: 'ico:/icons/nav/logs.ico' },
  { value: '/plugins', Content: '插件管理', icon: 'ico:/icons/nav/plugins.ico' },
  { value: '/dependencies', Content: '依赖管理', icon: 'ico:/icons/nav/dependencies.ico' },
  { value: '/update', Content: '系统更新', icon: 'ico:/icons/nav/update.ico' },
  { value: '/theme', Content: '个性化', icon: 'ico:/icons/nav/theme.ico' },
];

const pluginMenu = computed<MenuItem[]>(() => {
  if (!uiPlugins.value.length) return [];
  return [{
    value: '__plugins',
    Content: '插件',
    icon: 'ico:/icons/nav/plugins.ico',
    children: uiPlugins.value.map((p) => ({
      value: `/plugin/${p.name}`,
      Content: p.menuLabel || p.displayName || p.name,
    })),
  }];
});

const menuItems = computed<MenuItem[]>(() => [
  ...staticMenu.slice(0, 6),
  ...pluginMenu.value,
  ...staticMenu.slice(6),
]);

const labelToRoute = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const m of menuItems.value) {
    map[m.Content] = m.value;
    for (const c of m.children || []) map[c.Content] = c.value;
  }
  return map;
});

const selected = computed(() => route.path);

function onItemInvoked(e: { InvokedItem?: string }) {
  if (!e?.InvokedItem) return;
  const target = labelToRoute.value[e.InvokedItem];
  // 分组头（如"插件"下拉栏）只负责展开/收起，不导航
  if (!target || target.startsWith('__')) return;
  router.push(target);
}

function logout() {
  clearToken();
  router.push('/login');
}

onMounted(() => {
  loadPlugins();
  // 启动时应用账号保存的个性化配色（静默，失败忽略）
  get<UserThemeConfig | null>('/users/me/theme')
    .then((t) => applyUserTheme(t, isDark.value))
    .catch(() => {});
});

function goUpload() {
  fabOpen.value = false;
  router.push({ path: '/files', query: { action: 'upload' } });
}
function goRegisterHost() {
  fabOpen.value = false;
  router.push({ path: '/hosts', query: { action: 'add' } });
}
function toggleFab() {
  fabOpen.value = !fabOpen.value;
}
function onPaneClosing() {
  footerHiding.value = true;
}
function onPaneClosed() {
  compact.value = true;
}
function onPaneOpening() {
  compact.value = false;
}
function onPaneOpened() {
  compact.value = false;
  footerHiding.value = false;
}

const fabActions = [
  { icon: '⬆️', label: '上传文件', run: goUpload },
  { icon: '🖥️', label: '注册主机', run: goRegisterHost },
];
</script>

<template>
  <WinNavigationView
    :MenuItems="menuItems"
    :SelectedItem="selected"
    :IsSettingsVisible="false"
    @ItemInvoked="onItemInvoked"
    @PaneClosing="onPaneClosing"
    @PaneClosed="onPaneClosed"
    @PaneOpening="onPaneOpening"
    @PaneOpened="onPaneOpened"
  >
    <template #PaneHeader>
      <div class="app-header">
        <span class="app-title">IP Manager</span>
      </div>
    </template>

    <template v-if="!compact" #PaneFooter>
      <div class="pane-footer" :class="{ hiding: footerHiding }">
        <div class="theme-row">
          <WinTextBlock Text="深色模式" Style="Body" />
          <WinToggleSwitch :IsOn="isDark" @Toggled="toggleTheme" />
        </div>
        <WinButton Style="Default" class="logout-btn" @click="logout">
          退出登录
        </WinButton>
      </div>
    </template>

    <router-view />
  </WinNavigationView>

  <div v-if="fabOpen" class="fab-backdrop" @click="fabOpen = false"></div>

  <div class="fab-drawer" :class="{ open: fabOpen }">
    <div class="fab-drawer-title">快速操作</div>
    <button
      v-for="a in fabActions"
      :key="a.label"
      class="fab-action"
      type="button"
      @click="a.run()"
    >
      <span class="fab-action-ico">{{ a.icon }}</span>
      <span class="fab-action-label">{{ a.label }}</span>
    </button>
  </div>

  <div class="fab" :class="{ open: fabOpen }">
    <button class="fab-main" type="button" aria-label="快速操作" @click="toggleFab">+</button>
  </div>
</template>

<style scoped>
.app-header {
  display: flex;
  align-items: center;
  padding: 8px 12px;
}
.app-title {
  font-weight: 600;
  font-size: 16px;
}
.pane-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
}
.pane-footer.hiding {
  visibility: hidden;
}
.theme-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.logout-btn {
  width: 100%;
}
.fab {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 70;
}
.fab .fab-main {
  width: 56px;
  height: 56px;
  border: none;
  border-radius: 50%;
  background: var(--accent);
  color: var(--accent-text);
  font-size: 30px;
  font-weight: 300;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  transition: transform 0.4s ease, box-shadow 0.4s ease, background-color var(--fast-duration) linear;
  animation: fabPulse 1.6s ease-out infinite;
}
.fab:hover .fab-main,
.fab.open .fab-main,
.fab .fab-main.pointer-over {
  transform: scale(1.1) rotate(135deg);
  background: var(--accent-hover);
  color: var(--accent-text);
}
.fab-backdrop {
  position: fixed;
  inset: 0;
  z-index: 55;
}
.fab-drawer {
  position: fixed;
  right: 24px;
  bottom: 92px;
  width: 240px;
  z-index: 60;
  background: var(--card-bg, #ffffff);
  border: 1px solid var(--flyout-border);
  border-left: 4px solid var(--accent);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
  border-radius: 0;
  padding: 8px;
  transform: translateX(140%);
  opacity: 0;
  transition: transform 0.35s ease, opacity 0.35s ease;
}
.fab-drawer.open {
  transform: translateX(0);
  opacity: 1;
}
.fab-drawer-title {
  font-size: 12px;
  opacity: 0.6;
  padding: 6px 10px;
}
.fab-action {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 10px;
  border: none;
  background: transparent;
  color: var(--text-primary, #1b1b1b);
  font-size: 13px;
  cursor: pointer;
  text-align: left;
}
.fab-action:hover {
  background: var(--subtle-secondary, #f0f0f0);
}
@keyframes fabPulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 50%, transparent);
  }
  70% {
    box-shadow: 0 0 0 14px color-mix(in srgb, var(--accent) 0%, transparent);
  }
  100% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 0%, transparent);
  }
}
</style>
