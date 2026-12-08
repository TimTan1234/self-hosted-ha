<script setup lang="ts">
import { computed } from 'vue';
import type { EventDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useRelativeTime } from '@/composables/useRelativeTime';
import { formatEventType, resolveDeviceIcon } from '@/utils/deviceMeta';

const props = defineProps<{
  device: EventDevice;
}>();

const relTime = useRelativeTime(() => props.device.last_event_at);

const eventTitle = computed(() =>
  props.device.last_event ? formatEventType(props.device.last_event) : '尚未按过',
);

const exactTimeText = computed(() => {
  if (!props.device.last_event_at) return '';
  const d = new Date(props.device.last_event_at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
});
</script>

<template>
  <section class="event-hero" aria-label="无线按钮最近事件">
    <span class="event-icon" aria-hidden="true">
      <MdiIcon :path="resolveDeviceIcon(device)" :size="28" />
    </span>

    <div class="event-copy">
      <p class="event-label">最近一次触发</p>
      <p class="event-value">{{ eventTitle }}</p>
      <p v-if="device.last_event_at" class="event-time tabular-nums">
        <span v-if="relTime">{{ relTime }}</span>
        <span v-if="relTime && exactTimeText"> · </span>
        <span v-if="exactTimeText">{{ exactTimeText }}</span>
      </p>
      <p v-else class="event-time">按下实体按钮后将实时更新，可在场景中设置触发条件</p>
    </div>

    <div v-if="device.event_types.length" class="event-types-row" aria-label="支持的按法">
      <span v-for="et in device.event_types" :key="et" class="event-type-pill">
        {{ formatEventType(et) }}
      </span>
    </div>
  </section>
</template>

<style scoped>
.event-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-5) var(--space-4);
  border-radius: var(--radius-lg);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  text-align: center;
}

.event-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: var(--radius-md);
  background: var(--color-surface-active);
  color: var(--color-accent-text);
  box-shadow: var(--shadow-control);
}

.event-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.event-label {
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}

.event-value {
  font-size: var(--text-xl);
  font-weight: 700;
  color: var(--color-ink);
}

.event-time {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.event-types-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-top: var(--space-1);
}

.event-type-pill {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  font-weight: 500;
}
</style>
