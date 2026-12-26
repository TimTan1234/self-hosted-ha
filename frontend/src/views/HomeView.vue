<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { mdiPower } from '@mdi/js';
import type { Device, SensorDevice } from '@/api/types';
import { useHomeFavorites } from '@/composables/useHomeFavorites';
import { homeDeviceRows } from '@/utils/homeDevices';
import HouseholdReview from '@/components/HouseholdReview.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import AssistantButton from '@/components/assistant/AssistantButton.vue';
import AmbientLight from '@/components/tiles/AmbientLight.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { formatSensorValue } from '@/utils/deviceMeta';
import ViewSwitch from '@/components/ViewSwitch.vue';
import { useSpatialSupport } from '@/composables/useSpatialSupport';
import { useDashboardTelemetry } from '@/composables/useDashboardTelemetry';
import { calm, flight } from '@/utils/flight';
import { matchLayout } from '@/utils/roomLayouts';
import EvEnergyCard from '@/components/dashboard/EvEnergyCard.vue';
import ClimateAirCard from '@/components/dashboard/ClimateAirCard.vue';
import EnergyNasCard from '@/components/dashboard/EnergyNasCard.vue';
import RoomsMatrixCard from '@/components/dashboard/RoomsMatrixCard.vue';
import HomePulseCard from '@/components/dashboard/HomePulseCard.vue';

const HomeDeviceList = defineAsyncComponent(() => import('@/components/controls/HomeDeviceList.vue'));
const AssistantPendingCard = defineAsyncComponent(() => import('@/components/assistant/AssistantPendingCard.vue'));
const HomeRooms = defineAsyncComponent({
  loader: () => import('@/components/HomeRooms.vue'),
  onError(_, _retry, fail) {
    spatial.value = false;
    view.value = false;
    fail();
  },
});
const router = useRouter();
const assistant = useAssistantStore();
const connection = useConnectionStore();
const rooms = useRoomsStore();
const devices = useDevicesStore();
const scenes = useScenesStore();
const { favoriteDevices, localOrder } = inject('favorites', useHomeFavorites, true);
const duplicateNames = computed(() => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of favoriteDevices.value) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return duplicates;
});
const edit = inject<() => void>('editFavorites');
const all = computed(() => Object.values(devices.byAlias));
const supported = useSpatialSupport();
const switchable = computed(() => rooms.rooms.some(r => matchLayout(r.id, all.value.filter(d => d.room === r.id))) && supported.value);
function initialSpatial(): boolean {
  try {
    const saved = localStorage.getItem('ha_home_view');
    if (saved === '3d') return true;
    if (saved === 'cards') return false;
  } catch { /* Storage is optional. */ }
  return typeof window !== 'undefined' && window.innerWidth >= 768;
}
const spatial = ref(initialSpatial());
function select(value: boolean) {
  flight.instant = false;
  spatial.value = value;
  try { localStorage.setItem('ha_home_view', value ? '3d' : 'cards'); } catch { /* Session only. */ }
}
// The switch answers at once. The page follows: the old view fades out before the new one is built.
const view = ref(spatial.value);
const page = ref<HTMLElement>();
let fading: Animation[] = [];
function fade(to: number, duration: number, from?: number) {
  const before = fading;
  fading = calm() ? [] : [...page.value?.querySelectorAll('.bento-main') ?? []].flatMap(part =>
    part.animate?.({ opacity: [from ?? +getComputedStyle(part).opacity, to] },
      { duration, easing: to ? 'ease-out' : 'linear', fill: to ? 'none' : 'forwards' }) ?? []);
  before.forEach(animation => animation.cancel());
}
watch(spatial, async value => {
  if (value === view.value) return fade(1, 120);
  fade(0, 120);
  if (fading.length) try {
    await Promise.all(fading.map(animation => animation.finished));
  } catch { return; } // The switch was turned back.
  view.value = value;
  await nextTick();
  fade(1, 240, 0);
});
const loading = computed(() => !connection.lastSnapshotAt && !all.value.length && !rooms.rooms.length);
const confirmed = (d: Device) => !devices.isDeviceOffline(d.alias) && !devices.isDevicePending(d.alias) && !d.pending;
const overview = computed(() => homeDeviceRows(devices.byAlias, confirmed));
const overviewOpen = ref(false);
const running = computed(() => overview.value.filter(row => row.state === 'on').length);
const telemetry = useDashboardTelemetry(confirmed);
const hasSideWidgets = computed(() => Boolean(
  telemetry.value.ev ||
  telemetry.value.climate.hasData ||
  telemetry.value.energy.hasData ||
  telemetry.value.pulse.hasData,
));
const now = ref(new Date());
let timer: ReturnType<typeof setInterval>;
function resume() {
  clearInterval(timer);
  now.value = new Date();
  timer = setInterval(() => { now.value = new Date(); }, 30_000);
}
onMounted(resume);
onActivated(resume);
onDeactivated(() => {
  overviewOpen.value = false;
  clearInterval(timer);
});
onUnmounted(() => clearInterval(timer));

const readings = computed(() => {
  const available = all.value.filter(d => confirmed(d) && d.room !== 'other' && !/nas[_ .-]/i.test(d.alias));
  const sensors = available.filter((d): d is SensorDevice => 'value' in d && d.value != null &&
    String(d.value).trim() !== '' && Number.isFinite(Number(d.value)));
  const outside = sensors.filter(d => d.room === 'outdoor' || rooms.roomById(d.room)?.name.includes('室外'));
  const source = outside.some(d => d.device_class === 'temperature') ? outside : sensors;
  const temp = source.find(d => d.device_class === 'temperature') ?? available.find(d => 'current_temp' in d && d.current_temp != null);
  const humidity = source.find(d => d.device_class === 'humidity');
  const temperature = temp && ('value' in temp ? formatSensorValue(temp as SensorDevice).replace('°C', '°') :
    'current_temp' in temp ? temp.current_temp + '°' : '');
  return { temp, humidity, temperature };
});

function openDevice(alias: string) {
  void router.push({ name: 'device', params: { alias } });
}
</script>

<template>
  <div ref="page" class="control-page home-page is-dashboard">
    <AmbientLight :devices="all" :aurora="true" />
    <header class="home-header control-header" :class="{ switchable }">
      <h1>
        <button v-if="readings.temp" :aria-label="readings.temp.name + ' ' + readings.temperature + '，打开详情'" @click="openDevice(readings.temp.alias)">
          {{ readings.temperature }}
        </button>
        <time v-else>{{ now.toTimeString().slice(0, 5) }}</time>
      </h1>
      <button v-if="readings.humidity" class="humidity" :aria-label="readings.humidity.name + ' ' + formatSensorValue(readings.humidity) + '，打开详情'"
        @click="openDevice(readings.humidity.alias)">{{ formatSensorValue(readings.humidity) }}</button>
      <nav v-if="!loading && telemetry.commandPills.length" class="command-pills" aria-label="关键状态">
        <RouterLink
          v-for="pill in telemetry.commandPills"
          :key="pill.id"
          :to="pill.to"
          class="cmd-pill"
          :data-tone="pill.tone"
        >
          <span class="cmd-dot" :class="{ live: pill.pulse }" aria-hidden="true" />{{ pill.label }}
        </RouterLink>
      </nav>
      <ViewSwitch v-if="switchable" :spatial="spatial" @select="select" />
      <div class="actions">
        <button v-if="running || overviewOpen" class="lights-trigger glass" aria-haspopup="dialog" :aria-label="running + ' 台设备正在运行，查看全部设备'" @click="overviewOpen = !overviewOpen">
          <MdiIcon :path="mdiPower" :size="21" />{{ running }}
        </button>
        <AssistantButton />
      </div>
    </header>
    <HouseholdReview />
    <section v-if="assistant.enabled && assistant.openPending.length" class="pending-section" aria-label="待确认操作">
      <AssistantPendingCard v-for="item in assistant.openPending" :key="item.id" :pending="item" />
    </section>
    <HomeDeviceList v-if="overviewOpen" :rows="overview" @closed="overviewOpen = false" @open="openDevice" />
    <section v-if="scenes.scenes.length" class="scene-strip" aria-label="场景">
      <SceneChip v-for="scene in scenes.scenes" :key="scene.id" :scene="scene" />
    </section>
    <section v-if="loading" class="tile-grid" role="status">
      <span class="sr-only">正在加载设备</span>
      <div v-for="n in 4" :key="n" class="skeleton-tile glass" />
    </section>
    <div v-else class="bento-workspace" :class="{ 'has-side': hasSideWidgets }">
      <div class="bento-main">
        <div v-if="switchable && view" class="spatial-stage-wrap">
          <HomeRooms :rooms="rooms.rooms" :room-portals="telemetry.rooms" :devices="all" :confirmed="confirmed" @fallback="select(false)" />
        </div>
        <section v-if="favoriteDevices.length" class="tile-grid" :aria-label="localOrder ? '本机常用设备' : '常用设备'">
          <DeviceTile v-for="d in favoriteDevices" :key="d.alias" :device="d" context="home"
            :show-room="duplicateNames.has(d.name)" @open="openDevice" @edit="edit?.()" />
        </section>
        <button v-else class="choose glass" @click="edit?.()">选择常用设备</button>
        <RoomsMatrixCard v-if="!(switchable && view) && telemetry.rooms.length" :rooms="telemetry.rooms" :switchable="switchable" @enter-3d="select(true)" />
      </div>
      <aside v-if="hasSideWidgets" class="bento-side" aria-label="状态与能源概览">
        <EvEnergyCard v-if="telemetry.ev" :ev="telemetry.ev" />
        <ClimateAirCard v-if="telemetry.climate.hasData" :climate="telemetry.climate" />
        <EnergyNasCard v-if="telemetry.energy.hasData" :energy="telemetry.energy" />
        <HomePulseCard v-if="telemetry.pulse.hasData" :pulse="telemetry.pulse" />
      </aside>
    </div>
  </div>
</template>

<style scoped>
.home-page { gap: 20px; }
.home-header { --header-gap: 10px; gap: var(--header-gap); font-family: var(--font-digits); flex-wrap: wrap; }
.home-header h1 { font: 300 3.25rem/1.15 var(--font-digits); letter-spacing: -.04em; }
.home-header h1 button, .humidity { border: 0; background: none; padding: 0; letter-spacing: inherit; }
.humidity { margin-right: auto; min-width: 44px; color: var(--color-ink-muted); font-size: var(--text-lg); align-self: end; }
.home-header h1:has(+ .humidity) { margin-right: calc(14px - var(--header-gap)); }
.command-pills {
  order: 10; flex: 1 0 calc(100% + 32px); min-width: 0;
  display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none;
  scroll-padding-inline: 16px;
  margin: 0 -16px -6px; padding: 2px 16px 6px;
}
.command-pills::-webkit-scrollbar { display: none; }
.cmd-pill {
  flex: none; display: inline-flex; align-items: center; gap: 7px;
  min-height: 44px; padding: 0 14px; border-radius: var(--radius-pill);
  font-size: var(--text-sm); font-weight: 500; white-space: nowrap;
  color: var(--color-ink);
  border: 1px solid var(--glass-ring);
  background: var(--bento-sheen), var(--bento-bg);
  box-shadow: inset 0 1px 0 var(--glass-hi), 0 4px 12px rgb(0 0 0 / 18%);
  transition: filter var(--duration-fast) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
.cmd-pill[data-tone='ok'] .cmd-dot { background: var(--color-ok); }
.cmd-pill[data-tone='cool'] .cmd-dot { background: var(--color-cool); }
.cmd-pill[data-tone='warm'] .cmd-dot { background: var(--color-warm); }
.cmd-pill[data-tone='danger'] .cmd-dot { background: var(--color-danger); }
.cmd-dot {
  position: relative; width: 7px; height: 7px; border-radius: 50%;
  background: var(--color-ink-muted); flex: none;
}
@media (prefers-reduced-motion: no-preference) {
  .cmd-pill:active { scale: .95; transition-duration: var(--duration-press); }
  .cmd-dot.live::after {
    content: ''; position: absolute; inset: -3px; border-radius: 50%;
    border: 1.5px solid currentColor; opacity: .65;
    animation: cmd-ping 2s ease-out infinite;
  }
  .cmd-pill[data-tone='ok'] .cmd-dot.live::after { border-color: var(--color-ok); }
}
@keyframes cmd-ping {
  0% { transform: scale(.75); opacity: .75; }
  100% { transform: scale(1.9); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .cmd-dot.live::after { animation: none !important; opacity: 0; }
}
.bento-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  min-width: 0;
}
.bento-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-content: start;
  min-width: 0;
}
.spatial-stage-wrap {
  position: relative;
  display: grid;
  gap: 14px;
  min-width: 0;
}
.bento-side {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  align-content: start;
  min-width: 0;
}
.lights-trigger {
  display: flex; align-items: center; gap: 5px; padding: 0 14px; border-radius: var(--radius-pill);
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: inset 0 1px 0 var(--glass-hi), var(--shadow-tile);
  transition: scale var(--duration-spring) var(--ease-spring-snappy), filter var(--duration-fast) var(--ease-out);
}
@media (prefers-reduced-motion: no-preference) {
  .lights-trigger:enabled:active { scale: .94; transition-duration: var(--duration-press), var(--duration-fast); }
}
@media (prefers-reduced-transparency: reduce) {
  .lights-trigger {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
  }
}
.choose { border: 0; border-radius: var(--radius-md); min-height: 64px; }
.skeleton-tile { height: 96px; border-radius: var(--radius-md); }
@media (min-width: 768px) {
  .command-pills { flex: 1 0 100%; margin: 6px 0 0; padding: 0; flex-wrap: wrap; overflow: visible; }
  .cmd-pill { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  .bento-main .tile-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
  .bento-side { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
}
@media (min-width: 960px) {
  .skeleton-tile { height: 128px; }
  .bento-main .tile-grid { gap: 14px; }
}
@media (min-width: 1024px) {
  .home-page.is-dashboard { gap: 16px; }
  .home-header { row-gap: 10px; column-gap: 12px; }
  .home-header:has(.command-pills) .humidity { margin-right: 0; align-self: center; }
  .home-header .command-pills {
    order: 0; flex: 1 1 260px; margin: 0; padding: 0;
    align-items: center; overflow: visible;
  }
  .home-header .views { margin-left: auto; }
  .home-header:not(.switchable) .actions { display: flex; gap: var(--header-gap); margin-left: auto; }
  .bento-workspace.has-side {
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
    gap: 20px;
    align-items: start;
  }
  .bento-workspace.has-side .bento-side {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .bento-workspace.has-side .bento-main .tile-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .bento-workspace.has-side .bento-main :deep(.tile-grid .tile) {
    --tile-h: 112px;
  }
  .bento-workspace:not(.has-side) .bento-main .tile-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@media (min-width: 1200px) {
  .bento-workspace.has-side .bento-main .tile-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 360px) { .home-header { --header-gap: 5px; flex-wrap: wrap; } }
.actions { display: contents; }
@media (prefers-reduced-motion: no-preference) {
  .home-page .tile-grid {
    animation: view-enter 240ms var(--ease-out) backwards;
  }
}
@keyframes view-enter {
  from { opacity: 0; translate: 0 6px; scale: .985; }
}
@media (max-width: 767px) {
  .home-page { gap: 12px; }
  .home-header { margin-inline: -16px; padding-inline: 16px; }
  .switchable { display: grid; grid-template: 44px 44px auto / 1fr auto; row-gap: 8px; }
  .switchable .actions { display: flex; gap: var(--header-gap); justify-content: end; }
  .switchable h1 { grid-area: 1 / 1; margin: 0; }
  .switchable .humidity { grid-area: 2 / 1; justify-self: start; align-self: center; }
  .switchable .views { grid-area: 2 / 2 / 3 / -1; justify-self: end; }
  .switchable .command-pills { grid-area: 3 / 1 / 4 / -1; flex: none; margin: 0 -16px -6px; padding: 2px 16px 6px; }
  .switchable .lights-trigger { height: 44px; }
}
</style>
