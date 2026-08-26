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
export interface Host {
    id: string;
    name: string;
    ip: string;
    webuiPort: number | null;
    webuiDomain: string | null;
    vmIp: string | null;
    hasVnc: boolean;
    vncPort: number;
    sshPort: number;
    sshUsername: string;
    status: 'online' | 'offline' | 'unknown';
    tags: string[];
    lastCheckedAt: string | null;
    createdAt: string;
    updatedAt: string;
}
export interface CreateHostRequest {
    name: string;
    ip: string;
    webuiPort?: number;
    webuiDomain?: string;
    vmIp?: string;
    hasVnc?: boolean;
    vncPort?: number;
    sshPort?: number;
    sshUsername?: string;
    sshPassword?: string;
    tags?: string[];
}
export interface UpdateHostRequest extends Partial<CreateHostRequest> {
}
export interface HostCheckResult {
    hostId: string;
    ping: boolean;
    sshPort: boolean;
    webuiPort: boolean;
    vncPort: boolean;
    vmIpReachable: boolean;
    latencyMs: number;
    checkedAt: string;
}
export interface WebuiUrlResult {
    url: string;
    ipUrl: string;
    domainUrl: string | null;
    webuiPort: number | null;
}
export interface FileItem {
    id: string;
    originalName: string;
    size: number;
    sha256: string;
    hasPassword: boolean;
    expiresAt: string | null;
    downloadCount: number;
    createdAt: string;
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
export type ActionType = 'host_create' | 'host_update' | 'host_delete' | 'host_check' | 'ssh_connect' | 'ssh_command' | 'ssh_blocked' | 'vnc_connect' | 'webui_access' | 'file_upload' | 'file_download' | 'file_delete' | 'file_purge';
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
