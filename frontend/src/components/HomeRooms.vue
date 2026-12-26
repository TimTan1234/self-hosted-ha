<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { RouterLink } from 'vue-router';
import type { Device } from '@/api/types';
import { roomFocusMetrics, type RoomPortal } from '@/composables/useDashboardTelemetry';
import { getActor } from '@/spatial/actors';
import { onPicture } from '@/spatial/room';
import { useConnectionStore } from '@/stores/connection';
import { flight } from '@/utils/flight';
import { areaOriginRect, pickInitialFocus, planStage, swapSlot, type Rect, type StagePlace } from '@/utils/homePlan';
import { pillTint, roomLayout, wholeLayout } from '@/utils/room3d';
import { rgbStr } from '@/utils/colorTemp';
import RoomModel from './RoomModel.vue';
import { warm } from '@/utils/warm';

const FALLBACK_SPRING = 'cubic-bezier(0.22, 1, 0.36, 1)';

const props = defineProps<{
  rooms: { id: string; name: string }[];
  roomPortals: RoomPortal[];
  devices: Device[];
  confirmed: (d: Device) => boolean;
  running?: number;
}>();
const emit = defineEmits<{ fallback: [] }>();
const connection = useConnectionStore();
const loaded = ref(new Set<string>());
const failed = ref(new Set<string>());

const portalMap = computed(() => new Map(props.roomPortals.map((r) => [r.id, r])));

interface ModelEntry {
  id: string;
  name: string;
  whole: boolean;
  devices: Device[];
  source: NonNullable<ReturnType<typeof roomLayout>>;
  activeCount: number;
  occupied: boolean;
  hudDot: string | null;
  hudTint: string | null;
  hudTone?: 'ok' | 'cool' | 'danger';
  hudStatus: string | null;
}

const groups = computed(() => {
  const models: ModelEntry[] = [];
  const pills: { id: string; name: string; tint: string | null }[] = [];
  const whole = wholeLayout(props.devices);
  const wholeId = whole
    ? (props.rooms.some((r) => r.id === whole.layout.room) ? '__whole__' : whole.layout.room)
    : undefined;
  if (whole && wholeId && !failed.value.has(wholeId)) {
    const runningCount = props.running ?? 0;
    models.push({
      id: wholeId,
      name: '全屋',
      whole: true,
      devices: props.devices,
      source: whole,
      activeCount: runningCount,
      occupied: false,
      hudDot: runningCount ? 'var(--color-ink)' : null,
      hudTint: null,
      hudTone: undefined,
      hudStatus: runningCount ? `${runningCount} 开启` : null,
    });
  }
  for (const { id, name } of props.rooms) {
    const devices = props.devices.filter((d) => d.room === id);
    if (!devices.length) continue;
    const source = models.length < 8 && !failed.value.has(id) && roomLayout(id, devices);
    if (source) {
      const portal = portalMap.value.get(id);
      models.push({
        id,
        name,
        whole: false,
        devices,
        source,
        activeCount: portal?.activeCount ?? 0,
        occupied: portal?.occupied ?? false,
        hudDot: portal?.hudDot ?? null,
        hudTint: portal?.hudTint ?? null,
        hudTone: portal?.hudTone,
        hudStatus: portal?.hudStatus ?? null,
      });
    } else {
      const color = pillTint(devices.filter(props.confirmed));
      pills.push({ id, name, tint: color ? rgbStr(color, 0.3) : null });
    }
  }
  return { models, pills };
});

const slots = ref<string[]>([]);
let focusedFromLive = false;
let userSwapped = false;
let bigWasWhole = false;

function focusCandidates(list: ModelEntry[], live: boolean) {
  return list.map((m) => {
    if (m.whole || live) {
      return { id: m.id, occupied: m.occupied, activeCount: m.activeCount, whole: m.whole };
    }
    const { occupied, activeCount } = roomFocusMetrics(m.devices, (d) => d.available);
    return { id: m.id, occupied, activeCount, whole: m.whole };
  });
}

function onModelFailed(id: string, persist: boolean) {
  if (persist) {
    emit('fallback');
    return;
  }
  failed.value.add(id);
  if (!groups.value.models.length && !groups.value.pills.length) {
    emit('fallback');
  }
}

watch(
  [() => groups.value.models.map((m) => m.id).join(), () => connection.hasLiveSnapshot],
  () => {
    const list = groups.value.models;
    const ids = list.map((m) => m.id);
    if (!list.length) {
      slots.value = [];
      bigWasWhole = false;
      return;
    }
    const live = connection.hasLiveSnapshot;
    const prevBig = slots.value[0];
    const firstLive = !focusedFromLive && live;
    if (firstLive) focusedFromLive = true;
    const wholeLost = bigWasWhole && Boolean(prevBig) && !ids.includes(prevBig);
    if (!slots.value.length || (!userSwapped && (wholeLost || firstLive))) {
      const first = pickInitialFocus(focusCandidates(list, live));
      slots.value = first ? [first, ...ids.filter((id) => id !== first)] : ids;
    } else {
      slots.value = [
        ...slots.value.filter((id) => ids.includes(id)),
        ...ids.filter((id) => !slots.value.includes(id)),
      ];
    }
    bigWasWhole = Boolean(list.find((m) => m.id === slots.value[0])?.whole);
  },
  { immediate: true },
);

const orderedModels = computed(() => {
  const byId = new Map(groups.value.models.map((m) => [m.id, m]));
  return slots.value.map((id) => byId.get(id)).filter((m): m is ModelEntry => Boolean(m));
});
const bigRoom = computed(() => orderedModels.value[0]);
const smallRooms = computed(() => orderedModels.value.slice(1));

const shown = ref(true);
const next = computed(() =>
  shown.value ? orderedModels.value.find((r) => !loaded.value.has(r.id))?.id : undefined,
);
const box = ref<HTMLElement>();
const bigLinkEl = ref<ComponentPublicInstance | null>(null);
const bigPicEl = ref<HTMLElement>();
const bigNameEl = ref<HTMLElement>();

function openBigRoom() {
  if (bigRoom.value?.whole) return;
  (bigLinkEl.value?.$el as HTMLElement | undefined)?.click();
}
const smallPicEls = new Map<number, HTMLElement>();
const smallNameEls = new Map<number, HTMLElement>();

function setSmallPicRef(index: number, el: Element | ComponentPublicInstance | null) {
  if (el instanceof HTMLElement) smallPicEls.set(index, el);
  else smallPicEls.delete(index);
}
function setSmallNameRef(index: number, el: Element | ComponentPublicInstance | null) {
  if (el instanceof HTMLElement) smallNameEls.set(index, el);
  else smallNameEls.delete(index);
}

const width = ref(0);
const viewportHeight = ref(800);
const row = ref(false);
let warmed = false;
watch(
  () => shown.value && Boolean(width.value) && !next.value,
  (drawn) => {
    if (!drawn || warmed) return;
    warmed = true;
    warm(props.devices.some((d) => d.type === 'vehicle' || d.type === 'ev_charger'));
  },
  { flush: 'post' },
);

let swapSeq = 0;
const holdTokens = new Map<string, number>();
const zTokens = new WeakMap<HTMLElement, number>();
let activeAnims: Animation[] = [];

function cancelAnims(el?: HTMLElement | null) {
  if (!el) return;
  el.getAnimations?.().forEach((a) => a.cancel());
}

function setCellZ(cell: HTMLElement | null | undefined, z: string, token: number) {
  if (!cell) return;
  zTokens.set(cell, token);
  cell.style.zIndex = z;
  const slot = cell.parentElement;
  if (slot?.matches('.big-slot, .small-slot')) slot.style.zIndex = z;
}

function clearCellZ(cell: HTMLElement | null | undefined, token?: number) {
  if (!cell) return;
  if (token !== undefined && zTokens.get(cell) !== token) return;
  zTokens.delete(cell);
  cell.style.removeProperty('z-index');
  const slot = cell.parentElement;
  if (slot?.matches('.big-slot, .small-slot')) slot.style.removeProperty('z-index');
}

function releaseHold(id?: string, token?: number) {
  if (!id) return;
  if (token !== undefined && holdTokens.get(id) !== token) return;
  holdTokens.delete(id);
  const actor = getActor(id);
  if (actor && !actor.lent && !actor.discarded) actor.stage.hold(false);
}

const swapping = ref(false);

function cleanupSwap() {
  swapSeq += 1;
  swapping.value = false;
  activeAnims.forEach((a) => a.cancel());
  activeAnims = [];
  clearCellZ(bigPicEl.value?.parentElement);
  for (const el of smallPicEls.values()) {
    clearCellZ(el.parentElement);
  }
  for (const id of [...holdTokens.keys()]) releaseHold(id);
}

function measure() {
  const el = box.value;
  if (!shown.value || !el?.closest('main')) return;
  width.value = el.offsetWidth;
  viewportHeight.value = document.documentElement.clientHeight || 800;
  row.value = window.innerWidth >= 768;
}

const observer = new ResizeObserver(measure);
function resume() {
  shown.value = true;
  const main = box.value?.closest('main');
  if (!main || !box.value) return;
  observer.observe(main);
  if (box.value.parentElement) observer.observe(box.value.parentElement);
  observer.observe(box.value);
  window.addEventListener('resize', measure);
  measure();
}
function pause() {
  shown.value = false;
  cleanupSwap();
  observer.disconnect();
  window.removeEventListener('resize', measure);
}
onDeactivated(pause);
onActivated(resume);
onMounted(resume);
onBeforeUnmount(pause);

const plan = computed(() =>
  planStage(
    orderedModels.value.map((m) => ({
      id: m.id,
      size: m.source.layout.size,
      phone: m.source.layout.phone,
      whole: m.whole,
    })),
    width.value,
    viewportHeight.value,
    row.value,
  ),
);
const bigPlace = computed(() => plan.value.places[0]);

const areas = computed(() => {
  const home = bigRoom.value;
  const list = home?.whole ? home.source.layout.rooms : undefined;
  const pic = bigPlace.value?.pic;
  const S = home && loaded.value.has(home.id) ? getActor(home.id)?.data.S : undefined;
  if (!home || !list?.length || !pic || !S) return [];
  const byId = new Map(list.map((entry) => [entry.id, entry]));
  return props.rooms.flatMap((room) => {
    const spec = byId.get(room.id);
    if (!spec || !props.devices.some((d) => d.room === room.id)) return [];
    return [{
      id: room.id,
      name: room.name,
      angle: spec.angle,
      points: onPicture(S, home.source.layout.phone, pic[2], pic[3], spec.area.map(([x, z]) => [x, 0, z])),
    }];
  });
});

const smallStatusIds = computed(() => {
  const set = new Set<string>();
  for (const r of smallRooms.value) {
    if (r.hudStatus) set.add(r.id);
  }
  return set;
});

function areaPlace(id: string) {
  const home = bigRoom.value;
  if (!home?.whole || swapping.value) return;
  const a = areas.value.find((x) => x.id === id);
  const room = groups.value.models.find((m) => m.id === id && !m.whole)?.source.layout;
  const picEl = bigPicEl.value;
  if (!a || !room || !picEl?.isConnected) return;
  const box = picEl.getBoundingClientRect();
  return areaOriginRect(home.source.layout, room, box, a.points, a.angle);
}
flight.area = areaPlace;
onBeforeUnmount(() => { if (flight.area === areaPlace) flight.area = undefined; });

function px([x, y, w, h]: Rect) {
  return { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` };
}

function hitStyle(place: StagePlace) {
  return {
    ...px(place.pic),
    clipPath: `polygon(${place.shape.map(([x, y]) => `${x}px ${y}px`).join(', ')})`,
  };
}

function descId(id: string) {
  return 'room-hud-' + id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function springEasing(): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--ease-spring').trim();
  return raw || FALLBACK_SPRING;
}

async function swap(smallIndex: number) {
  const prevBigId = slots.value[0];
  const nextBigId = slots.value[smallIndex + 1];
  if (!prevBigId || !nextBigId || prevBigId === nextBigId) return;
  userSwapped = true;

  const seq = ++swapSeq;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const bPic = bigPicEl.value;
  const sPic = smallPicEls.get(smallIndex);
  const bName = bigNameEl.value;
  const sName = smallNameEls.get(smallIndex);

  if (reduced) {
    cancelAnims(bPic);
    cancelAnims(sPic);
    cancelAnims(bName);
    cancelAnims(sName);
    swapping.value = false;
    releaseHold(prevBigId);
    releaseHold(nextBigId);
    slots.value = swapSlot(slots.value, nextBigId);
    await nextTick();
    if (seq !== swapSeq) return;
    for (const el of [bigPicEl.value, smallPicEls.get(smallIndex), bigNameEl.value, smallNameEls.get(smallIndex)]) {
      const anim = el?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
      if (!anim) continue;
      activeAnims.push(anim);
      const drop = () => { activeAnims = activeAnims.filter((a) => a !== anim); };
      anim.onfinish = drop;
      anim.oncancel = drop;
    }
    return;
  }

  const beforeBig = bPic?.getBoundingClientRect();
  const beforeSmall = sPic?.getBoundingClientRect();
  cancelAnims(bPic);
  cancelAnims(sPic);
  cancelAnims(bName);
  cancelAnims(sName);

  // Keep the shrinking room crisp at its big buffer until landing; let the growing room draw big immediately.
  const shrinkToken = seq;
  holdTokens.set(prevBigId, shrinkToken);
  holdTokens.set(nextBigId, seq);
  getActor(prevBigId)?.stage.hold(true);
  getActor(nextBigId)?.stage.hold(false);
  swapping.value = true;

  slots.value = swapSlot(slots.value, nextBigId);
  await nextTick();
  if (seq !== swapSeq) return;

  const easing = springEasing();
  const pairs: Array<{ el?: HTMLElement; before?: DOMRect; z: string; releaseId?: string }> = [
    { el: bigPicEl.value, before: beforeSmall, z: '2' },
    { el: smallPicEls.get(smallIndex), before: beforeBig, z: '1', releaseId: prevBigId },
  ];
  const flips: Animation[] = [];

  for (const { el, before, z, releaseId } of pairs) {
    if (!el || !before) {
      releaseHold(releaseId, shrinkToken);
      continue;
    }
    const after = el.getBoundingClientRect();
    if (!after.width || !after.height || Math.abs(before.left - after.left) + Math.abs(before.top - after.top) + Math.abs(before.width - after.width) < 1) {
      releaseHold(releaseId, shrinkToken);
      continue;
    }
    const cell = el.parentElement;
    setCellZ(cell, z, seq);
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    const sx = before.width / after.width;
    const sy = before.height / after.height;
    const anim = el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transform: 'none' },
      ],
      { duration: 560, easing },
    );
    activeAnims.push(anim);
    flips.push(anim);
    const settle = () => {
      activeAnims = activeAnims.filter((a) => a !== anim);
      clearCellZ(cell, seq);
      releaseHold(releaseId, shrinkToken);
    };
    anim.onfinish = settle;
    anim.oncancel = settle;
  }
  void Promise.allSettled(flips.map((a) => a.finished)).then(() => {
    if (seq === swapSeq) swapping.value = false;
  });

  for (const nameEl of [bigNameEl.value, smallNameEls.get(smallIndex)]) {
    const anim = nameEl?.animate?.(
      [{ opacity: 0 }, { opacity: 1 }],
      { duration: 260, delay: 120, fill: 'backwards', easing: 'ease-out' },
    );
    if (!anim) continue;
    activeAnims.push(anim);
    const drop = () => { activeAnims = activeAnims.filter((a) => a !== anim); };
    anim.onfinish = drop;
    anim.oncancel = drop;
  }
}
</script>

<template>
  <section
    ref="box"
    class="models"
    :class="{ row }"
    aria-label="房间"
    :style="{ height: width ? plan.height + 'px' : undefined }"
  >
    <template v-if="width">
      <span
        v-for="(t, k) in plan.tiles"
        :key="'bg-' + k"
        class="glassy"
        :style="px(t)"
        aria-hidden="true"
      >
        <span class="tint" :style="{ '--hud-tint': smallRooms[k]?.hudTint ?? 'transparent' }" />
      </span>

      <div
        v-if="bigRoom && bigPlace"
        class="big-slot"
        :class="{ whole: bigRoom.whole }"
        :style="px(bigPlace.tile)"
      >
        <component
          :is="bigRoom.whole ? 'div' : RouterLink"
          ref="bigLinkEl"
          :to="bigRoom.whole ? undefined : '/room/' + encodeURIComponent(bigRoom.id)"
          :aria-label="bigRoom.whole ? undefined : bigRoom.name"
          :aria-describedby="!bigRoom.whole && bigRoom.hudStatus ? descId(bigRoom.id) : undefined"
          :draggable="bigRoom.whole ? undefined : false"
          class="cell big"
          :class="{ whole: bigRoom.whole }"
        >
          <span ref="bigPicEl" class="pic" :style="px(bigPlace.pic)">
            <RoomModel
              v-if="loaded.has(bigRoom.id) || next === bigRoom.id"
              :key="bigRoom.id"
              :id="bigRoom.id"
              :source="bigRoom.source"
              :devices="bigRoom.devices"
              @ready="loaded.add(bigRoom.id)"
              @failed="onModelFailed(bigRoom.id, $event)"
            />
          </span>
          <span v-if="!bigRoom.whole" class="big-hit" :style="hitStyle(bigPlace)" aria-hidden="true" />
          <svg
            v-else-if="!swapping && areas.length"
            class="areas"
            role="group"
            aria-label="全屋"
            :style="px(bigPlace.pic)"
          >
            <RouterLink
              v-for="a in areas"
              :key="a.id"
              v-slot="{ href, navigate }"
              :to="'/room/' + encodeURIComponent(a.id)"
              custom
            >
              <a
                :href="href"
                :aria-label="a.name"
                :aria-describedby="smallStatusIds.has(a.id) ? descId(a.id) : undefined"
                draggable="false"
                @click="navigate"
              >
                <polygon :points="a.points.map((q) => q.map((x) => x.toFixed(1)).join()).join(' ')" />
              </a>
            </RouterLink>
          </svg>
        </component>
        <span
          ref="bigNameEl"
          class="name big-name"
          :class="{ whole: bigRoom.whole }"
          :data-tone="bigRoom.hudTone"
          @click="openBigRoom"
        >
          <span class="hud-title">{{ bigRoom.name }}</span>
          <span
            v-if="bigRoom.hudStatus"
            :id="descId(bigRoom.id)"
            class="hud-status tabular-nums"
          >
            <i
              v-if="bigRoom.hudDot"
              class="hud-dot"
              :style="{ background: bigRoom.hudDot }"
              aria-hidden="true"
            />{{ bigRoom.hudStatus }}
          </span>
        </span>
      </div>

      <div v-if="smallRooms.length" class="small-group" role="group" aria-label="切换房间">
        <div
          v-for="(r, k) in smallRooms"
          :key="k"
          class="small-slot"
          :style="px(plan.places[k + 1]!.tile)"
        >
          <button
            type="button"
            class="cell small"
            :aria-label="'放大' + r.name"
            :aria-describedby="r.hudStatus ? descId(r.id) : undefined"
            @click="swap(k)"
          >
            <span :ref="(el) => setSmallPicRef(k, el)" class="pic" :style="px(plan.places[k + 1]!.pic)">
              <RoomModel
                v-if="loaded.has(r.id) || next === r.id"
                :key="r.id"
                :id="r.id"
                :source="r.source"
                :devices="r.devices"
                @ready="loaded.add(r.id)"
                @failed="onModelFailed(r.id, $event)"
              />
            </span>
            <i
              v-if="!row && r.hudDot"
              class="corner-dot"
              :style="{ background: r.hudDot }"
              aria-hidden="true"
            />
          </button>
          <span :ref="(el) => setSmallNameRef(k, el)" class="name small-name" :data-tone="r.hudTone">
            <span class="hud-title">{{ r.name }}</span>
            <span
              v-if="r.hudStatus"
              :id="descId(r.id)"
              class="hud-status tabular-nums"
              :class="{ 'sr-only': !row }"
            >
              <i
                v-if="row && r.hudDot"
                class="hud-dot"
                :style="{ background: r.hudDot }"
                aria-hidden="true"
              />{{ r.hudStatus }}
            </span>
          </span>
        </div>
      </div>
    </template>
  </section>
  <nav
    v-if="groups.pills.length"
    class="pills"
    :class="{ corner: row && groups.pills.length === 1 }"
    aria-label="其他房间"
  >
    <RouterLink
      v-for="p in groups.pills"
      :key="p.id"
      :to="'/room/' + encodeURIComponent(p.id)"
      draggable="false"
      class="pill glass"
      :style="p.tint ? { '--tint': p.tint } : undefined"
    >
      <span>{{ p.name }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.models {
  position: relative;
}

.small-group {
  position: static;
}

.glassy {
  position: absolute;
  border-radius: 20px;
  overflow: hidden;
  border: 1px solid var(--glass-ring);
  background: var(--bento-sheen), var(--bento-bg);
  box-shadow: inset 0 1px 0 var(--glass-hi), 0 6px 18px rgb(0 0 0 / 14%);
  pointer-events: none;
}

.tint {
  position: absolute;
  inset: 0;
  background: radial-gradient(120% 110% at 16% 10%, var(--hud-tint), transparent 70%);
  transition: --hud-tint 280ms ease-out;
}

.big-slot,
.small-slot {
  position: absolute;
}

.big-slot {
  pointer-events: none;
}

.big-slot,
.small-slot,
.pill {
  transition: scale var(--duration-spring) var(--ease-spring-snappy);
}

@media (prefers-reduced-motion: no-preference) {
  .big-slot:not(.whole):has(> :active),
  .small-slot:has(> .cell.small:active),
  .pill:active {
    scale: .96;
    transition-duration: var(--duration-press);
    transition-timing-function: var(--ease-out);
  }
}

.cell {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  text-decoration: none;
  text-align: left;
}

.cell.big {
  pointer-events: none;
}

.cell.big .pic {
  pointer-events: none;
}

.big-hit {
  position: absolute;
  pointer-events: auto;
  cursor: pointer;
}

.areas {
  position: absolute;
  overflow: visible;
  pointer-events: none;
}

.areas a {
  outline: none;
  -webkit-tap-highlight-color: transparent;
}

.areas a:focus-visible {
  outline: none;
  box-shadow: none;
}

.areas polygon {
  pointer-events: all;
  fill: transparent;
  stroke: transparent;
  stroke-width: 14px;
  stroke-linejoin: round;
  cursor: pointer;
  transition: fill 160ms ease-out;
}

@media (hover: hover) {
  .areas a:hover polygon {
    fill: color-mix(in oklab, var(--color-ink) 10%, transparent);
  }
}

.areas a:active polygon {
  fill: color-mix(in oklab, var(--color-ink) 20%, transparent);
  transition-duration: var(--duration-press);
}

.areas a:focus-visible polygon {
  stroke: var(--color-ink);
  stroke-width: 2.5px;
}

.cell.small {
  min-width: 44px;
  min-height: 44px;
  border-radius: 20px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.cell.big:focus-visible {
  outline: none;
  box-shadow: none;
}

.big-slot:has(> .cell.big:focus-visible) .big-name {
  outline: 2px solid var(--color-ink);
  outline-offset: 4px;
  border-radius: 8px;
}

.cell.small:focus-visible {
  outline: 2px solid var(--color-ink);
  outline-offset: 2px;
}

.pic {
  position: absolute;
  display: block;
  transform-origin: 0 0;
  pointer-events: none;
}

.name {
  position: absolute;
  display: grid;
  gap: 4px;
  min-width: 0;
  pointer-events: none;
}

.big-name {
  left: 0;
  top: 0;
  min-height: 44px;
  max-width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  align-content: start;
  gap: 6px 12px;
  pointer-events: auto;
  cursor: pointer;
}

.big-name.whole {
  pointer-events: none;
  cursor: default;
}

.big-slot .hud-title {
  font: 600 24px/1.2 var(--font-sans);
  letter-spacing: -0.02em;
  overflow-wrap: break-word;
}

.row .big-slot .hud-title {
  font-size: 26px;
}

.hud-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: 500 14px/1.15 var(--font-digits), var(--font-sans);
  color: var(--color-ink-muted);
  white-space: nowrap;
}

.big-slot .hud-status {
  font-size: 16px;
}

.name[data-tone='ok'] .hud-status {
  color: var(--color-ok);
}

.name[data-tone='danger'] .hud-status {
  color: var(--color-danger);
}

.hud-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-ink);
  flex: none;
}

.corner-dot {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-ink);
  pointer-events: none;
}

.row .small-slot .small-name {
  left: calc(42% + 10px);
  right: 10px;
  top: 50%;
  translate: 0 -50%;
  gap: 4px;
}

.row .small-slot .hud-title {
  font: 600 15px/1.2 var(--font-sans);
  overflow-wrap: break-word;
}

.models:not(.row) .small-slot .small-name {
  left: 4px;
  right: 4px;
  bottom: 4px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
}

.models:not(.row) .small-slot .hud-title {
  font: 600 12.5px/1.12 var(--font-sans);
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

.pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
}

.pills.corner {
  position: absolute;
  left: 0;
  bottom: 0;
  z-index: 3;
  justify-content: flex-start;
}

.pill {
  flex: 0 0 auto;
  min-width: 76px;
  min-height: 44px;
  padding: 0 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 22px;
  font-weight: 500;
  color: inherit;
  text-decoration: none;
  background-color: var(--bento-bg);
  background-image: linear-gradient(var(--tint, transparent) 0 0);
}

.pill span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (prefers-reduced-transparency: reduce) {
  .glassy,
  .pill {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
  }
}

@media (max-width: 767px) {
  :global(.has-tabbar .main-content:has(.home-page .models)) {
    padding-bottom: calc(78px + max(20px, env(safe-area-inset-bottom)));
  }
}
</style>

<style>
@property --hud-tint {
  syntax: '<color>';
  inherits: false;
  initial-value: transparent;
}
</style>
