<script setup lang="ts">
import { mdiMicrophone, mdiStop } from '@mdi/js';
import { useAssistantStore } from '@/stores/assistant';
import MdiIcon from '../MdiIcon.vue';
import WakeIndicator from './WakeIndicator.vue';

const props = defineProps<{ roomId?: string }>();
const assistant = useAssistantStore();
function open() {
  if (!props.roomId) assistant.openPanel();
  else if (assistant.liveActive) assistant.stopLive();
  else assistant.openPanelAndStartLive(props.roomId);
}
</script>

<template>
  <template v-if="assistant.enabled">
    <WakeIndicator />
    <button v-if="roomId || !assistant.panelOpen" class="assistant-button glass" :aria-label="roomId && assistant.liveActive ? '结束对话' : '打开' + assistant.name" @click="open">
      <MdiIcon :path="roomId && assistant.liveActive ? mdiStop : mdiMicrophone" :size="24" />
      <span v-if="assistant.openPending.length">{{ assistant.openPending.length }}</span>
    </button>
  </template>
</template>

<style scoped>
.assistant-button {
  position: relative; display: grid; place-items: center; border: 0; padding: 0;
  width: var(--touch-min); height: var(--touch-min); border-radius: 50%; flex: none;
}
span {
  position: absolute; right: -5px; top: -5px; background: var(--color-ink); color: var(--color-accent-ink);
  font-size: var(--text-sm); line-height: 1.3; min-width: 1.3em; border-radius: var(--radius-pill);
}
</style>
