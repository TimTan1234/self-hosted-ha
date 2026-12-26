import { computed, onMounted, onUnmounted, ref } from 'vue';
import type {
  ActivityItem,
  BinarySensorDevice,
  Countdown,
  Device,
  LightDevice,
  Room,
  SensorDevice,
  WeeklySchedule,
} from '@/api/types';
import { lampColor } from '@/components/tiles/tileState';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useActivityStore } from '@/stores/activity';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { mergeAdjustments, sceneSuffix } from '@/utils/activity';
import { rgbStr } from '@/utils/colorTemp';
import {
  formatActionChinese,
  formatSensorValue,
  isControllableActive,
  resolveMdiName,
} from '@/utils/deviceMeta';
import { garageLabels, garagePair, garageState } from '@/utils/garage';
import { readingNumber, readingRooms } from '@/utils/insights';
import { matchLayout } from '@/utils/roomLayouts';
import { householdTime, upcoming } from '@/utils/upcoming';

const STEP_UNITS = new Set(['lx', 'W', 'kW', 'Wh', 'kWh']);

export function isStepUnit(unit: string | null | undefined): boolean {
  return Boolean(unit && STEP_UNITS.has(unit.trim()));
}

export interface AqiGrade {
  label: string;
  tone: 'ok' | 'warm' | 'danger';
  pct: number;
}

export function aqiGrade(pm25: number): AqiGrade {
  const value = Math.max(0, Number.isFinite(pm25) ? pm25 : 0);
  const pct = Math.max(4, Math.min(96, Math.round((value / 150) * 100)));
  if (value <= 35) return { label: '优', tone: 'ok', pct };
  if (value <= 75) return { label: '良', tone: 'warm', pct };
  if (value <= 115) return { label: '轻度', tone: 'warm', pct };
  if (value <= 150) return { label: '中度', tone: 'danger', pct };
  return { label: '重度', tone: 'danger', pct };
}

export interface SparklinePath {
  line: string;
  area: string;
  lastX: number;
  lastY: number;
  min: number;
  max: number;
}

export function buildSparklinePath(
  points: ReadonlyArray<{ t: number; v: number }>,
  width: number,
  height: number,
  pad = 6,
  options: { step?: boolean } = {},
): SparklinePath | null {
  const valid = points
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
    .slice()
    .sort((a, b) => a.t - b.t);
  if (valid.length < 2) return null;

  let minT = Infinity;
  let maxT = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of valid) {
    if (p.t < minT) minT = p.t;
    if (p.t > maxT) maxT = p.t;
    if (p.v < minV) minV = p.v;
    if (p.v > maxV) maxV = p.v;
  }

  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const spanT = maxT - minT;
  const spanV = maxV - minV;

  const coords = valid.map((p, i) => {
    const x = spanT > 0 ? pad + ((p.t - minT) / spanT) * innerW : pad + (i / (valid.length - 1)) * innerW;
    const y = spanV > 0 ? pad + (1 - (p.v - minV) / spanV) * innerH : height / 2;
    return [Number(x.toFixed(2)), Number(y.toFixed(2))] as const;
  });

  let line = `M ${coords[0]![0]} ${coords[0]![1]}`;
  const last = coords[coords.length - 1]!;
  if (options.step) {
    for (let i = 1; i < coords.length; i++) {
      const prev = coords[i - 1]!;
      const curr = coords[i]!;
      if (curr[1] !== prev[1]) {
        line += ` L ${curr[0]} ${prev[1]} L ${curr[0]} ${curr[1]}`;
      } else {
        line += ` L ${curr[0]} ${curr[1]}`;
      }
    }
  } else {
    for (let i = 1; i < coords.length; i++) {
      const prev = coords[i - 1]!;
      const curr = coords[i]!;
      const midX = Number(((prev[0] + curr[0]) / 2).toFixed(2));
      const midY = Number(((prev[1] + curr[1]) / 2).toFixed(2));
      if (i === 1) line += ` L ${midX} ${midY}`;
      else line += ` Q ${prev[0]} ${prev[1]} ${midX} ${midY}`;
    }
    line += ` L ${last[0]} ${last[1]}`;
  }

  const first = coords[0]!;
  const baseY = Number((height - pad / 2).toFixed(2));
  const area = `${line} L ${last[0]} ${baseY} L ${first[0]} ${baseY} Z`;

  return { line, area, lastX: last[0], lastY: last[1], min: minV, max: maxV };
}

export interface EvTelemetry {
  roomId: string;
  state: ReturnType<typeof garageState>;
  statusLabel: string;
  charging: boolean;
  offline: boolean;
  soc: number | null;
  targetSoc: number | null;
  rangeKm: number | null;
  powerKw: number | null;
  sessionKwh: number | null;
}

export interface ClimatePm25 {
  alias: string;
  roomName: string;
  value: number;
  grade: AqiGrade;
}

export interface ClimateFilter {
  alias: string;
  roomName: string;
  level: number;
}

export interface ClimateTelemetry {
  hasData: boolean;
  primaryPm25: ClimatePm25 | null;
  pm25List: ClimatePm25[];
  filters: ClimateFilter[];
  temperature: string | null;
  humidity: string | null;
  illuminance: string | null;
  occupiedRooms: string[];
}

export interface SparklineTarget {
  alias: string;
  label: string;
  unit: string;
  rawUnit: string | null;
  precision?: number;
  offline: boolean;
}

export interface NasTelemetry {
  tempC: number | null;
  cpuPct: number | null;
}

export interface EnergyTelemetry {
  hasData: boolean;
  powerAlias: string | null;
  powerWatts: number | null;
  powerText: string | null;
  powerLabel: string | null;
  energyText: string | null;
  energyLabel: string | null;
  sparklineTarget: SparklineTarget | null;
  nas: NasTelemetry;
}

export interface RoomPortal {
  id: string;
  name: string;
  icon: string | null;
  activeCount: number;
  totalControls: number;
  temp: string | null;
  pm25: number | null;
  tint: string | null;
  has3d: boolean;
  isGarage: boolean;
}

export interface PulseEvent {
  key: string;
  name: string;
  phase: string;
  dueText: string;
}

export interface PulseItem {
  id: number;
  title: string;
  detail: string;
  time: string;
  ok: boolean;
}

export interface PulseTelemetry {
  hasData: boolean;
  nextEvent: PulseEvent | null;
  recentItems: PulseItem[];
}

export interface CommandPill {
  id: string;
  label: string;
  tone: 'ok' | 'cool' | 'warm' | 'danger' | 'neutral';
  to: string;
  pulse?: boolean;
}

export interface DashboardTelemetry {
  ev: EvTelemetry | null;
  climate: ClimateTelemetry;
  energy: EnergyTelemetry;
  rooms: RoomPortal[];
  pulse: PulseTelemetry;
  commandPills: CommandPill[];
}

const CONTROLLABLE_TYPES = new Set([
  'light',
  'switch',
  'fan',
  'climate',
  'cover',
  'media_player',
  'ev_charger',
]);

function numericSensorValue(d: Device): number | null {
  if (d.type !== 'sensor' || !('value' in d) || d.value == null) return null;
  const raw = String(d.value).trim();
  if (!raw || !Number.isFinite(Number(raw))) return null;
  return Number(raw);
}

function sensorPrecision(d: SensorDevice): number | undefined {
  const p = d.options?.precision;
  return typeof p === 'number' && Number.isInteger(p) && p >= 0 ? Math.min(6, p) : undefined;
}

export interface TelemetryInput {
  devicesByAlias: Record<string, Device>;
  rooms: Room[];
  schedules: WeeklySchedule[];
  countdowns: Countdown[];
  activityItems: ActivityItem[];
  scenesById: Record<string, { name: string }>;
  confirmed: (d: Device) => boolean;
  isOffline: (alias: string) => boolean;
  nowMs: number;
}

export function computeDashboardTelemetry(input: TelemetryInput): DashboardTelemetry {
  const all = Object.values(input.devicesByAlias);
  const roomNameMap = new Map(input.rooms.map((r) => [r.id, r.name]));
  const roomNameOf = (roomId: string) => roomNameMap.get(roomId) ?? roomId;

  // --- EV & Charger ---
  const pair = garagePair(all);
  let ev: EvTelemetry | null = null;
  if (pair?.charger || pair?.vehicle) {
    const charger = pair.charger;
    const vehicle = pair.vehicle;
    const chargerOffline = charger ? input.isOffline(charger.alias) : true;
    const vehicleOffline = vehicle ? input.isOffline(vehicle.alias) : true;
    const state = charger
      ? garageState({ ...charger, faults: Array.isArray(charger.faults) ? charger.faults : [] }, chargerOffline)
      : vehicle?.charging
        ? 'charging'
        : vehicleOffline
          ? 'offline'
          : 'unplugged';
    const sessionSensor = input.devicesByAlias['other.charger_session_energy'];
    const sessionSensorVal = sessionSensor && input.confirmed(sessionSensor) ? numericSensorValue(sessionSensor) : null;
    ev = {
      roomId: charger?.room || vehicle?.room || 'garage',
      state,
      statusLabel: garageLabels[state],
      charging: state === 'charging',
      offline: chargerOffline && vehicleOffline,
      soc: vehicle && vehicle.soc != null && Number.isFinite(vehicle.soc)
        ? Math.max(0, Math.min(100, Math.round(vehicle.soc)))
        : null,
      targetSoc: vehicle && !vehicleOffline && vehicle.target_soc != null
        ? Math.max(0, Math.min(100, Math.round(vehicle.target_soc)))
        : null,
      rangeKm: vehicle && !vehicleOffline && vehicle.range_km != null && Number.isFinite(vehicle.range_km)
        ? Math.round(vehicle.range_km)
        : null,
      powerKw: charger && !chargerOffline && charger.power_kw != null && Number.isFinite(charger.power_kw)
        ? Number(charger.power_kw)
        : null,
      sessionKwh: charger && !chargerOffline && charger.session_energy_kwh != null && Number.isFinite(charger.session_energy_kwh)
        ? Number(charger.session_energy_kwh)
        : sessionSensorVal,
    };
  }

  // --- Climate & Air ---
  const confirmedSensors = all.filter((d): d is SensorDevice => d.type === 'sensor' && input.confirmed(d));
  const pm25List: ClimatePm25[] = confirmedSensors
    .filter((d) => d.device_class === 'pm25' || d.alias.endsWith('.pm25'))
    .flatMap((d) => {
      const value = numericSensorValue(d);
      if (value == null) return [];
      return [{ alias: d.alias, roomName: roomNameOf(d.room), value: Math.round(value), grade: aqiGrade(value) }];
    })
    .sort((a, b) => b.value - a.value);

  const filters: ClimateFilter[] = confirmedSensors
    .filter((d) => d.filter_level != null || d.alias.endsWith('.purifier_filter') || d.device_class === 'purifier_filter')
    .flatMap((d) => {
      const raw = d.filter_level != null && Number.isFinite(d.filter_level) ? d.filter_level : numericSensorValue(d);
      if (raw == null) return [];
      return [{ alias: d.alias, roomName: roomNameOf(d.room), level: Math.max(0, Math.min(100, Math.round(raw))) }];
    })
    .sort((a, b) => a.level - b.level);

  const indoorSensors = confirmedSensors.filter(
    (d) => d.room !== 'other' && !/(^|[._-])(nas|cpu|gpu|disk|processor|server)([._-]|$)/i.test(d.alias),
  );
  const tempSensor = indoorSensors.find((d) => d.device_class === 'temperature' || d.alias.endsWith('.temperature'));
  const humiditySensor = indoorSensors.find((d) => d.device_class === 'humidity' || d.alias.endsWith('.humidity'));
  const luxSensor = indoorSensors.find((d) => d.device_class === 'illuminance' || d.alias.endsWith('.illuminance'));

  const occupiedSet = new Set<string>();
  for (const d of all) {
    if (d.type !== 'binary_sensor' || !input.confirmed(d)) continue;
    const bin = d as BinarySensorDevice;
    if (!bin.active) continue;
    const isPresence =
      ['presence', 'occupancy', 'motion'].includes(bin.device_class ?? '') ||
      /(?:^|[._-])(presence|occupancy|motion)$/.test(bin.alias);
    if (isPresence && bin.room) occupiedSet.add(roomNameOf(bin.room));
  }
  const occupiedRooms = [...occupiedSet];

  const temperature = tempSensor ? formatSensorValue(tempSensor).replace('°C', '°') : null;
  const humidity = humiditySensor ? formatSensorValue(humiditySensor) : null;
  const illuminance = luxSensor ? formatSensorValue(luxSensor) : null;
  const climate: ClimateTelemetry = {
    hasData: pm25List.length > 0 || filters.length > 0 || occupiedRooms.length > 0 || !!illuminance,
    primaryPm25: pm25List[0] ?? null,
    pm25List,
    filters,
    temperature: temperature && temperature !== '--' ? temperature : null,
    humidity: humidity && humidity !== '--' ? humidity : null,
    illuminance: illuminance && illuminance !== '--' ? illuminance : null,
    occupiedRooms,
  };

  // --- Energy & NAS ---
  const insightRooms = readingRooms(input.devicesByAlias, input.isOffline);
  function insightReadingLabel(d: SensorDevice): string {
    const entry = insightRooms.get(d.room)?.find((r) => r.alias === d.alias);
    const baseName = entry?.name || d.name;
    const roomName = d.room ? (roomNameMap.get(d.room) ?? '') : '';
    if (!roomName || baseName.startsWith(roomName)) return baseName;
    return `${roomName} ${baseName}`;
  }

  const powerSensors = confirmedSensors.filter(
    (d) =>
      !d.alias.includes('charger_') &&
      (d.device_class === 'power' || d.unit === 'W' || d.unit === 'kW' || d.alias.endsWith('_power')) &&
      numericSensorValue(d) != null,
  );
  const primaryPower = powerSensors.find((s) => s.options?.history !== false) ?? powerSensors[0] ?? null;
  let powerWatts: number | null = null;
  let powerText: string | null = null;
  let powerLabel: string | null = null;
  if (primaryPower) {
    const val = numericSensorValue(primaryPower)!;
    const unit = primaryPower.unit?.trim() || 'W';
    powerWatts = unit === 'kW' ? val * 1000 : val;
    powerText = `${readingNumber(val, sensorPrecision(primaryPower), unit)} ${unit}`;
    powerLabel = insightReadingLabel(primaryPower);
  }

  const energySensors = confirmedSensors.filter(
    (d) =>
      d.alias !== 'other.charger_session_energy' &&
      (d.device_class === 'energy' || d.unit === 'kWh' || d.unit === 'Wh' || d.alias.endsWith('_energy')),
  );
  const primaryEnergy = energySensors
    .map((s) => ({ s, val: numericSensorValue(s) }))
    .find((entry): entry is { s: SensorDevice; val: number } => entry.val != null);
  let energyText: string | null = null;
  let energyLabel: string | null = null;
  if (primaryEnergy) {
    const unit = primaryEnergy.s.unit?.trim() || 'kWh';
    energyText = `${readingNumber(primaryEnergy.val, sensorPrecision(primaryEnergy.s), unit)} ${unit}`;
    energyLabel = insightReadingLabel(primaryEnergy.s);
  }

  const nasTempSensor = input.devicesByAlias['other.nas_temperature'];
  const nasCpuSensor = input.devicesByAlias['other.nas_cpu'];
  const nas: NasTelemetry = {
    tempC: nasTempSensor && input.confirmed(nasTempSensor) ? numericSensorValue(nasTempSensor) : null,
    cpuPct: nasCpuSensor && input.confirmed(nasCpuSensor) ? numericSensorValue(nasCpuSensor) : null,
  };

  const sparkSource =
    (primaryPower && primaryPower.options?.history !== false ? primaryPower : undefined) ??
    (tempSensor && tempSensor.options?.history !== false ? tempSensor : undefined) ??
    confirmedSensors.find((d) => (d.device_class === 'pm25' || d.alias.endsWith('.pm25')) && d.options?.history !== false);
  const sparklineTarget: SparklineTarget | null = sparkSource
    ? {
        alias: sparkSource.alias,
        label: insightReadingLabel(sparkSource),
        unit: (sparkSource.unit?.trim() ?? '').replace('°C', '°'),
        rawUnit: sparkSource.unit?.trim() ?? null,
        precision: sensorPrecision(sparkSource),
        offline: input.isOffline(sparkSource.alias),
      }
    : null;

  const energy: EnergyTelemetry = {
    hasData: Boolean(primaryPower) || Boolean(primaryEnergy) || Boolean(sparklineTarget) || nas.tempC != null || nas.cpuPct != null,
    powerAlias: primaryPower?.alias ?? null,
    powerWatts,
    powerText,
    powerLabel,
    energyText,
    energyLabel,
    sparklineTarget,
    nas,
  };

  // --- Room Portals (NO room3d.ts import!) ---
  const rooms: RoomPortal[] = [];
  for (const room of input.rooms) {
    const list = all.filter((d) => d.room === room.id);
    if (!list.length) continue;
    const isGarage = Boolean(garagePair(list));
    const controls = list.filter((d) => CONTROLLABLE_TYPES.has(d.type));
    if (room.id === 'other' && !controls.length && !isGarage) continue;
    const activeCount = controls.filter((d) => input.confirmed(d) && isControllableActive(d)).length;
    const rTemp = list.find(
      (d): d is SensorDevice =>
        d.type === 'sensor' && input.confirmed(d) && ('device_class' in d && d.device_class === 'temperature' || d.alias.endsWith('.temperature')),
    );
    const rPm = list.find(
      (d): d is SensorDevice =>
        d.type === 'sensor' && input.confirmed(d) && ('device_class' in d && d.device_class === 'pm25' || d.alias.endsWith('.pm25')),
    );
    const activeLights = list
      .filter((d): d is LightDevice => d.type === 'light' && 'brightness' in d && input.confirmed(d) && d.on)
      .sort((a, b) => (b.brightness ?? 100) - (a.brightness ?? 100));
    const topLight = activeLights[0];
    const tint = topLight ? rgbStr(lampColor(topLight), 0.34) : null;
    const tempFormatted = rTemp ? formatSensorValue(rTemp).replace('°C', '°') : null;
    const pmVal = rPm ? numericSensorValue(rPm) : null;

    rooms.push({
      id: room.id,
      name: room.name,
      icon: resolveMdiName(room.icon),
      activeCount,
      totalControls: controls.length,
      temp: tempFormatted && tempFormatted !== '--' ? tempFormatted : null,
      pm25: pmVal == null ? null : Math.round(pmVal),
      tint,
      has3d: Boolean(matchLayout(room.id, list)) || isGarage,
      isGarage,
    });
  }

  // --- Pulse (Upcoming + Recent Activity) ---
  const nextList = upcoming(input.nowMs, input.schedules, input.countdowns);
  const firstUp = nextList[0];
  const nextEvent: PulseEvent | null = firstUp
    ? {
        key: firstUp.key,
        name: firstUp.name,
        phase: firstUp.phase,
        dueText: householdTime(firstUp.due),
      }
    : null;

  const recentItems: PulseItem[] = mergeAdjustments(input.activityItems)
    .slice(0, 3)
    .map((item) => {
      const dev = item.alias ? input.devicesByAlias[item.alias] : undefined;
      const isScene = item.kind === 'scene' || item.kind === 'scene_auto';
      const title = isScene
        ? input.scenesById[item.action]?.name ?? item.action
        : dev?.name ?? item.alias ?? '家庭设备';
      const detail = isScene
        ? `${item.kind === 'scene_auto' ? '自动执行' : '执行场景'}${sceneSuffix(item)}`
        : formatActionChinese(item.action, item.params ?? {}, dev?.type);
      return {
        id: item.id,
        title,
        detail: item.ok ? detail : item.message || `${detail}（未完成）`,
        time: formatRelativeTime(item.ts, input.nowMs) || '',
        ok: item.ok,
      };
    });

  const pulse: PulseTelemetry = {
    hasData: Boolean(nextEvent) || recentItems.length > 0,
    nextEvent,
    recentItems,
  };

  // --- Command Status Pills ---
  const commandPills: CommandPill[] = [];
  if (climate.primaryPm25) {
    commandPills.push({
      id: 'aqi',
      label: `空气${climate.primaryPm25.grade.label} · PM2.5 ${climate.primaryPm25.value}`,
      tone: climate.primaryPm25.grade.tone,
      to: '/insights',
    });
  }
  if (energy.powerText) {
    commandPills.push({
      id: 'power',
      label: energy.powerLabel ? `${energy.powerLabel} ${energy.powerText}` : energy.powerText,
      tone: 'cool',
      to: '/insights',
    });
  }
  if (climate.occupiedRooms.length > 0) {
    commandPills.push({
      id: 'presence',
      label: `${climate.occupiedRooms[0]}${climate.occupiedRooms.length > 1 ? `等${climate.occupiedRooms.length}处` : ''}有人`,
      tone: 'ok',
      to: '/insights',
      pulse: true,
    });
  }
  if (ev?.charging && ev.soc != null) {
    commandPills.push({
      id: 'ev',
      label: `充电中 ${ev.soc}%`,
      tone: 'ok',
      to: `/room/${encodeURIComponent(ev.roomId)}`,
      pulse: true,
    });
  }

  return { ev, climate, energy, rooms, pulse, commandPills };
}

export function useDashboardTelemetry(confirmed: (d: Device) => boolean) {
  const devices = useDevicesStore();
  const rooms = useRoomsStore();
  const schedules = useSchedulesStore();
  const scenes = useScenesStore();
  const activity = useActivityStore();
  const nowMs = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;

  onMounted(() => {
    timer = setInterval(() => {
      nowMs.value = Date.now();
    }, 30_000);
  });
  onUnmounted(() => {
    if (timer) clearInterval(timer);
  });

  return computed(() => {
    const scenesById: Record<string, { name: string }> = {};
    for (const s of scenes.scenes) scenesById[s.id] = { name: s.name };
    return computeDashboardTelemetry({
      devicesByAlias: devices.byAlias,
      rooms: rooms.rooms,
      schedules: schedules.schedules,
      countdowns: schedules.countdowns,
      activityItems: activity.items,
      scenesById,
      confirmed,
      isOffline: (alias) => devices.isDeviceOffline(alias),
      nowMs: nowMs.value,
    });
  });
}
