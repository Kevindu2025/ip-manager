<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { post, setToken } from '../api/client';

const router = useRouter();
const username = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);

async function onSubmit() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const r = await post<{ token: string }>('/auth/login', {
      username: username.value,
      password: password.value,
    });
    setToken(r.token);
    router.push('/');
  } catch (e: any) {
    error.value = e?.message || '登录失败';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="login-wrap">
    <div class="login-card">
      <div class="brand">
        <div class="logo">IP</div>
        <div>
          <WinTextBlock Text="IP Manager" Style="Title" />
          <WinTextBlock Text="登录以继续" Style="Caption" />
        </div>
      </div>

      <div class="field">
        <label>用户名</label>
        <WinTextBox v-model:Text="username" placeholder="请输入用户名" />
      </div>

      <div class="field">
        <label>密码</label>
        <WinPasswordBox
          v-model:Password="password"
          placeholder="请输入密码"
          @keyup.enter="onSubmit"
        />
      </div>

      <WinButton Style="Accent" :IsEnabled="!busy" @click="onSubmit" class="submit">
        {{ busy ? '登录中…' : '登录' }}
      </WinButton>

      <WinTextBlock v-if="error" :Text="error" Style="Caption" class="err" />
    </div>
  </div>
</template>

<style scoped>
.login-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  background: var(--app-bg);
}
.login-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 340px;
  padding: 28px;
  border-radius: 8px;
  background: var(--card-bg);
  box-shadow: var(--ControlElevationBorderBrush) 0 0 0 inset, 0 8px 30px rgba(0, 0, 0, 0.18);
  border: 1px solid var(--card-stroke);
}
.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 4px;
}
.logo {
  width: 44px;
  height: 44px;
  border-radius: 8px;
  background: linear-gradient(135deg, var(--accent), var(--accent-hover));
  color: var(--accent-text);
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field label {
  font-size: 13px;
  color: var(--text-secondary);
}
.submit {
  margin-top: 4px;
}
.err {
  color: var(--SystemFillColorCriticalBrush);
}
</style>
