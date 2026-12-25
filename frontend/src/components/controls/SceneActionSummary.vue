<script setup lang="ts">
import { computed } from 'vue';
import { mdiHelpCircleOutline } from '@mdi/js';
import type { SceneAction } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { scheduleSummary } from '@/utils/actionSchema';
import MdiIcon from '../MdiIcon.vue';
import { tileIcon } from '../tiles/tileState';

const props = defineProps<{ action: SceneAction; failure?: string; compact?: boolean }>();
const devices = useDevicesStore();
const device = computed(() => devices.byAlias[props.action.device]);
const summary = computed(() => {
  const text = scheduleSummary(props.action, devices.byAlias, {}, props.action.device);
  return props.compact ? text.replace(/^关闭$/, '关').replace(/^打开$/, '开')
    .replace(/^(打开 |亮度 |开合度 |风速 |目标 )(?=\d)/, '').replace('°C', '°') : text;
});
</script>

<template>
  <MdiIcon :path="device ? tileIcon(device) : mdiHelpCircleOutline" />
  <span class="action-name">
    <span class="list-name">{{ device?.name ?? '设备已移除' }}</span>
    <span v-if="failure && device" class="list-error">{{ failure }}</span>
  </span>
  <span class="list-end" :aria-label="summary">{{ summary }}</span>
</template>

<style scoped>
.action-name { min-width: 0; padding-block: 8px; }
.list-error { display: block; font-size: var(--text-sm); }
.list-end { max-width: 50%; overflow: hidden; text-overflow: ellipsis; display: block; }
</style>
