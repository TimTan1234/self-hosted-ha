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
  position: relative; display: grid; place-items: center; padding: 0;
  width: var(--touch-min); height: var(--touch-min); border-radius: var(--radius-pill); flex: none;
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: inset 0 1px 0 var(--glass-hi), var(--shadow-tile);
  transition: scale var(--duration-spring) var(--ease-spring-snappy), filter var(--duration-fast) var(--ease-out);
}
@media (prefers-reduced-motion: no-preference) {
  .assistant-button:enabled:active { scale: .92; transition-duration: var(--duration-press), var(--duration-fast); }
}
@media (prefers-reduced-transparency: reduce) {
  .assistant-button {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
  }
}
span {
  position: absolute; right: -5px; top: -5px; background: var(--color-ink); color: var(--color-accent-ink);
  font-size: var(--text-sm); line-height: 1.3; min-width: 1.3em; border-radius: var(--radius-pill);
}
</style>
