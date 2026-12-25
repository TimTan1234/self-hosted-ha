<script setup lang="ts">
import { mdiClose, mdiRestore } from '@mdi/js';
import { calm, flight } from '@/utils/flight';
import { getActor, lend, makeActor, leaveRoom, takeoff, rest, type Actor } from '@/spatial/actors';
import { useRoomsStore } from '@/stores/rooms';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Device } from '@/api/types';
import { useRoomLighting } from '@/composables/useRoomLighting';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import { supportsTileDrag } from './tiles/useTileDrag';
import DeviceTile from './tiles/DeviceTile.vue';
import MdiIcon from './MdiIcon.vue';
import LightSwatches from './details/LightSwatches.vue';
import { isControllableActive, resolveTempRange } from '@/utils/deviceMeta';
import { rgbStr } from '@/utils/colorTemp';
import { tileStatus, tileValue, supportsColor } from './tiles/tileState';
import Sheet from './Sheet.vue';
import { roomPan, panDirection } from '@/spatial/pan';
import { lighting, daylight, airChange, arrangeMarkers, nearestMarker, canTap, pointColor, type Point, type Layout, type ProjectedMarker } from '@/utils/room3d';

const props = defineProps<{ source: { layout: Layout; url: string }; devices: Device[]; others?: boolean; wall?: boolean }>();
const emit = defineEmits<{ fallback: [persist: boolean]; open: [alias: string]; selected: [value: boolean] }>();
const selected = ref('');
const roomOrder = useRoomsStore();
const zooming = ref(false);
const revealing = ref(false);
const switching = ref(true);
const rotated = ref(false);
const loading = ref(true);
const tile = ref<InstanceType<typeof DeviceTile>>();
const preview = computed(() => tile.value?.draft == null ? undefined : {alias:selected.value, value:tile.value.draft});
const { header, lights, connection } = useRoomLighting(props, preview);
const scenes = ref<HTMLElement>();
const other = ref<HTMLButtonElement>();
const dock = ref<HTMLElement>();
let free = new DOMRect();
let top = 0, bottom = 0;
let observer: ResizeObserver;
function measure() {
  const el = canvas.value;
  if (!el) return;
  const w = el.clientWidth, h = el.clientHeight;
  let rect: DOMRect;
  if (props.wall) {
    const readings = el.closest('.kiosk-v2')?.querySelector('.readings-grid');
    const right = readings?.getBoundingClientRect().right ?? 0;
    const left = h < 784 ? Math.max(170, right - 150) : 170;
    rect = new DOMRect(left,34,w-left-44,h-174);
  } else {
    const headerEl = el.closest('.room-page')?.querySelector('header');
    const scenesEl = scenes.value;
    if (!headerEl || !scenesEl) return;
    top = headerEl.getBoundingClientRect().bottom;
    const scene = scenesEl.querySelector('button');
    const sceneTop = scene?.getBoundingClientRect().top ??
      scenesEl.getBoundingClientRect().bottom - (other.value?.offsetHeight ?? 0);
    bottom = dock.value?.getBoundingClientRect().top ?? sceneTop;
    el.parentElement?.style.setProperty('--top', top + 'px');
    el.parentElement?.style.setProperty('--bottom', bottom + 'px');
    el.style.setProperty('--top', top + 'px');
    el.style.setProperty('--bottom', bottom + 'px');
    const left = w >= 960 ? 112 : 8;
    rect = new DOMRect(left,top+12,w-left-(w >= 960 ? 24 : 8),Math.max(1,sceneTop-top-24));
  }
  const changed = rect.x !== free.x || rect.y !== free.y || rect.width !== free.width || rect.height !== free.height;
  free = rect;
  if (changed) current()?.reframe();
  else current()?.position();
}
onMounted(() => {
  const el = canvas.value!;
  observer = new ResizeObserver(measure);
  observer.observe(el);
  const edge = props.wall ? el.closest('.kiosk-v2')?.querySelector('.readings-grid') : el.closest('.room-page')?.querySelector('header');
  if (edge) observer.observe(edge);
  if (scenes.value) observer.observe(scenes.value);
  if (other.value) observer.observe(other.value);
  measure();
});
watch(dock, (next, old) => {
  if (old) observer.unobserve(old);
  if (next) observer.observe(next);
  measure();
}, { flush: 'post' });
const buttons = new Map<string,HTMLElement>();
function project(points: ProjectedMarker[]) {
  const near = selected.value && !props.wall;
  const half = props.wall ? 26 : 22;
  const visible = points.filter(({alias,x,y}) => {
    const button = buttons.get(alias);
    if (!button) return false;
    const hidden = near && alias !== selected.value && (x < 8 || x > innerWidth-8 || y < top || y > bottom);
    button.style.visibility = hidden ? 'hidden' : '';
    return !hidden;
  });
  // Short screens have less room to displace the dots. Keep the full hit targets.
  const gap = props.wall ? 40 : Math.max(26, Math.min(32,free.height/6));
  arrangeMarkers(visible, {
    left: 8+half, right: innerWidth-8-half, top: Math.max(8,top)+half,
    bottom: (bottom || innerHeight-8)-half,
  }, gap);
  for (const {alias,x,y,wallY} of visible) {
    const style = buttons.get(alias)!.style;
    style.transform = 'translate('+(x-half)+'px,'+(y-half)+'px)';
    style.setProperty('--wall-distance', wallY != null && wallY > y ? (wallY-y)+'px' : '');
  }
}
const canvas = ref<HTMLElement>();
let actor: Actor | undefined;
let gone = false, turn = 0;
const current = () => actor?.id === props.source.layout.room ? actor.stage : undefined;
const motion = roomPan();
const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
let waitTimer: number, markerTimer: number, qualityTimer: number;
function cancelTimers() {
  clearTimeout(waitTimer);
  clearTimeout(markerTimer);
  clearTimeout(qualityTimer);
}
function show() {
  const ticket = ++turn;
  cancelTimers();
  switching.value = true;
  drag = undefined;
  clearTimeout(hold);
  if (actor) {
    const area = actor.bounds();
    actor.stage.bind(actor.bounds = () => area);
    actor.project = undefined;
    actor.stage.freeze();
  }
  void present(ticket).catch(() => {
    if (gone || ticket !== turn) return;
    cancelTimers();
    emit('fallback', false);
  });
}

async function present(ticket: number) {
  const { source, devices } = props;
  const id = source.layout.room;
  const stale = () => gone || ticket !== turn;
  let next = getActor(id, !!props.wall);
  header.value = undefined;
  if (!next) {
    loading.value = !actor;
    if (actor && !calm()) waitTimer = window.setTimeout(() => {
      if (stale() || !actor) return;
      motion.retire(actor, 200);
      actor = undefined;
    }, 300);
    next = await makeActor(id, source, canvas.value!, !!props.wall, data =>
      lighting(data.S, source.layout, devices, daylight(new Date()), ui.displayDark));
    if (stale()) { if (!next.lent && !next.slot) rest(next); return; }
    clearTimeout(waitTimer);
  }
  const plane = next, last = actor;
  const resting = takeoff(plane);
  actor = plane;
  header.value = plane.data.S;
  function arrive() {
    if (gone || plane !== actor) return;
    zooming.value = revealing.value = false;
  }
  function reveal(ms: number) {
    if (!ms) switching.value = false;
    else markerTimer = window.setTimeout(() => {
      if (!stale()) { syncRotated(); switching.value = false; }
    }, ms);
  }
  function sharpen() {
    if (!stale()) qualityTimer = window.setTimeout(() => {
      if (!stale()) plane.stage.coarse(false);
    }, 80);
  }
  if (last === plane) {
    plane.stage.bind(plane.bounds = () => free, plane.project = project);
    plane.stage.update(lights.value!, true);
    measure();
    syncRotated();
    sharpen();
    reveal(0);
    return;
  }
  zooming.value = revealing.value = rotated.value = false;
  lend(plane, canvas.value!, () => free, project, {
    light: () => lights.value!,
    failed: persist => { if (plane === actor && current()) emit('fallback', persist); },
    interrupt: arrive,
  });
  measure();
  loading.value = false;
  if (calm()) {
    motion.clear();
    if (last) rest(last);
    plane.stage.neutral();
    plane.stage.coarse(false);
    plane.stage.redraw();
    reveal(0);
  } else if (last) {
    void motion.pan(last, plane, panDirection(roomOrder.rooms, last.id, id), stale, sharpen);
    reveal(360);
  } else if (resting?.width) {
    reveal(0);
    zooming.value = true;
    plane.stage.travel(resting, 1, arrive, () => { revealing.value = true; });
  } else {
    const turns = flight.from !== 'device';
    plane.stage.coarse(turns);
    if (turns) plane.stage.swing(6);
    plane.stage.redraw();
    if (turns) {
      plane.canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
      const entrance = plane.canvas.animate?.([{ scale: .95 }, { scale: 1 }], { duration: 420, easing: ease });
      if (entrance) entrance.onfinish = sharpen;
    } else {
      plane.canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    }
    reveal(240);
  }
  if (chosen.value) plane.stage.focus(chosen.value.point.at);
}
onMounted(show);
watch(() => props.source.layout.room, show);
onBeforeUnmount(() => {
  gone = true;
  cancelTimers();
  motion.clear(actor);
  if (actor) leaveRoom(actor, free);
});
watch(lights, (next,old) => {
  if (next && old && actor?.id === props.source.layout.room) current()?.update(next,!!preview.value);
});
const store = useDevicesStore();
const climates = computed(() => props.source.layout.devices.flatMap(point => {
  if (!point.air) return [];
  const d = props.devices.find(device => device.alias === point.alias);
  if (d?.type !== 'climate' || !('mode' in d) || store.isDeviceOffline(d.alias) || store.isDevicePending(d.alias) || d.pending) return [];
  return [{ alias: d.alias, mode: d.mode, target: d.target_temp, air: point.air }];
}));
const confirmed = new Map<string, (typeof climates.value)[number]>();
watch(() => props.source.layout.room, () => confirmed.clear());
watch(climates, states => {
  for (const state of states) {
    const color = airChange(confirmed.get(state.alias), state);
    confirmed.set(state.alias, state);
    if (color && !loading.value) current()?.air(state.alias, state.air, color);
  }
}, { immediate: true });
const ui = useUiStore();
const otherOpen = ref(false);
const markers = computed(() => props.source.layout.devices.flatMap(point => {
  const d = props.devices.find(item => item.alias === point.alias);
  if (!d) return [];
  const offline = connection.controlsBlocked || store.isDeviceOffline(d.alias);
  const pending = store.isDevicePending(d.alias) || d.pending;
  const active = !offline && (isControllableActive(d) || ('position' in d && d.state === 'open'));
  const temperature = active && point.show === 'temperature' && 'mode' in d ? tileValue(d) : '';
  const tone = temperature && 'mode' in d ? d.mode : '';
  const color = active && ('brightness' in d || point.kelvin) ? rgbStr(pointColor(d,point)) : undefined;
  const tap = canTap(d,point);
  const label = [d.name,offline ? '设备离线' : tileStatus(d,!!active,tileValue(d)),
    pending && '同步中',store.hasDeviceErrorFlash(d.alias) && '执行失败',
    tap ? '切换并选中' : '选中'].filter(Boolean).join('，');
  return [{point,d,offline,pending,active,temperature,tone,color,tap,label}];
}));
const chosen = computed(() => markers.value.find(m => m.d.alias === selected.value));
watch(() => markers.value.map(m => m.d.alias).join(','), () => {
  if (!chosen.value) selected.value = '';
  current()?.position();
},{flush:'post'});
watch(() => ui.screensaverActive, active => {
  if (active && props.wall) selected.value = '';
});
watch(selected, value => {
  resetTemperature();
  if (!loading.value) current()?.focus(chosen.value?.point.at);
  emit('selected',!!value);
});
watch(() => props.source.layout.room, () => { selected.value = ''; otherOpen.value = false; rotated.value = false; });
const temperature = ref<number>();
let tempTimer: ReturnType<typeof setTimeout>;
function resetTemperature() {
  clearTimeout(tempTimer);
  temperature.value = undefined;
}
const control = computed<Device | undefined>(() => {
  const d = chosen.value?.d;
  return d && temperature.value != null && 'mode' in d ? {...d, target_temp: temperature.value} : d;
});
const climate = computed(() => {
  const d = control.value;
  if (!d || !('mode' in d) || !d.actions.includes('set_target_temp') ||
    (d.mode === 'heat_cool' && d.actions.includes('set_target_temp_range'))) return;
  const [min,max] = resolveTempRange(d);
  return {min,max,value:d.target_temp ?? Math.round((min+max)/2)};
});
function adjust(delta: number) {
  const c = climate.value;
  if (!c || chosen.value?.offline) return;
  temperature.value = Math.max(c.min,Math.min(c.max,c.value+delta));
  clearTimeout(tempTimer);
  tempTimer = setTimeout(() => {
    if (climate.value && !chosen.value?.offline)
      void store.dispatchAction(selected.value,'set_target_temp',{ temperature:temperature.value });
    resetTemperature();
  },600);
}
function escape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || otherOpen.value || document.querySelector('dialog[open],.sheet[data-open]')) return;
  const marker = dock.value?.contains(document.activeElement) && buttons.get(selected.value);
  selected.value = '';
  if (marker) void nextTick(() => marker.focus({ preventScroll: true }));
}
let hold: ReturnType<typeof setTimeout>;
let suppressed = false;
let handledUp = false;
let justDragged = false;
let lastCanvasTap = 0;
let drag: {
  id: number;
  x: number;
  y: number;
  startTurn: number;
  startTilt: number;
  turned?: boolean;
  lastTurn: number;
  lastTilt: number;
  lastTime: number;
  velTurn: number;
  velTilt: number;
  point?: Point;
  pointerType: string;
} | undefined;
function syncRotated() {
  const a = current()?.angles();
  rotated.value = !!a && (Math.abs(a.turn) > 1.5 || Math.abs(a.tilt) > 1.5);
}
function resetCamera() {
  current()?.resetView();
  rotated.value = false;
}
function hit(e: MouseEvent, point: Point, keyboard = false) {
  const targets = new Map<string, DOMRect>();
  if (!keyboard) for (const [alias, button] of buttons) {
    if (button.style.visibility !== 'hidden') targets.set(alias,button.getBoundingClientRect());
  }
  return nearestMarker(point.alias, keyboard ? null : e, targets);
}
function begin(e: PointerEvent, point?: Point) {
  if (e.button !== 0 || !e.isPrimary) return;
  suppressed = false;
  handledUp = false;
  justDragged = false;
  const a = current()?.angles() ?? { turn: 0, tilt: 0 };
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    startTurn: a.turn,
    startTilt: a.tilt,
    lastTurn: a.turn,
    lastTilt: a.tilt,
    lastTime: e.timeStamp || performance.now(),
    velTurn: 0,
    velTilt: 0,
    point,
    pointerType: e.pointerType || 'mouse',
  };
  try {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  } catch {
    // Ignore unsupported capture targets
  }
  if (!point) return;
  const alias = hit(e,point);
  hold = setTimeout(() => {
    suppressed = true;
    selected.value = alias;
  },700);
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  const threshold = drag.pointerType === 'touch' ? 10 : 6;
  if (!drag.turned && Math.hypot(dx, dy) < threshold) return;
  clearTimeout(hold);
  suppressed = true;
  drag.turned = true;
  justDragged = true;
  const turnScale = 150 / Math.min(innerWidth, 640);
  const tiltScale = 110 / Math.min(innerHeight, 640);
  const nextTurn = drag.startTurn - dx * turnScale;
  const nextTilt = drag.startTilt + dy * tiltScale;
  const now = e.timeStamp || performance.now();
  const dt = now - drag.lastTime;
  if (dt > 0 && dt < 200) {
    const instTurn = Math.max(-0.45, Math.min(0.45, (nextTurn - drag.lastTurn) / dt));
    const instTilt = Math.max(-0.35, Math.min(0.35, (nextTilt - drag.lastTilt) / dt));
    drag.velTurn = drag.velTurn * 0.45 + instTurn * 0.55;
    drag.velTilt = drag.velTilt * 0.45 + instTilt * 0.55;
  }
  drag.lastTurn = nextTurn;
  drag.lastTilt = nextTilt;
  drag.lastTime = now;
  current()?.orbit(nextTurn, nextTilt);
  syncRotated();
}
function finish(e?: Event) {
  clearTimeout(hold);
  const activeDrag = drag;
  drag = undefined;
  if (!activeDrag) return;
  if (activeDrag.turned) {
    const now = e?.timeStamp || performance.now();
    const stale = now - activeDrag.lastTime > 80;
    current()?.releaseOrbit(stale ? 0 : activeDrag.velTurn, stale ? 0 : activeDrag.velTilt);
    window.setTimeout(() => { syncRotated(); }, 30);
    window.setTimeout(() => { justDragged = false; suppressed = false; }, 120);
    return;
  }
  if (suppressed) {
    window.setTimeout(() => { suppressed = false; }, 120);
  }
  if (e?.type === 'pointerup' && !suppressed && !activeDrag.point) {
    if (selected.value) {
      selected.value = '';
      handledUp = true;
      lastCanvasTap = 0;
    } else {
      const now = e.timeStamp || performance.now();
      if (now - lastCanvasTap < 320) {
        lastCanvasTap = 0;
        resetCamera();
      } else {
        lastCanvasTap = now;
      }
      handledUp = true;
    }
  }
}
function outsidePointerUp(e: PointerEvent) {
  if (!selected.value || justDragged || e.button !== 0) return;
  if (otherOpen.value || document.querySelector('dialog[open],.sheet[data-open]')) return;
  const target = e.target;
  if (!(target instanceof Element)) return;
  if (target === canvas.value) return;
  if (target.closest('.marker, .room-dock.controls, .bottom-tabbar, .other, a, button, input, select, textarea, summary, [role="radio"], [role="button"]')) return;
  selected.value = '';
}
function click(e: MouseEvent, point?: Point) {
  if (handledUp) { handledUp = false; return; }
  if (suppressed && e.detail) return;
  if (!point) {
    selected.value = '';
    return;
  }
  const alias = hit(e,point,!e.detail);
  const wasSelected = selected.value;
  if (!props.wall && wasSelected && wasSelected === alias) {
    selected.value = '';
    return;
  }
  selected.value = alias;
  if (!props.wall && wasSelected && wasSelected !== alias) return;
  const m = chosen.value;
  if (m?.tap && !m.offline && !m.pending) void store.toggleDevicePower(m.d.alias);
}
document.addEventListener('keydown', escape);
document.addEventListener('pointerup', outsidePointerUp);
onBeforeUnmount(() => {
  observer.disconnect();
  resetTemperature();
  clearTimeout(hold);
  document.removeEventListener('keydown', escape);
  document.removeEventListener('pointerup', outsidePointerUp);
  emit('selected',false);
});
</script>
<template>
  <div class="room-stage" :class="{wall, loading, zooming, revealing, switching, dark: ui.displayDark, dim: connection.controlsBlocked}"
    @pointermove="move" @pointerup="finish" @pointercancel="finish" @lostpointercapture="finish">
    <div ref="canvas" class="host" aria-hidden="true" @pointerdown="begin($event)" @click="click($event)" />
    <button v-for="m in markers" :key="m.d.alias" :ref="el => el ? buttons.set(m.d.alias,el as HTMLElement) : buttons.delete(m.d.alias)"
      class="marker" :inert="switching || loading || (zooming && !revealing)" :class="{ active: m.active, offline: m.offline, pending: m.pending && !m.offline }"
      :data-alias="m.d.alias" :aria-label="m.label" :aria-pressed="m.tap ? !!m.active : undefined"
      :aria-current="m.d.alias === selected ? 'true' : undefined" @pointerdown="begin($event,m.point)"
      @contextmenu.prevent @click="click($event,m.point)">
      <span v-if="m.temperature" class="temperature" :data-mode="m.tone">{{ m.temperature }}</span>
      <span v-else class="dot" :style="{ '--lamp': m.color }" />
    </button>
    <Transition v-if="!switching" name="reset-pill">
      <button v-if="rotated && !chosen && !loading && !zooming" type="button"
        class="reset-view glass-float" @click="resetCamera">
        <MdiIcon :path="mdiRestore" :size="18" />复位视角
      </button>
    </Transition>
    <template v-if="others">
      <button ref="other" class="other glass-float" :class="{ concealed: !wall && chosen }" aria-haspopup="dialog" @click="otherOpen = true">其他设备</button>
      <Sheet v-model:open="otherOpen" title="其他设备"><slot /></Sheet>
    </template>
    <div v-if="!wall" ref="scenes" class="room-dock" :class="{ concealed: chosen }"><slot name="scenes" /></div>
    <Transition name="dock">
      <div v-if="chosen && control" ref="dock" class="room-dock controls"
        :class="{ climate, compact: wall && control.type !== 'climate' && !supportsTileDrag(control) }">
        <div class="control-row">
          <DeviceTile ref="tile" :key="selected" wide :device="control" @open="emit('open',$event)" />
          <template v-if="climate">
            <button class="detail-round" aria-label="降低一度" :disabled="chosen.offline || climate.value <= climate.min" @click="adjust(-1)">−</button>
            <button class="detail-round" aria-label="升高一度" :disabled="chosen.offline || climate.value >= climate.max" @click="adjust(1)">+</button>
          </template>
          <button v-if="!wall" type="button" class="detail-round close-focus" aria-label="退出聚焦" @click="selected = ''">
            <MdiIcon :path="mdiClose" :size="22" />
          </button>
        </div>
        <LightSwatches v-if="'brightness' in control && supportsColor(control)" :display="control"
          :offline="chosen.offline" :class="{ 'glass-float': wall }"
          @select="rgb => store.dispatchAction(selected,'turn_on',{rgb})" @more="emit('open',selected)" />
      </div>
    </Transition>
  </div>
</template>
<style scoped>
.other, .room-dock:not(.controls) {
  transition: opacity 220ms var(--ease-out), translate 280ms var(--ease-out), visibility 0s linear 0s;
}
.concealed {
  opacity: 0; translate: 0 12px; pointer-events: none; visibility: hidden;
  transition: opacity var(--duration-exit) var(--ease-in), translate 200ms var(--ease-in), visibility 0s linear var(--duration-exit);
}
.dock-enter-active {
  transition: opacity 220ms var(--ease-out), translate 300ms var(--ease-spring), scale 300ms var(--ease-spring);
}
.dock-leave-active {
  transition: opacity var(--duration-exit) var(--ease-in), translate var(--duration-exit) var(--ease-in);
}
.dock-enter-from { opacity: 0; translate: 0 14px; scale: .98; }
.dock-leave-to { opacity: 0; translate: 0 10px; }
.host, .marker { pointer-events: auto; touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.host { cursor: grab; }
.host:active { cursor: grabbing; }
.marker {
  --outline: color-mix(in srgb,var(--color-bg) 80%,transparent);
  position: absolute; inset: 0 auto auto 0; display: grid; place-items: center; width: 44px; height: 44px;
  border: none; padding: 0; border-radius: 50%; background: none; color: var(--color-ink); transform: translate(-100%,-100%);
}
.wall .marker { width: 52px; height: 52px; --dot: 20px; }
.marker::before {
  content: ''; position: absolute; top: calc(50% + var(--dot,16px) / 2); width: 1.5px;
  height: max(0px, var(--wall-distance,0px) - var(--dot,16px) / 2 + 3px);
  border-radius: 1px; background: currentColor; opacity: .7; pointer-events: none;
}
.marker:focus-visible { outline: 2px solid var(--color-ink); box-shadow: 0 0 0 4px var(--color-bg); }
.marker span { position: relative; border-radius: var(--radius-pill); box-shadow: 0 2px 10px rgb(0 0 0 / 38%); }
.dot {
  width: var(--dot,16px); height: var(--dot,16px); border: 1.6px solid currentColor;
  background: color-mix(in oklab, var(--color-bg) 42%, transparent);
  transition: background-color var(--duration-base) var(--ease-out), border-color var(--duration-base) var(--ease-out), box-shadow var(--duration-base) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
.temperature {
  transition: scale var(--duration-spring) var(--ease-spring-snappy), color var(--duration-base) var(--ease-out);
}
@media (prefers-reduced-motion: no-preference) {
  .marker:active :is(.dot, .temperature) {
    scale: .88;
    transition-duration: var(--duration-fast), var(--duration-fast), var(--duration-press);
    transition-timing-function: var(--ease-out);
  }
}
.active .dot {
  background: var(--lamp, currentColor);
  border: 1.5px solid rgb(255 255 255 / 72%);
  background-clip: padding-box;
  box-shadow:
    0 0 12px color-mix(in oklab, var(--lamp, var(--color-ink)) 55%, transparent),
    0 2px 6px rgb(0 0 0 / 40%),
    inset 0 1px 1px rgb(255 255 255 / 60%);
}
.dark .active .dot { border-color: rgb(255 255 255 / 42%); }
.marker:not(.active) .dot {
  box-shadow: 0 0 0 1.5px var(--outline), inset 0 1px 0 rgb(255 255 255 / 35%), 0 2px 10px rgb(0 0 0 / 35%);
}
.offline .dot::before { box-shadow: 0 0 0 1.5px var(--outline); content: ''; position: absolute; inset: 45% -15%; height: 2px; rotate: 45deg; background: currentColor; }
.temperature {
  border: 1px solid var(--glass-ring);
  background: var(--glass-float);
  box-shadow: inset 0 1px 0 var(--glass-hi), 0 4px 12px rgb(0 0 0 / 35%);
  padding-inline: 8px; min-width: 42px; font: 500 16px/26px var(--font-digits);
}
.wall .temperature { font-size: 20px; line-height: 34px; min-width: 50px; }
.temperature[data-mode=cool] { color: var(--color-cool); }
.temperature[data-mode=heat] { color: var(--color-warm); }
.marker[aria-current] span::after, .pending span::before {
  content: ''; position: absolute; inset: -7px; border: 2px solid var(--color-ink); border-radius: inherit;
  box-shadow: 0 0 0 1.5px var(--outline), inset 0 0 0 1.5px var(--outline);
}
.marker[aria-current] .dot::after { inset: -8.5px; }
@media (prefers-reduced-motion: no-preference) {
  .marker[aria-current] span::after { animation: marker-ring-in 240ms var(--ease-spring-snappy) both; }
}
@keyframes marker-ring-in { from { opacity: 0; scale: .78; } }
.pending span::before { inset: -5px; animation: breathe 1.1s ease-in-out infinite alternate; }
@keyframes breathe { from { opacity: .15; } to { opacity: .8; } }
@media (prefers-reduced-motion: reduce) { .pending span::before { animation: none; opacity: .65; } }
.other {
  position: absolute; left: 16px; bottom: calc(260px + env(safe-area-inset-bottom)); pointer-events: auto;
  border-radius: var(--radius-pill); padding-inline: 22px; height: 44px;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
}
.room-stage { --dock-bottom: calc(142px + env(safe-area-inset-bottom)); }
.room-stage:not(.wall):not(:has(.scene-strip button,.controls)) .other { bottom: var(--dock-bottom); }
.wall .other { bottom: 144px; left: 44px; height: 52px; }

.room-dock { position: absolute; inset: auto 16px var(--dock-bottom); pointer-events: auto; }
.controls { display: flex; align-items: center; gap: 16px; }
.control-row { display: flex; align-items: center; gap: 8px; width: 100%; }
.control-row .tile { flex: 1; min-width: 0; box-shadow: inset 0 1px 0 var(--glass-hi), inset 0 0 0 1px var(--glass-ring), var(--shadow-sheet); }
.control-row .detail-round { flex: none; box-shadow: inset 0 1px 0 var(--glass-hi), var(--shadow-sheet); }
.controls .swatches { margin: 0; padding: 2px; }
.room-stage:not(.wall) .controls { flex-direction: column; gap: 12px; }
.room-stage:not(.wall) .controls { bottom: calc(102px + env(safe-area-inset-bottom)); }
.controls.climate .detail-round:not(.close-focus) { font-size: 28px; }
.controls.compact:not(:has(.swatches)) { max-width: 420px; margin-inline: auto; }
.wall .controls .swatches { width: min(48%,516px); height: 92px; align-items: center; padding-inline: 24px; border-radius: var(--radius-md); flex: none; }
.wall .controls .control-row { flex: 1; min-width: 0; }
.wall .swatches :deep(button) { width: min(14%,56px); }
.reset-view {
  position: absolute; top: calc(var(--top, 128px) + 12px); right: 16px; z-index: 2; pointer-events: auto;
  display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding-inline: 14px;
  border-radius: var(--radius-pill); font-size: var(--text-sm); font-weight: 500;
  color: var(--color-ink);
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
}
@media (prefers-reduced-transparency: reduce) {
  .other, .reset-view {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
  }
}
.wall .reset-view { top: auto; bottom: 144px; right: 44px; min-height: 52px; padding-inline: 20px; }
.reset-pill-enter-active { transition: opacity 200ms var(--ease-out), scale 240ms var(--ease-spring-snappy); }
.reset-pill-leave-active { transition: opacity 150ms var(--ease-in), scale 150ms var(--ease-in); }
.reset-pill-enter-from, .reset-pill-leave-to { opacity: 0; scale: .9; }
@media (max-width:959px) {
  /* 切换为上下排时预留 100px，两侧平滑过渡，宽屏多留一些高度给房间。 */
  .room-stage:not(.wall):has(.other) {
    --dock-bottom: calc(104px + env(safe-area-inset-bottom));
    --scene-space: clamp(44px, 100dvh - max(800px, 120vw) + 100px, 132px);
  }
  .other ~ .room-dock:not(.controls):has(.scene-strip button) { min-height: var(--scene-space); }
  .other ~ .room-dock :deep(.scene-chip-run) { min-width: max-content; }
  .room-stage:not(.wall):has(.scene-strip button) .other { bottom: calc(var(--dock-bottom) + var(--scene-space) + 24px); }
}
@media (max-width:959px) and (max-height: max(800px, 120vw)) {
  .room-stage:not(.wall):has(.scene-strip button) .other { bottom: calc(var(--dock-bottom) + var(--scene-space) - 44px); }
  .room-stage:not(.wall) .other { width: 112px; padding-inline: 0; }
  .room-stage:not(.wall):has(.other) .room-dock:not(.controls) { left: 138px; }
  .other ~ .room-dock :deep(.scene-strip) { gap: 12px; margin-left: 0; padding-left: 0; }
  .other ~ .room-dock :deep(.scene-chip-run) { display: flex; flex: none; align-items: center; width: max-content; }
  .other ~ .room-dock :deep(.scene-chip-run .glass) { width: 44px; height: 44px; }
}
@media (min-width:960px) {
  .room-stage:not(.wall) .controls { bottom: 28px; max-width: 620px; margin-inline: auto; }
  .wall .room-dock { inset-inline: 44px; }
  .room-stage:not(.wall) :is(.room-dock, .other) { left: calc(112px + max(0px, (100% - 1208px) / 2)); }
  .room-stage:not(.wall) .room-dock { right: calc(24px + max(0px, (100% - 1208px) / 2)); }
  .room-stage:not(.wall) .other { bottom: 188px; }
  .room-stage { --dock-bottom: 36px; }
}
@media (max-width:360px) {
  .climate :deep(.tile-text) { padding-inline: 60px 6px; }
  .climate :deep(.tile-value) { font-size: 16px; }
}
.room-stage { position: fixed; inset: 0; pointer-events: none; }
.host { position: absolute; inset: 0; }
.host :deep(canvas) { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; pointer-events: none; }
.room-stage:not(.wall, .zooming) .host {
  --fade: 12px;
  -webkit-mask-image: linear-gradient(transparent var(--top),black calc(var(--top) + var(--fade)),
    black calc(var(--bottom) - var(--fade)),transparent var(--bottom));
  mask-image: linear-gradient(transparent var(--top),black calc(var(--top) + var(--fade)),
    black calc(var(--bottom) - var(--fade)),transparent var(--bottom));
}
.room-stage:not(.wall):has(.controls) .host { --fade: 60px; }
.room-stage:not(.loading) .host :deep(canvas[data-frames]) { opacity: 1; }
.loading .marker { visibility: hidden; }
.room-stage.switching .marker, .room-stage.switching .reset-view { opacity: 0; pointer-events: none; transition: none; }
.room-stage.dim:not(.loading, .switching) .host :deep(canvas[data-frames]) { opacity: .5; }
.zooming:not(.revealing) .marker { opacity: 0; pointer-events: none; }
.zooming.revealing .marker { opacity: 1; transition: opacity 180ms var(--ease-out); }
@media (prefers-reduced-motion: no-preference) {
  .room-stage:not(.zooming, .switching) .marker { transition: opacity 180ms var(--ease-out); }
}
@media (prefers-reduced-motion: reduce) {
  .other, .room-dock:not(.controls) { transition: opacity 120ms ease-out, visibility 0s linear 0s; }
  .concealed { translate: none; transition: opacity 120ms ease-out, visibility 0s linear 120ms; }
  .dock-enter-active, .dock-leave-active, .reset-pill-enter-active, .reset-pill-leave-active { transition: opacity 120ms ease-out; }
  .dock-enter-from, .dock-leave-to, .reset-pill-enter-from, .reset-pill-leave-to { translate: none; scale: none; }
  .zooming:not(.revealing) .marker { scale: none; }
  .zooming.revealing .marker { transition: opacity 120ms ease-out; }
}
</style>
