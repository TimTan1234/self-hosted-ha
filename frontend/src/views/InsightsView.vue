<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  mdiBrightness6, mdiCarElectricOutline, mdiChartTimelineVariant, mdiChevronRight,
  mdiEvStation, mdiFlashOutline, mdiRefresh, mdiThermometer, mdiWaterPercent, mdiWeatherWindy,
} from '@mdi/js';
import type { EVChargerDevice, SensorDevice, VehicleDevice } from '@/api/types';
import LakeBackdrop from '@/components/LakeBackdrop.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import SensorHistoryChart from '@/components/controls/SensorHistoryChart.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { ambientKinds, labels, readingKind, readValue } from '@/utils/insights';
import { formatChargerStatus, formatVehicleCharging } from '@/utils/deviceMeta';

const store = useDevicesStore();
const rooms = useRoomsStore();
const ui = useUiStore();
const roomName = (id: string) => rooms.roomById(id)?.name || id || '未分配';
const icons = {
  temperature: mdiThermometer, humidity: mdiWaterPercent, pm25: mdiWeatherWindy,
  illuminance: mdiBrightness6, power: mdiFlashOutline, energy: mdiChartTimelineVariant,
  session: mdiEvStation, status: mdiEvStation,
};
const devices = computed(() => Object.values(store.byAlias));
const readings = computed(() => devices.value
  .filter((d): d is SensorDevice => d.type === 'sensor')
  .flatMap(d => {
    const kind = readingKind(d);
    if (!kind) return [];
    const value = readValue(d, kind, store.isDeviceOffline(d.alias));
    const unit = value === '待确认' || value === '—' || kind === 'status' ? '' : d.unit?.trim() ?? '';
    const name = kind === 'session' || kind === 'status' ? labels[kind] : d.name;
    return [{ d, kind, name, value, unit, history: kind !== 'status' && d.options?.history !== false }];
  }));
const ambient = computed(() => ambientKinds.flatMap(kind => readings.value.filter(r => r.kind === kind)));
const zone = ref('');
const zones = computed(() => [...new Set(ambient.value.map(r => r.d.room))]);
const activeZone = computed(() => zones.value.includes(zone.value) ? zone.value : zones.value[0] ?? '');
const metrics = computed(() => ambient.value.filter(r => r.d.room === activeZone.value));
const meters = computed(() => readings.value.filter(r => r.kind === 'power' || r.kind === 'energy')
  .sort((a,b) => Number(b.kind === 'power') - Number(a.kind === 'power')));
const charging = computed(() => readings.value.filter(r => r.kind === 'session' || r.kind === 'status'));
const transport = computed(() => devices.value.filter((d): d is VehicleDevice | EVChargerDevice =>
  d.type === 'vehicle' || d.type === 'ev_charger'));
function transportValue(d: VehicleDevice | EVChargerDevice) {
  if (store.isDeviceOffline(d.alias)) return '待确认';
  if (d.type === 'vehicle') return [d.charging == null ? '' : formatVehicleCharging(d.charging), d.soc == null ? '' : d.soc + '%'].filter(Boolean).join(' · ') || '—';
  return [formatChargerStatus(d.status), d.power_kw == null ? '' : d.power_kw + ' kW',
    d.session_energy_kwh == null ? '' : d.session_energy_kwh + ' kWh'].filter(Boolean).join(' · ');
}
const sources = computed(() => [...meters.value, ...metrics.value, ...charging.value].filter(r => r.history));
const chosen = ref('');
const source = computed(() => sources.value.find(r => r.d.alias === chosen.value) ?? sources.value[0]);
const precision = computed(() => {
  const p = source.value?.d.options?.precision;
  if (typeof p === 'number' && Number.isInteger(p) && p >= 0) return Math.min(p, 6);
  return source.value?.unit === 'kWh' ? 2 : 1;
});
function switchZone(id: string) {
  const previous = source.value;
  zone.value = id;
  if (!previous || !ambient.value.includes(previous)) return;
  const available = metrics.value.filter(r => r.history);
  const next = available.find(r => r.kind === previous.kind) ?? available[0];
  chosen.value = next?.d.alias ?? '';
}
const revision = ref(0);
</script>

<template>
  <section class="insights">
    <header class="heading">
      <h1>环境与能源</h1>
      <div v-if="zones.length" class="zones" role="group" aria-label="环境监测房间">
        <button v-for="id in zones" :key="id" type="button" :aria-pressed="id === activeZone"
          @click="switchZone(id)">{{ roomName(id) }}</button>
      </div>
    </header>

    <section v-if="metrics.length" class="lake" :class="{ night: ui.isNight }" aria-label="房间环境">
      <LakeBackdrop :night="ui.isNight" class="landscape" />
      <h2>{{ roomName(activeZone) }} <span>环境读数</span></h2>
      <div class="metrics">
        <button v-for="r in metrics" :key="r.d.alias" type="button" :disabled="!r.history"
          :aria-pressed="source?.d.alias === r.d.alias" @click="chosen = r.d.alias">
          <span><MdiIcon :path="icons[r.kind]" :size="18" />
            {{ metrics.filter(m => m.kind === r.kind).length > 1 ? r.name : labels[r.kind] }}
          </span>
          <strong>{{ r.value }}<small>{{ r.unit }}</small></strong>
        </button>
      </div>
    </section>
    <p v-else class="card empty">暂未接入环境传感器</p>

    <div class="columns">
      <section class="card trend" aria-label="历史读数">
        <template v-if="source">
          <header>
            <select aria-label="趋势数据源" :value="source.d.alias" @change="chosen = ($event.target as HTMLSelectElement).value">
              <option v-for="r in sources" :key="r.d.alias" :value="r.d.alias">{{ roomName(r.d.room) }} · {{ r.name }}</option>
            </select>
            <button type="button" class="refresh" aria-label="刷新历史" @click="revision++">
              <MdiIcon :path="mdiRefresh" :size="19" />
            </button>
            <RouterLink class="detail" :to="{ name: 'device', params: { alias: source.d.alias } }">
              设备详情 <MdiIcon :path="mdiChevronRight" :size="17" />
            </RouterLink>
          </header>
          <SensorHistoryChart :alias="source.d.alias" :unit="source.unit || source.d.unit"
            :precision="precision" :revision="revision" spacious />
        </template>
        <p v-else class="empty">暂无可查看历史的传感器</p>
      </section>

      <aside>
        <section class="card panel">
          <h2><MdiIcon :path="mdiFlashOutline" :size="21" />设备用电</h2>
          <button v-for="r in meters" :key="r.d.alias" class="row" type="button"
            :aria-pressed="source?.d.alias === r.d.alias" :disabled="!r.history" @click="chosen = r.d.alias">
            <span>{{ r.name }}<small>{{ roomName(r.d.room) }} · {{ labels[r.kind] }}</small></span>
            <strong>{{ r.value }}<small>{{ r.unit }}</small></strong>
          </button>
          <p v-if="!meters.length" class="empty">暂无独立电表读数</p>
        </section>
        <section class="card panel charging">
          <h2><MdiIcon :path="mdiEvStation" :size="21" />车辆与充电</h2>
          <template v-for="r in charging" :key="r.d.alias">
            <button v-if="r.history" class="row" type="button" :aria-pressed="source?.d.alias === r.d.alias"
              @click="chosen = r.d.alias">
              <span>{{ r.name }}</span><strong>{{ r.value }}<small>{{ r.unit }}</small></strong>
            </button>
            <RouterLink v-else class="row" :to="{ name: 'device', params: { alias: r.d.alias } }">
              <span>{{ r.name }}</span><strong>{{ r.value }}<small>{{ r.unit }}</small></strong>
            </RouterLink>
          </template>
          <RouterLink v-for="d in transport" :key="d.alias" class="row" :to="{ name: 'device', params: { alias: d.alias } }">
            <span>{{ d.name }}</span><strong>{{ transportValue(d) }}</strong>
          </RouterLink>
          <p v-if="!charging.length && !transport.length" class="empty">
            <MdiIcon :path="mdiCarElectricOutline" :size="22" /> 暂未接入充电数据
          </p>
        </section>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.insights { display: grid; gap: 18px; font-variant-numeric: tabular-nums; }
header, .row, h2, .metrics, .metrics span, .detail, .zones, .refresh { display: flex; align-items: center; gap: 9px; }
.heading, .row { justify-content: space-between; }
.heading, .zones, .metrics { flex-wrap: wrap; }
h1 { font-size: var(--text-page-title); letter-spacing: .02em; }
h2 { font-size: 17px; font-weight: 600; }
button, select, a { border: 0; background: transparent; color: inherit; cursor: pointer; text-decoration: none; font-size: 14px; }
button:disabled { cursor: default; }
.zones { padding: 4px; background: var(--color-bg-subtle); border-radius: 24px; border: 1px solid var(--color-border); }
.zones button { padding: 9px 18px; border-radius: 20px; color: var(--color-ink-muted); }
.zones button[aria-pressed=true] { color: var(--color-ink); background: var(--color-surface); box-shadow: 0 1px 6px #0002; }
.lake, .card { border-radius: 22px; border: 1px solid var(--color-border); overflow: hidden; min-width: 0; }
.lake { --lake: #234d62; position: relative; isolation: isolate; color: #fff; padding: 30px 34px; background: var(--lake); }
.lake.night { --lake: #122c40; }
.landscape { position: absolute; right: 0; top: 0; height: 100%; width: 54%; z-index: -1; }
.lake h2 { font-size: 21px; gap: 16px; }
.lake h2 span { color: #cee0e9; font-size: 14px; font-weight: 400; border-left: 1px solid #ffffff47; padding-left: 16px; }
.metrics { margin-top: 26px; gap: 12px; width: 66%; }
.metrics button { text-align: left; padding: 6px 12px 9px; border-radius: 14px; min-width: 105px; max-width: 100%; overflow-wrap: anywhere; }
.metrics button:first-child { margin-left: -12px; }
.metrics span { color: #cde4ef; }
.metrics strong { display: block; font-size: 36px; font-weight: 500; margin-top: 8px; line-height: 1.18; }
strong small { font-size: 14px; margin-left: 4px; font-weight: 400; }
.metrics button:is(:hover,[aria-pressed=true]):enabled { background: #ffffff19; }
.columns { display: grid; grid-template-columns: minmax(0,1.7fr) minmax(315px,1fr); gap: 18px; }
.card { background: var(--color-surface); }
.trend { padding: 18px 22px 8px; }
.trend header { padding-bottom: 14px; border-bottom: 1px solid var(--color-border); }
select { max-width: 65%; font-size: 16px; font-weight: 600; padding: 8px 6px 8px 0; text-overflow: ellipsis; }
option { background: var(--color-surface); color: var(--color-ink); }
.detail { margin-left: auto; white-space: nowrap; color: var(--color-ink-muted); gap: 2px; }
.refresh { justify-content: center; width: 34px; height: 34px; border-radius: 50%; color: var(--color-ink-muted); }
.detail:hover, .refresh:hover { color: var(--color-accent-text); }
.trend :deep(.history-box) { background: transparent; border: 0; padding: 14px 0 0; }
aside { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.panel { padding: 20px; flex: 1; }
.panel h2 { margin-bottom: 13px; }
.panel h2 :deep(svg) { color: var(--color-accent-text); }
.charging h2 :deep(svg) { color: var(--color-cool); }
.row { width: 100%; padding: 11px 12px; border-radius: 13px; text-align: left; min-height: 54px; overflow-wrap: anywhere; }
.row span small { display: block; margin-top: 3px; color: var(--color-ink-muted); }
.row strong { font-size: 21px; font-weight: 550; text-align: right; }
.row:hover { background: var(--color-bg-subtle); }
.row[aria-pressed=true] { background: var(--color-accent-soft); }
.row[aria-pressed=true] strong { color: var(--color-accent-text); }
.empty { padding: 24px; color: var(--color-ink-muted); }
@media (min-width: 1550px) {
  .insights { gap: 24px; padding-top: 14px; }
  .lake { padding: 43px 46px; }
  .metrics { margin-top: 36px; gap: 32px; }
  .metrics strong { font-size: 46px; }
  .metrics span, .row, .zones button { font-size: 16px; }
  .columns, aside { gap: 24px; }
  .panel, .trend { padding: 26px 30px; }
  .panel h2 { font-size: 20px; margin-bottom: 20px; }
  .row { padding: 14px 16px; min-height: 68px; }
  .row strong { font-size: 25px; }
}
@media (max-width: 1150px) {
  .metrics { width: 100%; }
  .landscape { opacity: .4; }
  .columns { grid-template-columns: minmax(0,1fr); }
}

@media (max-width: 639px) {
  .insights { grid-template-columns: minmax(0,1fr); gap: 14px; }
  .lake { padding: 18px 12px 12px; }
  .landscape { width: 100%; opacity: .28; }
  .lake h2 { padding-inline: 6px; font-size: 19px; flex-wrap: wrap; overflow-wrap: anywhere; }
  .metrics { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 6px; margin-top: 16px; }
  .metrics button { min-width: 0; padding: 8px; }
  .metrics button:first-child { margin-left: 0; }
  .metrics strong { font-size: clamp(23px,7vw,30px); }
  .zones { max-width: 100%; gap: 3px; }
  .zones button { padding: 8px 12px; min-height: 44px; overflow-wrap: anywhere; }
  .trend { padding: 10px 12px; }
  .trend header { display: grid; grid-template-columns: minmax(0,1fr) 44px auto; gap: 4px; padding-bottom: 6px; }
  select { width: 100%; max-width: none; min-width: 0; }
  .refresh, .detail, select { height: 44px; }
  .refresh { width: 44px; }
  .panel { padding: 16px; }
}

</style>
