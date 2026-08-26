<script setup lang="ts">
import { ref, onBeforeUnmount, nextTick, watch } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getWsBase, getToken } from '../api/client';

const props = defineProps<{ open: boolean; hostId: string; title: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const container = ref<HTMLDivElement | null>(null);
const needPassword = ref(false);
const password = ref('');
const status = ref<'connecting' | 'connected' | 'closed'>('connecting');

let term: Terminal | null = null;
let fit: FitAddon | null = null;
let ws: WebSocket | null = null;
let resizeObs: ResizeObserver | null = null;

function connect() {
  disposeSocket();
  status.value = 'connecting';
  needPassword.value = false;
  const base = getWsBase();
  ws = new WebSocket(`${base}/ssh/${props.hostId}`, ['Bearer.' + getToken()]);

  ws.onopen = () => {
    status.value = 'connected';
    term?.writeln('');
    sendResize();
  };
  ws.onmessage = (ev) => {
    let msg: any;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'output') {
      term?.write(msg.data);
      if ((msg.data || '').includes('password')) {
        term?.write('');
      }
    } else if (msg.type === 'require_password') {
      needPassword.value = true;
      term?.writeln('\r\n\x1b[33m该主机要求每次输入 SSH 密码。\x1b[0m');
    } else if (msg.type === 'error') {
      term?.writeln(`\r\n\x1b[31m[错误] ${msg.message || ''}\x1b[0m`);
      status.value = 'closed';
    } else if (msg.type === 'blocked') {
      term?.writeln(`\r\n\x1b[31m[已拦截危险命令] ${msg.reason || msg.command || ''}\x1b[0m`);
    } else if (msg.type === 'close') {
      term?.writeln(`\r\n\x1b[90m[${msg.reason || '会话结束'}]\x1b[0m`);
      status.value = 'closed';
    }
  };
  ws.onclose = () => {
    if (status.value !== 'closed') {
      term?.writeln('\r\n\x1b[90m[连接已关闭]\x1b[0m');
    }
    status.value = 'closed';
  };
}

function submitPassword() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'password', value: password.value }));
  password.value = '';
  needPassword.value = false;
}

function sendResize() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !term) return;
  ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
}

function disposeSocket() {
  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }
}

async function initTerm() {
  await nextTick();
  if (!container.value || term) return;
  term = new Terminal({
    cursorBlink: true,
    fontSize: 13,
    fontFamily: 'Consolas, "Courier New", monospace',
    theme: {
      background: '#0c0c0c',
      foreground: '#cccccc',
      cursor: '#ffffff',
    },
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.open(container.value);
  term.onData((d) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data: d }));
    }
  });
  const doFit = () => {
    if (!fit || !container.value) return;
    try {
      fit.fit();
      sendResize();
    } catch { /* ignore */ }
  };
  setTimeout(doFit, 50);
  resizeObs = new ResizeObserver(doFit);
  resizeObs.observe(container.value);
  term.writeln('\x1b[90m正在连接…\x1b[0m');
}

watch(
  () => props.open,
  async (v) => {
    if (v) {
      await initTerm();
      connect();
    } else {
      disposeSocket();
    }
  },
);

function closeWindow() {
  disposeSocket();
  emit('close');
}

onBeforeUnmount(() => {
  disposeSocket();
  resizeObs?.disconnect();
  resizeObs = null;
  term?.dispose();
  term = null;
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="sshwin-overlay" @click.self="closeWindow">
      <div class="sshwin">
        <div class="sshwin-titlebar">
          <span class="sshwin-dot"></span>
          <span class="sshwin-title">{{ title }} — SSH</span>
          <span class="sshwin-status" :class="status">{{
            status === 'connecting' ? '连接中' : status === 'connected' ? '已连接' : '已断开'
          }}</span>
          <button class="sshwin-close" @click="closeWindow">✕</button>
        </div>

        <div v-if="needPassword" class="sshwin-pwdrow">
          <input
            type="password"
            v-model="password"
            placeholder="输入 SSH 密码后回车"
            @keyup.enter="submitPassword"
          />
          <button @click="submitPassword">连接</button>
        </div>

        <div class="sshwin-term" ref="container"></div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sshwin-overlay {
  position: fixed;
  inset: 0;
  z-index: 12000;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
}
.sshwin {
  width: min(920px, 92vw);
  height: min(640px, 84vh);
  background: #0c0c0c;
  border: 1px solid var(--flyout-border, #444);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
}
.sshwin-titlebar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  background: #2b2b2b;
  color: #fff;
  font-size: 13px;
  user-select: none;
}
.sshwin-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #4cc38a;
}
.sshwin-title {
  font-weight: 600;
}
.sshwin-status {
  margin-left: auto;
  font-size: 11px;
  opacity: 0.8;
}
.sshwin-status.connected { color: #6ccb5f; }
.sshwin-status.connecting { color: #ffd166; }
.sshwin-status.closed { color: #ff6b6b; }
.sshwin-close {
  border: none;
  background: transparent;
  color: #fff;
  font-size: 14px;
  cursor: pointer;
  padding: 2px 6px;
}
.sshwin-close:hover { background: #d13438; }
.sshwin-pwdrow {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  background: #1f1f1f;
}
.sshwin-pwdrow input {
  flex: 1;
  padding: 6px 10px;
  background: #111;
  color: #eee;
  border: 1px solid #444;
  outline: none;
}
.sshwin-pwdrow button {
  padding: 6px 14px;
  border: none;
  background: var(--accent, #2563eb);
  color: #fff;
  cursor: pointer;
}
.sshwin-term {
  flex: 1;
  min-height: 0;
  padding: 6px 8px;
}
</style>
