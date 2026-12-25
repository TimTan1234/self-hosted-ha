<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { Device } from '@/api/types';
import { fitRooms, type Cell } from '@/utils/homePlan';
import { pillTint, roomLayout } from '@/utils/room3d';
import { roomMetrics } from '@/utils/roomMetrics';
import { rgbStr } from '@/utils/colorTemp';
import { useRouter } from 'vue-router';
import { useUiStore } from '@/stores/ui';
import { transitionToRoom } from '@/utils/roomEntry';
import RoomModel from './RoomModel.vue';

const props = defineProps<{
  rooms: { id: string; name: string }[];
  devices: Device[];
  confirmed: (d: Device) => boolean;
}>();
const emit = defineEmits<{ fallback: [] }>();
const router = useRouter();
const ui = useUiStore();
let origin: { id: string; rect: DOMRect } | undefined;
function remember(event: MouseEvent, id: string) {
  origin = undefined;
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
  const cell = event.currentTarget as HTMLElement;
  if (cell.querySelector('canvas[data-frames]')) origin = { id, rect: cell.getBoundingClientRect() };
}
onBeforeUnmount(router.beforeResolve(to => {
  const from = origin;
  origin = undefined;
  if (!from || to.name !== 'room' || to.params.id !== from.id || !ui.spatial ||
      !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  return transitionToRoom(router, to.meta, from.rect);
}));

const loaded = ref(new Set<string>());
const failed = ref(new Set<string>());
const groups = computed(() => {
  const models: {
    id: string; name: string; temp?: string; devices: Device[]; source: NonNullable<ReturnType<typeof roomLayout>>;
  }[] = [];
  const pills = [];
  for (const { id, name } of props.rooms) {
    const devices = props.devices.filter(d => d.room === id);
    if (!devices.length) continue;
    const source = models.length < 8 && !failed.value.has(id) && roomLayout(id, devices);
    if (source) {
      const temp = roomMetrics(devices, props.confirmed).find(m => m.label === '温度')?.value.replace(/\s*°C/, '°');
      models.push({ id, name, temp, source, devices });
    } else {
      const color = pillTint(devices.filter(props.confirmed));
      pills.push({ id, name, tint: color && rgbStr(color, .3) });
    }
  }
  return { models, pills };
});
const next = computed(() => groups.value.models.find(r => !loaded.value.has(r.id))?.id);
const box = ref<HTMLElement>();
const pills = ref<HTMLElement>();
const width = ref(0), height = ref(0), row = ref(false);
function measure() {
  const el = box.value!;
  const rect = el.getBoundingClientRect();
  const below = parseFloat(getComputedStyle(el.closest('main')!).paddingBottom);
  const gap = parseFloat(getComputedStyle(el.parentElement!).rowGap);
  width.value = rect.width;
  row.value = innerWidth >= 768;
  height.value = Math.max(220, innerHeight - rect.top - scrollY - below - (pills.value ? pills.value.offsetHeight + gap : 0));
}
const observer = new ResizeObserver(measure);
onMounted(() => {
  const main = box.value!.closest('main')!;
  observer.observe(main);
  observer.observe(box.value!.parentElement!);
  observer.observe(box.value!);
  window.addEventListener('resize', measure);
  measure();
});
onBeforeUnmount(() => {
  observer.disconnect();
  window.removeEventListener('resize', measure);
});

const pen = document.createElement('canvas').getContext('2d')!;
const plan = computed(() => {
  const style = getComputedStyle(document.body);
  return fitRooms(groups.value.models.map(({ source, name, temp }) => {
    pen.font = '600 20px ' + style.getPropertyValue('--font-sans');
    let length = pen.measureText(name).width + 6;
    if (temp) {
      pen.font = '400 16px ' + style.getPropertyValue('--font-digits');
      length += pen.measureText(temp).width + 8;
    }
    return { ...source.layout, name: length };
  }), width.value, height.value, row.value);
});
function position(cell: Cell) {
  return {
    left: cell.x + 'px', top: cell.y + 'px', width: cell.w + 'px', height: cell.h + 'px',
    '--name': cell.name + 'px',
    '--shape': 'polygon(' + cell.shape.map(([x,y]) => x + 'px ' + y + 'px').join() + ')',
  };
}
</script>

<template>
  <section ref="box" class="models" :class="{ row }" aria-label="房间" :style="{ height: width ? plan.height + 'px' : undefined }">
    <template v-if="width">
      <RouterLink v-for="(r, i) in groups.models" :key="r.id" :to="'/room/' + r.id" draggable="false"
        @click.capture="remember($event, r.id)" class="cell" :class="{ right: plan.cells[i].right }" :style="position(plan.cells[i])">
        <RoomModel v-if="loaded.has(r.id) || next === r.id" :source="r.source" :devices="r.devices"
          @ready="loaded.add(r.id)" @failed="$event ? emit('fallback') : failed.add(r.id)" />
        <span class="name"><span>{{ r.name }}</span><small v-if="r.temp">{{ r.temp }}</small></span>
      </RouterLink>
    </template>
  </section>
  <nav v-if="groups.pills.length" ref="pills" class="pills" aria-label="其他房间">
    <RouterLink v-for="p in groups.pills" :key="p.id" :to="'/room/' + p.id" draggable="false"
      class="pill glass" :style="{ '--tint': p.tint }"><span>{{ p.name }}</span></RouterLink>
  </nav>
</template>

<style scoped>
.models { position: relative; }
.cell, .pill { color: inherit; text-decoration: none; transition: scale var(--duration-spring) var(--ease-spring-snappy); }
@media (prefers-reduced-motion: no-preference) {
  .cell:active, .pill:active { scale: .96; transition-duration: var(--duration-press); transition-timing-function: var(--ease-out); }
}
.cell { position: absolute; pointer-events: none; }
.cell::after { content: ''; position: absolute; inset: 0; pointer-events: auto; clip-path: var(--shape); }
.cell:focus-visible { outline: none; }
.cell:focus-visible .name { outline: 2px solid currentColor; outline-offset: 3px; }
.name {
  position: absolute; top: var(--name); left: 0; display: flex; align-items: baseline; gap: 8px;
  max-width: 100%; font: 600 1.25rem/26px var(--font-sans); pointer-events: auto;
}
.name span, .pill span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.right .name { left: auto; right: 0; }
.name small { flex: none; font: 400 1rem/26px var(--font-digits); color: var(--color-ink-muted); }
.row .name { left: 50%; translate: -50% 0; width: max-content; max-width: 100%; }
.pills { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
.pill {
  flex: 1 0 auto; min-width: 76px; max-width: 180px; height: 52px; padding: 0 18px;
  display: flex; align-items: center; justify-content: center; border-radius: 26px; font-weight: 500;
  background-image: linear-gradient(var(--tint, transparent) 0 0);
}
@media (max-width: 767px) {
  :global(.has-tabbar .main-content:has(.home-page .models)) { padding-bottom: calc(78px + max(20px, env(safe-area-inset-bottom))); }
}
</style>

<style>
::view-transition { pointer-events: none; }
::view-transition-group(root), ::view-transition-old(root), ::view-transition-new(root) { animation-duration: 120ms; }
</style>
