<template>
  <WinContentDialog :IsOpen="open" @close="onClose" Title="上传文件" CloseButtonText="关闭">
    <div class="up-form">
      <div
        class="up-drop"
        @dragover.prevent
        @drop.prevent="onDrop"
        @click="pickFile"
      >
        点击选择，或将文件拖拽到此处
      </div>
      <div class="up-pick-row">
        <WinButton @Click="pickFile">选择文件</WinButton>
        <WinButton @Click="pickFolder">选择文件夹</WinButton>
      </div>
      <input ref="fileEl" type="file" multiple class="up-hidden" @change="onPick" />
      <input ref="folderEl" type="file" webkitdirectory multiple class="up-hidden" @change="onFolderPick" />

      <div v-if="pending.length" class="up-pending">
        <div v-for="(f, i) in pending" :key="i" class="up-pending-item">
          <span>{{ f.name }} · {{ fmt(f.size) }}</span>
          <button @click.stop="pending.splice(i, 1)">✕</button>
        </div>
      </div>

      <label>访问密码(可选)</label>
      <WinPasswordBox v-model:Password="opts.pwd" Placeholder="留空则不加密" />

      <label>有效期</label>
      <WinComboBox :ItemsSource="expiryOpts" SelectedValuePath="v" DisplayMemberPath="l" v-model:SelectedValue="opts.expiry" />

      <label>可见性</label>
      <WinComboBox :ItemsSource="visOpts" SelectedValuePath="v" DisplayMemberPath="l" v-model:SelectedValue="opts.visibility" />

      <label>描述(可选)</label>
      <WinTextBox v-model:Text="opts.desc" Placeholder="文件描述" />

      <label>介绍图(可选,最多 9 张)</label>
      <div class="up-pick-row">
        <WinButton @Click="pickIntro">选择介绍图</WinButton>
      </div>
      <input ref="introEl" type="file" accept="image/*" multiple class="up-hidden" @change="onIntroPick" />
      <div v-if="introImages.length" class="up-intro">
        <div v-for="(img, i) in introImages" :key="i" class="up-intro-item">
          <img :src="img.preview" alt="" />
          <button @click.stop="introImages.splice(i, 1)">✕</button>
        </div>
      </div>

      <WinButton @Click="submit" :IsEnabled="pending.length > 0">开始上传 ({{ pending.length }})</WinButton>
    </div>
  </WinContentDialog>

  <div v-if="!open && uploads.length" class="up-progress">
    <div class="up-progress-head">
      <span>上传进度 ({{ uploads.filter((u) => !u.finished).length }} 进行中)</span>
      <WinButton @Click="clearFinished">清除已完成</WinButton>
    </div>
    <div v-for="u in uploads" :key="u.id" class="up-row">
      <div class="up-name">{{ u.name }}</div>
      <div class="up-bar"><div class="up-bar-in" :style="{ width: pct(u) + '%' }"></div></div>
      <div class="up-meta">
        {{ pct(u) }}%
        <span v-if="u.error" class="up-err">⚠ {{ u.error }}</span>
        <span v-else-if="u.finished">完成</span>
        <span v-else-if="u.paused">已暂停</span>
        <span v-else>上传中</span>
      </div>
      <div class="up-actions">
        <WinButton v-if="!u.finished && !u.paused" @Click="pauseUpload(u)">暂停</WinButton>
        <WinButton v-if="!u.finished && u.paused" @Click="resumeUpload(u)">续传</WinButton>
        <WinButton @Click="removeUpload(u)">移除</WinButton>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useChunkUpload } from '../../composables/useChunkUpload';
import { useToast } from '../../composables/useToast';

const { show: toastShow } = useToast();

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const { uploads, startUpload, pauseUpload, resumeUpload, removeUpload } = useChunkUpload();

const fileEl = ref<HTMLInputElement | null>(null);
const folderEl = ref<HTMLInputElement | null>(null);
const introEl = ref<HTMLInputElement | null>(null);
const pending = ref<File[]>([]);
const introImages = ref<{ file: File; preview: string }[]>([]);
const opts = ref({ pwd: '', expiry: '7d', visibility: 'public', desc: '' });
const expiryOpts = [
  { v: '1h', l: '1 小时' },
  { v: '1d', l: '1 天' },
  { v: '7d', l: '7 天' },
  { v: '30d', l: '30 天' },
  { v: 'forever', l: '永久' },
];
const visOpts = [
  { v: 'public', l: '公开' },
  { v: 'login', l: '登录可见' },
  { v: 'private', l: '私有' },
];

function pickFile() {
  fileEl.value?.click();
}
function pickFolder() {
  folderEl.value?.click();
}
function onPick(e: any) {
  const fs = e.target.files ? Array.from(e.target.files as FileList) : [];
  pending.value.push(...fs);
  e.target.value = '';
}
function onFolderPick(e: any) {
  const fs = e.target.files ? Array.from(e.target.files as FileList) : [];
  pending.value.push(...fs);
  e.target.value = '';
}
function pickIntro() {
  introEl.value?.click();
}
function onIntroPick(e: any) {
  const fs = e.target.files ? Array.from(e.target.files as FileList) : [];
  for (const f of fs) {
    if (introImages.value.length >= 9) break;
    introImages.value.push({ file: f, preview: URL.createObjectURL(f) });
  }
  e.target.value = '';
}
function onDrop(e: any) {
  const fs = e.dataTransfer?.files ? Array.from(e.dataTransfer.files as FileList) : [];
  if (fs.length) pending.value.push(...fs);
}
async function submit() {
  if (!pending.value.length) return;
  const count = pending.value.length;
  const images: string[] = [];
  for (const it of introImages.value) {
    images.push(await fileToDataUrl(it.file));
  }
  for (const f of pending.value) {
    startUpload(f, {
      password: opts.value.pwd || undefined,
      expiresIn: opts.value.expiry,
      visibility: opts.value.visibility,
      description: opts.value.desc || undefined,
      images: images.length ? images : undefined,
    });
  }
  introImages.value.forEach((it) => URL.revokeObjectURL(it.preview));
  pending.value = [];
  introImages.value = [];
  opts.value = { pwd: '', expiry: '7d', visibility: 'public', desc: '' };
  toastShow('', `已加入 ${count} 个文件到上传队列`, { type: 'success' });
  emit('close');
}
function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}
function pct(u: any) {
  return Math.floor((u.done / u.total) * 100);
}
function fmt(s: number) {
  return (s / 1024 / 1024).toFixed(2) + ' MB';
}
function clearFinished() {
  uploads.value = uploads.value.filter((u) => !u.finished);
}
function onClose() {
  emit('close');
}
</script>

<style scoped>
.up-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 380px;
  position: relative;
  z-index: 1;
  pointer-events: auto;
}
.up-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
  pointer-events: none;
}
.up-form label {
  font-size: 12px;
  opacity: 0.7;
}
.up-drop {
  border: 2px dashed var(--card-stroke);
  border-radius: 8px;
  padding: 24px;
  text-align: center;
  cursor: pointer;
  color: var(--text-secondary);
  font-size: 13px;
  transition: background 0.15s, border-color 0.15s;
}
.up-drop:hover {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
}
.up-pick-row {
  display: flex;
  gap: 8px;
}
.up-pending {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 140px;
  overflow: auto;
}
.up-pending-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  background: var(--subtle-secondary);
  padding: 4px 8px;
  border-radius: 4px;
}
.up-pending-item button {
  background: none;
  border: none;
  cursor: pointer;
  color: var(--SystemFillColorCriticalBrush);
}
.up-progress {
  position: fixed;
  right: 16px;
  bottom: 16px;
  width: 420px;
  max-height: 60vh;
  overflow: auto;
  background: var(--card-bg, #fff);
  border: 1px solid var(--flyout-border);
  border-radius: 8px;
  padding: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  z-index: 200;
}
.up-progress-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  font-size: 13px;
}
.up-row {
  border-top: 1px solid var(--divider-stroke);
  padding: 8px 0;
}
.up-name {
  font-size: 12px;
  margin-bottom: 4px;
  word-break: break-all;
}
.up-bar {
  height: 6px;
  background: var(--divider-stroke);
  border-radius: 3px;
  overflow: hidden;
}
.up-bar-in {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
.up-meta {
  font-size: 11px;
  margin: 4px 0;
  opacity: 0.8;
}
.up-err {
  color: var(--SystemFillColorCriticalBrush);
}
.up-actions {
  display: flex;
  gap: 6px;
}
.up-intro {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.up-intro-item {
  position: relative;
  width: 72px;
  height: 72px;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid var(--card-stroke);
}
.up-intro-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.up-intro-item button {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  line-height: 16px;
  text-align: center;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  cursor: pointer;
}
</style>
