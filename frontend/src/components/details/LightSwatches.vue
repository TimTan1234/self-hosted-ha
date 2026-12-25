<script setup lang="ts">
import type { LightDevice } from '@/api/types';
import { COLOR_SWATCHES } from '@/utils/deviceMeta';
defineProps<{ display: LightDevice; offline: boolean }>();
const emit = defineEmits<{ select: [rgb: [number, number, number]]; more: [] }>();
function sameRgb(a: [number, number, number] | null, b: [number, number, number]): boolean {
  return Boolean(a && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
}
</script>

<template>
  <div class="swatches" role="group" aria-label="灯光颜色">
    <button v-for="swatch in COLOR_SWATCHES" :key="swatch.label" :aria-label="swatch.label"
      :aria-pressed="display.on && sameRgb(display.rgb, swatch.rgb)"
      :disabled="offline" :style="offline ? undefined : { background: 'rgb(' + swatch.rgb.join(',') + ')' }"
      @click="emit('select',swatch.rgb)" />
    <label v-if="$slots.default" class="custom"><slot /></label>
    <button v-else class="custom" aria-label="自定义灯光颜色，打开详情" @click="emit('more')" />
  </div>
</template>
<style scoped>
.swatches { width: 100%; margin-top: 32px; padding: 0 8px; display: flex; justify-content: space-between; }
.swatches > * {
  position: relative; width: min(var(--touch-min), 14%); aspect-ratio: 1; min-height: 0; border: 0; padding: 0; border-radius: 50%;
  box-shadow: inset 0 1.5px 2px rgb(255 255 255 / 42%), inset 0 -1px 2px rgb(0 0 0 / 18%), 0 2px 8px rgb(0 0 0 / 18%);
  transition: box-shadow var(--duration-base) var(--ease-out), background-color var(--duration-base) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (prefers-reduced-motion: no-preference) {
  .swatches > :is(button:enabled, .custom):active {
    scale: .9;
    transition-duration: var(--duration-base), var(--duration-base), var(--duration-press);
    transition-timing-function: var(--ease-out);
  }
}
.swatches button[aria-pressed='true'] { box-shadow: inset 0 1.5px 2px rgb(255 255 255 / 50%), 0 0 0 3px var(--color-bg), 0 0 0 5px var(--color-ink), 0 4px 14px rgb(0 0 0 / 26%); }
/* 色环表示可选色相，不随主题变色。 */
.custom { background: conic-gradient(#ff6a5a, #ffd257, #63d38f, #62b8ff, #b08cff, #ff6a5a); }
.custom :slotted(input) { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.custom:has(:focus-visible), .swatches button:focus-visible { outline: 2px solid var(--color-ink); outline-offset: 5px; }
.device-drawer .swatches { padding: 0; }
[data-offline] .swatches > * { background: var(--color-ink-muted); }
</style>
