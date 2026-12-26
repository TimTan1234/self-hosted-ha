<script setup lang="ts">
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import type { Device } from '@/api/types';
import type { Layout } from '@/utils/room3d';
import { getActor, makeActor, moveSlot, rest, type Actor } from '@/spatial/actors';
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

function makeOwner() {
  return { discarded, light: () => lights.value!, failed: (persist: boolean) => emit('failed', persist) };
}

function detach() {
  retry?.disconnect();
  const prev = actor;
  actor = undefined;
  if (prev?.slot && prev.slot === slot.value) {
    prev.slot = prev.home = undefined;
    queueMicrotask(() => {
      if (!prev.discarded && !prev.lent && !prev.slot) rest(prev);
    });
  }
}

async function attach() {
  const host = slot.value;
  if (!host || gone) return;
  try {
    const known = getActor(props.id);
    const resolved = known ?? await makeActor(props.id, props.source, host, false, data => {
      header.value = data.S;
      return lights.value!;
    });
    if (gone || slot.value !== host) {
      if (!resolved.lent && !resolved.slot && !resolved.discarded) rest(resolved);
      return;
    }
    actor = resolved;
    header.value = resolved.data.S;
    if (known) {
      moveSlot(resolved, host, makeOwner());
    } else {
      resolved.home = makeOwner();
      resolved.slot = host;
      if (!resolved.lent && resolved.canvas.parentElement !== host) rest(resolved);
    }
    if (!resolved.lent && !resolved.discarded) {
      if (!connection.controlsBlocked && lights.value) resolved.stage.update(lights.value, true);
      if (known && !resolved.stage.isHeld()) resolved.stage.redraw();
    }
    emit('ready');
  } catch {
    if (!gone) emit('failed', false);
  }
}

onMounted(attach);
onDeactivated(() => { active = false; });
onActivated(() => {
  active = true;
  retry?.disconnect();
  if (!actor || actor.discarded) void attach();
  else if (!actor.lent && actor.canvas.parentElement === actor.slot) {
    if (!connection.controlsBlocked && lights.value) actor.stage.update(lights.value, true);
    if (!actor.stage.isHeld()) actor.stage.redraw();
  }
});
onBeforeUnmount(() => {
  gone = true;
  detach();
});
watch(lights, (next, prev) => {
  if (active && next && prev && !connection.controlsBlocked && actor && !actor.discarded && !actor.lent) {
    actor.stage.update(next, false);
  }
});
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
