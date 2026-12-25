<script setup lang="ts">
import { computed } from 'vue';
import type { EventDevice } from '@/api/types';
import DetailValue from './DetailValue.vue';
import { useRelativeTime } from '@/composables/useRelativeTime';
import { formatEventType } from '@/utils/deviceMeta';

const props = defineProps<{
  device: EventDevice; offline: boolean;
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
  <div class="detail-controls" aria-label="无线按钮最近事件">
    <DetailValue :offline="offline" :value="eventTitle" word>
      <time :title="exactTimeText" :datetime="device.last_event_at ?? undefined">{{ relTime }}</time>
    </DetailValue>
    <span v-if="device.event_types.length" class="sr-only">支持的按法 {{ device.event_types.map(formatEventType).join('、') }}</span>
  </div>
</template>
