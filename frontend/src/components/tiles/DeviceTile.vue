<script setup lang="ts">
import { computed, toRef, ref, watch, onUnmounted } from 'vue';
import type { Device } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { formatChildSummaryBadges } from '@/utils/deviceGroups';
import { effectiveDisplayType, isControllableActive } from '@/utils/deviceMeta';
import { playback } from '@/utils/media';
import { rgbStr } from '@/utils/colorTemp';
import { lampColor, lampContrast, tileIcon, tileLevel, tileStatus, tileValue } from './tileState';
import { useTileDrag } from './useTileDrag';

const props = withDefaults(defineProps<{
  device: Device;
  wide?: boolean;
  showRoom?: boolean;
  context?: 'home' | 'room';
  forcePending?: boolean;
  forceOffline?: boolean;
  forceError?: boolean;
}>(), { forcePending: undefined, forceOffline: undefined, forceError: undefined });
const emit = defineEmits<{ open: [alias: string]; edit: [] }>();
const devices = useDevicesStore();
const rooms = useRoomsStore();
const device = toRef(props, 'device');
const flashing = ref(false);
let flashTimer: ReturnType<typeof setTimeout>;
watch(() => 'last_event_at' in device.value && device.value.last_event_at, at => {
  if (!at || offline.value || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  flashing.value = true;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashing.value = false; }, 1000);
});
onUnmounted(() => clearTimeout(flashTimer));
const pending = computed(() => props.forcePending ?? devices.isDevicePending(device.value.alias));
const unknown = computed(() => {
  const d = device.value;
  if ('mode' in d) return !d.mode || ['unknown', 'unavailable'].includes(d.mode);
  if ('position' in d) return !d.moving && d.position == null && !['open', 'closed'].includes(d.state ?? '');
  return 'on' in d && typeof d.on !== 'boolean';
});
const offline = computed(() => unknown.value || (props.forceOffline ?? devices.isDeviceOffline(device.value.alias)));
const error = computed(() => props.forceError ?? devices.hasDeviceErrorFlash(device.value.alias));
const { draft, adjustable, down, touchEnd, consumeClick } = useTileDrag(device, offline, props.context === 'home' ? () => emit('edit') : undefined);
defineExpose({ draft });
const level = computed(() => offline.value ? null : draft.value ?? tileLevel(device.value));
const value = computed(() => offline.value ? '' : tileValue(device.value, level.value));
const readingUnit = computed(() => {
  const d = device.value;
  if (!('value' in d) || !d.unit) return '';
  const unit = d.unit.trim().replace('°C', '°');
  return value.value.endsWith(unit) ? unit : '';
});
const fault = computed(() => !offline.value && 'faults' in device.value &&
  (device.value.faults.length > 0 || device.value.status?.includes('fault')));
const active = computed(() => !offline.value && (draft.value != null ? draft.value > 0 :
  flashing.value || fault.value || isControllableActive(device.value) || ('position' in device.value && device.value.state === 'open')));
const lampColorStr = computed(() => {
  const d = device.value;
  if (effectiveDisplayType(d) !== 'light' || !('brightness' in d)) return;
  return rgbStr(lampColor(d));
});
const lamp = computed(() => {
  const d = device.value;
  if (!active.value || effectiveDisplayType(d) !== 'light' || !('brightness' in d)) return;
  const color = lampColor(d);
  return { color: rgbStr(color), ...lampContrast(color) };
});
const fanDur = computed(() => {
  const d = device.value;
  if (!active.value || effectiveDisplayType(d) !== 'fan') return;
  const pct = 'percentage' in d && typeof d.percentage === 'number'
    ? Math.max(10, Math.min(100, d.percentage))
    : 45;
  return `${(2.4 - (pct / 100) * 1.45).toFixed(2)}s`;
});
const tone = computed(() => {
  const d = device.value;
  if (!active.value || fault.value) return;
  if ('mode' in d) {
    const mode = d.hvac_action || d.mode;
    if (mode === 'cooling' || mode === 'cool') return 'cool';
    if (mode === 'heating' || mode === 'heat') return 'warm';
  }
  if (d.type === 'vehicle' || d.type === 'ev_charger') return 'ok';
});
const command = computed(() => {
  const d = device.value;
  if ('playing' in d) return playback(d);
  if ('position' in d) {
    const action = d.moving ? 'stop' : active.value ? 'close' : 'open';
    return d.actions.includes(action) ? { action, label: d.moving ? '停止' : active.value ? '关闭' : '打开' } : null;
  }
  if (d.type === 'climate' ? d.actions.includes('set_mode') :
    'on' in d && (d.actions.includes('toggle') || d.actions.includes(active.value ? 'turn_off' : 'turn_on'))) {
    return { action: '', label: active.value ? '关闭' : '打开' };
  }
  return null;
});
const room = computed(() => props.context === 'home' ? rooms.roomById(device.value.room)?.name ?? '未分配' : '');
const status = computed(() => offline.value ? (unknown.value ? '状态未知' : '设备离线') :
  tileStatus(device.value, active.value, value.value) || (device.value.type === 'sensor' ? '没有读数' : ''));
const label = computed(() => [
  !props.showRoom && room.value, props.showRoom ? device.value.name + ' ' + room.value : device.value.name,
  status.value, !command.value && '只读',
  pending.value && '同步中', error.value && '执行失败',
  ...formatChildSummaryBadges(device.value.alias, devices.byAlias), '打开详情'].filter(Boolean).join('，'));

function toggle() {
  if (!command.value || offline.value) return;
  if (command.value.action) void devices.dispatchAction(device.value.alias, command.value.action);
  else void devices.toggleDevicePower(device.value.alias);
}
</script>

<template>
  <article class="tile" :class="{ wide }" :data-type="effectiveDisplayType(device)" :data-alias="device.alias"
    :data-on="active || undefined" :data-level="level != null && level > 0 || undefined"
    :data-lamp="lamp ? lamp.pale ? 'pale' : 'lit' : undefined" :data-tone="tone"
    :data-reading="!command && !['vehicle','ev_charger'].includes(device.type) || undefined"
    :data-pending="pending && !offline || undefined" :data-error="error && !offline || undefined"
    :data-offline="offline" :data-fault="fault || undefined"
    :data-dragging="draft != null || undefined" :data-adjustable="adjustable || undefined"
    :style="{ '--v': (level ?? 0) + '%', '--c': lampColorStr, '--on-lamp': lamp?.ink, '--fan-dur': fanDur }"
    @pointerdown="down" @touchend="touchEnd" @contextmenu.prevent>
    <button class="tile-open-btn" :aria-label="label" @click="!consumeClick() && emit('open', device.alias)" />
    <div v-for="layer in 2" :key="layer" aria-hidden="true" class="tile-text" :class="{ 'tile-fill': layer === 2 }">
      <span class="tile-value-ghost">{{ value }}</span>
      <span :class="layer === 1 ? 'tile-name' : 'fill-name'">{{ device.name }}<span v-if="showRoom" class="tile-room">{{ ' ' + room }}</span></span>
    </div>
    <div v-if="value || (device.type === 'sensor' && !offline)" aria-hidden="true" class="tile-readout">
      <span class="tile-value-pill">
        <span v-if="readingUnit" class="tile-value measurement">{{ value.slice(0, -readingUnit.length).trimEnd() }}<small>{{ readingUnit }}</small></span>
        <span v-else class="tile-value">{{ value || '—' }}</span>
      </span>
    </div>
    <button v-if="command" class="tile-icon tile-power-btn" :aria-pressed="!!active"
      :aria-label="command.label + device.name + (room ? '，' + room : '')"
      :disabled="offline || (device.type === 'media_player' && pending)" @click="!consumeClick() && toggle()">
      <MdiIcon :path="tileIcon(device)" />
    </button>
    <span v-else class="tile-icon" data-plain><MdiIcon :path="tileIcon(device)" /></span>
  </article>
</template>

<style scoped src="./tile.css"></style>
<style scoped>
[data-kiosk="true"] .tile {
  --tile-h: var(--wall-height, 168px);
  --tile-pad: 18px 22px 20px 18px;
  --tile-icon: var(--wall-icon, 56px);
  --glyph: 30px;
  --tile-value: 1.75rem;
  --tile-name: 1.25rem;
  --name-inset: 2px;
  --icon-x: 18px;
}
[data-kiosk="true"] .dense .tile {
  height: var(--tile-h); --tile-pad: 14px 20px 14px 16px; --icon-x: 14px;
}
[data-kiosk="true"][data-circadian="night"] .tile[data-lamp] .tile-fill,
[data-kiosk="true"][data-circadian="night"] .tile[data-on] .tile-icon { filter: brightness(.82); }
.tile[data-tone="cool"] { --icon-bg: var(--color-cool); }
.tile[data-tone="warm"] { --icon-bg: var(--color-warm); }
.tile[data-tone="ok"] { --icon-bg: var(--color-ok); }
.tile-icon[data-plain] { pointer-events: none; }
.tile .tile-value-pill,
.tile .tile-value-ghost {
  justify-self: end; align-self: center;
  max-width: calc(100% - var(--tile-icon) - 3px);
  font: 500 var(--tile-value)/1 var(--font-digits); letter-spacing: -.015em; white-space: nowrap;
}
.tile-value-ghost { visibility: hidden; overflow: hidden; text-overflow: ellipsis; }
.tile-value-pill { display: inline-flex; align-items: center; }
.tile-value { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.tile[data-type="sensor"]:not(.wide) .tile-readout {
  container-type: inline-size;
  grid-template-columns: minmax(0, 1fr);
}
.tile[data-type="sensor"]:not(.wide) .tile-value-pill {
  max-width: calc(100% - var(--glyph) - 8px);
  font-size: clamp(1rem, 15cqi, var(--tile-value));
}
.measurement { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: flex-end; gap: 2px; }
.measurement small { font-size: max(.875rem, .8em); }
.tile[data-level] .tile-value-pill {
  padding: 5px 9px; border-radius: var(--radius-pill);
  background: var(--tile-pill-bg); color: var(--tile-pill-ink);
  box-shadow: var(--tile-pill-shadow);
  font-size: calc(var(--tile-value) * 0.86);
}
.tile[data-level] .tile-value-ghost { padding-inline: 9px; font-size: calc(var(--tile-value) * 0.86); }
.tile .tile-icon { touch-action: pan-y; }
.tile-room { font-size: 15px; opacity: .7; }
.tile-text:not(.tile-fill) { clip-path: inset(0 0 0 var(--v)); transition: clip-path var(--duration-base) var(--ease-out); }
.tile-fill { clip-path: inset(0 calc(100% - var(--v)) 0 0 round 0 10px 10px 0); transition: clip-path var(--duration-base) var(--ease-out); }
.tile[data-dragging] .tile-text { transition: none; }
.tile[data-on] {
  background: var(--surface-sheen), linear-gradient(var(--color-surface-active), var(--color-surface-active));
  box-shadow: inset 0 1px 0 var(--glass-hi), inset 0 0 0 1px var(--glass-ring), var(--shadow-tile-on);
}
.tile[data-on]:is([data-tone="cool"], [data-tone="warm"], [data-tone="ok"]) {
  background:
    radial-gradient(110% 95% at 14% 12%, color-mix(in oklab, var(--icon-bg) 17%, transparent), transparent 68%),
    var(--surface-sheen),
    linear-gradient(var(--color-surface-active), var(--color-surface-active));
}
.tile[data-on] .tile-icon {
  background: var(--icon-bg, var(--color-ink));
  color: var(--icon-ink, var(--color-accent-ink));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 38%), 0 3px 10px rgb(0 0 0 / 20%);
}
.tile[data-on][data-level] {
  background: var(--surface-sheen), linear-gradient(var(--color-surface), var(--color-surface));
  box-shadow: var(--glass-shadow);
}
.tile[data-level] .tile-fill {
  background: var(--surface-sheen), linear-gradient(var(--color-surface-active), var(--color-surface-active));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 26%), inset -1px 0 0 rgb(255 255 255 / 18%);
}
.tile[data-lamp] {
  background: var(--surface-sheen), color-mix(in oklab, var(--c) var(--lamp-mix), var(--lamp-ground));
  box-shadow: inset 0 1px 0 var(--glass-hi), inset 0 0 0 1px var(--glass-ring), 0 10px 28px color-mix(in oklab, var(--c) 24%, transparent), var(--shadow-tile-on);
}
@media (prefers-reduced-motion: no-preference) {
  .tile[data-type="fan"][data-on]:not([data-pending]):not([data-offline="true"]) .tile-icon svg {
    animation: fan-spin var(--fan-dur, 2s) linear infinite;
  }
}
@keyframes fan-spin { to { rotate: 360deg; } }
@media (prefers-reduced-motion: reduce) {
  .tile[data-type="fan"] .tile-icon svg { animation: none !important; }
}
.tile[data-lamp] .tile-fill {
  color: var(--on-lamp);
  background: linear-gradient(color-mix(in oklab, var(--c) 84%, var(--lamp-highlight)), var(--c));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 35%), inset -1px 0 0 rgb(255 255 255 / 22%);
}
.tile[data-lamp] .tile-icon {
  background: color-mix(in oklab, var(--c) 48%, var(--lamp-highlight));
  color: var(--lamp-ink);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 55%), 0 3px 10px rgb(0 0 0 / 16%);
}
.tile[data-lamp='pale'] .tile-icon { background: color-mix(in oklab, var(--c) 88%, var(--lamp-ink)); }
.tile-icon[data-plain] { background: var(--glass-chip); color: var(--color-ink); box-shadow: inset 0 1px 0 var(--glass-hi), inset 0 0 0 1px var(--glass-ring); }
.tile[data-reading] .tile-icon { background: none; color: var(--color-ink-muted); box-shadow: none; justify-items: start; padding-left: 4px; }
.tile[data-pending]:not([data-lamp]):not([data-on]) .tile-icon::after { border-color: var(--color-ink); }
.tile[data-pending][data-lamp] .tile-icon::after { border-color: color-mix(in oklab, var(--c) 30%, var(--lamp-ink)); }
.tile[data-error]::after {
  content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
  border: 2px solid var(--color-danger);
}
.tile[data-offline="true"] { background: color-mix(in oklab, var(--color-surface) 60%, transparent); color: var(--color-ink-muted); box-shadow: inset 0 0 0 1px var(--glass-ring); }
.tile[data-offline="true"] .tile-icon { background: none; color: var(--color-ink-muted); box-shadow: none; }
.tile[data-offline="true"] .tile-icon::before { content: ''; position: absolute; width: calc(var(--glyph) * 1.35); height: 2px; border-radius: 1px; background: currentColor; rotate: 45deg; box-shadow: 0 2.5px 0 var(--offline-cut, var(--color-bg)); }
.tile[data-fault] .tile-icon { background: var(--color-danger); color: var(--color-accent-ink); }
.tile[data-fault] .tile-value { color: var(--color-danger); font-family: inherit; font-size: var(--text-sm); white-space: normal; line-height: 1.1; text-align: right; }
.tile[data-fault] .tile-value-ghost { font-family: inherit; font-size: var(--text-sm); white-space: normal; line-height: 1.1; }
.tile.wide { --tile-h: 72px; --tile-icon: 48px; --icon-x: 12px; height: var(--tile-h); }
[data-kiosk="true"] .tile.wide { --tile-h: 92px; --tile-icon: 68px; --glyph: 34px; }
.tile.wide :is(.tile-text, .tile-readout) {
  padding: 0 16px 0 calc(var(--tile-icon) + 26px); align-items: center; gap: 6px;
  grid-template: 1fr / minmax(0,1fr) auto;
}
.wide :is(.tile-value-pill, .tile-value-ghost) { grid-area: 1 / 2; max-width: none; }
.wide :is(.tile-name,.fill-name) { padding: 0; margin: 0; align-self: center; }
</style>
