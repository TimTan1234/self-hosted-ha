<script setup lang="ts">
import { computed } from 'vue';
import { mdiPause, mdiPlay } from '@mdi/js';
import { Button } from '@ui-sdk/vue/button';
import type { MediaPlayerDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { playback } from '@/utils/media';

const props = defineProps<{ device: MediaPlayerDevice; compact?: boolean; disabled?: boolean }>();
const store = useDevicesStore();
const command = computed(() => playback(props.device));
const blocked = computed(() => props.disabled || store.isDeviceOffline(props.device.alias)
  || store.isDevicePending(props.device.alias));

function send() {
  if (!command.value || blocked.value) return;
  void store.dispatchAction(props.device.alias, command.value.action);
}
</script>

<template>
  <Button v-if="command" class="playback" :class="{ compact }" :disabled="blocked"
    :aria-label="command.label + device.name" @click="send">
    <MdiIcon :path="command.pause ? mdiPause : mdiPlay" :size="22" />
    <span v-if="!compact">{{ command.label }}</span>
  </Button>
</template>

<style scoped>
.playback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  padding-inline: var(--space-4);
  gap: var(--space-1);
  color: var(--color-accent-ink);
  background: var(--color-accent);
  border: 0;
  border-radius: var(--radius-pill);
  font-weight: 600;
}
.compact { padding: 0; }
.playback:hover:not(:disabled) { background: var(--color-accent-hover); }
.playback:disabled { background: var(--color-bg-subtle); color: var(--color-ink-muted); }
</style>
