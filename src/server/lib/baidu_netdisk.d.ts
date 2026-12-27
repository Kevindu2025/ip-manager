declare class BaiduNetdisk {
  constructor(
    creds: { bduss?: string; stoken?: string; cookies?: string } | Record<string, string>,
    options?: { appId?: number; timeout?: number; debug?: boolean | string }
  );
  get hasAuth(): boolean;
  getQrCode(): Promise<{ sign: string; img: string; gid: string; callback: string }>;
  pollForLogin(sign: string, opts?: { intervalMs?: number; timeoutMs?: number; onPoll?: (json: any) => void; gid?: string; callback?: string }): Promise<{ cookies: Record<string, string>; data: any }>;
  getDlink(fidlist: number[] | number, opts?: { type?: string; vip?: number }): Promise<Array<{ fs_id: number; dlink: string }>>;
  locateDownload(pcsPath: string, opts?: { uid?: number }): Promise<string[]>;
  list(dir?: string, opts?: { order?: string; desc?: number; num?: number; page?: number; showEmpty?: boolean }): Promise<any[]>;
  search(key: string, opts?: { dir?: string; recursive?: boolean; num?: number; page?: number }): Promise<any[]>;
  quota(): Promise<{ total: number; used: number; free: number; expire: number; _used: number; errno?: number }>;
  listShares(opts?: { page?: number; desc?: number; order?: string }): Promise<any>;
  shareCreate(paths: string[], opts?: { password?: string; period?: number; shareType?: number }): Promise<{ shareid: number; link: string; pwd?: string; errno?: number }>;
  shareCancel(shareIds: number[]): Promise<any>;
  meta(paths: string[] | string): Promise<any[]>;
  getUk(): Promise<string>;
  _uid(): number | null;
  cred: { bduss?: string; stoken?: string; uk?: string };
  download(opts: { fsid?: number; path?: string; urls?: string[]; output: string; threads?: number; chunkSize?: number; onProgress?: (p: any) => void }): Promise<string>;
  _panRequest(urlPath: string, opts?: { params?: Record<string, string | number>; method?: string; body?: any; ua?: string; referer?: string }): Promise<any>;
  _getSign(): Promise<{ sign: string; timestamp: string }>;
  _headSize(url: string): Promise<number>;
}

export { BaiduNetdisk };
export const NETDISK_UA: string;
export const BROWSER_UA: string;