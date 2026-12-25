import { computed, onBeforeUnmount, onDeactivated, ref, watch, type Ref } from 'vue';
import type { Device } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useThrottle } from '@/composables/useThrottle';
import { fanPctToStepIndex, fanStepIndexToPct, resolveFanSpeedCount } from '@/utils/deviceMeta';
import { tileLevel } from './tileState';

export function supportsTileDrag(device: Device) {
  const action = { light: 'set_brightness', cover: 'set_position', fan: 'set_percentage' }[device.type as 'light' | 'fan' | 'cover'];
  return !!action && device.actions.includes(action);
}

export function useTileDrag(device: Ref<Device>, offline: Ref<boolean>, hold?: () => void) {
  const store = useDevicesStore();
  const draft = ref<number>();
  const blocked = computed(() => offline.value || !!store.powerReview);
  const adjustable = computed(() => !blocked.value && supportsTileDrag(device.value));
  let start: { id: number; x: number; y: number; value: number; width: number; device: Device } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let suppress = false;
  let lastSent: number | undefined;
  const send = useThrottle((d: Device, value: number) => {
    if (blocked.value) return;
    lastSent = value;
    if (d.type === 'light') void store.dispatchAction(d.alias, 'set_brightness', { brightness: value });
    if (d.type === 'fan') void store.dispatchAction(d.alias, 'set_percentage', { percentage: value });
  }, 200);

  function finish(event?: Event) {
    if (!start || (event && 'pointerId' in event && event.pointerId !== start.id)) return;
    const d = start.device;
    start = undefined;
    clearTimeout(timer);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    window.removeEventListener('blur', finish);
    if (suppress) timer = setTimeout(() => { suppress = false; }, 0);
    const value = draft.value;
    if (value == null) return;
    draft.value = undefined;
    send.cancel();
    if (event?.type === 'pointerup' && !blocked.value) {
      if (d.type === 'cover') void store.dispatchAction(d.alias, 'set_position', { position: value });
      else if (value !== lastSent) send.flush(d, value);
    }
    if (d.type !== 'cover') store.endDrag(d.alias);
  }

  function move(e: PointerEvent) {
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x;
    const dy = Math.abs(e.clientY - start.y);
    const d = start.device;
    if (draft.value == null) {
      if (suppress || Math.max(Math.abs(dx), dy) <= 8) return;
      clearTimeout(timer);
      suppress = true;
      if (Math.abs(dx) <= dy || !adjustable.value || (!start.value && dx < 0 && d.type === 'light')) return;
      if (d.type !== 'cover') store.beginDrag(d.alias);
    }
    let value = Math.min(100, Math.max(d.type === 'light' ? 1 : 0, Math.round(start.value + dx * 100 / start.width)));
    if ('percentage_step' in d) {
      const steps = resolveFanSpeedCount(d.percentage_step);
      value = fanStepIndexToPct(fanPctToStepIndex(value, steps), steps);
    }
    if (draft.value === value) return;
    draft.value = value;
    if (d.type === 'cover') return;
    store.previewDragState(d.alias, d.type === 'light' ? { on: true, brightness: value } : { on: value > 0, percentage: value });
    send.call(d, value);
  }

  function down(e: PointerEvent) {
    if (start || e.button !== 0 || e.isPrimary === false) return;
    clearTimeout(timer);
    suppress = false;
    if (!hold && !adjustable.value) return;
    lastSent = undefined;
    const d = device.value;
    start = { id: e.pointerId, x: e.clientX, y: e.clientY, value: tileLevel(d) ?? 0,
      width: (e.currentTarget as HTMLElement).getBoundingClientRect().width, device: d };
    if (hold) timer = setTimeout(() => { suppress = true; hold(); }, 500);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  }

  function touchEnd(event: TouchEvent) {
    if (suppress && event.cancelable) event.preventDefault();
  }

  function consumeClick() {
    if (!suppress) return false;
    suppress = false;
    return true;
  }
  watch(blocked, value => { if (value) finish(); });
  onBeforeUnmount(() => finish());
  onDeactivated(() => finish());
  return { draft, adjustable, down, touchEnd, consumeClick };
}
