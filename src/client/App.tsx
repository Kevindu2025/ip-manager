import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AppLayout } from './components/Layout/AppLayout';
import { Dashboard } from './pages/Dashboard';
import { HostsPage } from './pages/HostsPage';
import { HostDetailPage } from './pages/HostDetailPage';
import { FilesPage } from './pages/FilesPage';
import { LogsPage } from './pages/LogsPage';
import { PluginsPage } from './pages/PluginsPage';
import { UpdatePage } from './pages/UpdatePage';
import { PluginPage } from './pages/PluginPage';
import { TokensPage } from './pages/TokensPage';
import { UsersPage } from './pages/UsersPage';
import { DependenciesPage } from './pages/DependenciesPage';
import { BaiduPanPage } from './pages/BaiduPanPage';
import { CustomThemePage } from './pages/CustomThemePage';
import { LoginPage } from './pages/LoginPage';
import { AuthGuard } from './components/AuthGuard';

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/*"
        element={
          <AuthGuard>
            <AppLayout>
              <Routes>
                <Route path="/" element={<Navigate to="/plugin/web-search" replace />} />
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/hosts" element={<HostsPage />} />
                <Route path="/hosts/:id" element={<HostDetailPage />} />
                <Route path="/files" element={<FilesPage />} />
                <Route path="/baidupan" element={<BaiduPanPage />} />
                <Route path="/logs" element={<LogsPage />} />
                <Route path="/plugins" element={<PluginsPage />} />
                <Route path="/update" element={<UpdatePage />} />
                <Route path="/plugin/:name" element={<PluginPage />} />
                <Route path="/tokens" element={<TokensPage />} />
                <Route path="/users" element={<UsersPage />} />
                <Route path="/dependencies" element={<DependenciesPage />} />
                <Route path="/custom" element={<CustomThemePage />} />
              </Routes>
            </AppLayout>
          </AuthGuard>
        }
      />
    </Routes>
  );
}
