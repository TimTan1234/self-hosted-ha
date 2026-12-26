import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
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
import { useAutomationsStore } from '@/stores/automations';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { activityError, activityTitle, mergeAdjustments } from '@/utils/activity';
import { rgbStr } from '@/utils/colorTemp';
import {
  formatSensorValue,
  formatVehicleCharging,
  isControllableActive,
  resolveMdiName,
} from '@/utils/deviceMeta';
import { garageLabels, garagePair, garageState } from '@/utils/garage';
import { readingKind, readingNumber, readingRooms } from '@/utils/insights';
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

export function airQualityLabel(grade: AqiGrade): string {
  return ['优', '良'].includes(grade.label) ? '空气' + grade.label : grade.label + '污染';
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
  vehicleOffline?: boolean;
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
  to?: string;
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
  to?: string;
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
  occupied: boolean;
  totalControls: number;
  temp: string | null;
  pm25: number | null;
  tint: string | null;
  hudDot: string | null;
  hudTint: string | null;
  hudTone?: 'ok' | 'cool' | 'danger';
  hudStatus: string | null;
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

export function roomFocusMetrics(
  devices: readonly Device[],
  include: (d: Device) => boolean,
): { occupied: boolean; activeCount: number } {
  const activeCount = devices.filter(
    (d) => CONTROLLABLE_TYPES.has(d.type) && include(d) && isControllableActive(d),
  ).length;
  const occupied = devices.some((d) => {
    if (d.type !== 'binary_sensor' || !include(d)) return false;
    const bin = d as BinarySensorDevice;
    if (!bin.active) return false;
    return (
      ['presence', 'occupancy', 'motion'].includes(bin.device_class ?? '') ||
      /(?:^|[._-])(presence|occupancy|motion)$/.test(bin.alias)
    );
  });
  return { occupied, activeCount };
}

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
  ruleName?: (id: string) => string | undefined;
  confirmed: (d: Device) => boolean;
  isOffline: (alias: string) => boolean;
  nowMs: number;
}

export function computeDashboardTelemetry(input: TelemetryInput): DashboardTelemetry {
  const all = Object.values(input.devicesByAlias);
  const roomNameMap = new Map(input.rooms.map((r) => [r.id, r.name]));
  const roomNameOf = (roomId: string) => roomNameMap.get(roomId) ?? '未分配';
  const insightRooms = readingRooms(input.devicesByAlias, input.isOffline);
  function readingLink(alias?: string) {
    if (!alias) return;
    const device = input.devicesByAlias[alias];
    const history = insightRooms.get(device.room)?.some(r => r.alias === alias && r.history);
    return (history ? '/insights?sensor=' : '/device/') + encodeURIComponent(alias);
  }

  // --- EV & Charger ---
  const pair = garagePair(all);
  let ev: EvTelemetry | null = null;
  if (pair?.charger || pair?.vehicle) {
    const charger = pair.charger;
    const vehicle = pair.vehicle;
    const chargerOffline = !charger?.available || input.isOffline(charger.alias);
    const vehicleOffline = !vehicle?.available || input.isOffline(vehicle.alias);
    const state = charger
      ? garageState({ ...charger, faults: Array.isArray(charger.faults) ? charger.faults : [] }, chargerOffline)
      : vehicleOffline ? 'offline' : vehicle?.charging ? 'charging' : 'unplugged';
    const sessionSensor = input.devicesByAlias['other.charger_session_energy'];
    const sessionSensorVal = sessionSensor && input.confirmed(sessionSensor) ? numericSensorValue(sessionSensor) : null;
    ev = {
      roomId: (charger ?? vehicle)?.room || '__unassigned__',
      state,
      statusLabel: chargerOffline && charger && !vehicleOffline ? '充电桩离线'
        : !charger && !vehicleOffline ? formatVehicleCharging(vehicle?.charging) : garageLabels[state],
      charging: state === 'charging',
      offline: chargerOffline && vehicleOffline,
      vehicleOffline: !!vehicle && vehicleOffline,
      soc: vehicle && !vehicleOffline && vehicle.soc != null && Number.isFinite(vehicle.soc)
        ? Math.max(0, Math.min(100, Math.round(vehicle.soc)))
        : null,
      targetSoc: vehicle && !vehicleOffline && vehicle.target_soc != null && Number.isFinite(vehicle.target_soc)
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
        : chargerOffline ? null : sessionSensorVal,
    };
  }

  // --- Climate & Air ---
  const confirmedSensors = all.filter((d): d is SensorDevice => d.type === 'sensor' && input.confirmed(d));
  const pm25List: ClimatePm25[] = confirmedSensors
    .filter((d) => readingKind(d) === 'pm25')
    .flatMap((d) => {
      const value = numericSensorValue(d);
      if (value == null || value < 0) return [];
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

  const ambientSensors = confirmedSensors.filter((d) => d.room !== 'other' && numericSensorValue(d) != null);
  const tempSensor = ambientSensors.find((d) => readingKind(d) === 'temperature');
  const humiditySensor = ambientSensors.find((d) => readingKind(d) === 'humidity');
  const luxSensor = ambientSensors.find((d) => readingKind(d) === 'illuminance');

  const occupiedSet = new Set<string>();
  let presenceLink: string | undefined;
  for (const d of all) {
    if (d.type !== 'binary_sensor' || !input.confirmed(d)) continue;
    const bin = d as BinarySensorDevice;
    if (!bin.active) continue;
    const isPresence =
      ['presence', 'occupancy', 'motion'].includes(bin.device_class ?? '') ||
      /(?:^|[._-])(presence|occupancy|motion)$/.test(bin.alias);
    if (isPresence && bin.room) {
      occupiedSet.add(roomNameOf(bin.room));
      presenceLink ??= '/device/' + encodeURIComponent(bin.alias);
    }
  }
  const occupiedRooms = [...occupiedSet];

  const temperature = tempSensor ? formatSensorValue(tempSensor).replace('°C', '°') : null;
  const humidity = humiditySensor ? formatSensorValue(humiditySensor) : null;
  const illuminance = luxSensor ? formatSensorValue(luxSensor) : null;
  const environment = pm25List[0]?.alias ?? tempSensor?.alias ?? humiditySensor?.alias ?? luxSensor?.alias;
  const climate: ClimateTelemetry = {
    hasData: !!environment || filters.length > 0 || occupiedRooms.length > 0,
    to: readingLink(environment ?? filters[0]?.alias) ?? presenceLink,
    primaryPm25: pm25List[0] ?? null,
    pm25List,
    filters,
    temperature: temperature && temperature !== '--' ? temperature : null,
    humidity: humidity && humidity !== '--' ? humidity : null,
    illuminance: illuminance && illuminance !== '--' ? illuminance : null,
    occupiedRooms,
  };

  // --- Energy & NAS ---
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
      readingKind(d) === 'power' &&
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

  const energySensors = confirmedSensors.filter((d) => readingKind(d) === 'energy');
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

  const headline = primaryPower ?? primaryEnergy?.s;
  const nasSource = nas.tempC != null ? nasTempSensor : nas.cpuPct != null ? nasCpuSensor : undefined;
  const sparkSource = headline?.options?.history === false ? undefined : headline;
  const sparkUnit = sparkSource?.unit?.trim() || (primaryPower ? 'W' : 'kWh');
  const sparklineTarget: SparklineTarget | null = sparkSource
    ? {
        alias: sparkSource.alias,
        label: insightReadingLabel(sparkSource),
        unit: sparkUnit,
        rawUnit: sparkUnit,
        precision: sensorPrecision(sparkSource),
        offline: input.isOffline(sparkSource.alias),
      }
    : null;

  const energy: EnergyTelemetry = {
    hasData: !!headline || !!nasSource,
    to: readingLink(headline?.alias ?? nasSource?.alias),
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
    const { activeCount, occupied } = roomFocusMetrics(list, input.confirmed);
    const rTemp = ambientSensors.find(d => d.room === room.id && readingKind(d) === 'temperature');
    const rPm = pm25List.find(d => input.devicesByAlias[d.alias].room === room.id);
    const activeLights = list
      .filter((d): d is LightDevice => d.type === 'light' && 'brightness' in d && input.confirmed(d) && d.on)
      .sort((a, b) => (b.brightness ?? 100) - (a.brightness ?? 100));
    const topLight = activeLights[0];
    const tint = topLight ? rgbStr(lampColor(topLight), 0.34) : null;
    let avgLamp: { r: number; g: number; b: number } | null = null;
    if (activeLights.length) {
      let r = 0, g = 0, b = 0, total = 0;
      for (const light of activeLights) {
        const w = light.brightness ?? 100;
        const c = lampColor(light);
        r += c.r * w;
        g += c.g * w;
        b += c.b * w;
        total += w;
      }
      if (total > 0) avgLamp = { r: Math.round(r / total), g: Math.round(g / total), b: Math.round(b / total) };
    }
    let hudDot: string | null = null;
    let hudTint: string | null = null;
    let hudTone: 'ok' | 'cool' | 'danger' | undefined;
    let hudStatus: string | null = null;
    if (isGarage && ev) {
      if (ev.charging) {
        hudStatus = ev.soc != null ? `充电中 ${ev.soc}%` : '充电中';
        hudDot = 'var(--color-ok)';
        hudTint = 'color-mix(in oklab, var(--color-ok) 26%, transparent)';
        hudTone = 'ok';
      } else if (ev.state === 'fault') {
        hudStatus = '故障';
        hudDot = 'var(--color-danger)';
        hudTint = 'color-mix(in oklab, var(--color-danger) 26%, transparent)';
        hudTone = 'danger';
      } else if (ev.soc != null) {
        hudStatus = `${ev.soc}%`;
        hudDot = avgLamp ? rgbStr(avgLamp, 1) : null;
        hudTint = avgLamp ? rgbStr(avgLamp, 0.3) : null;
      } else if (ev.state === 'plugged' || ev.state === 'paused' || ev.state === 'finished') {
        hudStatus = ev.statusLabel;
        hudDot = avgLamp ? rgbStr(avgLamp, 1) : null;
        hudTint = avgLamp ? rgbStr(avgLamp, 0.3) : null;
      } else if (ev.offline || ev.state === 'offline') {
        hudStatus = ev.statusLabel;
      } else {
        hudStatus = [occupied && '有人', activeCount && `${activeCount} 开启`].filter(Boolean).join(' · ') || null;
        hudDot = avgLamp ? rgbStr(avgLamp, 1) : (activeCount > 0 || occupied ? 'var(--color-ink)' : null);
        hudTint = avgLamp ? rgbStr(avgLamp, 0.3) : null;
      }
    } else {
      hudStatus = [occupied && '有人', activeCount && `${activeCount} 开启`].filter(Boolean).join(' · ') || null;
      hudDot = avgLamp ? rgbStr(avgLamp, 1) : (activeCount > 0 || occupied ? 'var(--color-ink)' : null);
      hudTint = avgLamp ? rgbStr(avgLamp, 0.3) : null;
    }
    const tempFormatted = rTemp ? formatSensorValue(rTemp).replace('°C', '°') : null;

    rooms.push({
      id: room.id,
      name: room.name,
      icon: resolveMdiName(room.icon),
      activeCount,
      occupied,
      totalControls: controls.length,
      temp: tempFormatted && tempFormatted !== '--' ? tempFormatted : null,
      pm25: rPm?.value ?? null,
      tint,
      hudDot,
      hudTint,
      hudTone,
      hudStatus,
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
        name: firstUp.phase === '倒计时' && 'device' in firstUp.target
          ? input.devicesByAlias[firstUp.target.device]?.name ?? '未知设备'
          : firstUp.name,
        phase: firstUp.phase,
        dueText: householdTime(firstUp.due),
      }
    : null;

  const names = {
    scene: (id: string) => input.scenesById[id]?.name,
    room: (id: string) => roomNameMap.get(id),
    rule: input.ruleName,
  };
  const recentItems: PulseItem[] = mergeAdjustments(input.activityItems)
    .slice(0, 3)
    .map((item) => {
      const [title, action] = activityTitle(item, input.devicesByAlias, names);
      const summary = item.kind === 'scene_auto' ? '自动执行' : item.kind === 'scene' ? '执行场景'
        : item.kind === 'automation' ? '已执行' : '';
      return {
        id: item.id,
        title,
        detail: item.ok ? action ?? summary : [action, activityError(item, input.devicesByAlias)].filter(Boolean).join(' · '),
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
  if (climate.primaryPm25 && climate.to) {
    commandPills.push({
      id: 'aqi',
      label: `${airQualityLabel(climate.primaryPm25.grade)} · PM2.5 ${climate.primaryPm25.value}`,
      tone: climate.primaryPm25.grade.tone,
      to: climate.to,
    });
  }
  if (energy.powerText && energy.to) {
    commandPills.push({
      id: 'power',
      label: energy.powerLabel ? `${energy.powerLabel} ${energy.powerText}` : energy.powerText,
      tone: 'cool',
      to: energy.to,
    });
  }
  if (presenceLink) {
    commandPills.push({
      id: 'presence',
      label: `${climate.occupiedRooms[0]}${climate.occupiedRooms.length > 1 ? `等${climate.occupiedRooms.length}处` : ''}有人`,
      tone: 'ok',
      to: presenceLink,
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
  const automations = useAutomationsStore();
  const nowMs = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;

  function resume() {
    if (timer !== undefined) return;
    nowMs.value = Date.now();
    timer = setInterval(() => {
      nowMs.value = Date.now();
    }, 30_000);
  }
  function pause() {
    clearInterval(timer);
    timer = undefined;
  }
  onMounted(resume);
  onActivated(resume);
  onDeactivated(pause);
  onUnmounted(pause);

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
      ruleName: automations.displayName,
      confirmed,
      isOffline: (alias) => devices.isDeviceOffline(alias),
      nowMs: nowMs.value,
    });
  });
}
