<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import type { MediaPlayerDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import PlaybackButton from '@/components/controls/PlaybackButton.vue';
import TickSlider from '@/components/controls/TickSlider.vue';
import { useDevicesStore } from '@/stores/devices';
import { resolveDeviceIcon } from '@/utils/deviceMeta';
import { mediaStatus, mediaVolume } from '@/utils/media';

const props = defineProps<{ device: MediaPlayerDevice; offline: boolean }>();
const store = useDevicesStore();
const preview = ref<number | null>(null);
const target = ref<number | ''>('');
const volume = computed(() => mediaVolume(props.device));
const canAdjust = computed(() => props.device.actions.includes('set_volume'));
const pending = computed(() => store.isDevicePending(props.device.alias));
const title = computed(() => {
  const { state, title } = props.device;
  if (props.offline || !state || !['playing', 'paused', 'buffering'].includes(state)) return '';
  return typeof title === 'string' ? title.trim() : '';
});

watch([() => props.offline, canAdjust, () => volume.value === null], () => {
  target.value = '';
  preview.value = null;
});

function sendVolume(value: number | [number, number] | '') {
  if (props.offline || !canAdjust.value || typeof value !== 'number'
    || !Number.isInteger(value) || value < 0 || value > 100) return;
  void store.dispatchAction(props.device.alias, 'set_volume', { volume: value });
}
</script>

<template>
  <section class="media-controls" aria-label="影音控制">
    <div class="transport">
      <MdiIcon :path="resolveDeviceIcon(device)" :size="30" />
      <div class="track">
        <h2>{{ title || (offline ? '等待设备同步' : mediaStatus(device)) }}</h2>
        <p v-if="!offline && (title || pending || !device.actions.length)" role="status">
          {{ pending ? '正在同步…' : title ? mediaStatus(device) : '' }}
          {{ !device.actions.length ? '仅可查看' : '' }}
        </p>
      </div>
      <PlaybackButton v-if="!offline" :device="device" />
    </div>
    <template v-if="!offline">
      <TickSlider v-if="canAdjust && volume !== null" label="音量" :model-value="volume"
        :display-value="(preview ?? volume) + '%'" :min="0" :max="100" :fine-step="1"
        min-label="0%" max-label="100%" @preview="preview = Number($event)" @send="sendVolume"
        @drag-end="preview = null" />
      <form v-else-if="canAdjust" class="manual" @submit.prevent="sendVolume(target)">
        <p>设备未上报当前音量。可输入要设定的音量。</p>
        <label>目标音量（%）
          <input v-model.number="target" type="number" name="volume" inputmode="numeric"
            min="0" max="100" step="1" required :disabled="pending" />
        </label>
        <Button type="submit" :disabled="pending">设置音量</Button>
      </form>
      <p v-else-if="volume !== null" class="fixed tabular-nums">当前音量 {{ volume }}% · 仅可查看</p>
    </template>
  </section>
</template>

<style scoped>
.media-controls { display: grid; gap: var(--space-3); min-width: 0; }
.transport, .manual, label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}
.transport {
  padding: var(--space-4);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
.transport > svg { color: var(--color-accent-text); }
.track { flex: 1 1 6rem; min-width: 0; overflow-wrap: anywhere; }
h2 { font-size: var(--text-lg); font-weight: 600; }
p, label { font-size: var(--text-sm); color: var(--color-ink-muted); }
.track p { margin-block-start: var(--space-1); }
.manual p { flex-basis: 100%; }
.manual input, .manual button {
  background: var(--color-surface);
  border: 1px solid var(--color-border-control);
  border-radius: var(--radius-sm);
  min-height: var(--touch-min);
  padding-inline: var(--space-3);
  font-size: 1rem;
  color: var(--color-ink);
}
.manual input { width: 6rem; }
.manual button { border-radius: var(--radius-pill); }
</style>
