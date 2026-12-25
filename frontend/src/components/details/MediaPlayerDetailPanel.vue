<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import DetailValue from './DetailValue.vue';
import type { MediaPlayerDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import PlaybackButton from '@/components/controls/PlaybackButton.vue';
import ValueSlider from '@/components/controls/ValueSlider.vue';
import { useDevicesStore } from '@/stores/devices';
import { mdiCheck, mdiVolumeHigh } from '@mdi/js';
import { mediaStatus, mediaVolume, playback } from '@/utils/media';

const props = defineProps<{ device: MediaPlayerDevice; offline: boolean }>();
const store = useDevicesStore();
const preview = ref<number | null>(null);
const target = ref<number | ''>('');
const volume = computed(() => mediaVolume(props.device));
const off = computed(() => props.device.state === 'off');
const canAdjust = computed(() => props.device.actions.includes('set_volume'));
const pending = computed(() => store.isDevicePending(props.device.alias));
const title = computed(() => {
  const { state, title } = props.device;
  if (props.offline || !state || !['playing', 'paused', 'buffering'].includes(state)) return '';
  return typeof title === 'string' ? title.trim() : '';
});

watch([() => props.offline, off, canAdjust, () => volume.value === null], () => {
  target.value = '';
  preview.value = null;
});

function sendVolume(value: number | [number, number] | '') {
  if (off.value || props.offline || !canAdjust.value || typeof value !== 'number'
    || !Number.isInteger(value) || value < 0 || value > 100) return;
  void store.dispatchAction(props.device.alias, 'set_volume', { volume: value });
}
</script>

<template>
  <div role="region" aria-label="影音控制" class="detail-controls" :data-offline="offline || undefined" :data-pending="pending && !offline || undefined">
    <DetailValue :offline="offline" :value="off ? '关' : preview ?? volume ?? mediaStatus(device, '—')" :muted="off"
      :unit="!off && volume != null ? '%' : ''" :word="off || volume == null">
      <span v-if="!off && volume != null" class="sr-only">{{ mediaStatus(device) }}</span>
      <span v-if="title" class="song">{{ title }}</span>
    </DetailValue>
    <div v-if="!off && (canAdjust || playback(device))" class="detail-main" :class="{ manual: canAdjust && volume == null }">
      <ValueSlider v-if="canAdjust && volume != null" label="音量" unit="%" :model-value="volume"
        :min="0" :max="100" :disabled="offline" :empty="offline"
        @preview="preview = Number($event)" @send="sendVolume" @drag-end="preview = null">
        <MdiIcon :path="mdiVolumeHigh" :size="34" />
      </ValueSlider>
      <form v-else-if="canAdjust" class="volume" @submit.prevent="sendVolume(target)">
        <MdiIcon :path="mdiVolumeHigh" :size="24" />
        <input v-model.number="target" type="number" aria-label="音量 %" name="volume" inputmode="numeric"
          min="0" max="100" step="1" required :disabled="offline || pending" />
        <span aria-hidden="true">%</span>
        <Button type="submit" aria-label="设置音量" :disabled="offline || pending"><MdiIcon :path="mdiCheck" :size="26" /></Button>
      </form>
      <div v-if="playback(device)" class="stack">
        <PlaybackButton compact data-solid :device="device" :disabled="offline" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.song { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.detail-main.manual { height: auto; flex-direction: column; align-items: center; gap: 34px; }
.volume {
  width: 240px; height: 64px; border-radius: 32px; padding: 6px 6px 6px 20px;
  display: flex; align-items: center; gap: 12px; background: var(--glass-chip);
  box-shadow: inset 0 1px var(--glass-hi), inset 0 0 0 1px var(--glass-ring);
}
.volume input {
  flex: 1; min-width: 0; height: 52px; padding: 0; border: 0; background: transparent;
  color: var(--color-ink); text-align: center; font: 400 28px var(--font-digits); appearance: textfield;
}
.volume input::-webkit-inner-spin-button, .volume input::-webkit-outer-spin-button { appearance: none; margin: 0; }
.volume span { color: var(--color-ink-muted); font-size: 20px; }
.volume button {
  display: grid; place-items: center; width: 52px; height: 52px; border: 0; border-radius: 50%;
  background: var(--color-ink); color: var(--color-accent-ink);
}
.stack :deep(svg) { width: 32px; height: 32px; }
</style>
