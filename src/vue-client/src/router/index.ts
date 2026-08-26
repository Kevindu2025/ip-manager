import { createRouter, createWebHistory } from 'vue-router';
import { getToken } from '../api/client';
import Login from '../views/Login.vue';
import AppShell from '../views/AppShell.vue';
import Dashboard from '../views/Dashboard.vue';
import HostsPage from '../views/HostsPage.vue';
import HostDetail from '../views/HostDetail.vue';
import FilesPage from '../views/FilesPage.vue';
import TokensPage from '../views/TokensPage.vue';
import UsersPage from '../views/UsersPage.vue';
import LogsPage from '../views/LogsPage.vue';
import DependenciesPage from '../views/DependenciesPage.vue';
import UpdatePage from '../views/UpdatePage.vue';
import ThemePage from '../views/ThemePage.vue';
import PluginsPage from '../views/PluginsPage.vue';
import PluginPage from '../views/PluginPage.vue';
import Placeholder from '../views/Placeholder.vue';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: Login },
    {
      path: '/',
      component: AppShell,
      children: [
        { path: '', name: 'dashboard', component: Dashboard },
        { path: 'hosts', component: HostsPage },
        { path: 'hosts/:id', component: HostDetail },
        { path: 'files', component: FilesPage },
        { path: 'tokens', component: TokensPage },
        { path: 'users', component: UsersPage },
        { path: 'logs', component: LogsPage },
        { path: 'plugins', component: PluginsPage },
        { path: 'plugin/:name', component: PluginPage },
        { path: 'dependencies', component: DependenciesPage },
        { path: 'update', component: UpdatePage },
        { path: 'theme', component: ThemePage },
      ],
    },
    { path: '/:pathMatch(.*)*', component: Placeholder, props: { title: '页面不存在' } },
  ],
});

router.beforeEach((to) => {
  const token = getToken();
  if (!token && to.path !== '/login') return '/login';
  if (token && to.path === '/login') return '/';
  return true;
});

export default router;
