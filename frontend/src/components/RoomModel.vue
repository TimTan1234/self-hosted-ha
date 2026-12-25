<script setup lang="ts">
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import type { Device } from '@/api/types';
import type { Layout } from '@/utils/room3d';
import { getActor, makeActor, rest, type Actor } from '@/spatial/actors';
import { useRoomLighting } from '@/composables/useRoomLighting';

const props = defineProps<{ id: string; source: { layout: Layout; url: string }; devices: Device[] }>();
const emit = defineEmits<{ ready: []; failed: [persist: boolean] }>();
const { header, lights, connection } = useRoomLighting(props);
const slot = ref<HTMLElement>();
let actor: Actor | undefined, gone = false;
let active = true;
let retry: IntersectionObserver | undefined;
function discarded() {
  if (!slot.value || gone) return;
  retry = new IntersectionObserver(entries => {
    if (!active || !entries.some(entry => entry.isIntersecting)) return;
    retry?.disconnect();
    if (actor?.discarded) void attach();
  });
  retry.observe(slot.value);
}
async function attach() {
  try {
    const known = getActor(props.id);
    actor = known ?? await makeActor(props.id, props.source, slot.value!, false, data => { header.value = data.S; return lights.value!; });
    header.value = actor.data.S;
    if (gone) {
      if (!actor.lent && !actor.slot) rest(actor);
      return;
    }
    actor.home = { discarded, light: () => lights.value!, failed: persist => emit('failed', persist) };
    actor.slot = slot.value;
    if (!actor.lent && (known || actor.canvas.parentElement !== slot.value)) rest(actor);
    emit('ready');
  } catch { if (!gone) emit('failed', false); }
}
onMounted(attach);
onDeactivated(() => { active = false; });
onActivated(() => {
  active = true;
  retry?.disconnect();
  if (actor?.discarded) void attach();
  else if (actor && !actor.lent && actor.canvas.parentElement === actor.slot) rest(actor);
});
onBeforeUnmount(() => {
  gone = true;
  retry?.disconnect();
  if (actor?.slot && actor.slot === slot.value) {
    actor.slot = actor.home = undefined;
    if (!actor.lent) rest(actor);
  }
});
watch(lights, next => { if (active && next && actor && !actor.discarded && !actor.lent) actor.stage.update(next, false); });
</script>

<template>
  <div ref="slot" class="slot" :class="{ dim: connection.controlsBlocked }" :data-room="id" />
</template>

<style scoped>
.slot { width: 100%; height: 100%; }
.slot :deep(canvas) { display: block; width: 100%; height: 100%; opacity: 0; }
.slot :deep(canvas[data-frames]) { opacity: 1; }
.slot.dim :deep(canvas[data-frames]) { opacity: .5; }
@media (prefers-reduced-motion: no-preference) { .slot :deep(canvas) { transition: opacity 300ms var(--ease-out); } }
</style>
