import { describe, expect, it } from 'vitest';
import type { ActivityItem, BinarySensorDevice, Device, EVChargerDevice, LightDevice, SensorDevice, VehicleDevice, WeeklySchedule } from '@/api/types';
import { aqiGrade, buildSparklinePath, computeDashboardTelemetry, type TelemetryInput } from '@/composables/useDashboardTelemetry';

function base(alias: string, room: string, name: string, type: Device['type']) {
  return {
    alias,
    room,
    name,
    type,
    favorite: false,
    icon: null,
    options: {},
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
  };
}

function dashboard(devices: Device[], overrides: Partial<TelemetryInput> = {}) {
  return computeDashboardTelemetry({
    devicesByAlias: Object.fromEntries(devices.map(d => [d.alias, d])),
    rooms: [{ id: 'living', name: '客厅', icon: null }],
    schedules: [], countdowns: [], activityItems: [], scenesById: {},
    confirmed: d => d.available && !d.pending,
    isOffline: () => false,
    nowMs: Date.parse('2026-12-26T10:00:00+08:00'),
    ...overrides,
  });
}

function sensor(key: string, value: SensorDevice['value'], unit: string, room = 'living'): SensorDevice {
  return { ...base(room + '.' + key, room, key, 'sensor'), type: 'sensor', value, unit, device_class: key };
}

describe('dashboard telemetry helpers', () => {
  it('classifies PM2.5 grades and clamps spectrum percent', () => {
    expect(aqiGrade(0)).toEqual({ label: '优', tone: 'ok', pct: 4 });
    expect(aqiGrade(35).tone).toBe('ok');
    expect(aqiGrade(52)).toMatchObject({ label: '良', tone: 'warm' });
    expect(aqiGrade(95)).toMatchObject({ label: '轻度', tone: 'warm' });
    expect(aqiGrade(140)).toMatchObject({ label: '中度', tone: 'danger' });
    expect(aqiGrade(300)).toEqual({ label: '重度', tone: 'danger', pct: 96 });
  });

  it('builds SVG sparkline paths safely including flat series and short input', () => {
    expect(buildSparklinePath([], 280, 74)).toBeNull();
    expect(buildSparklinePath([{ t: 1, v: 10 }], 280, 74)).toBeNull();

    const flat = buildSparklinePath([{ t: 1, v: 20 }, { t: 2, v: 20 }], 280, 74, 8);
    expect(flat).not.toBeNull();
    expect(flat!.lastY).toBe(37);
    expect(flat!.line).not.toContain('NaN');
    expect(flat!.area).toContain('Z');

    const wave = buildSparklinePath(
      [{ t: 10, v: 10 }, { t: 20, v: 50 }, { t: 30, v: 30 }],
      280,
      74,
      8,
    );
    expect(wave).not.toBeNull();
    expect(wave!.min).toBe(10);
    expect(wave!.max).toBe(50);
    expect(wave!.lastX).toBe(272);
    expect(wave!.line).not.toContain('NaN');

    const step = buildSparklinePath(
      [{ t: 0, v: 10 }, { t: 10, v: 50 }, { t: 20, v: 50 }, { t: 30, v: 20 }],
      280,
      74,
      8,
      { step: true },
    );
    expect(step).not.toBeNull();
    expect(step!.line).not.toContain('Q');
    expect(step!.line).toBe('M 8 66 L 96 66 L 96 8 L 184 8 L 272 8 L 272 51.5');
    expect(step!.area).toContain('Z');
  });

  it('aggregates real EV, air, energy, NAS, room portals, and pulse telemetry', () => {
    const devices: Record<string, Device> = {
      'garage.charger': {
        ...base('garage.charger', 'garage', '充电桩', 'ev_charger'),
        status: 'charging',
        power_kw: 3.5,
        current_a: 16,
        current_limit_a: 16,
        session_energy_kwh: null,
        charge_duration_s: 3600,
        duration_limit_hours: null,
        schedule: null,
        faults: [],
      } as EVChargerDevice,
      'garage.car': {
        ...base('garage.car', 'garage', '汽车', 'vehicle'),
        soc: 62,
        range_km: 330,
        target_soc: 80,
        charging: true,
      } as VehicleDevice,
      'other.charger_session_energy': {
        ...base('other.charger_session_energy', 'other', '本次充电', 'sensor'),
        value: 12.4,
        unit: 'kWh',
        device_class: 'energy',
      } as SensorDevice,
      'living_room.pm25': {
        ...base('living_room.pm25', 'living_room', 'PM2.5', 'sensor'),
        value: 18,
        unit: 'μg/m³',
        device_class: 'pm25',
      } as SensorDevice,
      'gaming_room.pm25': {
        ...base('gaming_room.pm25', 'gaming_room', 'PM2.5', 'sensor'),
        value: 42,
        unit: 'μg/m³',
        device_class: 'pm25',
      } as SensorDevice,
      'living_room.purifier_filter': {
        ...base('living_room.purifier_filter', 'living_room', '滤芯', 'sensor'),
        value: 76,
        unit: '%',
        device_class: null,
      } as SensorDevice,
      'gaming_room.presence': {
        ...base('gaming_room.presence', 'gaming_room', '人体存在', 'binary_sensor'),
        active: true,
        device_class: 'presence',
      } as BinarySensorDevice,
      'gaming_room.moes_power': {
        ...base('gaming_room.moes_power', 'gaming_room', '照明功率', 'sensor'),
        value: 32.5,
        unit: 'W',
        device_class: 'power',
      } as SensorDevice,
      'gaming_room.pc_energy': {
        ...base('gaming_room.pc_energy', 'gaming_room', '电脑用电', 'sensor'),
        value: 128.62,
        unit: 'kWh',
        device_class: 'energy',
      } as SensorDevice,
      'other.nas_temperature': {
        ...base('other.nas_temperature', 'other', 'NAS 温度', 'sensor'),
        value: 46,
        unit: '°C',
        device_class: 'temperature',
      } as SensorDevice,
      'other.nas_cpu': {
        ...base('other.nas_cpu', 'other', 'NAS CPU', 'sensor'),
        value: 28,
        unit: '%',
        device_class: null,
      } as SensorDevice,
      'gaming_room.light_strip': {
        ...base('gaming_room.light_strip', 'gaming_room', '桌沿灯带', 'light'),
        on: true,
        brightness: 65,
        color_temp_k: null,
        rgb: [98, 210, 255],
        min_color_temp_k: null,
        max_color_temp_k: null,
        color_modes: ['rgb'],
      } as LightDevice,
    };

    const nowMs = Date.parse('2026-12-26T10:00:00+08:00');
    const schedules: WeeklySchedule[] = [{
      id: 's1',
      name: '晚间开灯',
      enabled: true,
      days: [0, 1, 2, 3, 4, 5, 6],
      at: '19:00',
      then: { device: 'gaming_room.light_strip', action: 'turn_on', params: {} },
      until: null,
      next_run: '2026-12-26T19:00:00+08:00',
      last_run: null,
      last_result: null,
      last_error: null,
      version: 'v1',
    }];
    const activityItems: ActivityItem[] = [{
      id: 1,
      ts: '2026-12-26T09:58:00+08:00',
      alias: 'gaming_room.light_strip',
      kind: 'action',
      action: 'turn_on',
      params: { brightness: 65 },
      ok: true,
      message: null,
      error: null,
      source: 'user:phone',
      context_id: null,
      latency_ms: 22,
    }];

    const result = computeDashboardTelemetry({
      devicesByAlias: devices,
      rooms: [
        { id: 'living_room', name: '客厅', icon: 'mdi:sofa' },
        { id: 'gaming_room', name: '游戏室', icon: 'mdi:controller' },
        { id: 'garage', name: '车库', icon: 'mdi:garage' },
        { id: 'other', name: '其他', icon: 'mdi:home-outline' },
      ],
      schedules,
      countdowns: [],
      activityItems,
      scenesById: {},
      confirmed: (d) => d.available && !d.pending,
      isOffline: () => false,
      nowMs,
    });

    expect(result.ev).toMatchObject({
      roomId: 'garage',
      state: 'charging',
      soc: 62,
      targetSoc: 80,
      rangeKm: 330,
      powerKw: 3.5,
      sessionKwh: 12.4,
    });
    expect(result.climate.primaryPm25).toMatchObject({ roomName: '游戏室', value: 42 });
    expect(result.climate.filters).toEqual([{ alias: 'living_room.purifier_filter', roomName: '客厅', level: 76 }]);
    expect(result.climate.occupiedRooms).toEqual(['游戏室']);
    expect(result.energy.powerAlias).toBe('gaming_room.moes_power');
    expect(result.energy.powerWatts).toBeCloseTo(32.5);
    expect(result.energy.powerText).toBe('32.5 W');
    expect(result.energy.powerLabel).toBe('游戏室 功率');
    expect(result.energy.energyText).toBe('128.6 kWh');
    expect(result.energy.energyLabel).toBe('游戏室 电量');
    expect(result.energy.sparklineTarget).toMatchObject({
      alias: 'gaming_room.moes_power',
      label: '游戏室 功率',
      rawUnit: 'W',
      offline: false,
    });
    expect(result.energy.nas).toEqual({ tempC: 46, cpuPct: 28 });
    expect(result.rooms.map((r) => r.id)).toEqual(['living_room', 'gaming_room', 'garage']);
    expect(result.rooms.find((r) => r.id === 'gaming_room')?.tint).toContain('98');
    expect(result.pulse.nextEvent?.name).toBe('晚间开灯');
    expect(result.pulse.recentItems[0]?.title).toBe('桌沿灯带');
    expect(result.commandPills.map((p) => p.id)).toEqual(['aqi', 'power', 'presence', 'ev']);
    const powerPill = result.commandPills.find((p) => p.id === 'power');
    expect(powerPill).toMatchObject({
      label: '游戏室 功率 32.5 W',
      tone: 'cool',
    });
    expect(powerPill?.pulse).toBeUndefined();
  });

  it('disambiguates sensor names matching InsightsView when a room has multiple power sensors', () => {
    const devices: Record<string, Device> = {
      'gaming_room.wall_switch': {
        ...base('gaming_room.wall_switch', 'gaming_room', '墙壁开关', 'switch'),
        on: true,
      } as Device,
      'gaming_room.moes_power': {
        ...base('gaming_room.moes_power', 'gaming_room', '照明功率', 'sensor'),
        parent: 'gaming_room.wall_switch',
        value: 24,
        unit: 'W',
        device_class: 'power',
      } as SensorDevice,
      'gaming_room.pc_power': {
        ...base('gaming_room.pc_power', 'gaming_room', '电脑功率', 'sensor'),
        value: 180,
        unit: 'W',
        device_class: 'power',
      } as SensorDevice,
    };

    const result = computeDashboardTelemetry({
      devicesByAlias: devices,
      rooms: [{ id: 'gaming_room', name: '游戏室', icon: 'mdi:controller' }],
      schedules: [],
      countdowns: [],
      activityItems: [],
      scenesById: {},
      confirmed: (d) => d.available && !d.pending,
      isOffline: () => false,
      nowMs: Date.now(),
    });

    expect(result.energy.powerAlias).toBe('gaming_room.moes_power');
    expect(result.energy.powerWatts).toBe(24);
    expect(result.energy.powerLabel).toBe('游戏室 墙壁开关');
    expect(result.energy.sparklineTarget?.label).toBe('游戏室 墙壁开关');
  });

  it('handles empty snapshot cleanly without command pills or side widgets', () => {
    const result = computeDashboardTelemetry({
      devicesByAlias: {},
      rooms: [],
      schedules: [],
      countdowns: [],
      activityItems: [],
      scenesById: {},
      confirmed: () => true,
      isOffline: () => false,
      nowMs: Date.now(),
    });
    expect(result.ev).toBeNull();
    expect(result.climate.hasData).toBe(false);
    expect(result.energy.hasData).toBe(false);
    expect(result.pulse.hasData).toBe(false);
    expect(result.rooms).toEqual([]);
    expect(result.commandPills).toEqual([]);
  });

  it('keeps room temperature and air readings out of the energy graph', () => {
    const temperature = sensor('temperature', 20, '°C');
    const climate = dashboard([temperature]);
    expect(climate.energy).toMatchObject({ hasData: false, sparklineTarget: null });
    expect(climate.climate).toMatchObject({ hasData: true, temperature: '20°', to: '/insights?sensor=living.temperature' });
    const withNas = dashboard([temperature, sensor('nas_temperature', 55, '°C', 'other')]);
    expect(withNas.energy).toMatchObject({ hasData: true, sparklineTarget: null, to: '/device/other.nas_temperature' });
    const withPower = dashboard([temperature, sensor('pm25', 92, 'μg/m³'), sensor('power', 0, 'W')]);
    expect(withPower.energy).toMatchObject({
      powerText: '0 W', to: '/insights?sensor=living.power', sparklineTarget: { alias: 'living.power' },
    });
    expect(withPower.commandPills).toMatchObject([
      { label: '轻度污染 · PM2.5 92', to: '/insights?sensor=living.pm25' },
      { label: '客厅 功率 0 W', to: '/insights?sensor=living.power' },
    ]);
  });

  it('links a live-only reading directly to the device without drawing an unrelated history', () => {
    const energy = sensor('energy', 7.5, 'kWh');
    const power = sensor('power', 12, 'W');
    power.options.history = false;
    expect(dashboard([power, energy]).energy).toMatchObject({
      powerText: '12 W', energyText: '7.5 kWh', to: '/device/living.power', sparklineTarget: null,
    });
    expect(dashboard([energy]).energy).toMatchObject({
      to: '/insights?sensor=living.energy', sparklineTarget: { alias: 'living.energy', unit: 'kWh' },
    });
  });

  it('omits invalid room readings, equipment temperatures and negative PM2.5', () => {
    const result = dashboard([
      sensor('temperature', 'unavailable', '°C'), sensor('pm25', -1, 'μg/m³'),
      { ...sensor('cpu_temperature', 63, '°C'), device_class: 'temperature' },
    ]);
    expect(result.rooms[0]).toMatchObject({ temp: null, pm25: null });
    expect(result.climate.hasData).toBe(false);
    expect(result.commandPills).toEqual([]);
  });

  it('never presents cached offline readings as current charging data', () => {
    const car: VehicleDevice = {
      ...base('garage.car', 'garage', '车', 'vehicle'), type: 'vehicle',
      soc: 65, range_km: 300, target_soc: 80, charging: true,
    };
    const charger: EVChargerDevice = {
      ...base('garage.charger', 'garage', '充电桩', 'ev_charger'), type: 'ev_charger',
      status: 'charging', power_kw: 7.2, session_energy_kwh: 10, faults: [],
      current_a: 32, current_limit_a: 32, charge_duration_s: 3600, duration_limit_hours: null, schedule: null,
    };
    const alone = dashboard([{ ...car, available: false }]);
    expect(alone.ev).toMatchObject({ statusLabel: '离线', soc: null, rangeKm: null, targetSoc: null, charging: false });
    expect(alone.commandPills).toEqual([]);
    const carDown = dashboard([car, charger], { isOffline: alias => alias === car.alias });
    expect(carDown.ev).toMatchObject({ vehicleOffline: true, statusLabel: '充电中', powerKw: 7.2, soc: null });
    expect(carDown.commandPills).toEqual([]);
    expect(dashboard([car, { ...charger, available: false }]).ev).toMatchObject({
      statusLabel: '充电桩离线', powerKw: null, sessionKwh: null, charging: false, soc: 65,
    });
  });

  it('describes timers, failed commands, scenes and rules without source IDs or driver codes', () => {
    const timer = { id: 't', device: 'living.light', source: 'user:phone', due: '2026-12-26T10:10:00+08:00',
      status: 'active' as const, reason: null };
    const item: ActivityItem = {
      id: 1, ts: '2026-12-26T09:59:00+08:00', kind: 'action', alias: timer.device, action: 'turn_off',
      source: timer.source, ok: false, error: 'timeout', message: 'failed call', params: {}, context_id: null, latency_ms: null,
    };
    const result = dashboard([{ ...base(timer.device, 'living', '主灯', 'switch'), type: 'switch', on: true }], {
      countdowns: [timer], scenesById: { movie: { name: '观影' } }, ruleName: () => '夜间照明',
      activityItems: [item, { ...item, id: 2, kind: 'scene', action: 'movie', alias: null, ok: true },
        { ...item, id: 3, kind: 'automation', action: 'run', source: 'rule:night', alias: null, ok: true }],
    });
    expect(result.pulse.nextEvent).toMatchObject({ name: '主灯', phase: '倒计时' });
    expect(result.pulse.recentItems).toMatchObject([
      { title: '主灯', detail: '关闭 · 等待响应超时，请核对设备状态' },
      { title: '观影', detail: '执行场景' },
      { title: '自动化 夜间照明', detail: '已执行' },
    ]);
  });

  it('computes 3D stage HUD status and color rules without temperature or PM2.5', () => {
    const rooms = [
      { id: 'lit', name: '灯房', icon: null },
      { id: 'nonlight', name: '风扇房', icon: null },
      { id: 'occupied', name: '有人房', icon: null },
      { id: 'idle', name: '空房', icon: null },
      { id: 'garage', name: '车库', icon: null },
    ];
    const devices: Device[] = [
      {
        ...base('lit.strip', 'lit', '灯带', 'light'),
        type: 'light', on: true, brightness: 100, rgb: [80, 180, 255],
        color_temp_k: null, min_color_temp_k: null, max_color_temp_k: null, color_modes: ['rgb'],
      } as LightDevice,
      sensor('temperature', 24.5, '°C', 'lit'),
      sensor('pm25', 12, 'μg/m³', 'lit'),
      { ...base('nonlight.fan', 'nonlight', '风扇', 'switch'), type: 'switch', on: true } as Device,
      { ...base('occupied.presence', 'occupied', '雷达', 'binary_sensor'), type: 'binary_sensor', active: true, device_class: 'presence' } as BinarySensorDevice,
      sensor('temperature', 22, '°C', 'occupied'),
      { ...base('idle.lamp', 'idle', '台灯', 'switch'), type: 'switch', on: false } as Device,
      {
        ...base('garage.charger', 'garage', '充电桩', 'ev_charger'), type: 'ev_charger',
        status: 'charging', power_kw: 7, current_a: 32, current_limit_a: 32,
        session_energy_kwh: 10, charge_duration_s: 1200, duration_limit_hours: null, schedule: null, faults: [],
      } as EVChargerDevice,
      {
        ...base('garage.car', 'garage', '汽车', 'vehicle'), type: 'vehicle',
        soc: 62, range_km: 310, target_soc: 80, charging: true,
      } as VehicleDevice,
    ];

    const res = dashboard(devices, { rooms });
    const byId = new Map(res.rooms.map((r) => [r.id, r]));

    expect(byId.get('lit')).toMatchObject({
      activeCount: 1, occupied: false, hudStatus: '1 开启',
      hudDot: 'rgb(80, 180, 255)', hudTint: 'rgba(80, 180, 255, 0.300)',
    });
    expect(byId.get('nonlight')).toMatchObject({
      activeCount: 1, hudStatus: '1 开启', hudDot: 'var(--color-ink)', hudTint: null,
    });
    expect(byId.get('occupied')).toMatchObject({
      activeCount: 0, occupied: true, hudStatus: '有人', hudDot: 'var(--color-ink)', hudTint: null,
    });
    expect(byId.get('idle')).toMatchObject({
      activeCount: 0, occupied: false, hudStatus: null, hudDot: null, hudTint: null,
    });
    expect(byId.get('garage')).toMatchObject({
      hudStatus: '充电中 62%', hudDot: 'var(--color-ok)', hudTone: 'ok',
    });

    const faultGarage = dashboard([
      {
        ...base('garage.charger', 'garage', '充电桩', 'ev_charger'), type: 'ev_charger',
        status: 'fault', power_kw: 0, current_a: 0, current_limit_a: 32,
        session_energy_kwh: 0, charge_duration_s: 0, duration_limit_hours: null, schedule: null, faults: ['err'],
      } as EVChargerDevice,
    ], { rooms: [{ id: 'garage', name: '车库', icon: null }] });
    expect(faultGarage.rooms[0]).toMatchObject({
      hudStatus: '故障', hudDot: 'var(--color-danger)', hudTone: 'danger',
    });

    const unpluggedGarage = dashboard([
      {
        ...base('garage.car', 'garage', '汽车', 'vehicle'), type: 'vehicle',
        soc: 78, range_km: 390, target_soc: 80, charging: false,
      } as VehicleDevice,
    ], { rooms: [{ id: 'garage', name: '车库', icon: null }] });
    expect(unpluggedGarage.rooms[0]).toMatchObject({
      hudStatus: '78%', hudDot: null, hudTint: null, hudTone: undefined,
    });
  });
});
