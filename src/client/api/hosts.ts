import { get, post, put, del, getPaginated } from './client';
import type {
  Host,
  CreateHostRequest,
  UpdateHostRequest,
  HostCheckResult,
  WebuiUrlResult,
  MetricsData,
} from '../../shared/types';

export function fetchHosts(params?: Record<string, string | number>) {
  return getPaginated<Host>('/hosts', params);
}

export function fetchHost(id: string) {
  return get<Host>(`/hosts/${id}`);
}

export function createHost(data: CreateHostRequest) {
  return post<Host>('/hosts', data);
}

export function updateHost(id: string, data: UpdateHostRequest) {
  return put<Host>(`/hosts/${id}`, data);
}

export function deleteHost(id: string) {
  return del(`/hosts/${id}`);
}

export function checkHost(id: string) {
  return post<HostCheckResult>(`/hosts/${id}/check`);
}

export function getWebuiUrl(id: string, useDomain = false) {
  return post<WebuiUrlResult>(`/hosts/${id}/webui-url`, { useDomain });
}

export function updateHostSshAuth(id: string, userId: string, mode: 'prompt' | 'auto') {
  return put(`/hosts/${id}/ssh-auth`, { userId, mode });
}

export interface LiveMetrics {
  live: {
    cpuPercent: number;
    ramPercent: number;
    collectedAt: string;
  } | null;
}

export function fetchHostMetrics(id: string) {
  return get<MetricsData & LiveMetrics>(`/metrics/${id}`);
}

export function collectHostMetrics(id: string) {
  return post<MetricsData & LiveMetrics>(`/metrics/${id}/collect`);
}
