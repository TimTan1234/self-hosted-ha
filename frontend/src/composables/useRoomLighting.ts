import { computed, onBeforeUnmount, ref, shallowRef, type ComputedRef } from 'vue';
import type { Device } from '@/api/types';
import type { Header } from '@/spatial/roomFile';
import { useConnectionStore } from '@/stores/connection';
import { useUiStore } from '@/stores/ui';
import { daylight, lighting, type Layout } from '@/utils/room3d';

export function useRoomLighting(props: { source: {layout: Layout}; devices: Device[] },
  preview?: ComputedRef<{alias: string; value: number} | undefined>) {
  const ui = useUiStore();
  const connection = useConnectionStore();
  const header = shallowRef<Header>();
  const day = ref(daylight(new Date()));
  const timer = setInterval(() => {
    const next = daylight(new Date());
    if (Math.abs(next - day.value) >= .01) day.value = next;
  },60000);
  const lights = computed<ReturnType<typeof lighting> | undefined>(previous => {
    if (!header.value) return;
    if (previous && connection.controlsBlocked) return previous;
    const next = lighting(header.value, props.source.layout, props.devices, day.value, ui.displayDark, preview?.value);
    return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
  });
  onBeforeUnmount(() => clearInterval(timer));
  return { header, lights, connection };
}
