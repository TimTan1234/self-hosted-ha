<script setup lang="ts">
import { computed } from 'vue';
import { Slider, SliderControl, SliderIndicator, SliderThumb, SliderTrack } from '@ui-sdk/vue/slider';
import { useSliderDrag, type SliderEvents, type SliderVal } from './useSliderDrag';

const props = withDefaults(defineProps<{
  modelValue: SliderVal;
  label: string;
  min: number;
  max: number;
  step?: number;
  unit: string;
  orientation?: 'horizontal' | 'vertical';
  disabled?: boolean;
  commitOnly?: boolean;
  empty?: boolean;
  temperature?: boolean;
  minStepsBetweenThumbs?: number;
  thumbLabels?: [string, string];
}>(), { step: 1, orientation: 'vertical', disabled: false, minStepsBetweenThumbs: 1 });
const emit = defineEmits<SliderEvents>();
const { dragging, localValue, isRange, onValueChange, onValueCommit } = useSliderDrag(props, emit);
const low = computed(() => !isRange.value && Number(localValue.value) - props.min < .24 * (props.max - props.min));
const format = (value: number) => value + props.unit;
</script>

<template>
  <Slider class="value-slider" :orientation="orientation" :value="localValue" :aria-label="label"
    :class="{ temperature, range: isRange, low, empty: empty && !dragging }" :format="format"
    :min="min" :max="max" :step="step" :disabled="disabled" :min-steps-between-thumbs="minStepsBetweenThumbs"
    @value-change="onValueChange" @value-commit="onValueCommit">
    <SliderControl class="value-control">
      <SliderTrack class="value-track">
        <SliderIndicator v-if="!temperature" class="value-fill" />
        <SliderThumb v-for="(_, i) in isRange ? 2 : 1" :key="i" :index="i" class="value-thumb"
          :aria-label="isRange ? thumbLabels?.[i] ?? label + (i ? '上限' : '下限') : label" />
      </SliderTrack>
      <span v-if="$slots.default" class="value-icon"><slot /></span>
    </SliderControl>
  </Slider>
</template>

<style scoped>
.value-slider {
  position: relative; width: 164px; height: 100%; border-radius: 44px;
  background: var(--big-track, var(--groove-bg)); color: var(--big-ink, var(--color-ink));
  --slider-edge: var(--groove-shadow), var(--shadow-tile);
  box-shadow: var(--slider-edge);
}
.value-slider:not(.temperature, .range) { box-shadow: var(--dark, var(--slider-edge)) var(--light, none); }
.value-slider:not(.temperature, .range) .value-control::after {
  content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
  box-shadow: var(--light, var(--slider-edge)) var(--dark, none);
}
.value-control { position: relative; width: 100%; height: 100%; overflow: hidden; border-radius: inherit; touch-action: none; }
.value-track { position: relative; width: 100%; height: 100%; }
.value-fill {
  width: 100%; border-radius: 12px 12px 0 0;
  background: var(--big-fill, var(--color-surface-active));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 45%);
}
.value-slider:not(.range, [data-orientation="horizontal"]) .value-fill {
  height: 100% !important; bottom: 0 !important;
  translate: 0 calc(100% - var(--slider-indicator-size, 0%));
}
[data-orientation="horizontal"].value-slider:not(.range) .value-fill {
  width: 100% !important; inset-inline-start: 0 !important;
  translate: calc(var(--slider-indicator-size, 0%) - 100%) 0;
}
.range:not([data-orientation="horizontal"]) .value-fill {
  height: 100% !important; bottom: 0 !important;
  clip-path: inset(calc(100% - var(--slider-indicator-start, 0%) - var(--slider-indicator-size, 0%)) 0 var(--slider-indicator-start, 0%) 0 round 12px);
}
.value-slider:not([data-dragging]) .value-fill {
  transition: translate var(--duration-base) var(--ease-out), clip-path var(--duration-base) var(--ease-out), opacity var(--duration-fast) var(--ease-out), background-color var(--duration-base) var(--ease-out);
}
.value-fill::before { content: ''; position: absolute; left: 50%; top: 10px; width: 36px; height: 5px; margin-left: -18px; border-radius: 3px; background: currentColor; opacity: .28; }
.low .value-fill::before, .range .value-fill::before { display: none; }
.empty .value-fill { opacity: 0; }
.empty:not(.range, [data-orientation="horizontal"]) .value-fill { translate: 0 100%; }
[data-orientation="horizontal"].empty:not(.range) .value-fill { translate: -100% 0; }
.value-icon { position: absolute; left: 50%; bottom: 24px; translate: -50%; pointer-events: none; color: var(--icon-ink, inherit); }
.value-thumb { width: 44px; height: 44px; translate: -50% 50%; }
[data-orientation="horizontal"] .value-thumb { translate: -50% -50%; }
.value-slider:has(:focus-visible) { outline: 2px solid var(--color-ink); outline-offset: 3px; }
.range .value-fill { border-radius: 12px; }
.range:not(.empty) .value-thumb::after {
  content: ''; position: absolute; inset: 50% 4px auto; height: 4px; translate: 0 -50%;
  border-radius: 2px; background: currentColor; opacity: .4; pointer-events: none;
}
.range .value-thumb:has(:focus-visible) { box-shadow: var(--ring-focus); }
/* 无设备范围时保留从冷光到暖光的色温示意。 */
.temperature { width: 76px; border-radius: 38px; background: var(--ct-track, linear-gradient(#cfe0ff, #fff 34%, #ffdcae 62%, #ff9f45)); }
.temperature.empty:not(:has(:focus-visible)) .value-thumb { opacity: 0; }
.temperature .value-control { padding-block: 38px; }
/* 白边和阴影区分色温滑块与同色轨道。 */
.temperature .value-thumb {
  width: 60px; height: 60px; border-radius: 50%; border: 5px solid #fff; background: var(--c, var(--color-ink-muted));
  box-shadow: 0 4px 14px rgb(0 0 0 / 34%), 0 1px 3px rgb(0 0 0 / 22%), inset 0 1px 1px rgb(255 255 255 / 65%);
  transition: scale var(--duration-spring) var(--ease-spring-snappy), background-color var(--duration-base) var(--ease-out), opacity var(--duration-fast) var(--ease-out);
}
.value-slider.temperature:not([data-dragging]) .value-thumb {
  transition: bottom var(--duration-base) var(--ease-out), background-color var(--duration-base) var(--ease-out), opacity var(--duration-fast) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (prefers-reduced-motion: no-preference) {
  .value-slider.temperature[data-dragging] .value-thumb { scale: 1.07; }
}
[data-orientation="horizontal"].value-slider { width: 100%; height: 64px; }
[data-orientation="horizontal"] .value-fill { height: 100%; width: auto; border-radius: 0 12px 12px 0; }
[data-orientation="horizontal"] .value-fill::before { inset: 50% 10px auto auto; width: 5px; height: 28px; margin: -14px 0 0; }
</style>
