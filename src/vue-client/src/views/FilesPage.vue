<template>
  <div class="files-page">
    <div class="fp-toolbar">
      <WinButton @Click="navigate(null)">全部文件</WinButton>
      <WinTextBox v-model:Text="nameFilter" Placeholder="搜索文件名" />
      <WinButton @Click="newFolderOpened">新建文件夹</WinButton>
      <WinButton @Click="baiduOpen = true">百度网盘</WinButton>
    </div>

    <div class="fp-crumb">
      <span class="fp-crumb-item" @click="navigate(null)">全部文件</span>
      <template v-if="currentFolder">
        <span class="fp-crumb-sep">/</span>
        <span class="fp-crumb-item cur">{{ currentFolder.name }}</span>
      </template>
    </div>

    <div
      class="fp-list"
      :class="{ drag: dragOver, 'is-loading': loadingFolder }"
      @dragover.prevent="onDragOver"
      @dragleave="onDragLeave"
      @drop.prevent="onDrop"
    >
      <div v-if="loadingFolder" class="fp-loading">加载中…</div>
      <div v-if="currentFolderId === null" class="fp-item baidu-root" @click="baiduOpen = true">
        <div class="fp-ico">📦</div>
        <div class="fp-name">百度网盘</div>
        <div class="fp-meta">云端存储</div>
      </div>
      <div
        v-for="f in folders"
        :key="f.id"
        class="fp-item folder"
        @click="openFolder(f)"
        @contextmenu.prevent="onContextMenu($event, f)"
      >
        <div class="fp-ico">📁</div>
        <div class="fp-name">{{ f.originalName || f.name }}</div>
        <div class="fp-meta">{{ f.childCount || 0 }} 项 · {{ f.hasPassword ? '🔒' : '公开' }}</div>
      </div>

      <div
        v-for="f in filteredFiles"
        :key="f.id"
        class="fp-item"
        @click="onItemClick(f)"
        @contextmenu.prevent="onContextMenu($event, f)"
        @mouseenter="startHover($event, f)"
        @mouseleave="stopHover"
      >
        <div class="fp-ico" v-html="iconFor(f)"></div>
        <div class="fp-name">{{ f.originalName }}</div>
        <div class="fp-meta">
          {{ fmtSize(f.size) }} · 下载 {{ f.downloadCount || 0 }}
          <span v-if="f.hasPassword">🔒</span>
          <span v-if="f.visibility === 'private'">🔐</span>
        </div>
      </div>

      <div v-if="!folders.length && !filteredFiles.length" class="fp-empty">
        暂无文件 / 文件夹
      </div>
      <div v-if="dragOver" class="fp-drop-hint">释放以上传到当前目录</div>
    </div>

    <div
      v-if="contextMenu.visible"
      class="fp-menu"
      :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
    >
      <div class="fp-menu-item" @click="onMenu('download')">下载</div>
      <div class="fp-menu-item" v-if="contextMenu.target?.isFolder" @click="onMenu('download-folder')">打包下载 (.tar)</div>
      <div class="fp-menu-item" v-if="!contextMenu.target?.isFolder" @click="onMenu('preview')">预览</div>
      <div class="fp-menu-item" v-if="!contextMenu.target?.isFolder" @click="onMenu('temp-link')">生成临时直连</div>
      <div class="fp-menu-item" v-if="!contextMenu.target?.isFolder" @click="onMenu('sha256')">校验 SHA-256</div>
      <div class="fp-menu-item" @click="onMenu('info')">详细信息</div>
      <div class="fp-menu-item" v-if="!contextMenu.target?.isFolder && isOnlyOfficeExt(contextMenu.target?.originalName || '')" @click="onMenu('onlyoffice')">OnlyOffice 编辑</div>
      <div class="fp-menu-item" v-if="contextMenu.target?.canManage" @click="onMenu('versions')">历史版本</div>
      <div class="fp-menu-item" v-if="contextMenu.target?.canManage" @click="onMenu('edit')">编辑</div>
      <div class="fp-menu-item" @click="onMenu('copy')">复制链接</div>
      <div class="fp-menu-item" @click="onMenu('encrypt')">设置/取消密码</div>
      <div class="fp-menu-item" @click="onMenu('baidu')">百度网盘</div>
      <div class="fp-menu-item danger" @click="onMenu('delete')">删除</div>
    </div>

    <div
      v-for="w in detailWindows"
      :key="w.id"
      class="fp-detail"
      :style="{ left: w.x + 'px', top: w.y + 'px' }"
      @mousedown="startDrag($event, w)"
    >
      <div class="fp-detail-head">
        <span>{{ w.target.originalName }} · 详情</span>
        <button @click="closeDetail(w)">✕</button>
      </div>
      <div class="fp-detail-body">
        <div class="fp-detail-row"><label>类型</label>{{ w.target.isFolder ? '文件夹' : '文件' }}</div>
        <div class="fp-detail-row"><label>大小</label>{{ fmtSize(w.target.size) }}</div>
        <div class="fp-detail-row"><label>可见性</label>{{ w.target.visibility }}</div>
        <div class="fp-detail-row"><label>下载数</label>{{ w.target.downloadCount || 0 }}</div>
        <div class="fp-detail-row"><label>编辑版本</label>v{{ w.target.editVersion || 1 }}</div>
        <div class="fp-detail-row"><label>创建</label>{{ fmtTime(w.target.createdAt) }}</div>
        <div class="fp-detail-row"><label>描述</label>{{ w.target.description || '—' }}</div>
        <div v-if="w.target.images && w.target.images.length" class="fp-detail-imgs">
          <img v-for="(im, i) in w.target.images" :key="i" :src="'/uploads/' + im" />
        </div>
        <div class="fp-detail-actions">
          <WinButton @Click="download(w.target)">下载</WinButton>
          <WinButton @Click="openVersions(w.target)">历史版本</WinButton>
          <WinButton @Click="baiduOpen = true">百度网盘</WinButton>
        </div>
      </div>
    </div>

    <div
      v-if="hoverPreview.target"
      class="fp-hover"
      :style="{ left: hoverPreview.x + 'px', top: hoverPreview.y + 'px' }"
    >
      <img v-if="isImage(hoverPreview.target)" :src="thumbSrc(hoverPreview.target)" />
      <span v-else>📄 {{ hoverPreview.target.originalName }}</span>
    </div>

    <div v-if="previewTarget" class="fp-preview" @click="closePreview">
      <div class="fp-preview-box" @click.stop>
        <div class="fp-preview-head">
          <span>{{ previewTarget.originalName }}</span>
          <button @click="closePreview">✕</button>
        </div>
        <div class="fp-preview-body">
          <img v-if="previewType === 'image'" :src="previewUrl" />
          <video v-else-if="previewType === 'video'" :src="previewUrl" controls style="max-width: 80vw" />
          <audio v-else-if="previewType === 'audio'" :src="previewUrl" controls />
          <iframe v-else-if="previewType === 'pdf'" :src="previewUrl" class="fp-pdf-frame"></iframe>
          <pre v-else-if="previewType === 'text'">{{ previewContent }}<span v-if="previewTruncated" class="fp-truncated">

… 内容过长，仅显示前一部分（完整内容请下载）</span></pre>
          <div v-else>该类型暂不支持在线预览,请下载查看。</div>
        </div>
      </div>
    </div>

    <div v-if="editTarget" class="fp-preview" @click="editTarget = null">
      <div class="fp-preview-box" @click.stop>
        <div class="fp-preview-head">
          <span>编辑 - {{ editTarget.originalName }}</span>
          <button @click="editTarget = null">✕</button>
        </div>
        <div class="fp-preview-body">
          <div class="fp-edit-note">
            在线编辑接口已预留(集成 OnlyOffice / 协同编辑)。当前仅展示内容:
          </div>
          <pre>{{ editContent }}</pre>
        </div>
      </div>
    </div>

    <WinContentDialog :IsOpen="!!pendingFolder" @Close="pendingFolder = null" Title="输入文件夹密码" CloseButtonText="取消">
      <WinPasswordBox v-model:Password="folderPwd" Placeholder="该文件夹已加密" @keyup.enter="confirmFolderPwd" />
      <WinButton @Click="confirmFolderPwd">确定</WinButton>
    </WinContentDialog>

    <WinContentDialog :IsOpen="newFolderOpen" @Close="newFolderOpen = false" Title="新建文件夹" CloseButtonText="取消">
      <label>名称</label>
      <WinTextBox v-model:Text="newFolderName" Placeholder="文件夹名称" />
      <label>访问密码(可选)</label>
      <WinPasswordBox v-model:Password="newFolderPwd" Placeholder="留空则不加密" />
      <WinButton @Click="createFolder">创建</WinButton>
    </WinContentDialog>

    <WinContentDialog :IsOpen="confirmDelete.open" @Close="confirmDelete.open = false" Title="删除确认" CloseButtonText="取消">
      <p>确认删除「{{ confirmDelete.target?.originalName || confirmDelete.target?.name }}」?</p>
      <WinButton @Click="doDelete">删除</WinButton>
    </WinContentDialog>

    <WinContentDialog :IsOpen="!!shaDialog" @Close="shaDialog = null" Title="SHA-256 校验" CloseButtonText="关闭">
      <div class="fp-sha" v-if="shaDialog">
        <div class="fp-sha-name">{{ shaDialog.name }}</div>
        <code class="fp-sha-hash">{{ shaDialog.hash || '计算中…' }}</code>
        <WinButton Style="Accent" v-if="shaDialog.hash" @Click="copySha">复制校验值</WinButton>
      </div>
    </WinContentDialog>

    <WinContentDialog :IsOpen="!!linkDialog" @Close="linkDialog = null" Title="临时直连" CloseButtonText="关闭">
      <div class="fp-sha" v-if="linkDialog">
        <WinInfoBar
          :Message="`有效期至 ${fmtTime(linkDialog.expiresAt)}（一次性使用）`"
          Severity="Warning"
        />
        <code class="fp-sha-hash">{{ linkDialog.url }}</code>
        <div class="fp-link-actions">
          <WinButton Style="Accent" @Click="copyTempLink">复制直连</WinButton>
          <WinButton @Click="openLink">打开</WinButton>
        </div>
      </div>
    </WinContentDialog>

    <UploadPanel :open="uploadOpen" @close="uploadOpen = false" />
    <BaiduPanel :open="baiduOpen" @close="baiduOpen = false" />
    <VersionsPanel :target="versionTarget" @close="versionTarget = null" />
    <OnlyOfficeWindow
      v-if="ooTarget"
      :file="ooTarget"
      :open="!!ooTarget"
      @close="ooTarget = null"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { get, post, del, getToken } from '../api/client';
import UploadPanel from '../components/files/UploadPanel.vue';
import BaiduPanel from '../components/files/BaiduPanel.vue';
import VersionsPanel from '../components/files/VersionsPanel.vue';
import OnlyOfficeWindow from '../components/OnlyOfficeWindow.vue';
import { isOnlyOfficeExt } from '../lib/onlyOffice';
import { startUpload as startChunkUpload } from '../composables/useChunkUpload';
import { useToast } from '../composables/useToast';

const { show: toastShow } = useToast();
function notify(msg: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') {
  toastShow('', msg, { type });
}

const route = useRoute();

const currentFolderId = ref<string | null>(null);
const currentFolder = ref<any>(null);
const folders = ref<any[]>([]);
const files = ref<any[]>([]);
const nameFilter = ref('');

const contextMenu = ref({ visible: false, x: 0, y: 0, target: null as any });
const detailWindows = ref<any[]>([]);
const hoverPreview = ref({ target: null as any, x: 0, y: 0, timer: null as any });

const previewTarget = ref<any>(null);
const previewType = ref('');
const previewContent = ref('');
const previewUrl = ref('');
const previewTruncated = ref(false);

const editTarget = ref<any>(null);
const editContent = ref('');

const pendingFolder = ref<any>(null);
const folderPwd = ref('');

const newFolderOpen = ref(false);
const newFolderName = ref('');
const newFolderPwd = ref('');

const confirmDelete = ref({ open: false, target: null as any });

const uploadOpen = ref(false);
const baiduOpen = ref(false);
const versionTarget = ref<any>(null);

const dragOver = ref(false);
function onDragOver() {
  dragOver.value = true;
}
function onDragLeave(e: DragEvent) {
  if (e.currentTarget === e.target) dragOver.value = false;
}
function onDrop(e: DragEvent) {
  dragOver.value = false;
  const fs = e.dataTransfer?.files ? Array.from(e.dataTransfer.files as FileList) : [];
  for (const f of fs) {
    startChunkUpload(f, {
      password: undefined,
      expiresIn: '7d',
      visibility: 'public',
    });
  }
}

function showToast(m: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') {
  notify(m, type);
}

const filteredFiles = computed(() =>
  files.value.filter((f) =>
    (f.originalName || '').toLowerCase().includes(nameFilter.value.toLowerCase()),
  ),
);

const loadingFolder = ref(false);
let loadSeq = 0;

async function load() {
  const pid = currentFolderId.value || '';
  const seq = ++loadSeq;
  loadingFolder.value = true;
  try {
    const fi = await get<any[]>(`/files?parentId=${encodeURIComponent(pid)}&pageSize=200`);
    if (seq !== loadSeq) return;
    const all = fi || [];
    folders.value = all.filter((x) => x.isFolder);
    files.value = all.filter((x) => !x.isFolder);
  } catch {
    if (seq === loadSeq) {
      folders.value = [];
      files.value = [];
    }
  } finally {
    if (seq === loadSeq) loadingFolder.value = false;
  }
}

function navigate(id: string | null) {
  currentFolderId.value = id;
  currentFolder.value = id ? currentFolder.value : null;
  contextMenu.value.visible = false;
  load();
}
async function openFolder(f: any) {
  if (f.hasPassword) {
    pendingFolder.value = f;
    folderPwd.value = '';
  } else {
    currentFolder.value = f;
    navigate(f.id);
  }
}

function onItemClick(f: any) {
  if (f.isFolder) openFolder(f);
  else preview(f);
}

function onContextMenu(e: MouseEvent, t: any) {
  contextMenu.value = { visible: true, x: e.clientX, y: e.clientY, target: t };
}
function closeMenu() {
  contextMenu.value.visible = false;
}
window.addEventListener('click', closeMenu);
onUnmounted(() => window.removeEventListener('click', closeMenu));

function openDetail(t: any) {
  closeMenu();
  const id = Date.now() + Math.random();
  detailWindows.value.push({ id, x: 120 + (detailWindows.value.length % 5) * 30, y: 80 + (detailWindows.value.length % 5) * 30, target: t });
}
function closeDetail(w: any) {
  detailWindows.value = detailWindows.value.filter((x) => x !== w);
}
function startDrag(e: MouseEvent, w: any) {
  const sx = e.clientX - w.x;
  const sy = e.clientY - w.y;
  function move(ev: MouseEvent) {
    w.x = ev.clientX - sx;
    w.y = ev.clientY - sy;
  }
  function up() {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  }
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

const FT_ICO: Array<[RegExp, string]> = [
  [/\.c$/, 'c'],
  [/\.cpp$|\.cc$|\.cxx$/, 'cpp'],
  [/\.(cs)$/, 'csharp'],
  [/\.(css)$/, 'css'],
  [/\.(go)$/, 'go'],
  [/\.(html?|htm)$/, 'html'],
  [/\.(jade|pug)$/, 'jade'],
  [/\.(java)$/, 'java'],
  [/\.(js|mjs|cjs)$/, 'javascript'],
  [/\.(json)$/, 'json'],
  [/\.(less)$/, 'less'],
  [/\.(md|markdown)$/, 'markdown'],
  [/\.(php)$/, 'php'],
  [/\.(ps1|psm1|psd1)$/, 'powershell'],
  [/\.(py|pyw)$/, 'python'],
  [/\.(jsx|tsx)$/, 'react'],
  [/\.(rb)$/, 'ruby'],
  [/\.(sass|scss)$/, 'sass'],
  [/\.(sh|bash)$/, 'shell'],
  [/\.(sql)$/, 'sql'],
  [/\.(ts|mts|cts)$/, 'typescript'],
  [/\.(vue)$/, 'vue'],
  [/\.(xml|svg)$/, 'xml'],
  [/\.(ya?ml)$/, 'yaml'],
  [/\.(conf|config|ini|cfg|toml|properties)$/, 'config'],
  [/^bower\.json$|\.bowerrc$/, 'bower'],
];

function iconFor(f: any) {
  const n = (f.originalName || '').toLowerCase();
  if (n.match(/\.(png|jpg|jpeg|gif|webp|bmp)$/)) {
    return `<img class="ft-ico" src="/icons/filetype/default.ico" alt="" draggable="false" />`;
  }
  for (const [re, name] of FT_ICO) {
    if (re.test(n)) return `<img class="ft-ico" src="/icons/filetype/${name}.ico" alt="" draggable="false" />`;
  }
  return `<img class="ft-ico" src="/icons/filetype/default.ico" alt="" draggable="false" />`;
}
function isImage(f: any) {
  return (f.originalName || '').toLowerCase().match(/\.(png|jpg|jpeg|gif|webp|bmp)$/);
}
function thumbSrc(f: any) {
  return `/api/v1/files/stream/${f.id}?t=${encodeURIComponent(getToken())}`;
}
function streamUrl(f: any, password?: string) {
  let u = `/api/v1/files/stream/${f.id}?t=${encodeURIComponent(getToken())}`;
  if (password) u += `&password=${encodeURIComponent(password)}`;
  return u;
}
function fmtSize(s: number) {
  if (!s) return '—';
  if (s < 1024) return s + ' B';
  if (s < 1024 * 1024) return (s / 1024).toFixed(1) + ' KB';
  return (s / 1024 / 1024).toFixed(2) + ' MB';
}
function fmtTime(s: string) {
  return s ? new Date(s).toLocaleString('zh-CN') : '—';
}

async function download(f: any) {
  closeMenu();
  if (f.isFolder) {
    await downloadFolder(f);
    return;
  }
  const body: any = {};
  if (f.hasPassword) {
    const p = prompt('请输入访问密码');
    if (!p) return;
    body.password = p;
  }
  const r: any = await post(`/files/${f.id}/download`, body).catch(() => null);
  if (!r || !r.url) {
    showToast('获取下载链接失败');
    return;
  }
  try {
    const resp = await fetch(r.url);
    const blob = await resp.blob();
    saveBlob(blob, f.originalName || 'download');
  } catch {
    const a = document.createElement('a');
    a.href = r.url;
    a.download = f.originalName || 'download';
    a.click();
  }
}

function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function downloadFolder(f: any) {
  showToast('正在打包，稍候将自动下载…');
  try {
    let url = `/api/v1/files/${f.id}/download-folder`;
    if (f.hasPassword) {
      const p = prompt('该文件夹已加密, 请输入访问密码');
      if (!p) return;
      url += `?password=${encodeURIComponent(p)}`;
    }
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!resp.ok) {
      const j = await resp.json().catch(() => ({}));
      throw new Error(j.message || `HTTP ${resp.status}`);
    }
    const blob = await resp.blob();
    saveBlob(blob, `${(f.originalName || 'folder').replace(/[/\\]/g, '_')}.tar`);
    showToast('打包完成', 'success');
  } catch (e: any) {
    showToast(e?.message || '打包下载失败', 'error');
  }
}

const shaDialog = ref<{ name: string; hash: string } | null>(null);

async function checkSha256(f: any) {
  shaDialog.value = { name: f.originalName || f.name || '', hash: '' };
  const r: any = await get(`/files/${f.id}/sha256`).catch((e: any) => ({ error: e?.message }));
  if (shaDialog.value && r && r.sha256 !== undefined) {
    shaDialog.value.hash = r.sha256 || '(无)';
  } else if (shaDialog.value) {
    showToast(r?.error || '获取校验值失败', 'error');
    shaDialog.value = null;
  }
}

function copySha() {
  if (shaDialog.value?.hash) {
    navigator.clipboard?.writeText(shaDialog.value.hash);
    showToast('已复制 SHA-256', 'success');
  }
}

const linkDialog = ref<{ url: string; expiresAt: string } | null>(null);

async function makeTempLink(f: any) {
  const body: any = {};
  if (f.hasPassword) {
    const p = prompt('该文件已加密, 请输入访问密码（将包含在直连中）');
    if (!p) return;
    body.password = p;
  }
  const r: any = await post(`/files/${f.id}/download-token`, body).catch((e: any) => ({ error: e?.message }));
  if (!r || !r.token) {
    showToast(r?.error || '生成直连失败', 'error');
    return;
  }
  const url = `${location.origin}/api/v1/files/download/${r.token}`;
  linkDialog.value = { url, expiresAt: r.expiresAt };
}

function copyTempLink() {
  if (linkDialog.value) {
    navigator.clipboard?.writeText(linkDialog.value.url);
    showToast('已复制直连', 'success');
  }
}

function openLink() {
  if (linkDialog.value) window.open(linkDialog.value.url, '_blank');
}

function startHover(e: MouseEvent, f: any) {
  stopHover();
  if (!isImage(f)) return;
  hoverPreview.value.timer = setTimeout(() => {
    const w = 260;
    hoverPreview.value = {
      target: f,
      x: Math.min(e.clientX + 12, window.innerWidth - w - 12),
      y: Math.min(e.clientY + 12, window.innerHeight - 200),
      timer: null,
    };
  }, 500);
}
function stopHover() {
  if (hoverPreview.value.timer) clearTimeout(hoverPreview.value.timer);
  hoverPreview.value.target = null;
}

async function preview(f: any, password?: string) {
  closeMenu();
  if (f.isFolder) {
    if (f.hasPassword) {
      pendingFolder.value = f;
      folderPwd.value = '';
    } else openFolder(f);
    return;
  }
  previewTarget.value = f;
  previewContent.value = '';
  previewTruncated.value = false;
  const r: any = await get(`/files/${f.id}/preview${password ? `?password=${encodeURIComponent(password)}` : ''}`).catch(async (e: any) => {
    if (e?.code === 403 && /密码/.test(e?.message || '')) {
      const p = prompt('该文件已加密, 请输入访问密码');
      if (p) return await preview(f, p);
    }
    return { error: e?.message || '预览失败' };
  });
  if (r && r.error !== undefined && r.type === undefined) {
    previewTarget.value = null;
    showToast(r.error, 'error');
    return;
  }
  const kind = r?.type || 'binary';
  if (kind === 'text' || kind === 'markdown' || kind === 'json') {
    previewType.value = 'text';
    previewContent.value = r.content || '(空)';
    previewTruncated.value = !!r.truncated;
  } else if (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf' || kind === 'hls') {
    previewType.value = kind === 'hls' ? 'video' : kind;
    previewUrl.value = streamUrl(f, password);
  } else {
    previewType.value = 'other';
  }
}
function closePreview() {
  previewTarget.value = null;
  previewUrl.value = '';
}
async function previewFolderPassword() {
  if (!pendingFolder.value) return;
  const r: any = await post(`/folders/${pendingFolder.value.id}/unlock`, { password: folderPwd.value }).catch(() => null);
  if (r && r.ok) {
    currentFolder.value = pendingFolder.value;
    navigate(pendingFolder.value.id);
  } else {
    showToast('密码错误');
  }
  pendingFolder.value = null;
}
function confirmFolderPwd() {
  previewFolderPassword();
}

async function editFile(f: any) {
  closeMenu();
  editTarget.value = f;
  const r: any = await get(`/files/${f.id}/content`).catch(() => ({ content: '' }));
  editContent.value = r.content || '';
}
function copyLink(f: any) {
  closeMenu();
  const link = location.origin + '/files/' + f.id;
  navigator.clipboard?.writeText(link);
  showToast('链接已复制: ' + link);
}
async function encryptItem(f: any) {
  closeMenu();
  const p = prompt(f.hasPassword ? '设置新密码(留空则取消密码)' : '设置访问密码');
  if (p === null) return;
  await post(`/files/${f.id}/password`, { password: p || '' }).catch(() => null);
  showToast('已更新密码设置');
  load();
}
function onMenu(action: string) {
  const t = contextMenu.value.target;
  if (!t) return;
  if (action === 'download') download(t);
  else if (action === 'download-folder') downloadFolder(t);
  else if (action === 'temp-link') makeTempLink(t);
  else if (action === 'sha256') checkSha256(t);
  else if (action === 'preview') preview(t);
  else if (action === 'onlyoffice') openOnlyOffice(t);
  else if (action === 'info') openDetail(t);
  else if (action === 'versions') openVersions(t);
  else if (action === 'edit') editFile(t);
  else if (action === 'copy') copyLink(t);
  else if (action === 'encrypt') encryptItem(t);
  else if (action === 'baidu') baiduOpen.value = true;
  else if (action === 'delete') confirmDelete.value = { open: true, target: t };
}
function openVersions(t: any) {
  closeMenu();
  versionTarget.value = t;
}

const ooTarget = ref<any>(null);
function openOnlyOffice(t: any) {
  closeMenu();
  ooTarget.value = t;
}

function newFolderOpened() {
  newFolderName.value = '';
  newFolderPwd.value = '';
  newFolderOpen.value = true;
}
async function createFolder() {
  if (!newFolderName.value) return;
  await post('/folders', {
    name: newFolderName.value,
    parentId: currentFolderId.value || undefined,
    password: newFolderPwd.value || undefined,
  }).catch(() => null);
  newFolderOpen.value = false;
  load();
}
function doDelete() {
  const t = confirmDelete.value.target;
  confirmDelete.value.open = false;
  if (!t) return;
  const path = t.isFolder ? `/folders/${t.id}` : `/files/${t.id}`;
  del(path).then(() => {
    showToast('已删除');
    load();
  });
}

const router = useRouter();
function handleAction() {
  const a = route.query.action;
  if (a === 'upload') uploadOpen.value = true;
  else if (a === 'baidu') baiduOpen.value = true;
  else if (a === 'newfolder') newFolderOpened();
  if (a) router.replace({ query: {} });
}
watch(() => route.query.action, handleAction);
onMounted(() => {
  load();
  handleAction();
});
</script>

<style scoped>
.files-page {
  padding: 16px;
  position: relative;
}
.fp-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 12px;
}
.fp-toolbar :deep(input) {
  width: 200px;
}
.fp-crumb {
  font-size: 13px;
  margin-bottom: 12px;
}
.fp-crumb-item {
  cursor: pointer;
  color: var(--accent);
}
.fp-crumb-item.cur {
  color: inherit;
  cursor: default;
}
.fp-crumb-sep {
  margin: 0 6px;
  opacity: 0.5;
}
.fp-list.is-loading {
  opacity: 0.55;
  pointer-events: none;
}
.fp-pdf-frame {
  width: min(860px, 82vw);
  height: min(680px, 76vh);
  border: none;
  background: #fff;
}
.fp-truncated {
  color: var(--text-secondary);
  font-size: 12px;
}
.fp-sha {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 380px;
  max-width: 560px;
}
.fp-sha-name {
  font-weight: 600;
  font-size: 14px;
}
.fp-sha-hash {
  font-family: Consolas, monospace;
  font-size: 12px;
  background: var(--subtle-secondary);
  border-radius: 6px;
  padding: 10px;
  word-break: break-all;
  user-select: all;
}
.fp-link-actions {
  display: flex;
  gap: 10px;
}
.fp-loading {
  position: absolute;
  top: 10px;
  right: 14px;
  font-size: 12px;
  color: var(--text-secondary);
}
.fp-list {
  position: relative;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 12px;
}
.fp-item {
  border: 1px solid var(--card-stroke);
  border-radius: 8px;
  padding: 12px;
  cursor: pointer;
  background: var(--card-bg, var(--accent-text));
  transition: box-shadow 0.15s;
}
.fp-item:hover {
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.12);
}
.fp-ico {
  font-size: 28px;
  text-align: center;
}
.fp-ico :deep(.ft-ico) {
  width: 28px;
  height: 28px;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
}
.fp-name {
  font-size: 13px;
  margin-top: 6px;
  word-break: break-all;
}
.fp-meta {
  font-size: 11px;
  opacity: 0.6;
  margin-top: 4px;
}
.fp-empty {
  grid-column: 1 / -1;
  text-align: center;
  opacity: 0.5;
  padding: 40px;
}
.fp-item.baidu-root {
  border-color: var(--SystemFillColorSuccessBrush);
  background: linear-gradient(135deg, color-mix(in srgb, var(--SystemFillColorSuccessBrush) 16%, transparent), var(--card-bg));
}
.fp-item.baidu-root .fp-ico {
  filter: drop-shadow(0 0 4px var(--SystemFillColorSuccessBrush));
}
.fp-list.drag {
  outline: 2px dashed var(--accent);
  outline-offset: 4px;
  border-radius: 8px;
}
.fp-drop-hint {
  grid-column: 1 / -1;
  text-align: center;
  padding: 16px;
  color: var(--accent);
  font-size: 14px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-radius: 8px;
}
.fp-menu {
  position: fixed;
  background: var(--card-bg, var(--accent-text));
  border: 1px solid var(--flyout-border);
  border-radius: 6px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2);
  z-index: 300;
  min-width: 140px;
}
.fp-menu-item {
  padding: 8px 14px;
  font-size: 13px;
  cursor: pointer;
}
.fp-menu-item:hover {
  background: var(--subtle-secondary);
}
.fp-menu-item.danger {
  color: var(--SystemFillColorCriticalBrush);
}
.fp-detail {
  position: fixed;
  width: 280px;
  background: var(--card-bg, var(--accent-text));
  border: 1px solid var(--flyout-border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  z-index: 250;
}
.fp-detail-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  background: var(--accent);
  color: var(--accent-text);
  border-radius: 8px 8px 0 0;
  cursor: move;
  font-size: 13px;
}
.fp-detail-head button {
  background: none;
  border: none;
  color: var(--accent-text);
  cursor: pointer;
}
.fp-detail-body {
  padding: 10px;
  font-size: 12px;
}
.fp-detail-row {
  display: flex;
  gap: 8px;
  padding: 3px 0;
}
.fp-detail-row label {
  width: 64px;
  opacity: 0.6;
}
.fp-detail-imgs img {
  width: 100%;
  margin-top: 6px;
  border-radius: 4px;
}
.fp-detail-actions {
  display: flex;
  gap: 6px;
  margin-top: 10px;
}
.fp-hover {
  position: fixed;
  width: 260px;
  background: #000;
  border-radius: 6px;
  padding: 6px;
  z-index: 280;
  pointer-events: none;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
}
.fp-hover img {
  width: 100%;
  display: block;
}
.fp-preview {
  position: fixed;
  inset: 0;
  background: var(--dialog-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 400;
}
.fp-preview-box {
  background: var(--card-bg, var(--accent-text));
  border-radius: 10px;
  width: 90vw;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.fp-preview-head {
  display: flex;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--divider-stroke);
  font-size: 14px;
}
.fp-preview-head button {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 16px;
}
.fp-preview-body {
  padding: 14px;
  overflow: auto;
  display: flex;
  justify-content: center;
}
.fp-preview-body img {
  max-width: 100%;
}
.fp-preview-body pre {
  white-space: pre-wrap;
  font-size: 12px;
  width: 100%;
}
.fp-edit-note {
  font-size: 12px;
  opacity: 0.7;
  margin-bottom: 8px;
}
</style>
