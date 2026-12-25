<script setup lang="ts">
import type { LightDevice, SwitchDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { tileIcon } from '@/components/tiles/tileState';
import { useDevicesStore } from '@/stores/devices';
defineProps<{ device: LightDevice | SwitchDevice; disabled: boolean }>();
const store = useDevicesStore();
</script>

<template>
  <button class="big-switch" role="switch" :aria-label="device.name + '电源'" :aria-checked="device.on"
    :disabled="disabled" @click="store.toggleDevicePower(device.alias)">
    <i><MdiIcon :path="tileIcon(device)" :size="44" /></i>
  </button>
</template>

<style scoped>
.big-switch { position: relative; width: 164px; height: 100%; padding: 8px; border: 0; border-radius: 44px; background: var(--glass-chip); box-shadow: inset 0 1px 0 var(--glass-hi), inset 0 0 0 1px var(--glass-ring); }
.big-switch i {
  position: absolute; left: 8px; right: 8px; top: 50%; height: calc(50% - 8px); border-radius: 36px; display: grid; place-items: center; background: var(--color-surface-active); color: var(--color-ink-muted);
  transition: translate var(--duration-spring) var(--ease-spring-snappy), background-color var(--duration-base) var(--ease-out), color var(--duration-base) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (prefers-reduced-motion: no-preference) {
  .big-switch:enabled:active i {
    scale: .96;
    transition-duration: var(--duration-spring), var(--duration-base), var(--duration-base), var(--duration-press);
    transition-timing-function: var(--ease-spring-snappy), var(--ease-out), var(--ease-out), var(--ease-out);
  }
}
.big-switch[aria-checked='true'] i { translate: 0 -100%; background: var(--switch-on, var(--color-ink)); color: var(--switch-ink, var(--color-accent-ink)); }
</style>
