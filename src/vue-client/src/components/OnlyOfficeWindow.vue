<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { post, get } from '../api/client';
import { loadDocsApi, onlyOfficeExt } from '../lib/onlyOffice';

const props = defineProps<{ file: { id: string; originalName: string; hasPassword?: boolean }; open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

type Phase = 'pwd' | 'loading' | 'error' | 'ready';
const phase = ref<Phase>(props.file.hasPassword ? 'pwd' : 'loading');
const pwd = ref('');
const errMsg = ref('');
const mode = ref<'edit' | 'view'>('view');

const editorId = `oo-editor-${props.file.id}`;
let created = false;
let dsStatusChecked = false;

async function ensureDsAvailable(): Promise<string> {
  if (dsStatusChecked) return '';
  try {
    const s = await get<{ available?: boolean; url?: string; dsUrl?: string }>('/onlyoffice/status');
    const url = (s as any)?.url || (s as any)?.dsUrl || '';
    if ((s as any)?.available === false) throw new Error('ONLYOFFICE Document Server 不可用');
    dsStatusChecked = true;
    return url;
  } catch {
    dsStatusChecked = true;
    return '';
  }
}

function destroyEditor() {
  const w = window as unknown as { DocsAPI?: any };
  if (created && w.DocsAPI?.destroyEditor) {
    try {
      const el = document.getElementById(editorId);
      if (el) w.DocsAPI.destroyEditor(el.id);
    } catch { /* ignore */ }
    created = false;
  }
}

async function startEditor(password?: string) {
  phase.value = 'loading';
  errMsg.value = '';
  try {
    await ensureDsAvailable();
    const res = await Promise.race([
      post<any>('/onlyoffice/config', { fileId: props.file.id, password }),
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error('获取编辑配置超时（20 秒）')), 20000),
      ),
    ]);
    await loadDocsApi(res.dsUrl);
    const w = window as unknown as { DocsAPI?: any };
    destroyEditor();
    if (!w.DocsAPI) throw new Error('ONLYOFFICE API 不可用');
    // 容器必须存在且为空
    await new Promise((r) => setTimeout(r, 30));
    mode.value = res.mode || 'view';
    new w.DocsAPI.DocEditor(editorId, {
      ...res.config,
      token: res.token,
      events: {
        onRequestClose: () => close(),
      },
    });
    created = true;
    phase.value = 'ready';
  } catch (e: unknown) {
    const msg = (e as Error).message || '加载失败';
    if (/密码/.test(msg)) {
      phase.value = 'pwd';
      errMsg.value = '';
    } else {
      phase.value = 'error';
      errMsg.value = msg;
    }
  }
}

function submitPwd() {
  if (pwd.value) startEditor(pwd.value);
}

function close() {
  destroyEditor();
  emit('close');
}

onMounted(() => {
  if (!props.file.hasPassword) startEditor();
});

onBeforeUnmount(destroyEditor);
</script>

<template>
  <Teleport to="body">
    <div class="oo-overlay">
      <div class="oo-window">
        <div class="oo-head">
          <div class="oo-head-left">
            <span class="oo-title">{{ file.originalName }}</span>
            <span class="oo-badge">{{ mode === 'edit' ? '可编辑' : '只读预览' }}</span>
            <span class="oo-badge">ONLYOFFICE ({{ onlyOfficeExt(file.originalName) }})</span>
          </div>
          <button class="oo-close" @click="close">✕ 关闭</button>
        </div>
        <div class="oo-body">
          <div
            :id="editorId"
            class="oo-editor-box"
            :style="phase === 'ready' ? undefined : { opacity: 0, pointerEvents: 'none' }"
          ></div>

          <div v-if="phase === 'pwd'" class="oo-center">
            <div class="oo-pwd">
              <span class="oo-lock">🔒</span>
              <span class="oo-pwd-label">该文件已加密，输入密码后打开</span>
              <input
                type="password"
                v-model="pwd"
                placeholder="文件密码"
                @keyup.enter="submitPwd"
              />
              <WinButton Style="Accent" @click="submitPwd">打开</WinButton>
              <span v-if="errMsg" class="oo-err">{{ errMsg }}</span>
            </div>
          </div>

          <div v-if="phase === 'loading'" class="oo-center">
            <span>正在打开文档编辑器…</span>
          </div>

          <div v-if="phase === 'error'" class="oo-center">
            <div class="oo-error">{{ errMsg }}</div>
            <WinButton Style="Accent" @click="startEditor(pwd || undefined)">重试</WinButton>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.oo-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  z-index: 13000;
  display: flex;
  align-items: center;
  justify-content: center;
}
.oo-window {
  background: var(--card-bg, #fff);
  border: 1px solid var(--ctrl-border);
  border-radius: 10px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.4);
  width: min(1280px, 96vw);
  height: 94vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.oo-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 16px;
  background: var(--subtle-secondary);
  border-bottom: 1px solid var(--ctrl-border);
}
.oo-head-left {
  display: flex;
  align-items: center;
  gap: 10px;
}
.oo-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--text-primary);
}
.oo-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--card-bg);
  color: var(--text-secondary);
}
.oo-close {
  border: none;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  font-size: 13px;
  padding: 4px 8px;
}
.oo-close:hover { color: var(--SystemFillColorCriticalBrush, #d13438); }
.oo-body {
  flex: 1;
  min-height: 0;
  position: relative;
}
.oo-editor-box {
  position: absolute;
  inset: 0;
}
.oo-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.oo-pwd {
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: center;
}
.oo-lock { font-size: 26px; }
.oo-pwd-label { font-weight: 600; font-size: 14px; color: var(--text-primary); }
.oo-pwd input {
  padding: 7px 12px;
  border: 1px solid var(--ctrl-border);
  border-radius: 6px;
  background: var(--card-bg);
  color: var(--text-primary);
  outline: none;
  width: 240px;
}
.oo-error {
  max-width: 520px;
  color: var(--SystemFillColorCriticalBrush, #d13438);
  font-size: 13px;
  text-align: center;
  word-break: break-all;
}
</style>
