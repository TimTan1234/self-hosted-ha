<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { mdiWifiAlert, mdiWifiOff } from '@mdi/js';
import { reconnectSession } from '@/api/session';
import { useConnectionStore } from '@/stores/connection';
import MdiIcon from './MdiIcon.vue';

const connection = useConnectionStore();
const hubOffline = computed(() => connection.status === 'ha_offline');
const reconnect = computed(() => !!connection.lastSnapshotAt && !hubOffline.value && connection.wsStatus !== 'connected');
const ready = ref(false);
const timer = setTimeout(() => { ready.value = true; }, 800);
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <div v-if="ready || connection.lastSnapshotAt || hubOffline" class="recovery glass-float" role="status">
    <MdiIcon :path="hubOffline ? mdiWifiAlert : mdiWifiOff" :size="22" />
    {{ hubOffline ? 'Home Assistant 离线' : reconnect ? '连接中断，正在重连' : '正在连接' }}
    <button v-if="reconnect" @click="reconnectSession">立即重连</button>
  </div>
</template>

<style scoped>
.recovery {
  display: flex; align-items: center; gap: 10px; margin: 8px auto; min-height: 52px; padding: 4px 16px;
  border-radius: 30px; font-size: var(--text-sm); z-index: 1;
}
svg { color: var(--color-warn); }
button {
  background: var(--color-surface-active); border: 0; border-radius: var(--radius-pill);
  flex: none; padding: 0 12px; margin-right: -10px;
}
</style>
