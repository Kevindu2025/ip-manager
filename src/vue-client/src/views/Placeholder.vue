<script setup lang="ts">
defineProps<{ title?: string }>();
</script>

<template>
  <div class="ph">
    <WinTextBlock :Text="title || '页面'" Style="Title" />
    <WinInfoBar Message="该页面正在从 React 迁移到 Vue + WinUIonWeb，暂未实现。" Severity="Informational" />
  </div>
</template>

<style scoped>
.ph {
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
