<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import type { Scene } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';

import { useConnectionStore } from '@/stores/connection';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import { resolveSceneIcon } from '@/utils/deviceMeta';

const props = defineProps<{ scene: Scene }>();
const SceneDetailDialog = defineAsyncComponent(() => import('./SceneDetailDialog.vue'));

const scenesStore = useScenesStore();
const connection = useConnectionStore();
const ui = useUiStore();
const dialogOpen = ref(false);
const mounted = ref(false);
watch(dialogOpen, value => { if (value) mounted.value = true; });

const running = computed(() => scenesStore.isRunning(props.scene.id));
const disabled = computed(() => running.value || connection.controlsBlocked);
const sceneGlow = computed(() => {
  const hint = `${props.scene.icon ?? ''} ${props.scene.name}`.toLowerCase();
  if (/power|exit|logout|离开|离家|关闭|全关/.test(hint)) return 'rgb(148 163 184 / 24%)';
  if (/sleep|weather-night|睡|夜/.test(hint)) return 'rgb(168 139 250 / 34%)';
  if (/controller|gamepad|movie|游戏|观影/.test(hint)) return 'rgb(56 189 248 / 36%)';
  if (/home|sunny|回家|早安/.test(hint)) return 'rgb(74 222 128 / 32%)';
  return 'rgb(120 160 255 / 26%)';
});

watch(
  () => ui.screensaverActive,
  (active) => {
    if (active) {
      dialogOpen.value = false;
    }
  },
);

async function runAndClose(): Promise<void> {
  await scenesStore.executeScene(props.scene.id);
  dialogOpen.value = false;
}

let timer: ReturnType<typeof setTimeout>;
let held = false;
function cancel() { clearTimeout(timer); }
function press(e: PointerEvent) {
  if (e.button !== 0) return;
  held = false;
  timer = setTimeout(() => { held = true; dialogOpen.value = true; }, 500);
}
onBeforeUnmount(cancel);
onDeactivated(() => {
  cancel();
  held = false;
  dialogOpen.value = false;
});
</script>

<template>
  <button class="scene-chip-run" :data-loading="running || undefined" :aria-disabled="disabled"
    :aria-label="scene.name" :style="{ '--scene-glow': sceneGlow }" @touchend="held && $event.preventDefault()" @pointerdown="press" @pointerup="cancel" @pointerleave="cancel"
    @pointercancel="cancel" @blur="cancel" @contextmenu.prevent @keydown.shift.enter.prevent="dialogOpen = true"
    @click="!disabled && (!held || !$event.detail) && scenesStore.executeScene(scene.id)">
    <span class="glass"><MdiIcon :path="resolveSceneIcon(scene.icon)" :size="26" /></span>
    <span class="scene-name">{{ scene.name }}</span>
  </button>
  <SceneDetailDialog v-if="mounted" @closed="mounted = false" v-model:open="dialogOpen" :scene="scene"
    :running="running" :disabled="disabled" @run="runAndClose" />
</template>

<style scoped>
.scene-chip-run {
  display: grid; justify-items: center; align-content: start; gap: 8px; border: 0; background: none;
  min-width: 0; padding: 0; font-size: var(--text-sm); font-weight: 500;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
}
.glass {
  display: grid; place-items: center; position: relative; width: 64px; height: 64px;
  border-radius: 50%;
  border: 1px solid transparent;
  background:
    radial-gradient(85% 85% at 28% 22%, var(--scene-glow, transparent), transparent 68%) padding-box,
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--color-surface), var(--color-surface)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: inset 0 1px 0 var(--glass-hi), 0 8px 20px color-mix(in oklab, var(--scene-glow, transparent) 55%, transparent), var(--shadow-tile);
  transition: scale var(--duration-spring) var(--ease-spring-snappy), background-color var(--duration-base) var(--ease-out), box-shadow var(--duration-base) var(--ease-out), filter var(--duration-fast) var(--ease-out);
}
@media (hover: hover) and (pointer: fine) {
  .scene-chip-run:not([aria-disabled="true"]):hover .glass {
    box-shadow: inset 0 1px 0 var(--glass-hi), 0 10px 26px color-mix(in oklab, var(--scene-glow, transparent) 72%, transparent), var(--shadow-tile-on);
    filter: brightness(1.06);
  }
}
.scene-chip-run[aria-disabled="true"]:not([data-loading]) { color: var(--color-ink-muted); opacity: .5; }
@media (prefers-reduced-motion: no-preference) {
  .scene-chip-run:not([aria-disabled="true"]):active .glass {
    scale: .92;
    transition-duration: var(--duration-press), var(--duration-base);
    transition-timing-function: var(--ease-out);
  }
}
.scene-name { max-width: 100%; overflow-wrap: anywhere; text-wrap: balance; }
[data-loading] .glass::after {
  content: ''; position: absolute; inset: -3px; border-radius: inherit;
  border: 2px solid currentColor; animation: pulse 1.1s ease-in-out infinite alternate;
}
@keyframes pulse { from { opacity: .15; } to { opacity: .8; } }
@media (prefers-reduced-motion: reduce) {
  [data-loading] .glass::after { animation: none; opacity: .65; }
}
</style>
