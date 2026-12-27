import React from 'react';
import { SideNav } from './SideNav';
import { FAB } from './FAB';
import { AIChatPanel } from '../AI/AIChatPanel';

interface AppLayoutProps {
  children: React.ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  return (
    <div className="app-layout">
      <SideNav />
      <main className="app-content">{children}</main>
      <FAB />
      <AIChatPanel />
    </div>
  );
}
