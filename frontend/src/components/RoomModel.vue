<script setup lang="ts">
import { watch } from 'vue';
import type { Device } from '@/api/types';
import type { Layout } from '@/utils/room3d';
import { useRoomLighting } from '@/composables/useRoomLighting';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';

const props = defineProps<{ source: { layout: Layout; url: string }; devices: Device[] }>();
const emit = defineEmits<{ ready: []; failed: [persist: boolean] }>();

const { header, lights, connection } = useRoomLighting(props);
const { canvas, current } = useSpatialCanvas(async (el, signal) => {
  const { room, loadRoom } = await import('@/spatial/room');
  signal.throwIfAborted();
  const data = await loadRoom(props.source.url, signal);
  signal.throwIfAborted();
  header.value = data.S;
  const stage = room(el, false, () => new DOMRect(0, 0, el.clientWidth, el.clientHeight));
  try {
    stage.set(data, props.source.layout, lights.value!);
    return {
      ...stage,
      async start() {
        await stage.prepare();
        if (signal.aborted) return;
        emit('ready');
      },
    };
  } catch (error) {
    stage.dispose();
    throw error;
  }
}, persist => emit('failed', persist));
watch(lights, next => { if (next) current()?.update(next, false); });
</script>

<template>
  <canvas ref="canvas" :class="{ dim: connection.controlsBlocked }" aria-hidden="true" />
</template>

<style scoped>
canvas { display: block; width: 100%; height: 100%; opacity: 0; }
canvas[data-frames] { opacity: 1; }
canvas[data-frames].dim { opacity: .5; }
@media (prefers-reduced-motion: no-preference) { canvas { transition: opacity 300ms var(--ease-out); } }
</style>
