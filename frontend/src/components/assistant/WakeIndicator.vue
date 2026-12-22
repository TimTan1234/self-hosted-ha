<script setup lang="ts">
import { mdiMicrophoneOutline, mdiMicrophoneOff } from '@mdi/js';
import { Button } from '@ui-sdk/vue/button';
import MdiIcon from '@/components/MdiIcon.vue';
import { useAssistantStore } from '@/stores/assistant';

defineProps<{ screensaver?: boolean }>();
const assistant = useAssistantStore();
</script>

<template>
  <div v-if="assistant.wakeEnabled && assistant.wakeConfigured && !assistant.liveActive" class="wake-indicator">
    <MdiIcon :path="assistant.wakeListening ? mdiMicrophoneOutline : mdiMicrophoneOff" :size="18" />
    <span role="status">{{ assistant.wakeLabel }}</span>
    <Button v-if="!screensaver" class="stop-wake" aria-label="关闭本机唤醒词" @click="assistant.setWakeEnabled(false)">
      关闭
    </Button>
  </div>
</template>

<style scoped>
.wake-indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  background: var(--color-accent-soft);
  color: var(--color-ink);
  padding-inline: 12px;
  font-size: var(--text-sm);
}
.stop-wake {
  flex: none;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  background: transparent;
  color: var(--color-accent-text);
  border: 0;
  font-weight: 600;
}
</style>
