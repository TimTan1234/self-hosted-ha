<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import type { Device } from '@/api/types';
import { fitRooms, type Cell } from '@/utils/homePlan';
import { pillTint, roomLayout } from '@/utils/room3d';
import { roomMetrics } from '@/utils/roomMetrics';
import { rgbStr } from '@/utils/colorTemp';
import RoomModel from './RoomModel.vue';
import { warm } from '@/utils/warm';

const props = defineProps<{
  rooms: { id: string; name: string }[];
  devices: Device[];
  confirmed: (d: Device) => boolean;
}>();
const emit = defineEmits<{ fallback: [] }>();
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
const shown = ref(true);
const next = computed(() => shown.value ? groups.value.models.find(r => !loaded.value.has(r.id))?.id : undefined);
const box = ref<HTMLElement>();
const pills = ref<HTMLElement>();
const width = ref(0), height = ref(0), row = ref(false);
let warmed = false;
watch(() => shown.value && !!width.value && !next.value, drawn => {
  if (!drawn || warmed) return;
  warmed = true;
  warm(props.devices.some(d => d.type === 'vehicle' || d.type === 'ev_charger'));
}, { flush: 'post' });
onDeactivated(pause);
onActivated(resume);
function measure() {
  const el = box.value;
  if (!shown.value || !el?.closest('main')) return;
  // Layout sizes, not painted ones: a running scale must not change the plan.
  let top = 0;
  for (let node: HTMLElement | null = el; node; node = node.offsetParent as HTMLElement | null) top += node.offsetTop;
  const below = parseFloat(getComputedStyle(el.closest('main')!).paddingBottom);
  const gap = parseFloat(getComputedStyle(el.parentElement!).rowGap);
  width.value = el.offsetWidth;
  row.value = innerWidth >= 768;
  height.value = Math.max(220, innerHeight - top - below - (pills.value ? pills.value.offsetHeight + gap : 0));
}
const observer = new ResizeObserver(measure);
function resume() {
  shown.value = true;
  const main = box.value!.closest('main')!;
  if (!main) return;
  observer.observe(main);
  observer.observe(box.value!.parentElement!);
  observer.observe(box.value!);
  window.addEventListener('resize', measure);
  measure();
}
function pause() {
  shown.value = false;
  observer.disconnect();
  window.removeEventListener('resize', measure);
}
onMounted(resume);
onBeforeUnmount(pause);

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
        class="cell" :class="{ right: plan.cells[i].right }" :style="position(plan.cells[i])">
        <RoomModel v-if="loaded.has(r.id) || next === r.id" :id="r.id" :source="r.source" :devices="r.devices"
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
