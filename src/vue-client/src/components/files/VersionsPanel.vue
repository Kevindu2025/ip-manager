<template>
  <WinContentDialog
    :IsOpen="!!target"
    @close="onClose"
    :Title="'历史版本 - ' + (target ? target.originalName : '')"
    CloseButtonText="关闭"
  >
    <div class="ver">
      <div class="ver-list">
        <div class="ver-head">
          <span>版本</span>
          <span>编辑者</span>
          <span>时间</span>
          <span>改动</span>
          <span>操作</span>
        </div>
        <div
          v-for="v in versions"
          :key="v.version"
          class="ver-row"
          :class="{ sel: selected.includes(v.version) }"
        >
          <span>
            <input
              type="checkbox"
              :checked="selected.includes(v.version)"
              @change="toggle(v.version)"
            />
            v{{ v.version }}
          </span>
          <span>{{ v.editorName }}</span>
          <span>{{ fmt(v.createdAt) }}</span>
          <span>+{{ v.changeLines?.add || 0 }} / -{{ v.changeLines?.del || 0 }}</span>
          <span>
            <WinButton @Click="openVs(v.version)">查看</WinButton>
            <WinButton @Click="revert(v.version)">回滚</WinButton>
          </span>
        </div>
        <div v-if="!versions.length" class="ver-empty">无历史版本</div>
      </div>

      <div class="ver-actions">
        <WinButton @Click="computeDiff" :Disabled="selected.length < 2">对比所选</WinButton>
        <WinButton @Click="loadBlame">责任追溯 (blame)</WinButton>
      </div>

      <div v-if="diff" class="ver-diff">
        <h4>差异 (v{{ selected[0] }} → v{{ selected[1] }})</h4>
        <div v-for="(h, i) in diff.hunks" :key="i" class="ver-hunk">
          <div class="ver-hunk-head">@@ -{{ h.startOld }},{{ h.oldLines }} +{{ h.startNew }},{{ h.newLines }} @@</div>
        </div>
      </div>

      <div v-if="blame" class="ver-blame">
        <h4>责任追溯 (编辑版本 {{ blame.editVersion }})</h4>
        <div v-for="ln in blame.lines" :key="ln.lineNo" class="ver-blame-row">
          <span class="ver-ln">{{ ln.lineNo }}</span>
          <span class="ver-ed">{{ ln.editorName }}</span>
          <span class="ver-v">v{{ ln.version }}</span>
        </div>
      </div>

      <div v-if="vs" class="ver-content">
        <h4>v{{ vs.version }} 内容预览</h4>
        <pre>{{ vs.content }}</pre>
      </div>
    </div>
  </WinContentDialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { get, post } from '../../api/client';

const props = defineProps<{ target: any }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const versions = ref<any[]>([]);
const vs = ref<any>(null);
const selected = ref<number[]>([]);
const diff = ref<any>(null);
const blame = ref<any>(null);

watch(
  () => props.target,
  (t) => {
    if (t) openVersions(t);
  },
);

async function openVersions(t: any) {
  versions.value = await get(`/files/${t.id}/versions`).catch(() => []);
  vs.value = null;
  diff.value = null;
  blame.value = null;
  selected.value = [];
}
function toggle(v: number) {
  if (selected.value.includes(v)) selected.value = selected.value.filter((x) => x !== v);
  else if (selected.value.length < 2) selected.value = [...selected.value, v];
  else selected.value = [selected.value[1], v];
}
async function openVs(v: number) {
  const r: any = await get(`/files/${props.target.id}/versions/${v}`);
  vs.value = r;
  diff.value = null;
  blame.value = null;
}
async function computeDiff() {
  if (selected.value.length < 2) return;
  const [a, bv] = selected.value;
  const r: any = await get(`/files/${props.target.id}/diff?from=${a}&to=${bv}`);
  diff.value = r;
  blame.value = null;
  vs.value = null;
}
async function loadBlame() {
  const r: any = await get(`/files/${props.target.id}/blame`);
  blame.value = r;
  diff.value = null;
  vs.value = null;
}
async function revert(v: number) {
  if (!confirm('确认回滚到版本 v' + v + '?')) return;
  await post(`/files/${props.target.id}/revert`, { toVersion: v });
  emit('close');
}
function fmt(s: string) {
  return new Date(s).toLocaleString('zh-CN');
}
function onClose() {
  emit('close');
}
</script>

<style scoped>
.ver {
  min-width: 520px;
  max-width: 680px;
}
.ver-head,
.ver-row {
  display: grid;
  grid-template-columns: 90px 1fr 1fr 90px 140px;
  gap: 6px;
  align-items: center;
  padding: 6px 4px;
  font-size: 12px;
}
.ver-head {
  font-weight: 600;
  border-bottom: 1px solid var(--divider-stroke);
}
.ver-row {
  border-bottom: 1px solid var(--divider-stroke);
}
.ver-row.sel {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.ver-empty {
  padding: 16px;
  text-align: center;
  opacity: 0.5;
}
.ver-actions {
  display: flex;
  gap: 8px;
  margin: 10px 0;
}
.ver-hunk-head {
  font-family: monospace;
  color: var(--accent);
  margin: 4px 0;
}
.ver-blame-row {
  display: grid;
  grid-template-columns: 60px 1fr 60px;
  gap: 8px;
  font-size: 12px;
  padding: 2px 0;
}
.ver-ln {
  opacity: 0.5;
}
.ver-v {
  color: var(--accent);
}
.ver-content pre {
  max-height: 220px;
  overflow: auto;
  background: #1e1e1e;
  color: #d4d4d4;
  padding: 8px;
  border-radius: 6px;
  font-size: 11px;
}
</style>
