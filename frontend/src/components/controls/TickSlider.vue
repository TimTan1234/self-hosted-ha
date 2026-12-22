<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { Field, FieldLabel } from '@ui-sdk/vue/field';
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from '@ui-sdk/vue/slider';
import { useThrottle } from '@/composables/useThrottle';

type SliderVal = number | [number, number];

const props = withDefaults(
  defineProps<{
    modelValue: SliderVal;
    label: string;
    displayValue: string;
    min: number;
    max: number;
    step?: number;
    disabled?: boolean;
    ticks?: number;
    trackVariant?: 'default' | 'color-temp' | 'brightness';
    fineStep?: number;
    thumbLabels?: [string, string];
    minStepsBetweenThumbs?: number;
    minLabel?: string;
    maxLabel?: string;
  }>(),
  {
    step: 1,
    disabled: false,
    ticks: 21,
    trackVariant: 'default',
    thumbLabels: undefined,
    minStepsBetweenThumbs: 1,
    minLabel: undefined,
    maxLabel: undefined,
  },
);

const emit = defineEmits<{
  dragStart: [];
  preview: [value: SliderVal];
  send: [value: SliderVal];
  dragEnd: [];
}>();

const dragging = ref(false);
const localValue = ref<number | number[]>(
  Array.isArray(props.modelValue) ? [...props.modelValue] : props.modelValue,
);
let lastSentKey = '';
let endListenersAttached = false;

watch(
  () => props.modelValue,
  (next) => {
    if (dragging.value) return;
    localValue.value = Array.isArray(next) ? [...next] : next;
  },
  { deep: true },
);

const isRange = computed(() => Array.isArray(localValue.value));

function normalizeVal(val: number | number[]): SliderVal {
  if (Array.isArray(val)) {
    return [Number(val[0] ?? props.min), Number(val[1] ?? props.max)];
  }
  return Number(val);
}

const throttledSend = useThrottle((val: SliderVal) => {
  const key = JSON.stringify(val);
  lastSentKey = key;
  emit('send', val);
}, 200);

function handleWindowPointerRelease(): void {
  queueMicrotask(() => {
    if (dragging.value) {
      finishDrag(true);
    }
  });
}

function handleWindowBlur(): void {
  if (dragging.value) {
    finishDrag(false);
  }
}

function attachDragEndListeners(): void {
  if (endListenersAttached || typeof window === 'undefined') return;
  endListenersAttached = true;
  window.addEventListener('pointerup', handleWindowPointerRelease, true);
  window.addEventListener('pointercancel', handleWindowPointerRelease, true);
  window.addEventListener('lostpointercapture', handleWindowPointerRelease, true);
  window.addEventListener('blur', handleWindowBlur);
}

function detachDragEndListeners(): void {
  if (!endListenersAttached || typeof window === 'undefined') return;
  endListenersAttached = false;
  window.removeEventListener('pointerup', handleWindowPointerRelease, true);
  window.removeEventListener('pointercancel', handleWindowPointerRelease, true);
  window.removeEventListener('lostpointercapture', handleWindowPointerRelease, true);
  window.removeEventListener('blur', handleWindowBlur);
}

function finishDrag(flushFinal: boolean, committedVal?: SliderVal): void {
  if (!dragging.value) return;
  detachDragEndListeners();
  const finalVal = committedVal ?? normalizeVal(localValue.value);
  if (flushFinal) {
    const key = JSON.stringify(finalVal);
    if (key !== lastSentKey) {
      throttledSend.flush(finalVal);
    } else {
      throttledSend.cancel();
    }
  } else {
    throttledSend.cancel();
  }
  // lastSentKey stays until the next drag: window pointerup can end this one before the slider commits.
  dragging.value = false;
  emit('dragEnd');
}

function nudge(direction: number): void {
  if (props.disabled || dragging.value || !props.fineStep || Array.isArray(props.modelValue)) return;
  const value = Math.min(props.max, Math.max(props.min, props.modelValue + direction * props.fineStep));
  if (value !== props.modelValue) emit('send', value);
}

watch(() => props.disabled, disabled => {
  if (disabled) finishDrag(false);
});

function onValueChange(next: number | number[]): void {
  if (props.disabled) return;
  const normalized = normalizeVal(next);
  if (!dragging.value) {
    dragging.value = true;
    lastSentKey = '';
    attachDragEndListeners();
    emit('dragStart');
  }
  localValue.value = Array.isArray(normalized) ? [...normalized] : normalized;
  emit('preview', normalized);
  throttledSend.call(normalized);
}

function onValueCommit(next: number | number[]): void {
  if (props.disabled) return;
  const normalized = normalizeVal(next);
  localValue.value = Array.isArray(normalized) ? [...normalized] : normalized;
  if (!dragging.value) {
    const key = JSON.stringify(normalized);
    if (key !== lastSentKey) {
      throttledSend.flush(normalized);
    } else {
      throttledSend.cancel();
    }
    return;
  }
  finishDrag(true, normalized);
}

onUnmounted(() => {
  finishDrag(false);
});
</script>

<template>
  <Field class="tick-slider-box" :class="{ precise: fineStep }" :disabled="disabled || undefined">
    <div class="tick-slider-label">
      <FieldLabel class="slider-title">{{ label }}</FieldLabel>
      <div v-if="fineStep && !isRange" class="fine-tune">
        <button type="button" :aria-label="'降低' + label"
          :disabled="disabled || dragging || Number(modelValue) <= min" @click="nudge(-1)">−</button>
        <span class="slider-val tabular-nums">{{ displayValue }}</span>
        <button type="button" :aria-label="'提高' + label"
          :disabled="disabled || dragging || Number(modelValue) >= max" @click="nudge(1)">+</button>
      </div>
      <span v-else class="slider-val tabular-nums">{{ displayValue }}</span>
    </div>

    <div class="tick-ruler" aria-hidden="true">
      <i v-for="idx in ticks" :key="idx" :class="{ major: (idx - 1) % 5 === 0 }" />
    </div>

    <Slider
      :value="localValue"
      :min="min"
      :max="max"
      :step="step"
      :min-steps-between-thumbs="isRange ? minStepsBetweenThumbs : undefined"
      :disabled="disabled"
      class="warm-slider"
      :data-variant="trackVariant"
      @value-change="onValueChange"
      @value-commit="onValueCommit"
    >
      <SliderControl class="warm-slider-control">
        <SliderTrack class="warm-slider-track">
          <SliderIndicator class="warm-slider-indicator" />
          <template v-if="isRange">
            <SliderThumb
              :index="0"
              class="warm-slider-thumb"
              :aria-label="thumbLabels?.[0] ?? `${label}下限`"
            />
            <SliderThumb
              :index="1"
              class="warm-slider-thumb"
              :aria-label="thumbLabels?.[1] ?? `${label}上限`"
            />
          </template>
          <SliderThumb
            v-else
            class="warm-slider-thumb"
            :aria-label="thumbLabels?.[0] ?? label"
          />
        </SliderTrack>
      </SliderControl>
    </Slider>

    <div v-if="minLabel || maxLabel" class="tick-bounds tabular-nums" aria-hidden="true">
      <span>{{ minLabel ?? min }}</span>
      <span>{{ maxLabel ?? max }}</span>
    </div>
  </Field>
</template>

<style scoped>
.tick-slider-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.tick-slider-box[data-disabled] {
  opacity: 0.55;
}

.tick-slider-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  margin-bottom: 10px;
}

.slider-title {
  font-weight: 500;
}

.slider-val {
  color: var(--color-ink);
  font-weight: 600;
}

.tick-ruler {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  height: 12px;
  margin-bottom: 8px;
  padding: 0 14px;
  opacity: 0.78;
}

.tick-ruler i {
  display: block;
  width: 1px;
  height: 6px;
  background: var(--color-border-control);
}

.tick-ruler i.major {
  height: 11px;
  background: var(--color-ink-subtle);
}

.warm-slider-control {
  display: flex;
  align-items: center;
  min-height: var(--touch-min);
  padding: 0 14px;
  cursor: pointer;
  touch-action: none;
}

.warm-slider-track {
  position: relative;
  width: 100%;
  height: 12px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  border: 1px solid var(--color-border-control);
}

.warm-slider[data-variant='color-temp'] .warm-slider-track {
  background: linear-gradient(to right, var(--raw-dark-warm), var(--raw-dark-ink), var(--raw-dark-cool));
}

.warm-slider-indicator {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
}

.warm-slider[data-variant='color-temp'] .warm-slider-indicator {
  background: transparent;
}

.warm-slider-thumb {
  position: absolute;
  top: 50%;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  border: 3px solid var(--color-surface-active);
  box-shadow: var(--shadow-control);
}

.tick-bounds {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 2px;
  padding: 0 14px;
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}

.warm-slider-thumb:has(:focus-visible) {
  box-shadow: var(--ring-focus);
}

.warm-slider[data-disabled] .warm-slider-control {
  cursor: not-allowed;
}
.precise { padding: 10px 16px; }
.precise .tick-slider-label { margin-bottom: 0; }
.precise .tick-ruler { margin: 0; }
.precise .tick-ruler i { height: 4px; }
.precise .tick-ruler i.major { height: 8px; }
.fine-tune {
  display: inline-grid; grid-template-columns: 44px 74px 44px;
  align-items: center; text-align: center; background: var(--color-surface);
  border-radius: 14px; font-size: 16px;
}
.fine-tune button {
  height: 44px; border-radius: inherit; font-size: 22px;
  background: transparent; color: var(--color-accent-text); border: 0;
}
.fine-tune button:hover:enabled { background: var(--color-accent-soft); }
.fine-tune button:disabled { opacity: .35; }
.warm-slider[data-variant='brightness'] .warm-slider-indicator {
  background: linear-gradient(90deg, #ae7840, #ffca78);
}
.warm-slider[data-variant='color-temp'] .warm-slider-thumb {
  background: white; border-color: #34485b; box-shadow: 0 0 0 2px white;
}
</style>
