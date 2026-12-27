import { get, post, put, del, getPaginated } from './client';
import { getAuthToken } from './tokenSafe';
import type {
  FileItem,
  FileUploadResult,
  DownloadTokenResult,
  Sha256Result,
  PreviewResult,
  FilePathResult,
  ArchiveResult,
  ArchiveEntryResult,
  ChunkStatusResult,
  FileVersionMeta,
  FileVersionContent,
  VersionStatusResult,
  BlameResult,
  DiffHunk,
  FileSaveResult,
  OnlyOfficeStatus,
  OnlyOfficeConfigResult,
} from '../../shared/types';

export function fetchFiles(params?: Record<string, string | number>) {
  return getPaginated<FileItem>('/files', params);
}

export function uploadFile(
  file: File,
  password?: string,
  expiresInHours?: number,
  description?: string,
  images?: File[],
  visibility?: string,
  visibleTo?: string[],
  parentId?: string,
  folderPassword?: string,
) {
  const form = new FormData();
  form.append('file', file);
  if (password) form.append('password', password);
  if (expiresInHours) form.append('expiresInHours', String(expiresInHours));
  if (description) form.append('description', description);
  if (images) images.forEach((img) => form.append('images', img));
  if (visibility) form.append('visibility', visibility);
  if (visibleTo) form.append('visibleTo', JSON.stringify(visibleTo));
  if (parentId) form.append('parentId', parentId);
  if (folderPassword) form.append('folderPassword', folderPassword);
  return post<FileUploadResult>('/files/upload', form);
}

export function createFolder(name: string, parentId?: string, folderPassword?: string) {
  return post<FileItem>('/files/folder', { name, parentId, folderPassword });
}

export function setFolderPassword(id: string, password?: string) {
  return post<null>(`/files/${id}/folder-password`, { password });
}

export function getFilePath(id: string) {
  return get<FilePathResult>(`/files/${id}/path`);
}

export function previewFile(id: string, password?: string) {
  const qs = password ? `?password=${encodeURIComponent(password)}` : '';
  return get<PreviewResult>(`/files/${id}/preview${qs}`);
}

export function streamUrlFor(id: string, password?: string) {
  const qs = `?t=${encodeURIComponent(getAuthToken() || '')}${password ? `&password=${encodeURIComponent(password)}` : ''}`;
  return `/api/v1/files/stream/${id}${qs}`;
}

export function getFileSha256(id: string) {
  return get<Sha256Result>(`/files/${id}/sha256`);
}

export function generateDownloadToken(id: string, password?: string) {
  return post<DownloadTokenResult>(`/files/${id}/download-token`, { password });
}

export function deleteFile(id: string) {
  return del(`/files/${id}`);
}

export function updateFileVisibility(id: string, visibility: string, visibleTo?: string[]) {
  return put<{ visibility: string; visibleTo: string[] }>(`/files/${id}/visibility`, { visibility, visibleTo });
}

export function encryptFile(id: string, password: string, confirmPassword: string) {
  return post<null>(`/files/${id}/encrypt`, { password, confirmPassword });
}

export function saveFileContent(
  id: string,
  content: string,
  opts?: { password?: string; saveAsName?: string; newPassword?: string; baseVersion?: number },
) {
  return put<FileSaveResult | FileItem | null>(`/files/${id}/content`, { content, ...(opts || {}) });
}

export function getVersionStatus(id: string) {
  return get<VersionStatusResult>(`/files/${id}/version-status`);
}

export function listFileVersions(id: string) {
  return get<FileVersionMeta[]>(`/files/${id}/versions`);
}

export function getFileVersion(id: string, version: number) {
  return get<FileVersionContent>(`/files/${id}/versions/${version}`);
}

export function getFileDiff(id: string, from: number, to: number) {
  return get<{ from: number; to: number; hunks: DiffHunk[] }>(`/files/${id}/diff?from=${from}&to=${to}`);
}

export function getFileBlame(id: string) {
  return get<BlameResult>(`/files/${id}/blame`);
}

export function revertFileVersion(id: string, toVersion: number) {
  return post<FileSaveResult>(`/files/${id}/revert`, { toVersion });
}

export function downloadFolderUrl(id: string) {
  return `/api/v1/files/${id}/download-folder`;
}

export function listArchive(id: string, password?: string) {
  const qs = password ? `?password=${encodeURIComponent(password)}` : '';
  return get<ArchiveResult>(`/files/${id}/archive${qs}`);
}

export function readArchiveEntry(id: string, path: string, password?: string) {
  const qs = `?path=${encodeURIComponent(path)}${password ? `&password=${encodeURIComponent(password)}` : ''}`;
  return get<ArchiveEntryResult>(`/files/${id}/archive/entry${qs}`);
}

export function getChunkStatus(uploadId: string) {
  return get<ChunkStatusResult>(`/files/upload-chunk/status?uploadId=${encodeURIComponent(uploadId)}`);
}

function errMessage(text: string): string {
  try {
    const j = JSON.parse(text);
    return j.message || '上传失败';
  } catch {
    return '';
  }
}

export function uploadChunk(
  chunk: File,
  uploadId: string,
  index: number,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append('chunk', chunk);
    form.append('uploadId', uploadId);
    form.append('index', String(index));
    xhr.open('POST', '/api/v1/files/upload-chunk');
    xhr.setRequestHeader('Authorization', `Bearer ${getAuthToken() || ''}`);
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      };
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(errMessage(xhr.responseText) || `分片 ${index} 上传失败 (HTTP ${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error(`分片 ${index} 网络错误`));
    xhr.send(form);
  });
}

export function completeChunkUpload(opts: {
  uploadId: string;
  name: string;
  totalChunks: number;
  password?: string;
  parentId?: string;
  expiresInHours?: number;
  folderPassword?: string;
}) {
  return post<FileUploadResult>('/files/upload-chunk/complete', opts);
}

export function getOnlyOfficeStatus() {
  return get<OnlyOfficeStatus>('/onlyoffice/status');
}

export function getOnlyOfficeConfig(fileId: string, password?: string) {
  return post<OnlyOfficeConfigResult>('/onlyoffice/config', { fileId, password });
}
