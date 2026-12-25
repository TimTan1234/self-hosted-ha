import { computed, onUnmounted, ref, watch } from 'vue';
import { useThrottle } from '@/composables/useThrottle';

export type SliderVal = number | [number, number];
export type SliderEvents = {
  dragStart: [];
  preview: [value: SliderVal];
  send: [value: SliderVal];
  dragEnd: [];
};

export function useSliderDrag(
  props: { modelValue: SliderVal; min: number; max: number; disabled: boolean; commitOnly?: boolean },
  emit: <K extends keyof SliderEvents>(event: K, ...args: SliderEvents[K]) => void,
) {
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

  function handleWindowPointerRelease(event: Event): void {
    queueMicrotask(() => {
      if (dragging.value) {
        finishDrag(!props.commitOnly || event.type !== 'pointercancel');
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
    if (!props.commitOnly) throttledSend.call(normalized);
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
  return { dragging, localValue, isRange, onValueChange, onValueCommit };
}
