<script setup lang="ts">
import { mdiMicrophoneOutline, mdiMicrophoneOff } from '@mdi/js';
import { Button } from '@ui-sdk/vue/button';
import MdiIcon from '@/components/MdiIcon.vue';
import { useAssistantStore } from '@/stores/assistant';

defineProps<{ screensaver?: boolean }>();
const assistant = useAssistantStore();
</script>

<template>
  <template v-if="assistant.wakeEnabled && assistant.wakeConfigured && !assistant.liveActive">
    <span v-if="screensaver" class="wake-indicator" role="status"><MdiIcon :path="mdiMicrophoneOutline" :size="24"/><span class="sr-only">{{ assistant.wakeLabel }}</span></span>
    <Button v-else class="wake-indicator glass" :data-listening="assistant.wakeListening || undefined"
      :aria-label="assistant.wakeLabel + '，关闭本机唤醒词'" :title="assistant.wakeLabel"
      @click="assistant.setWakeEnabled(false)">
      <MdiIcon :path="assistant.wakeListening ? mdiMicrophoneOutline : mdiMicrophoneOff" :size="22" />
      <span class="sr-only" role="status">{{ assistant.wakeLabel }}</span>
    </Button>
  </template>
</template>

<style scoped>
button.wake-indicator {
  display: grid; place-items: center; flex: none; width: var(--touch-min); height: var(--touch-min);
  border: 0; border-radius: 50%; color: var(--color-ink-muted);
}
.wake-indicator[data-listening] { background: var(--color-warn); color: var(--color-accent-ink); }
</style>
