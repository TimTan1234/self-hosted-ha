<script setup lang="ts">
import type { Device } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { tileIcon } from '@/components/tiles/tileState';
import DetailValue from './DetailValue.vue';
defineProps<{ device: Device; offline: boolean }>();
</script>

<template>
  <div class="detail-controls">
    <DetailValue v-if="offline" offline value="" />
    <div v-else class="readonly-icon"><MdiIcon :path="tileIcon(device)" :size="48" /></div>
  </div>
</template>

<style scoped>
.readonly-icon { margin-top: 26px; width: 96px; height: 96px; display: grid; place-items: center; border-radius: 50%; background: var(--glass-chip); }
</style>
