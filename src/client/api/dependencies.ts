import { get, post } from './client';

export interface DepInfo {
  name: string;
  version: string;
  description?: string;
  source?: string;
}

export interface DependenciesData {
  nodeModules: DepInfo[];
  systemPackages: DepInfo[];
  sandbox: Record<string, string>;
  platform: string;
  nodeVersion: string;
}

export function fetchDependencies(): Promise<DependenciesData> {
  return get<DependenciesData>('/api/v1/dependencies');
}

export function installDependency(type: string, name: string): EventSource {
  return new EventSource(
    `/api/v1/dependencies/install?type=${encodeURIComponent(type)}&name=${encodeURIComponent(name)}`,
  );
}

export function postInstallDependency(type: string, name: string): Promise<Response> {
  return post('/api/v1/dependencies/install', { type, name });
}
