// ==================== API Response ====================

export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data: T | null;
}

export interface PaginatedResponse<T> extends ApiResponse<T[]> {
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

// ==================== Host ====================

export interface WebuiEntry {
  name: string;
  port: number;
  domain?: string;
}

export interface VmEntry {
  name: string;
  ip: string;
  hasVnc?: boolean;
  vncPort?: number;
}

export type Visibility = 'everyone' | 'specific_users' | 'self';

export interface Host {
  id: string;
  name: string;
  ip: string;
  webuis: WebuiEntry[];
  vms: VmEntry[];
  hasVnc: boolean;
  sshPort: number;
  sshUsername: string;
  status: 'online' | 'offline' | 'unknown';
  tags: string[];
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
  ownerId: string | null;
  visibility: Visibility;
  visibleTo: string[];
  sshPasswordMode: 'save' | 'prompt';
  sshAuthMode: Record<string, string>;
}

export interface CreateHostRequest {
  name: string;
  ip: string;
  webuis?: WebuiEntry[];
  vms?: VmEntry[];
  hasVnc?: boolean;
  sshPort?: number;
  sshUsername?: string;
  sshPassword?: string;
  tags?: string[];
  visibility?: Visibility;
  visibleTo?: string[];
  sshPasswordMode?: 'save' | 'prompt';
}

export interface UpdateHostRequest extends Partial<CreateHostRequest> {}

export interface HostCheckResult {
  hostId: string;
  ping: boolean;
  sshPort: boolean;
  webuiPorts: { name: string; reachable: boolean }[];
  vmReachable: { name: string; reachable: boolean }[];
  latencyMs: number;
  checkedAt: string;
}

export interface WebuiUrlResult {
  items: { name: string; url: string; ipUrl: string; domainUrl: string | null }[];
}

// ==================== Metrics ====================

export interface MetricsCpuPoint {
  time: string;
  cpu: number;
}

export interface MetricsRamPoint {
  time: string;
  ram: number;
}

export interface MetricsData {
  cpu: MetricsCpuPoint[];
  ram: MetricsRamPoint[];
  live?: {
    cpuPercent: number;
    ramPercent: number;
    collectedAt: string;
  };
}

// ==================== File ====================

export interface FileItem {
  id: string;
  originalName: string;
  size: number;
  sha256: string;
  hasPassword: boolean;
  hasFolderPassword?: boolean;
  canManage?: boolean;
  expiresAt: string | null;
  downloadCount: number;
  createdAt: string;
  description?: string;
  images?: string[];
  ownerId: string | null;
  visibility: Visibility;
  visibleTo: string[];
  parentId: string | null;
  isFolder: boolean;
  childCount: number;
  editVersion: number;
}

export interface FileVersionMeta {
  version: number;
  editorId: string | null;
  editorName: string;
  editorUsername: string | null;
  editType: 'edit' | 'revert' | 'save-as';
  changeLines: number;
  baseVersion: number | null;
  contentHash: string;
  createdAt: string;
}

export interface FileVersionContent extends FileVersionMeta {
  content: string;
}

export interface VersionStatusResult {
  editVersion: number;
  last: {
    version: number;
    editorName: string;
    editType: string;
    changeLines: number;
    createdAt: string;
  } | null;
}

export interface BlameLine {
  lineNo: number;
  editorId: string | null;
  editorName: string;
  version: number;
}

export interface BlameResult {
  editVersion: number;
  lines: BlameLine[];
}

export interface DiffHunk {
  startOld: number;
  oldLines: string[];
  newLines: string[];
}

export interface FileSaveResult {
  version: number;
  changeLines: number;
}

export interface PreviewResult {
  name: string;
  size: number;
  type: 'text' | 'markdown' | 'json' | 'image' | 'video' | 'audio' | 'hls' | 'pdf' | 'binary' | 'archive';
  mime: string;
  content?: string;
  truncated?: boolean;
  limit?: number;
}

export interface ArchiveEntry {
  path: string;
  size: number;
  isDir: boolean;
}

export interface ArchiveResult {
  format: 'zip' | 'tar';
  entries: ArchiveEntry[];
}

export interface ArchiveEntryResult {
  path: string;
  size: number;
  binary: boolean;
  content?: string;
  truncated?: boolean;
}

export interface ChunkStatusResult {
  received: number[];
}

export interface FilePathResult {
  path: { id: string; name: string }[];
}

export interface FileUploadResult {
  id: string;
  originalName: string;
  size: number;
  sha256: string;
  hasPassword: boolean;
  expiresAt: string | null;
  createdAt: string;
}

export interface DownloadTokenResult {
  token: string;
  expiresAt: string;
  downloadUrl: string;
}

export interface Sha256Result {
  id: string;
  originalName: string;
  sha256: string;
}

// ==================== Log ====================

export type ActionType =
  | 'host_create'
  | 'host_update'
  | 'host_delete'
  | 'host_check'
  | 'ssh_connect'
  | 'ssh_command'
  | 'ssh_blocked'
  | 'vnc_connect'
  | 'webui_access'
  | 'file_upload'
  | 'file_download'
  | 'file_delete'
  | 'file_purge';

export type TargetType = 'host' | 'file' | 'system';

export interface ActivityLog {
  id: string;
  actionType: ActionType;
  targetType: TargetType | null;
  targetId: string | null;
  details: Record<string, unknown>;
  userIp: string;
  createdAt: string;
}

// ==================== SSH / VNC WebSocket ====================

export interface SshClientMessage {
  type: 'input' | 'resize';
  data?: string;
  cols?: number;
  rows?: number;
}

export interface SshServerMessage {
  type: 'output' | 'blocked' | 'error' | 'close';
  data?: string;
  reason?: string;
  message?: string;
  code?: number;
  command?: string;
  matchedRule?: string;
}

// ==================== ONLYOFFICE Docs ====================

export interface OnlyOfficeStatus {
  enabled: boolean;
  url: string;
}

export interface OnlyOfficeConfigResult {
  dsUrl: string;
  mode: 'edit' | 'view';
  config: Record<string, unknown>;
  token: string;
}

// ==================== Baidu Netdisk (�ٶ�����) ====================

export interface BaiduPanQuota {
  total: number;
  used: number;
  free: number;
}

export interface BaiduPanStatus {
  connected: boolean;
  username: string | null;
  updatedAt?: string;
  quota: BaiduPanQuota | null;
}

export interface BaiduPanFile {
  name: string;
  path: string;
  isdir: boolean;
  size: number;
  mtime: number;
  ctime: number;
  md5: string | null;
  fs_id: number | undefined;
}

export interface BaiduPanListResult {
  dir: string;
  list: BaiduPanFile[];
}

export interface BaiduPanShareResult {
  shareid: number;
  link: string;
  pwd: string;
}

export interface BaiduPanShareRecord {
  shareid: number;
  title: string;
  link: string;
  pwd: string;
  status: number;
  ctime: number;
}

export interface BaiduPanQrStartResult {
  sign: string;
  img: string;
}

export interface BaiduPanQrStatusResult {
  state: 'waiting' | 'ok';
  connected: boolean;
}
