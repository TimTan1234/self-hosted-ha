<script setup lang="ts">
import { mdiCubeOutline, mdiViewGridOutline } from '@mdi/js';
import MdiIcon from './MdiIcon.vue';

defineProps<{ spatial: boolean; wall?: boolean }>();
const emit = defineEmits<{ select: [boolean] }>();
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
    <button v-for="value in [true, false]" :key="Number(value)" role="radio" :aria-checked="spatial === value"
      :aria-label="value ? '3D 视图' : '卡片视图'" :tabindex="spatial === value ? 0 : -1" @click="emit('select', value)">
      <MdiIcon :path="value ? mdiCubeOutline : mdiViewGridOutline" :size="wall ? 24 : 20" />
    </button>
  </div>
</template>

<style scoped>
.segments.views { --seg-pad-y: 0px; --seg-pad-x: 2px; padding: var(--seg-pad-y) var(--seg-pad-x); width: 96px; flex: none;
  background: var(--light, var(--color-surface)) var(--dark, var(--glass-chip));
  box-shadow: var(--light, var(--glass-shadow)) var(--dark, inset 0 0 0 1px var(--glass-ring)); }
.segments.views.wide { --seg-pad-y: 2px; width: 116px; }
.segments.views button { min-width: 0; min-height: 0; height: 44px; display: grid; place-items: center; }
.segments.views.wide button { height: 52px; }
</style>
