<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { mdiCloudSyncOutline, mdiRefresh, mdiWifiAlert, mdiWifiOff } from '@mdi/js';
import { reconnectSession } from '@/api/session';
import { useConnectionStore } from '@/stores/connection';
import MdiIcon from './MdiIcon.vue';

const connection = useConnectionStore();
const hubOffline = computed(() => connection.status === 'ha_offline');
const syncing = computed(() => connection.wsStatus === 'connected' && connection.awaitingSnapshot);
const title = computed(() => {
  if (hubOffline.value) return '中枢离线';
  if (syncing.value) return '正在同步设备状态';
  return connection.lastSnapshotAt ? '连接中断，正在重连' : '正在连接家庭中枢';
});
const timestamp = computed(() => {
  if (!connection.lastSnapshotAt) return '';
  const date = new Date(connection.lastSnapshotAt);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
});

// Avoid flashing a warning during a normal first load.
const ready = ref(false);
const timer = setTimeout(() => { ready.value = true; }, 800);
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <div v-if="ready || connection.lastSnapshotAt || hubOffline" class="recovery" role="status">
    <MdiIcon :path="hubOffline ? mdiWifiAlert : syncing ? mdiCloudSyncOutline : mdiWifiOff" :size="24" />
    <div class="recovery-copy">
      <strong>{{ title }}</strong>
      <span v-if="hubOffline">依赖 Home Assistant 的设备暂时无法控制。可先用实体开关，连接恢复后会自动同步。</span>
      <span v-else>同步完成前暂停设备控制。请检查本机与家庭网络的连接。<time v-if="timestamp" :datetime="connection.lastSnapshotAt ?? undefined">上次同步于 {{ timestamp }}</time></span>
    </div>
    <button v-if="!hubOffline && connection.wsStatus === 'disconnected'" type="button" @click="reconnectSession">
      <MdiIcon :path="mdiRefresh" :size="18" />立即重连
    </button>
  </div>
</template>

<style scoped>
.recovery {
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 76px;
  padding: 14px 24px;
  background: linear-gradient(105deg, #253949, #354d5d);
  color: #ffcf89;
  border-bottom: 1px solid #ffffff26;
}
.recovery-copy { display: grid; gap: 4px; }
.recovery-copy time { display: inline-block; }
.recovery-copy strong { font-size: 16px; }
.recovery-copy span { color: #e0ebf1; font-size: 14px; font-variant-numeric: tabular-nums; }
button {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  border-radius: 24px;
  min-height: 44px;
  padding: 0 16px;
  flex-shrink: 0;
  color: white;
  font-size: 14px;
  border: 1px solid #ffffff55;
  background: #ffffff0c;
}
button:hover { background: #ffffff20; }
@media (max-width: 600px) {
  .recovery { padding: 12px; gap: 10px; flex-wrap: wrap; }
  .recovery-copy { flex: 1 1 160px; }
}
</style>
