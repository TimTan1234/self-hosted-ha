<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { mdiAlertOutline, mdiCarElectricOutline, mdiClockOutline, mdiGarage, mdiLightningBolt, mdiPlus } from '@mdi/js';
import type { EVChargerDevice, VehicleDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useSchedulesStore } from '@/stores/schedules';
import { sanitizeHttpUrl, useUiStore, type Garage3dMode } from '@/stores/ui';
import { capable } from '@/composables/useSpatialSupport';
import { flight } from '@/utils/flight';
import { formatChargerFault, formatVehicleCharging } from '@/utils/deviceMeta';
import { roomLayout } from '@/utils/roomSource';
import ViewSwitch from '../ViewSwitch.vue';
import { garageScene, garageCommand, garageLabels, garageState } from '@/utils/garage';
import MdiIcon from '../MdiIcon.vue';
import Sheet from '../Sheet.vue';
import SwipeConfirm from '../controls/SwipeConfirm.vue';
import WeeklyScheduleCard from '../controls/WeeklyScheduleCard.vue';
import EVChargerDetailPanel from './EVChargerDetailPanel.vue';
import VehicleDetailPanel from './VehicleDetailPanel.vue';

const props = defineProps<{ charger?: EVChargerDevice; vehicle?: VehicleDevice; others?: boolean; wall?: boolean; detail?: boolean }>();
const devices = useDevicesStore();
const schedules = useSchedulesStore();
const ui = useUiStore();
const state = computed(() => props.charger ? garageState(props.charger, devices.isDeviceOffline(props.charger.alias)) : undefined);
const supported = computed(() => !!props.vehicle && !!props.charger && capable.value);
const failed = ref(false);
const roomFailed = ref(false);
const GarageCanvas = defineAsyncComponent({
  loader: () => import('./GarageCanvas.vue'),
  onError(_, _retry, fail) { failed.value = true; fail(); },
});
const GarageRoomCanvas = defineAsyncComponent({
  loader: () => import('./GarageRoomCanvas.vue'),
  onError(_, _retry, fail) { roomFailed.value = true; fail(); },
});
const spatial = computed(() => supported.value && ui.spatial && !failed.value);
const roomId = computed(() => props.charger?.room || props.vehicle?.room || 'garage');
const roomDevices = computed(() => Object.values(devices.byAlias).filter(d => d.room === roomId.value));
const roomSource = computed(() => supported.value ? roomLayout(roomId.value, roomDevices.value) : undefined);
const showRoom = computed(() => spatial.value && !!roomSource.value && !roomFailed.value && ui.garage3dMode === 'room');
const sceneModes: { value: Garage3dMode; label: string; short: string; icon: string }[] = [
  { value: 'car', label: '车模，仅显示车辆模型', short: '车模', icon: mdiCarElectricOutline },
  { value: 'room', label: '车库建筑', short: '车库', icon: mdiGarage },
];
defineExpose({ spatial });
const vehicleOffline = computed(() => !!props.vehicle && devices.isDeviceOffline(props.vehicle.alias));
const scene = computed(() => garageScene(props.charger, props.vehicle, state.value === 'offline', vehicleOffline.value));
const otherOpen = ref(false);
function select(value: boolean) {
  flight.instant = false;
  failed.value = false;
  if (value) roomFailed.value = false;
  ui.selectView(value);
}
function selectScene(mode: Garage3dMode) {
  if (mode === 'room') roomFailed.value = false;
  ui.selectGarage3dMode(mode);
}
function moveScene(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const button = event.target as HTMLButtonElement;
  const next = (event.key === 'Home' ? button.parentElement!.firstElementChild
    : event.key === 'End' ? button.parentElement!.lastElementChild
    : button.nextElementSibling ?? button.previousElementSibling) as HTMLButtonElement;
  next.focus();
  next.click();
}
const command = computed(() => props.charger && garageCommand(props.charger, devices.isDeviceOffline(props.charger.alias)));
const pending = computed(() => [props.charger, props.vehicle].some(d => d && (d.pending || devices.isDevicePending(d.alias))));
const can = (action: string) => props.charger?.actions.includes(action) ?? false;
const target = computed(() => props.vehicle?.actions.includes('set_target_soc'));
const weekly = computed(() => !!props.charger && schedules.schedulesForDevice(props.charger.alias).length > 0);
const allowSchedule = computed(() => can('schedule') && !!state.value &&
  ['plugged', 'charging', 'paused', 'finished'].includes(state.value));
const time = computed(() => weekly.value || can('set_duration_limit') || (props.charger?.schedule?.active ? can('cancel_schedule') : allowSchedule.value));
const timerOpen = ref(false);
const card = ref<InstanceType<typeof WeeklyScheduleCard>>();
const panel = ref('');
const shownPanel = ref('');
watch(panel, value => { if (value) shownPanel.value = value; });
function toggle(name: string) { panel.value = panel.value === name ? '' : name; }
watch([() => props.charger?.alias, () => props.vehicle?.alias], () => { panel.value = ''; shownPanel.value = ''; });
watch([() => can('set_current'), target, time], () => {
  if ((panel.value === 'current' && !can('set_current')) || (panel.value === 'target' && !target.value)
    || (panel.value === 'time' && !time.value)) panel.value = '';
  if ((shownPanel.value === 'current' && !can('set_current')) || (shownPanel.value === 'target' && !target.value)
    || (shownPanel.value === 'time' && !time.value)) shownPanel.value = '';
});
const scheduled = computed(() => {
  const schedule = props.charger?.schedule;
  if (!schedule?.active || !schedule.start_at) return '';
  const start = new Date(schedule.start_at);
  return Number.isNaN(start.getTime()) ? '' : start.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
});
const consoleUrl = computed(() => sanitizeHttpUrl(ui.chargerConsoleUrl));
const fault = computed(() => [...new Set(props.charger?.faults.map(formatChargerFault))].join('、') || formatChargerFault());
const limit = computed(() => state.value === 'offline' ? '—' : props.charger?.current_limit_a ?? '—');
const noTarget = computed(() => vehicleOffline.value ? '—' : '不限');
const power = computed(() => state.value === 'offline' ? '—' : state.value === 'charging' ? props.charger?.power_kw?.toFixed(1) ?? '—' : '0');
const soc = computed(() => props.vehicle?.soc == null ? null : Math.min(100, Math.max(0, Math.round(props.vehicle.soc))));
const vehicleLabel = computed(() => {
  const v = props.vehicle;
  if (!v) return;
  const charge = soc.value == null ? '没有读数' : soc.value + '%';
  if (vehicleOffline.value) return v.name + '，离线，' + (soc.value == null ? charge : '最后电量 ' + charge);
  return v.name + '，' + charge + '，' + (v.range_km ?? '—') + ' km，' + formatVehicleCharging(v.charging);
});
function confirm() {
  if (props.charger && command.value && !pending.value) void devices.dispatchAction(props.charger.alias, command.value);
}
</script>

<template>
  <section class="garage" :class="{ wall, detail, expanded: panel }" :data-state="state" aria-label="车辆与充电">
    <Transition name="view">
      <GarageRoomCanvas v-if="showRoom && roomSource" key="room" :source="roomSource" :devices="roomDevices"
        :wall="wall" :interactive="!detail" :dim="scene.dim"
        @fallback="persist => persist ? select(false) : roomFailed = true" />
      <GarageCanvas v-else-if="spatial" key="car" :scene="scene" :wall="wall" :interactive="!detail"
        @fallback="persist => persist ? select(false) : failed = true" />
    </Transition>
    <div class="hero">
      <div v-if="vehicle" role="group" :aria-label="vehicleLabel">
        <p class="soc" :class="{ muted: vehicleOffline }" :aria-hidden="soc == null || undefined">{{ soc ?? '--' }}<sup v-if="soc != null">%</sup></p>
        <p v-if="vehicleOffline" class="range-km">{{ state === 'offline' ? '—' : '离线' }}</p>
        <p v-else class="range-km">{{ vehicle.range_km == null ? '—' : Math.round(vehicle.range_km) + ' km' }}</p>
        <span v-if="!vehicleOffline" class="sr-only soc-caption">{{ formatVehicleCharging(vehicle.charging) }}</span>
      </div>
      <p v-else-if="state === 'charging'" class="soc power">{{ power }}<sup>kW</sup></p>
      <p v-else-if="state" class="state">{{ garageLabels[state] }}</p>
      <div class="tools">
        <slot name="tools" />
        <Teleport v-if="supported" defer :disabled="!wall" to="#garage-switch">
          <div class="garage-switches">
            <div v-if="spatial && roomSource && !roomFailed" class="segments garage-scene-switch" :class="{ wide: wall }" role="radiogroup" aria-label="车库模型" @keydown="moveScene">
              <button v-for="item in sceneModes" :key="item.value" type="button" role="radio"
                :aria-checked="ui.garage3dMode === item.value" :aria-label="item.label"
                :tabindex="ui.garage3dMode === item.value ? 0 : -1" @click="selectScene(item.value)">
                <MdiIcon :path="item.icon" :size="wall ? 22 : 18" />
                <span class="scene-label">{{ item.short }}</span>
              </button>
            </div>
            <ViewSwitch :spatial="spatial" :wall="wall" @select="select" />
          </div>
        </Teleport>
      </div>
    </div>
    <Transition name="view">
      <div v-if="vehicle && !spatial" class="beam" :style="{ '--v': (soc ?? 0) + '%', '--t': vehicle.target_soc + '%' }">
        <i /><b v-if="scene.target != null" />
      </div>
    </Transition>
    <Sheet v-if="spatial && others" v-model:open="otherOpen" title="其他设备"><slot /></Sheet>
    <slot v-else />
    <div v-if="charger || target" class="controls">
      <button v-if="spatial && others && !panel" class="other glass-float" aria-haspopup="dialog" @click="otherOpen = true">其他设备</button>
      <div v-if="charger" class="dock glass-float">
        <div class="stats" data-drawer-no-drag>
          <button :aria-expanded="panel === 'power'" :aria-label="'充电功率 ' + power + ' kW'" @click="toggle('power')">
            <MdiIcon :class="{ bolt: state === 'charging' }" :path="mdiLightningBolt" :size="20" />{{ power }} <small>kW</small>
          </button>
          <button v-if="can('set_current')" :aria-expanded="panel === 'current'" :aria-label="'电流上限 ' + (limit) + ' A'" @click="toggle('current')">
            {{ limit }} <small>A</small>
          </button>
          <button v-if="vehicle && target" :aria-expanded="panel === 'target'" :aria-label="'目标电量 ' + (vehicle.target_soc == null ? noTarget : '到 ' + vehicle.target_soc + '%')" @click="toggle('target')">
            <template v-if="vehicle.target_soc != null"><small>到</small>{{ vehicle.target_soc }}<small>%</small></template>
            <small v-else>{{ noTarget }}</small>
          </button>
          <button v-if="time" :aria-expanded="panel === 'time'" :aria-label="'充电预约与限时 ' + scheduled" @click="toggle('time')">
            <MdiIcon :path="mdiClockOutline" :size="22" />{{ scheduled }}
          </button>
        </div>
        <div class="options-collapse" :data-open="panel ? '' : undefined" :inert="!panel" data-drawer-no-drag>
          <div class="options" :class="{ 'glass-float': wall }">
            <EVChargerDetailPanel :device="charger" :panel="shownPanel" :allow-schedule="allowSchedule" :weekly="weekly"
              :disabled="pending || state === 'offline'" @weekly="timerOpen = true" />
            <VehicleDetailPanel v-if="shownPanel === 'target' && vehicle && target" :device="vehicle"
              :disabled="pending || vehicleOffline" />
          </div>
        </div>
        <div class="slide-area">
          <div v-if="state === 'fault'" class="fault" role="alert">
            <MdiIcon :path="mdiAlertOutline" />{{ fault }}
            <a v-if="consoleUrl" class="console-link" :href="consoleUrl" target="_blank" rel="noopener noreferrer">控制台</a>
          </div>
          <SwipeConfirm v-if="command" :key="charger.alias" :label="command === 'stop' ? '停止充电' : state === 'paused' ? '继续充电' : '开始充电'"
            :tone="command === 'stop' ? 'danger' : 'ok'" :pending="pending" @confirm="confirm" />
          <div v-else-if="state && state !== 'fault' && vehicle" class="plain">{{ garageLabels[state] }}</div>
        </div>
      </div>
      <div v-else-if="vehicle" class="options glass-float" data-drawer-no-drag>
        <span v-if="vehicle.target_soc != null" class="lone-target">到 {{ vehicle.target_soc }}%</span>
        <VehicleDetailPanel :device="vehicle" :disabled="pending || vehicleOffline" />
      </div>
    </div>
    <Sheet v-if="charger" title="每周定时" v-model:open="timerOpen">
      <template #action>
        <button v-if="card?.showAdd" class="detail-round" aria-label="新建定时" @click="card?.openCreate($event)"><MdiIcon :path="mdiPlus" /></button>
      </template>
      <WeeklyScheduleCard ref="card" :device-alias="charger.alias" />
    </Sheet>
  </section>
</template>

<style scoped>
.hero { position: relative; z-index: 1; pointer-events: none; }
.hero :is(button, a, .tools, [role="radiogroup"]) { pointer-events: auto; }
.tools { display: grid; justify-items: end; gap: 12px; }
.garage-switches { display: flex; align-items: center; justify-content: flex-end; gap: 10px; }
.segments.garage-scene-switch {
  --seg-pad-y: 2px; --seg-pad-x: 2px; padding: var(--seg-pad-y) var(--seg-pad-x); flex: none;
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: var(--liquid-shadow);
  -webkit-backdrop-filter: blur(26px) saturate(2.0) brightness(var(--liquid-bright));
  backdrop-filter: blur(26px) saturate(2.0) brightness(var(--liquid-bright));
}
.segments.garage-scene-switch button {
  min-width: 0; min-height: 0; height: 44px; padding-inline: 12px;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  font-size: var(--text-sm);
}
.segments.garage-scene-switch.wide button { height: 52px; padding-inline: 16px; font-size: var(--text-base); }
@media (prefers-reduced-transparency: reduce) {
  .segments.garage-scene-switch {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
@media (max-width: 420px) {
  .garage-switches { flex-direction: column-reverse; align-items: flex-end; gap: 8px; }
  .segments.garage-scene-switch { width: 98px; }
  .segments.garage-scene-switch button { padding-inline: 0; }
  .scene-label { display: none; }
}
.device-drawer .detail .garage-canvas { position: absolute; z-index: -1; }
.garage:not(.detail) .garage-canvas { z-index: 0; }
@media (prefers-reduced-motion: no-preference) {
  .garage .view-leave-active { transition: opacity 200ms linear; pointer-events: none; }
  .garage .view-leave-to { opacity: 0; }
  .beam { animation: garage-view-in 240ms var(--ease-out) backwards; }
  .garage:not(.detail) :is(.hero, .controls) { animation: garage-in 200ms 60ms var(--ease-out) backwards; }
}
@keyframes garage-in { from { opacity: 0; } }
@keyframes garage-view-in {
  from { opacity: 0; translate: 0 6px; scale: .985; }
}
.other {
  display: block; margin-bottom: 12px; height: 44px; border-radius: var(--radius-pill); padding-inline: 22px; color: var(--color-ink);
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  transition: scale var(--duration-spring) var(--ease-spring-snappy), background-color var(--duration-base) var(--ease-out);
}
@media (prefers-reduced-motion: no-preference) {
  .other:enabled:active {
    scale: .95;
    transition-duration: var(--duration-press), var(--duration-base);
    transition-timing-function: var(--ease-out);
  }
}
.wall .other { height: 52px; }

.soc { margin: 0; font: 300 var(--soc, 124px)/.86 var(--font-digits); letter-spacing: -.045em; font-variant-numeric: tabular-nums; }
.soc sup { font-size: .36em; line-height: 1; vertical-align: .98em; letter-spacing: 0; margin-left: .05em; }
.range-km { margin: 18px 0 0 6px; font-size: 28px; line-height: 1; color: var(--color-ink-muted); font-family: var(--font-digits); font-variant-numeric: tabular-nums; }
.beam { position: relative; height: 6px; border-radius: 3px; background: var(--ring-off); }
.beam i { position: absolute; inset: 0 auto 0 0; width: var(--v); border-radius: 3px; background: var(--beam, var(--color-ink)); overflow: hidden; transition: width var(--duration-base) var(--ease-out), background-color var(--duration-base) var(--ease-out); }
.beam b { position: absolute; left: var(--t); top: -7px; width: 3px; height: 20px; margin-left: -1.5px; border-radius: 2px; background: var(--color-ink); transition: left var(--duration-base) var(--ease-out); }
.garage[data-state='charging'] .beam { --beam: var(--color-ok); }
.garage[data-state='charging'] .beam::before { content: ''; position: absolute; inset: 0 auto 0 0; width: var(--v); border-radius: 3px; box-shadow: 0 0 26px 2px color-mix(in srgb, var(--color-ok) 55%, transparent); }
/* 充电光束的高光在两种主题下均为半透明白光。 */
.garage[data-state='charging'] .beam i::after { content: ''; position: absolute; inset: 0; background: linear-gradient(90deg, transparent calc(100% - 110px), rgb(255 255 255 / 70%)); animation: beam-flow 2.4s linear infinite; }
@keyframes beam-flow { from { transform: translateX(-100%); } to { transform: none; } }
@media (prefers-reduced-motion: reduce) { .garage[data-state='charging'] .beam i::after { animation: none; } }
.garage[data-state='paused'] .beam { --beam: color-mix(in srgb, var(--color-ok) 50%, transparent); }
.garage[data-state='fault'] .beam { --beam: var(--color-danger); }
.soc.muted, .garage[data-state='offline'] { color: var(--color-ink-muted); }
.dock {
  border-radius: var(--radius-xl);
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
}
@media (prefers-reduced-transparency: reduce) {
  .dock, .other {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
  }
}
.stats { display: flex; justify-content: space-between; }
.stats button {
  min-width: 44px; height: 52px; border: 0; padding: 0 8px; border-radius: var(--radius-input); background: none; color: var(--color-ink); font: 500 22px/1 var(--font-digits); font-variant-numeric: tabular-nums; display: flex; align-items: center; gap: 5px; white-space: nowrap;
  transition: background-color var(--duration-base) var(--ease-out), color var(--duration-fast) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (prefers-reduced-motion: no-preference) {
  .stats button:enabled:active, .options :deep(button:not(.list-row):enabled:active) {
    scale: .95;
    transition-duration: var(--duration-base), var(--duration-fast), var(--duration-press);
    transition-timing-function: var(--ease-out);
  }
}
.stats button small { font-size: 16px; font-weight: 500; color: var(--ink-muted-float); }
.stats button[aria-expanded='true'] { background: var(--glass-chip); }
.stats .bolt { color: var(--color-ok); }
.options :deep(.choices) { display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; }
.options :deep(button:not(.list-row)) {
  flex: 1 0 52px; height: 52px; padding: 0 14px; border: 0; border-radius: 26px; background: var(--glass-chip); color: var(--color-ink); font: 500 var(--slide-font, 17px)/1 var(--font-digits); white-space: nowrap;
  transition: background-color var(--duration-base) var(--ease-out), color var(--duration-fast) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
.options :deep(button:is([aria-pressed=true], .confirm-time)) { background: var(--color-ink); color: var(--color-accent-ink); }
.options :deep(button:disabled) { opacity: .5; }
.options :deep(.time-row button), .options :deep(.target-row button) { flex-basis: auto; }
.garage { display: flex; flex-direction: column; min-width: 0; gap: 24px; padding-top: 24px; padding-bottom: 156px; }
.lone-target { text-align: center; font-family: var(--font-digits); }
.hero { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.soc { margin-left: 6px; white-space: nowrap; }
.power { font-size: min(var(--soc, 124px), 22vw); }
.state { font-size: clamp(40px, 14vw, 64px); }
.beam { margin: 16px 4px; flex: none; }
.controls { position: fixed; z-index: 2; inset: auto 16px calc(80px + max(20px, env(safe-area-inset-bottom))); }
.dock { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; padding: 10px 12px 12px; }
.slide-area { margin-top: 8px; }
.stats { overflow-x: auto; scrollbar-width: none; }
.stats button { justify-content: center; }
.options-collapse {
  display: grid; grid-template-rows: 0fr; opacity: 0; visibility: hidden; margin-top: 0;
  transition: grid-template-rows 280ms var(--ease-out), opacity 200ms var(--ease-out), margin-top 280ms var(--ease-out), visibility 0s linear 280ms;
}
.options-collapse[data-open] {
  grid-template-rows: 1fr; opacity: 1; visibility: visible; margin-top: 8px;
  transition: grid-template-rows 280ms var(--ease-out), opacity 220ms var(--ease-out), margin-top 280ms var(--ease-out), visibility 0s linear 0s;
}
.options-collapse > .options { min-height: 0; overflow: hidden; }
.options { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.options.glass-float { padding: 12px; border-radius: 30px; }
.plain, .fault {
  display: flex; min-height: var(--slide-height, 64px); border-radius: 34px; background: var(--glass-chip);
  align-items: center; justify-content: center; gap: 10px; font-weight: 500; color: var(--ink-muted-float);
}
.fault { color: var(--color-danger); }
.fault:has(+ *) { margin-bottom: 8px; }
.console-link { color: inherit; padding-block: 12px; }
.slide-area:empty { display: none; }
.detail { min-height: calc(100dvh - 140px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); padding-bottom: 0; }
.detail .controls { position: sticky; inset: auto 0 max(16px, env(safe-area-inset-bottom)); margin-top: auto; }
.device-drawer .detail { min-height: calc(100dvh - 124px); }
.device-drawer .controls { bottom: 14px; }
.wall { --soc: 176px; --slide-height: 68px; --slide-font: 20px; padding: 0; gap: 28px; }
.wall .beam { height: 8px; margin: 16px 0 28px; }
.wall .beam b { top: -8px; height: 24px; }
.wall .controls { inset: auto 46px 36px; }
.wall .dock { padding: 12px 28px 12px 14px; grid-template-columns: min(40%, 464px) minmax(0, 1fr); gap: 32px; align-items: center; }
.wall .stats { grid-area: 1 / 2; }
.wall .slide-area { grid-area: 1 / 1; margin-top: 0; }
.wall .dock .options-collapse {
  position: absolute; inset: auto 0 calc(100% + 12px); margin-top: 0; grid-template-rows: 1fr;
  translate: 0 10px; scale: .98; pointer-events: none;
  transition: opacity var(--duration-exit) var(--ease-in), translate var(--duration-exit) var(--ease-in), scale var(--duration-exit) var(--ease-in), visibility 0s linear var(--duration-exit);
}
.wall .dock .options-collapse[data-open] {
  translate: 0 0; scale: 1; pointer-events: auto;
  transition: opacity 220ms var(--ease-out), translate 280ms var(--ease-spring), scale 280ms var(--ease-spring), visibility 0s linear 0s;
}
.wall .dock .options-collapse > .options { overflow: visible; }
.wall .slide-area:has(.fault + *) { display: flex; gap: 8px; }
.wall .fault:has(+ *) { margin-bottom: 0; font-size: 20px; background: none; }
.wall .slide-area :deep(.swipe-wrap) { flex: 1; }
.wall .stats button { min-width: 52px; font-size: 28px; padding-inline: 12px; }
.wall .stats small { font-size: 20px; }
@media (min-width: 960px) {
  .garage:not(.wall, .device-drawer *) .dock {
    grid-template-columns: min(40%, 464px) minmax(0, 1fr); align-items: center; gap: 24px; padding: 12px 24px 12px 12px;
  }
  .garage:not(.wall, .device-drawer *) .stats { grid-area: 1 / 2; }
  .garage:not(.wall, .device-drawer *) .slide-area { grid-area: 1 / 1; margin-top: 0; }
  .garage:not(.wall, .device-drawer *) .dock .options-collapse {
    position: absolute; inset: auto 0 calc(100% + 12px); margin-top: 0; grid-template-rows: 1fr;
    translate: 0 10px; scale: .98; pointer-events: none;
    transition: opacity var(--duration-exit) var(--ease-in), translate var(--duration-exit) var(--ease-in), scale var(--duration-exit) var(--ease-in), visibility 0s linear var(--duration-exit);
  }
  .garage:not(.wall, .device-drawer *) .dock .options-collapse[data-open] {
    translate: 0 0; scale: 1; pointer-events: auto;
    transition: opacity 220ms var(--ease-out), translate 280ms var(--ease-spring), scale 280ms var(--ease-spring), visibility 0s linear 0s;
  }
  .garage:not(.wall, .device-drawer *) .dock .options {
    overflow: visible; padding: 12px; border-radius: var(--radius-xl);
    border: 1px solid transparent;
    background:
      var(--liquid-sheen) padding-box,
      linear-gradient(var(--glass-float), var(--glass-float)) padding-box,
      var(--liquid-rim) border-box;
    box-shadow: var(--liquid-shadow);
  }
  @media (prefers-reduced-transparency: reduce) {
    .garage:not(.wall, .device-drawer *) .dock .options {
      background: var(--color-surface-elevated);
      border-color: var(--color-border-control);
    }
  }
  .garage:not(.wall, .device-drawer *) .controls { position: fixed; inset: auto 24px 24px 112px; max-width: 1072px; margin-inline: auto; }
}
@media (max-width: 420px) {
  .stats button { gap: 3px; padding-inline: 4px; }
}
@media (max-width: 370px) {
  .garage { --soc: 96px; }
  .stats button { font-size: 18px; }
}
@media (orientation: landscape) and (max-height: 540px) and (max-width: 959px) {
  .expanded .hero { visibility: hidden; }
  .garage:not(.wall) { --soc: clamp(60px, 21dvh, 100px); --slide-height: 52px; padding-top: 0; }
  .garage:not(.detail) .garage-canvas {
    height: calc(100% - 138px - env(safe-area-inset-bottom));
    -webkit-mask-image: linear-gradient(black 86%, transparent);
    mask-image: linear-gradient(black 86%, transparent);
  }
  .range-km { font-size: 21px; margin-top: 10px; }
  .dock { grid-template-columns: min(35%, 290px) minmax(0, 1fr); padding: 8px; align-items: center; }
  .stats { grid-area: 1 / 2; }
  .stats button { padding-inline: 4px; font-size: 19px; }
  .slide-area { grid-area: 1 / 1; margin-top: 0; }
  .dock .options-collapse { grid-column: 1 / -1; grid-row: 2; }
  .dock .options-collapse > .options { max-height: 36dvh; overflow-y: auto; }
}
@media (prefers-reduced-motion: reduce) {
  .options-collapse, .options-collapse[data-open],
  .wall .dock .options-collapse, .wall .dock .options-collapse[data-open],
  .garage:not(.wall, .device-drawer *) .dock .options-collapse,
  .garage:not(.wall, .device-drawer *) .dock .options-collapse[data-open] {
    translate: none; scale: none;
    transition: opacity 120ms ease-out, visibility 0s linear 120ms;
  }
  .options-collapse[data-open],
  .wall .dock .options-collapse[data-open],
  .garage:not(.wall, .device-drawer *) .dock .options-collapse[data-open] {
    transition: opacity 120ms ease-out, visibility 0s linear 0s;
  }
}
</style>
