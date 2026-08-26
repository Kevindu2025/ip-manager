import { ref } from 'vue';

export type ToastType = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: number;
  title: string;
  message: string;
  type: ToastType;
  duration: number;
}

// Module-level singleton so every component shares the same queue.
const toasts = ref<ToastItem[]>([]);
let seq = 0;

export function useToast() {
  function show(title: string, message = '', opts: { type?: ToastType; duration?: number } = {}) {
    const id = ++seq;
    const duration = opts.duration ?? 4000;
    toasts.value.push({ id, title, message, type: opts.type ?? 'info', duration });
    if (duration > 0) {
      window.setTimeout(() => dismiss(id), duration);
    }
    return id;
  }
  function dismiss(id: number) {
    const i = toasts.value.findIndex((t) => t.id === id);
    if (i >= 0) toasts.value.splice(i, 1);
  }
  return { toasts, show, dismiss };
}
