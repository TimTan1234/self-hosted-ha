<script setup lang="ts">
import { useConnectionStore } from '@/stores/connection';
const connection = useConnectionStore();
defineProps<{ offline?: boolean; value: string | number; unit?: string; word?: boolean; muted?: boolean }>();
</script>

<template>
  <p v-if="offline ? connection.status === 'ha_offline' : value === '—' || value == null" class="detail-value" data-muted role="img" aria-label="没有读数">--</p>
  <p v-else-if="offline" class="detail-value" data-word data-muted>离线</p>
  <p v-else class="detail-value" :class="{ compact: !word && String(value).length > 6 }" :data-word="word || undefined" :data-muted="muted || undefined">
    {{ value }}<sup v-if="unit === '%' || unit === '°'">{{ unit }}</sup><span v-else-if="unit">{{ unit }}</span>
  </p>
  <div class="detail-note"><slot v-if="!offline" /></div>
</template>

<style scoped>
.detail-value { margin: var(--detail-value-gap, 26px) 0 0; font: 300 88px/1 var(--font-digits); letter-spacing: -.035em; font-variant-numeric: tabular-nums; }
.detail-value.compact { font-size: clamp(42px, 14vw, 58px); line-height: 88px; }
.detail-value.compact sup { font-size: 28px; vertical-align: 24px; }
.detail-value sup { font-size: 36px; line-height: 1; vertical-align: 42px; letter-spacing: 0; margin-left: 4px; }
.detail-value span { font-size: 28px; color: var(--color-ink-muted); letter-spacing: 0; margin-left: 6px; }
.detail-value[data-word] { font-size: 52px; line-height: 88px; font-weight: 400; letter-spacing: 0; }
.detail-value[data-muted] { color: var(--color-ink-muted); }
.detail-note { max-width: 100%; margin-top: 6px; min-height: 25px; display: flex; gap: 18px; font-size: 20px; line-height: 25px; color: var(--color-ink-muted); font-variant-numeric: tabular-nums; }
</style>
