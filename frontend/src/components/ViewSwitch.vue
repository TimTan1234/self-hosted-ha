<script setup lang="ts">
import { nextTick, onUnmounted, ref } from 'vue';
import { mdiCubeOutline, mdiViewGridOutline } from '@mdi/js';
import MdiIcon from './MdiIcon.vue';

defineProps<{ spatial: boolean; wall?: boolean }>();
const emit = defineEmits<{ select: [boolean] }>();
const picked = ref<boolean>();
let seq = 0;
let alive = true;
onUnmounted(() => { alive = false; });
// The switch answers in the next frame. Building the other view takes longer, so it starts after that.
async function pick(value: boolean) {
  const token = ++seq;
  picked.value = value;
  await new Promise(painted => requestAnimationFrame(() => setTimeout(painted)));
  if (!alive || token !== seq) return;
  emit('select', value);
  await nextTick();
  if (token === seq) picked.value = undefined;
}
function move(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const button = event.target as HTMLButtonElement;
  const next = (event.key === 'Home' ? button.parentElement!.firstElementChild
    : event.key === 'End' ? button.parentElement!.lastElementChild
    : button.nextElementSibling ?? button.previousElementSibling) as HTMLButtonElement;
  next.focus();
  next.click();
}
</script>

<template>
  <div class="segments views" :class="{ wide: wall }" role="radiogroup" aria-label="视图" @keydown="move">
    <button v-for="value in [true, false]" :key="Number(value)" role="radio" :aria-checked="(picked ?? spatial) === value"
      :aria-label="value ? '3D 视图' : '卡片视图'" :tabindex="(picked ?? spatial) === value ? 0 : -1" @click="pick(value)">
      <MdiIcon :path="value ? mdiCubeOutline : mdiViewGridOutline" :size="wall ? 24 : 20" />
    </button>
  </div>
</template>

<style scoped>
.segments.views {
  --seg-pad-y: 2px; --seg-pad-x: 2px; padding: var(--seg-pad-y) var(--seg-pad-x); width: 98px; flex: none;
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: var(--liquid-shadow);
  -webkit-backdrop-filter: blur(26px) saturate(2.0) brightness(var(--liquid-bright));
  backdrop-filter: blur(26px) saturate(2.0) brightness(var(--liquid-bright));
}
@media (prefers-reduced-transparency: reduce) {
  .segments.views {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
.segments.views.wide { --seg-pad-y: 2px; width: 118px; }
.segments.views button { min-width: 0; min-height: 0; height: 44px; display: grid; place-items: center; }
.segments.views.wide button { height: 52px; }
</style>
