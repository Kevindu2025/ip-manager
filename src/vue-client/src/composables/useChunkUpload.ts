import { ref } from 'vue';
import { get, post, getToken } from '../api/client';

export const CHUNK = 4 * 1024 * 1024;

export interface UploadSession {
  id: string;
  name: string;
  size: number;
  total: number;
  done: number;
  paused: boolean;
  finished: boolean;
  error: string | null;
  file: File;
  opts: any;
}

function makeUploadId() {
  return (crypto as any).randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(16).slice(2) + '-' + Date.now().toString(16);
}

// shared singleton so both FilesPage (drag-drop) and UploadPanel show the same progress
const uploads = ref<UploadSession[]>([]);

function uploadChunk(id: string, index: number, blob: Blob): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const fd = new FormData();
    fd.append('chunk', blob);
    fd.append('uploadId', id);
    fd.append('index', String(index));
    xhr.open('POST', '/api/v1/files/upload-chunk');
    xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error('分片 ' + index + ' 失败 HTTP ' + xhr.status));
    };
    xhr.onerror = () => reject(new Error('分片 ' + index + ' 网络错误'));
    xhr.send(fd);
  });
}

async function runUpload(s: UploadSession) {
  s.error = null;
  s.paused = false;
  try {
    const st = await get<{ received: number[] }>(
      `/files/upload-chunk/status?uploadId=${encodeURIComponent(s.id)}`,
    ).catch(() => ({ received: [] as number[] }));
    const received = new Set(st.received || []);
    for (let i = 0; i < s.total; i++) {
      if (s.paused) return;
      if (received.has(i)) {
        s.done = i + 1;
        continue;
      }
      const start = i * CHUNK;
      const end = Math.min(start + CHUNK, s.file.size);
      await uploadChunk(s.id, i, s.file.slice(start, end));
      s.done = i + 1;
    }
    await post('/files/upload-chunk/complete', {
      uploadId: s.id,
      name: s.file.name,
      totalChunks: s.total,
      ...s.opts,
    });
    s.finished = true;
  } catch (e: any) {
    s.error = e?.message || '上传出错';
  }
}

function startUpload(file: File, opts: any) {
  const s: UploadSession = {
    id: makeUploadId(),
    name: file.name,
    size: file.size,
    total: Math.max(1, Math.ceil(file.size / CHUNK)),
    done: 0,
    paused: false,
    finished: false,
    error: null,
    file,
    opts,
  };
  uploads.value.push(s);
  runUpload(s);
}

function pauseUpload(s: UploadSession) {
  s.paused = true;
}
function resumeUpload(s: UploadSession) {
  if (!s.finished) runUpload(s);
}
function removeUpload(s: UploadSession) {
  uploads.value = uploads.value.filter((x) => x !== s);
}

export { uploads, startUpload, pauseUpload, resumeUpload, removeUpload };
export function useChunkUpload() {
  return { uploads, startUpload, pauseUpload, resumeUpload, removeUpload };
}
