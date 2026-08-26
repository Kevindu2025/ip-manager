<template>
  <div v-if="open" class="baidu-view">
    <div class="bv-head">
      <div class="bv-title">📦 百度网盘</div>
      <div class="bv-head-actions">
        <span v-if="status && status.connected" class="bv-user">{{ status.username }} · 已连接</span>
        <button class="bv-close" type="button" @click="onClose">✕</button>
      </div>
    </div>

    <div class="bv-body">
      <div v-if="!status || !status.connected" class="baidu-conn">
        <p>未连接到百度网盘。请扫码或在客户端手动填入 Cookie。</p>
        <div class="baidu-qr">
          <img v-if="qrSrc()" :src="qrSrc()" alt="qr" width="180" height="180" />
          <WinButton v-else @Click="startQr()">显示二维码</WinButton>
        </div>
        <div class="baidu-manual">
          <WinTextBox v-model:Text="manual" Placeholder="BDUSS=...; STOKEN=..." />
          <WinButton @Click="connectManual()">手动连接</WinButton>
        </div>
      </div>

      <div v-else class="baidu-ok">
        <div class="baidu-nav">
          <WinButton @Click="upDir()">上级</WinButton>
          <span class="baidu-path">{{ panDirs[panDirs.length - 1] }}</span>
          <WinButton @Click="disconnect()">断开</WinButton>
        </div>
        <div class="baidu-list">
          <div v-for="f in list.list" :key="f.path" class="baidu-card" :class="{ dir: f.isdir }">
            <div class="bc-ico" @click="f.isdir && enterDir(f.path)">{{ f.isdir ? '📁' : iconFor(f) }}</div>
            <div class="bc-name" :title="f.name" @click="f.isdir && enterDir(f.path)">{{ f.name }}</div>
            <div class="bc-acts">
              <button v-if="f.isdir" type="button" @click="enterDir(f.path)">进入</button>
              <button v-else type="button" @click="doDownload(f)">下载</button>
              <button v-if="!f.isdir" type="button" @click="doShare(f.path)">分享</button>
            </div>
          </div>
          <div v-if="!list.list.length" class="baidu-empty">该目录为空</div>
        </div>

        <div class="baidu-shares">
          <h4>已创建的分享</h4>
          <div v-for="s in shares" :key="s.shareid" class="baidu-share">
            <a :href="s.link" target="_blank">{{ s.link }}</a>
            <span v-if="s.pwd"> 提取码: {{ s.pwd }}</span>
            <WinButton @Click="delShare(s.shareid)">删除</WinButton>
          </div>
          <div v-if="!shares.length" class="baidu-empty">暂无分享</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { watch, onUnmounted } from 'vue';
import { useBaidu } from '../../composables/useBaidu';
import { useToast } from '../../composables/useToast';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const { show } = useToast();
const {
  status,
  qr,
  list,
  shares,
  panDirs,
  manual,
  init,
  startQr,
  connectManual,
  disconnect,
  enterDir,
  upDir,
  share,
  delShare,
  qrSrc,
  stopPoll,
} = useBaidu();

function iconFor(f: any) {
  const n = (f.name || '').toLowerCase();
  if (n.match(/\.(png|jpg|jpeg|gif|webp|bmp)$/)) return '🖼️';
  if (n.match(/\.(mp4|webm|mov|mkv)$/)) return '🎬';
  if (n.match(/\.(mp3|wav|ogg|flac)$/)) return '🎵';
  if (n.match(/\.(txt|md|json|js|ts|vue|py|go|java|log)$/)) return '📝';
  return '📄';
}

// Async download: ask the server to resolve the (slow) Baidu dlink in the
// background, poll until ready, then start the actual streamed download so the
// UI never blocks on the parse step.
async function doDownload(f: any) {
  if (f.isdir) {
    show('提示', '文件夹暂不支持下载', { type: 'info' });
    return;
  }
  const token = localStorage.getItem('ipm_token') || '';
  show('准备下载', '正在解析「' + f.name + '」,请稍候…', { type: 'info' });
  const prep: any = await post('/baidupan/download-prepare', { path: f.path }).catch(() => ({ taskId: null, error: '创建下载任务失败' }));
  if (!prep || !prep.taskId) {
    show('下载失败', prep?.error || '创建下载任务失败', { type: 'error' });
    return;
  }
  const taskId = prep.taskId;
  const timer = window.setInterval(async () => {
    const st: any = await get('/baidupan/download-prepare/status?taskId=' + encodeURIComponent(taskId)).catch(() => ({ status: 'error' }));
    if (st.status === 'ready') {
      window.clearInterval(timer);
      const a = document.createElement('a');
      a.href =
        '/api/v1/baidupan/download?path=' +
        encodeURIComponent(f.path) +
        '&t=' +
        encodeURIComponent(token) +
        '&taskId=' +
        encodeURIComponent(taskId);
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      show('开始下载', f.name, { type: 'success' });
    } else if (st.status === 'error') {
      window.clearInterval(timer);
      show('下载失败', st.error || '解析失败', { type: 'error' });
    }
  }, 1000);
}

watch(
  () => props.open,
  (v) => {
    if (v) init();
    else stopPoll();
  },
);
onUnmounted(() => stopPoll());

async function doShare(path: string) {
  const r: any = await share(path);
  show('分享成功', (r.link || '') + (r.pwd ? ' 提取码: ' + r.pwd : ''), { type: 'success' });
}

function onClose() {
  stopPoll();
  emit('close');
}
</script>

<style scoped>
.baidu-view {
  position: fixed;
  inset: 0;
  z-index: 350;
  background: var(--dialog-overlay, rgba(0, 0, 0, 0.4));
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 32px 16px;
}
.bv-head {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 18px;
  background: var(--accent);
  color: var(--accent-text);
}
.bv-title {
  font-weight: 600;
  font-size: 15px;
}
.bv-head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}
.bv-user {
  font-size: 12px;
}
.bv-close {
  background: none;
  border: none;
  color: var(--accent-text);
  font-size: 16px;
  cursor: pointer;
}
.bv-body {
  margin-top: 56px;
  width: 100%;
  max-width: 920px;
  max-height: calc(100vh - 120px);
  overflow: auto;
  background: var(--card-bg, #fff);
  color: var(--text-primary, #1b1b1b);
  border-radius: 8px;
  padding: 16px;
}
.baidu-qr {
  display: flex;
  justify-content: center;
  margin: 12px 0;
}
.baidu-manual {
  display: flex;
  gap: 8px;
  align-items: center;
}
.baidu-nav {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 12px;
}
.baidu-path {
  font-size: 12px;
  opacity: 0.7;
}
.baidu-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  max-height: 360px;
  overflow: auto;
  padding: 4px;
}
.baidu-card {
  border: 1px solid var(--card-stroke);
  border-radius: 8px;
  padding: 12px;
  background: var(--card-bg, #fff);
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  text-align: center;
  transition: box-shadow 0.15s;
}
.baidu-card:hover {
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.12);
}
.baidu-card.dir {
  border-color: var(--SystemFillColorSuccessBrush);
}
.bc-ico {
  font-size: 30px;
  cursor: pointer;
}
.bc-name {
  font-size: 12px;
  word-break: break-all;
  cursor: pointer;
}
.baidu-card.dir .bc-name {
  color: var(--accent);
}
.bc-acts {
  display: flex;
  gap: 6px;
}
.bc-acts button {
  border: 1px solid var(--accent);
  background: transparent;
  color: var(--accent);
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 12px;
  cursor: pointer;
}
.bc-acts button:hover {
  background: var(--accent);
  color: var(--accent-text);
}
.baidu-shares {
  margin-top: 16px;
}
.baidu-shares h4 {
  margin: 0 0 6px;
  font-size: 13px;
}
.baidu-share {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 12px;
  padding: 4px 0;
}
.baidu-empty {
  padding: 12px;
  text-align: center;
  opacity: 0.5;
  font-size: 12px;
}
</style>
