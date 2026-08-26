import { ref } from 'vue';
import { get, post, del } from '../api/client';

export function useBaidu() {
  const status = ref<any>(null);
  const qr = ref<{ sign: string; img: string } | null>(null);
  const poll: any = ref(null);
  const list = ref<{ list: any[] }>({ list: [] });
  const shares = ref<any[]>([]);
  const panDirs = ref<string[]>(['/']);
  const manual = ref('');

  function qrSrc() {
    if (!qr.value) return '';
    const i = qr.value.img;
    return i.startsWith('data:') ? i : 'data:image/png;base64,' + i;
  }
  function stopPoll() {
    if (poll.value) {
      clearInterval(poll.value);
      poll.value = null;
    }
  }
  async function refresh() {
    const dir = panDirs.value[panDirs.value.length - 1];
    list.value = await get(`/baidupan/list?dir=${encodeURIComponent(dir)}`).catch(
      () => ({ list: [] }),
    );
    const sh = await get('/baidupan/share').catch(() => ({ list: [] }));
    shares.value = sh.list || [];
  }
  async function init() {
    qr.value = null;
    stopPoll();
    status.value = await get('/baidupan/status').catch(() => ({ connected: false }));
    if (status.value && status.value.connected) refresh();
  }
  async function startQr() {
    const r: any = await post('/baidupan/qr/start', {});
    qr.value = r;
    stopPoll();
    poll.value = setInterval(async () => {
      const r2: any = await get(
        `/baidupan/qr/status?sign=${encodeURIComponent(r.sign)}`,
      ).catch(() => ({ state: 'waiting' }));
      if (r2.connected || r2.state === 'ok') {
        stopPoll();
        qr.value = null;
        status.value = { connected: true };
        refresh();
      }
    }, 2000);
  }
  async function connectManual() {
    await post('/baidupan/auth', { cookies: manual.value });
    manual.value = '';
    status.value = { connected: true };
    refresh();
  }
  async function disconnect() {
    await del('/baidupan/auth');
    status.value = { connected: false };
    list.value = { list: [] };
    shares.value = [];
  }
  function enterDir(p: string) {
    panDirs.value.push(p);
    refresh();
  }
  function upDir() {
    if (panDirs.value.length > 1) {
      panDirs.value.pop();
      refresh();
    }
  }
  async function share(p: string) {
    return await post('/baidupan/share', { path: p, password: '', period: 7 });
  }
  async function delShare(shareid: number) {
    await del(`/baidupan/share?shareid=${shareid}`);
    refresh();
  }

  return {
    status,
    qr,
    list,
    shares,
    panDirs,
    manual,
    init,
    refresh,
    startQr,
    connectManual,
    disconnect,
    enterDir,
    upDir,
    share,
    delShare,
    qrSrc,
    stopPoll,
  };
}
