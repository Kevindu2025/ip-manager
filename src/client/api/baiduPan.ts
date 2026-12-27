import { get, post, del } from './client';
import { getAuthToken } from './tokenSafe';
import type {
  BaiduPanStatus,
  BaiduPanListResult,
  BaiduPanShareResult,
  BaiduPanShareRecord,
  BaiduPanQrStartResult,
  BaiduPanQrStatusResult,
} from '../../shared/types';

export function getBaiduPanStatus() {
  return get<BaiduPanStatus>('/baidupan/status');
}

export function postBaiduPanAuth(body: { cookies?: string; bduss?: string; stoken?: string }) {
  return post<BaiduPanStatus & { connected: boolean }>('/baidupan/auth', body);
}

export function startBaiduPanQr() {
  return post<BaiduPanQrStartResult>('/baidupan/qr/start', {});
}

export function pollBaiduPanQr(sign: string) {
  return get<BaiduPanQrStatusResult>(`/baidupan/qr/status?sign=${encodeURIComponent(sign)}`);
}

export function deleteBaiduPanAuth() {
  return del('/baidupan/auth');
}

export function getBaiduPanList(dir: string, page = 1) {
  const q = new URLSearchParams({ dir, page: String(page) });
  return get<BaiduPanListResult>(`/baidupan/list?${q.toString()}`);
}

export function getBaiduPanDownloadUrl(path: string) {
  const q = new URLSearchParams({ path, t: getAuthToken() || '' });
  return `/api/v1/baidupan/download?${q.toString()}`;
}

export function postBaiduPanShare(path: string, opts: { password?: string; period?: number }) {
  return post<BaiduPanShareResult>('/baidupan/share', { path, password: opts.password, period: opts.period });
}

export function getBaiduPanShares() {
  return get<{ list: BaiduPanShareRecord[] }>('/baidupan/share');
}

export function deleteBaiduPanShare(shareid: number) {
  return del(`/baidupan/share?shareid=${shareid}`);
}
