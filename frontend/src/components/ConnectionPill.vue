<script setup lang="ts">
import { computed } from 'vue';
import { mdiWifi, mdiWifiAlert, mdiWifiOff } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
import { useConnectionStore } from '@/stores/connection';
import { useUiStore } from '@/stores/ui';

const connection = useConnectionStore();
const ui = useUiStore();

const pillMeta = computed(() => {
  if (connection.awaitingSnapshot && connection.wsStatus === 'connected') {
    return { label: '同步中', icon: mdiWifiAlert, kind: 'ha_offline' };
  }
  switch (connection.status) {
    case 'connected':
      return { label: '已连接', icon: mdiWifi, kind: 'connected' };
    case 'ha_offline':
      return { label: '中枢离线', icon: mdiWifiAlert, kind: 'ha_offline' };
    default:
      return { label: '离线 · 数据可能已过期', icon: mdiWifiOff, kind: 'offline' };
  }
});
</script>

<template>
  <span class="conn-pill" :data-conn="pillMeta.kind" :data-kiosk="ui.kioskMode || undefined">
    <span class="conn-dot" aria-hidden="true" />
    <MdiIcon :path="pillMeta.icon" :size="15" />
    <span>{{ pillMeta.label }}</span>
  </span>
</template>

<style scoped>
.conn-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: 36px;
  padding: 4px 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
}

.conn-pill > span:last-child {
  text-box: trim-both cap alphabetic;
}

.conn-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-ok);
  flex-shrink: 0;
}

.conn-pill[data-conn='ha_offline'] {
  background: var(--color-warn-soft);
  border-color: color-mix(in srgb, var(--color-warn) 45%, var(--color-border));
  color: var(--color-warn);
}

.conn-pill[data-conn='ha_offline'] .conn-dot {
  background: var(--color-warn);
}

.conn-pill[data-conn='offline'] {
  background: var(--color-danger-soft);
  border-color: color-mix(in srgb, var(--color-danger) 45%, var(--color-border));
  color: var(--color-danger);
}

.conn-pill[data-conn='offline'] .conn-dot {
  background: var(--color-danger);
}

@media (min-width: 900px) {
  .conn-pill:not([data-kiosk]) {
    display: none;
  }
}
</style>
