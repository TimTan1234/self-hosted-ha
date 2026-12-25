import { computed, defineAsyncComponent, ref, watch } from 'vue';
import type { Device } from '@/api/types';
import { useUiStore } from '@/stores/ui';
import { useSpatialSupport } from './useSpatialSupport';
import { roomLayout } from '@/utils/roomSource';

export function useRoomView(id: () => string, devices: () => Device[]) {
  const ui = useUiStore();
  const failed = ref(false);
  const supported = useSpatialSupport();
  const source = computed(() => supported.value ? roomLayout(id(), devices()) : undefined);
  const spatial = computed(() => !!source.value && ui.spatial && !failed.value);
  function select(value: boolean) {
    failed.value = false;
    ui.selectView(value);
  }
  function fallback(persist: boolean) {
    if (persist) select(false);
    else failed.value = true;
  }
  watch(id, () => { failed.value = false; });
  const RoomStage = defineAsyncComponent({
    loader: () => import('@/components/RoomStage.vue'),
    onError(_, _retry, fail) { fallback(false); fail(); },
  });
  return { source, spatial, select, fallback, RoomStage };
}
