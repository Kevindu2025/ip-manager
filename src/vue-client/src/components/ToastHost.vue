<template>
  <div class="toast-host">
    <transition-group name="toast" tag="div" class="toast-stack" :css="false" @enter="onEnter" @leave="onLeave">
      <div
        v-for="t in toasts"
        :key="t.id"
        class="toast"
        :class="'toast-' + t.type"
        @click="dismiss(t.id)"
      >
        <div class="toast-back"></div>
        <div class="toast-front">
          <div v-if="t.title" class="toast-title">{{ t.title }}</div>
          <div class="toast-msg">{{ t.message }}</div>
        </div>
      </div>
    </transition-group>
  </div>
</template>

<script setup lang="ts">
import { useToast } from '../composables/useToast';

const { toasts, dismiss } = useToast();

// Fully mirror ToastOverlayDemo: two stacked layers slide in together from the
// right, then on exit the front leaves first and the back layer follows 150ms
// later (both slide out to the right).
const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

function onEnter(el: Element, done: () => void) {
  const front = el.querySelector('.toast-front') as HTMLElement | null;
  const back = el.querySelector('.toast-back') as HTMLElement | null;
  if (!front || !back) {
    done();
    return;
  }
  front.animate(
    [{ transform: 'translateX(420px)' }, { transform: 'translateX(0)' }],
    { duration: 300, easing: EASE, fill: 'both' },
  );
  back.animate(
    [{ transform: 'translateX(440px)' }, { transform: 'translateX(0)' }],
    { duration: 300, easing: EASE, fill: 'both' },
  );
  window.setTimeout(done, 320);
}

function onLeave(el: Element, done: () => void) {
  const front = el.querySelector('.toast-front') as HTMLElement | null;
  const back = el.querySelector('.toast-back') as HTMLElement | null;
  if (!front || !back) {
    done();
    return;
  }
  front.animate(
    [{ transform: 'translateX(0)' }, { transform: 'translateX(500px)' }],
    { duration: 260, easing: EASE, fill: 'forwards' },
  );
  window.setTimeout(() => {
    back.animate(
      [{ transform: 'translateX(0)' }, { transform: 'translateX(540px)' }],
      { duration: 320, easing: EASE, fill: 'forwards' },
    );
    window.setTimeout(done, 340);
  }, 150);
}
</script>

<style scoped>
.toast-host {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 900;
  pointer-events: none;
}
.toast-stack {
  display: flex;
  flex-direction: column-reverse;
  gap: 10px;
  align-items: flex-end;
}
.toast {
  position: relative;
  width: 400px;
  max-width: 92vw;
  pointer-events: auto;
  cursor: pointer;
}
.toast-back {
  position: absolute;
  inset: 0;
  background: var(--accent);
}
.toast-front {
  position: relative;
  margin-left: 14px;
  min-height: 64px;
  padding: 12px 14px;
  background: #2b2b2b;
  color: var(--text-primary, #fff);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.3);
}
.toast-title {
  font-weight: 600;
  font-size: 13px;
  color: #ffffff;
  margin-bottom: 2px;
}
.toast-msg {
  font-size: 12px;
  color: #d0d0d0;
  white-space: pre-wrap;
}
.toast-success .toast-back {
  background: var(--SystemFillColorSuccessBrush, #16a34a);
}
.toast-info .toast-back {
  background: var(--accent, #2563eb);
}
.toast-warning .toast-back {
  background: #d97706;
}
.toast-error .toast-back {
  background: var(--SystemFillColorCriticalBrush, #d13438);
}
</style>
