import {
  mdiAirPurifier,
  mdiAirPurifierOff,
  mdiBalcony,
  mdiBed,
  mdiBedOutline,
  mdiController,
  mdiPower,
  mdiSilverwareForkKnife,
  mdiSofa,
  mdiTree,
  mdiBattery,
  mdiCarElectricOutline,
  mdiCeilingLight,
  mdiCeilingLightOutline,
  mdiCurtains,
  mdiCurtainsClosed,
  mdiDeskLamp,
  mdiDevices,
  mdiDoorClosed,
  mdiDoorOpen,
  mdiEvStation,
  mdiExitRun,
  mdiFan,
  mdiFloorLamp,
  mdiFloorLampOutline,
  mdiGarage,
  mdiGauge,
  mdiGestureTapButton,
  mdiHomeExportOutline,
  mdiHomeOutline,
  mdiLamp,
  mdiLampOutline,
  mdiLedStripVariant,
  mdiLightbulbOffOutline,
  mdiLightbulbOnOutline,
  mdiLightbulbOutline,
  mdiLightningBoltOutline,
  mdiMotionSensor,
  mdiMovieOpenOutline,
  mdiPowerPlug,
  mdiPowerPlugOffOutline,
  mdiRadiator,
  mdiRadiatorOff,
  mdiRadioboxMarked,
  mdiSleep,
  mdiSmokeDetectorVariant,
  mdiSpeaker,
  mdiSpeakerOff,
  mdiTelevision,
  mdiTelevisionOff,
  mdiThermometer,
  mdiThermostat,
  mdiToggleSwitch,
  mdiToggleSwitchOffOutline,
  mdiWaterAlertOutline,
  mdiWaterPercent,
  mdiWeatherNight,
} from '@mdi/js';
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  Device,
  DisplayAs,
  EVChargerDevice,
  FanDevice,
  LightDevice,
  SensorDevice,
  SwitchDevice,
  VehicleDevice,
} from '@/api/types';
import { resolveLightFixture, type LightFixture } from './lightFixture';

export const COLOR_SWATCHES: Array<{ label: string; rgb: [number, number, number] }> = [
  { label: '暖陶橙', rgb: [232, 93, 42] },
  { label: '琥珀黄', rgb: [242, 168, 67] },
  { label: '柔光白', rgb: [248, 236, 218] },
  { label: '晴空蓝', rgb: [118, 194, 224] },
  { label: '青苔绿', rgb: [110, 198, 152] },
  { label: '暮夜紫', rgb: [168, 134, 226] },
];

function formatColorName(rgb: unknown): string | null {
  if (!Array.isArray(rgb) || rgb.length !== 3 || !rgb.every((c) => Number.isFinite(c))) return null;
  const channels = (rgb as number[]).map((c) => Math.max(0, Math.min(255, Math.round(c))));
  const swatch = COLOR_SWATCHES.find((s) => s.rgb.every((c, i) => c === channels[i]));
  return swatch?.label ?? `#${channels.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

export const HVAC_MODE_LABELS: Record<string, string> = {
  off: '关',
  heat: '制热',
  cool: '制冷',
  auto: '自动',
  dry: '除湿',
  fan_only: '送风',
  heat_cool: '冷暖',
};

export const HVAC_ACTION_LABELS: Record<string, string> = {
  cooling: '制冷中',
  heating: '制热中',
  idle: '待机',
  off: '已关闭',
  drying: '除湿中',
  fan: '送风中',
};

export const FAN_MODE_LABELS: Record<string, string> = {
  auto: '自动',
  low: '低风',
  on_low: '低风',
  auto_low: '自动低风',
  medium: '中风',
  mid: '中风',
  high: '高风',
  on_high: '高风',
  auto_high: '自动高风',
  quiet: '静音',
  off: '关闭',
};

const MDI_NAME_MAP: Record<string, string> = {
  'mdi:lightbulb': mdiLightbulbOutline,
  'mdi:lightbulb-off': mdiLightbulbOffOutline,
  'mdi:television': mdiTelevision,
  'mdi:speaker': mdiSpeaker,
  'mdi:lightbulb-on': mdiLightbulbOnOutline,
  'mdi:ceiling-light': mdiCeilingLightOutline,
  'mdi:lamp': mdiLampOutline,
  'mdi:desk-lamp': mdiDeskLamp,
  'mdi:led-strip': mdiLedStripVariant,
  'mdi:led-strip-variant': mdiLedStripVariant,
  'mdi:floor-lamp': mdiFloorLampOutline,
  'mdi:toggle-switch': mdiToggleSwitch,
  'mdi:toggle-switch-off': mdiToggleSwitchOffOutline,
  'mdi:thermostat': mdiThermostat,
  'mdi:air-conditioner': mdiThermostat,
  'mdi:curtains': mdiCurtains,
  'mdi:curtains-closed': mdiCurtainsClosed,
  'mdi:blinds': mdiCurtains,
  'mdi:fan': mdiFan,
  'mdi:air-purifier': mdiAirPurifier,
  'mdi:air-purifier-off': mdiAirPurifierOff,
  'mdi:thermometer': mdiThermometer,
  'mdi:water-percent': mdiWaterPercent,
  'mdi:balcony': mdiBalcony,
  'mdi:bed': mdiBed,
  'mdi:bed-outline': mdiBedOutline,
  'mdi:controller': mdiController,
  'mdi:power': mdiPower,
  'mdi:silverware-fork-knife': mdiSilverwareForkKnife,
  'mdi:sofa': mdiSofa,
  'mdi:tree': mdiTree,
  'mdi:battery': mdiBattery,
  'mdi:motion-sensor': mdiMotionSensor,
  'mdi:door-open': mdiDoorOpen,
  'mdi:door-closed': mdiDoorClosed,
  'mdi:water-alert': mdiWaterAlertOutline,
  'mdi:smoke-detector': mdiSmokeDetectorVariant,
  'mdi:home': mdiHomeOutline,
  'mdi:home-export-outline': mdiHomeExportOutline,
  'mdi:sleep': mdiSleep,
  'mdi:weather-night': mdiWeatherNight,
  'mdi:movie': mdiMovieOpenOutline,
  'mdi:movie-open': mdiMovieOpenOutline,
  'mdi:exit-run': mdiExitRun,
  'mdi:flash': mdiLightningBoltOutline,
  'mdi:lightning-bolt': mdiLightningBoltOutline,
  'mdi:garage': mdiGarage,
  'mdi:ev-station': mdiEvStation,
  'mdi:car-electric': mdiCarElectricOutline,
};

export function resolveMdiName(icon: string | null | undefined): string | null {
  if (!icon) return null;
  const key = icon.trim().toLowerCase();
  return MDI_NAME_MAP[key] ?? null;
}

export function resolveLightFixtureIcon(fixture: LightFixture, on: boolean): string {
  switch (fixture) {
    case 'monitor_bar':
      return mdiDeskLamp;
    case 'strip':
      return mdiLedStripVariant;
    case 'bedside':
      return on ? mdiLamp : mdiLampOutline;
    case 'floor':
      return on ? mdiFloorLamp : mdiFloorLampOutline;
    case 'pendant':
    case 'ceiling':
    default:
      return on ? mdiCeilingLight : mdiCeilingLightOutline;
  }
}

const AIR_PURIFIER_RE = /净化器|空净|air.?purifier|purifier|zhimi\.airp/i;

export const DISPLAY_AS_OPTIONS: ReadonlyArray<{ id: DisplayAs; label: string }> = [
  { id: 'light', label: '灯具' },
  { id: 'fan', label: '风扇' },
  { id: 'plug', label: '插座' },
  { id: 'switch', label: '开关' },
  { id: 'purifier', label: '空气净化器' },
  { id: 'heater', label: '取暖器' },
  { id: 'tv', label: '电视' },
  { id: 'speaker', label: '音箱' },
];

const DISPLAY_AS_LABELS: Record<string, string> = {
  light: '灯具',
  fan: '风扇',
  plug: '插座',
  switch: '开关',
  purifier: '空气净化器',
  heater: '取暖器',
  tv: '电视',
  speaker: '音箱',
  climate: '空调',
  cover: '窗帘',
  sensor: '传感器',
  binary_sensor: '状态传感器',
  event: '无线按钮',
  ev_charger: '充电桩',
  vehicle: '车辆',
  media_player: '媒体播放',
  camera: '摄像头',
};

export function formatEventType(eventType: string | null | undefined): string {
  if (!eventType) return '';
  const trimmed = eventType.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'click') return '单击';
  if (lower === 'double click') return '双击';
  if (lower === 'long press') return '长按';
  return trimmed;
}

export function formatDisplayAs(val: string | null | undefined): string {
  if (!val) return '默认';
  return DISPLAY_AS_LABELS[val] ?? val;
}

export function effectiveDisplayType(device: Pick<Device, 'type' | 'display_as'>): string {
  return device.display_as || device.type;
}

const VISUAL_COPY: Record<
  string,
  {
    noun: string;
    onText: string;
    offText: string;
    turnOnLabel: string;
    turnOffLabel: string;
  }
> = {
  light: {
    noun: '灯光',
    onText: '已开启',
    offText: '已关闭',
    turnOnLabel: '开启灯光',
    turnOffLabel: '关闭灯光',
  },
  fan: {
    noun: '风扇',
    onText: '运行中',
    offText: '已关闭',
    turnOnLabel: '开启风扇',
    turnOffLabel: '关闭风扇',
  },
  plug: {
    noun: '插座',
    onText: '通电中',
    offText: '已断电',
    turnOnLabel: '开启插座',
    turnOffLabel: '关闭插座',
  },
  switch: {
    noun: '开关',
    onText: '已开启',
    offText: '已关闭',
    turnOnLabel: '打开开关',
    turnOffLabel: '关闭开关',
  },
  purifier: {
    noun: '空气净化器',
    onText: '净化中',
    offText: '已关闭',
    turnOnLabel: '开启净化器',
    turnOffLabel: '关闭净化器',
  },
  heater: {
    noun: '取暖器',
    onText: '加热中',
    offText: '已关闭',
    turnOnLabel: '开启取暖器',
    turnOffLabel: '关闭取暖器',
  },
  tv: {
    noun: '电视',
    onText: '已开启',
    offText: '已关闭',
    turnOnLabel: '开启电视',
    turnOffLabel: '关闭电视',
  },
  speaker: {
    noun: '音箱',
    onText: '已开启',
    offText: '已关闭',
    turnOnLabel: '开启音箱',
    turnOffLabel: '关闭音箱',
  },
};

export function formatVisualStatus(visualType: string, on: boolean, offline = false): string {
  if (offline) return '设备离线';
  const entry = VISUAL_COPY[visualType];
  if (!entry) return on ? '已开启' : '已关闭';
  return on ? entry.onText : entry.offText;
}

export function formatVisualStageCaption(visualType: string, on: boolean, offline = false): string {
  const label = VISUAL_COPY[visualType]?.noun ?? formatDisplayAs(visualType);
  if (offline) return `${label} · 离线`;
  return `${label} · ${formatVisualStatus(visualType, on, false)}`;
}

export function formatVisualToggleLabel(visualType: string, on: boolean): string {
  const entry = VISUAL_COPY[visualType] ?? VISUAL_COPY.switch!;
  return on ? entry.turnOffLabel : entry.turnOnLabel;
}

export function isAirPurifierDevice(
  device: Pick<Device, 'alias' | 'name' | 'icon' | 'options' | 'display_as' | 'type'>,
): boolean {
  if (device.type !== 'switch' && device.type !== 'fan') return false;
  if (device.display_as != null) {
    return device.display_as === 'purifier';
  }

  const fixture = typeof device.options?.fixture === 'string'
    ? device.options.fixture.trim().toLowerCase()
    : '';
  const model = typeof device.options?.model === 'string'
    ? device.options.model.trim().toLowerCase()
    : '';
  if (fixture === 'air_purifier' || model === 'air_purifier') return true;

  const icon = device.icon?.trim().toLowerCase() ?? '';
  if (icon.startsWith('mdi:air-purifier') || icon.startsWith('mdi:air-filter')) return true;

  return AIR_PURIFIER_RE.test(`${device.name ?? ''} ${device.alias ?? ''}`);
}

export function resolveDeviceIcon(
  device: Device,
  lightFixtureOverride?: LightFixture | null,
): string {
  if (!device.display_as) {
    const custom = resolveMdiName(device.icon);
    if (custom) return custom;
  }

  const active = isControllableActive(device);
  const visualType = effectiveDisplayType(device);

  switch (visualType) {
    case 'light':
      return resolveLightFixtureIcon(resolveLightFixture(device, lightFixtureOverride), active);
    case 'purifier':
      return active ? mdiAirPurifier : mdiAirPurifierOff;
    case 'plug':
      return active ? mdiPowerPlug : mdiPowerPlugOffOutline;
    case 'heater':
      return active ? mdiRadiator : mdiRadiatorOff;
    case 'tv':
      return active ? mdiTelevision : mdiTelevisionOff;
    case 'speaker':
      return active ? mdiSpeaker : mdiSpeakerOff;
    case 'switch': {
      if (!device.display_as && isAirPurifierDevice(device)) {
        return active ? mdiAirPurifier : mdiAirPurifierOff;
      }
      return active ? mdiToggleSwitch : mdiToggleSwitchOffOutline;
    }
    case 'climate':
      return mdiThermostat;
    case 'cover': {
      const cov = device as CoverDevice;
      return cov.position === 0 || cov.state === 'closed' ? mdiCurtainsClosed : mdiCurtains;
    }
    case 'fan': {
      if (!device.display_as && isAirPurifierDevice(device)) {
        return active ? mdiAirPurifier : mdiAirPurifierOff;
      }
      return mdiFan;
    }
    case 'media_player': {
      const label = `${device.alias} ${device.name}`;
      if (/\b(tv|television)\b|电视|電視/i.test(label)) return mdiTelevision;
      if (/\bspeaker\b|音箱|音响|音響/i.test(label)) return mdiSpeaker;
      return mdiMovieOpenOutline;
    }
    case 'ev_charger':
      return mdiEvStation;
    case 'vehicle':
      return mdiCarElectricOutline;
    case 'sensor': {
      const dc = (device as SensorDevice).device_class ?? '';
      if (dc === 'temperature') return mdiThermometer;
      if (dc === 'humidity') return mdiWaterPercent;
      if (dc === 'battery') return mdiBattery;
      if (dc === 'power' || dc === 'energy') return mdiLightningBoltOutline;
      return mdiGauge;
    }
    case 'binary_sensor': {
      const b = device as BinarySensorDevice;
      const dc = b.device_class ?? '';
      if (dc === 'motion' || dc === 'occupancy' || dc === 'presence') return mdiMotionSensor;
      if (dc === 'door' || dc === 'window' || dc === 'opening') {
        return b.active ? mdiDoorOpen : mdiDoorClosed;
      }
      if (dc === 'moisture') return mdiWaterAlertOutline;
      if (dc === 'smoke' || dc === 'gas') return mdiSmokeDetectorVariant;
      return mdiRadioboxMarked;
    }
    case 'event':
      return mdiGestureTapButton;
    default:
      return mdiDevices;
  }
}

export function resolveSceneIcon(icon: string | null | undefined): string {
  return resolveMdiName(icon) ?? mdiLightningBoltOutline;
}

export function formatHvacMode(mode: string | null | undefined): string {
  if (!mode) return '未知';
  return HVAC_MODE_LABELS[mode] ?? mode;
}

export function formatHvacAction(action: string | null | undefined): string {
  if (!action) return '';
  return HVAC_ACTION_LABELS[action] ?? action;
}

export function formatFanMode(mode: string | null | undefined): string {
  if (!mode) return '默认';
  return FAN_MODE_LABELS[mode] ?? mode;
}

export function resolveFanSpeedCount(percentageStep: number | null | undefined): number {
  if (typeof percentageStep !== 'number' || !Number.isFinite(percentageStep) || percentageStep <= 0) {
    return 100;
  }
  if (percentageStep >= 100) return 1;
  return Math.max(1, Math.min(100, Math.round(100 / percentageStep)));
}

export function fanStepIndexToPct(index: number, speedCount: number): number {
  const count = Math.max(1, Math.round(speedCount));
  const clamped = Math.max(0, Math.min(count, Math.round(Number.isFinite(index) ? index : 0)));
  if (clamped === 0) return 0;
  if (clamped === count) return 100;
  return Math.floor((clamped * 100) / count);
}

export function fanPctToStepIndex(pct: number, speedCount: number): number {
  const count = Math.max(1, Math.round(speedCount));
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  if (pct >= 100) return count;
  return Math.max(1, Math.min(count, Math.round((pct / 100) * count)));
}

export function formatSensorValue(device: SensorDevice): string {
  if (device.value === null || device.value === undefined || device.value === '') {
    return '--';
  }
  const unit = device.unit ?? '';
  if (typeof device.value === 'number' && Number.isFinite(device.value)) {
    const rawPrecision = device.options?.precision;
    const text =
      typeof rawPrecision === 'number' && Number.isInteger(rawPrecision) && rawPrecision >= 0
        ? device.value.toFixed(Math.min(6, rawPrecision))
        : String(device.value);
    return unit ? `${text}${unit}` : text;
  }
  const str = String(device.value);
  if (str.startsWith('charger_') && Object.hasOwn(CHARGER_STATUS_LABELS, str)) {
    return CHARGER_STATUS_LABELS[str]!;
  }
  return unit ? `${str}${unit}` : str;
}

export function formatBinarySensorState(device: BinarySensorDevice): string {
  const dc = device.device_class ?? '';
  if (dc === 'motion' || dc === 'occupancy' || dc === 'presence') {
    return device.active ? '有人' : '无人';
  }
  if (dc === 'door' || dc === 'window' || dc === 'garage_door' || dc === 'opening') {
    return device.active ? '开启' : '关闭';
  }
  if (dc === 'moisture') {
    return device.active ? '有水' : '干燥';
  }
  if (dc === 'smoke' || dc === 'gas' || dc === 'problem') {
    return device.active ? '告警' : '正常';
  }
  return device.active ? '触发' : '正常';
}

export function formatClimateTarget(device: ClimateDevice): string {
  if (
    device.mode === 'heat_cool' &&
    typeof device.target_temp_low === 'number' &&
    Number.isFinite(device.target_temp_low) &&
    typeof device.target_temp_high === 'number' &&
    Number.isFinite(device.target_temp_high)
  ) {
    return `${device.target_temp_low}–${device.target_temp_high}°`;
  }
  if (typeof device.target_temp === 'number' && Number.isFinite(device.target_temp)) {
    return `${device.target_temp.toFixed(1)}°`;
  }
  return '--';
}

export function resolveTempRange(device: ClimateDevice): [number, number] {
  const optRange = device.options?.temp_range;
  if (
    Array.isArray(optRange) &&
    optRange.length === 2 &&
    typeof optRange[0] === 'number' &&
    typeof optRange[1] === 'number' &&
    optRange[0] < optRange[1]
  ) {
    return [optRange[0], optRange[1]];
  }
  const min = device.min_temp ?? 16;
  const max = device.max_temp ?? 30;
  return min < max ? [min, max] : [16, 30];
}

export function resolveColorTempRange(device: LightDevice): [number, number] {
  const min = device.min_color_temp_k ?? 2000;
  const max = device.max_color_temp_k ?? 6500;
  return min < max ? [min, max] : [2000, 6500];
}

export const CHARGER_STATUS_LABELS: Record<string, string> = {
  charging: '充电中',
  plugged_in: '已插枪',
  waiting: '等待充电',
  idle: '空闲',
  available: '空闲',
  unplugged: '未插枪',
  completed: '已充满',
  finished: '已充满',
  fault: '故障',
  error: '故障',
  offline: '离线',
  // Raw Feyree sensor states from Home Assistant.
  charger_free: '空闲',
  charger_insert: '已插枪',
  charger_free_fault: '故障（未插枪）',
  charger_wait: '等待充电',
  charger_charging: '充电中',
  charger_pause: '已暂停',
  charger_end: '充电结束',
  charger_fault: '故障',
};

export function formatChargerStatus(status: string | null | undefined): string {
  if (!status) return '未知';
  return CHARGER_STATUS_LABELS[status] ?? status;
}

export function formatChargeDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  const totalMins = Math.floor(seconds / 60);
  if (totalMins < 60) return `${totalMins} 分钟`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return `${hours} 小时 ${mins} 分`;
}

export function formatVehicleCharging(charging: boolean | null | undefined): string {
  if (charging === true) return '充电中';
  if (charging === false) return '未充电';
  return '—';
}

export function isControllableActive(device: Device): boolean {
  if (device.type === 'media_player') return 'state' in device && device.state === 'playing';
  if (device.type === 'switch' || device.type === 'light' || device.type === 'fan') {
    return Boolean((device as SwitchDevice | LightDevice | FanDevice).on);
  }
  if (device.type === 'climate') {
    const mode = (device as ClimateDevice).mode;
    return Boolean(mode && mode !== 'off');
  }
  if (device.type === 'cover') {
    const cov = device as CoverDevice;
    return Boolean(cov.moving || (cov.position ?? 0) > 0);
  }
  if (device.type === 'ev_charger') {
    return (device as EVChargerDevice).status === 'charging';
  }
  if (device.type === 'vehicle') {
    return (device as VehicleDevice).charging === true;
  }
  return false;
}

export function formatActionChinese(
  action: string,
  params: Record<string, unknown> = {},
  deviceType?: string,
): string {
  switch (action) {
    case 'turn_on': {
      const parts = ['开启'];
      if (typeof params.brightness === 'number') parts.push(`亮度 ${params.brightness}%`);
      const color = formatColorName(params.rgb);
      if (color) parts.push(`颜色 ${color}`);
      if (typeof params.color_temp_k === 'number') parts.push(`色温 ${Math.round(params.color_temp_k)}K`);
      return parts.join(' · ');
    }
    case 'turn_off':
      return '关闭';
    case 'toggle':
      return '切换开关';
    case 'set_brightness':
      return typeof params.brightness === 'number'
        ? `亮度 ${Math.round(params.brightness)}%`
        : '调节亮度';
    case 'set_color_temp':
      return typeof params.color_temp_k === 'number'
        ? `色温 ${Math.round(params.color_temp_k)}K`
        : '调节色温';
    case 'set_mode':
      return typeof params.mode === 'string'
        ? `模式：${formatHvacMode(params.mode)}`
        : '切换模式';
    case 'set_target_temp':
      return typeof params.temperature === 'number'
        ? `目标 ${params.temperature}°C`
        : '调节温度';
    case 'set_target_temp_range':
      return typeof params.target_temp_low === 'number' &&
        typeof params.target_temp_high === 'number'
        ? `温度区间 ${params.target_temp_low}–${params.target_temp_high}°C`
        : '调节温度区间';
    case 'set_fan_mode':
      return typeof params.fan_mode === 'string'
        ? `风速：${formatFanMode(params.fan_mode)}`
        : '切换风速';
    case 'open':
      return '打开';
    case 'close':
      return '关闭';
    case 'stop':
      return deviceType === 'ev_charger' ? '停止充电' : '停止';
    case 'set_position':
      return typeof params.position === 'number'
        ? `开合度 ${Math.round(params.position)}%`
        : '调节开合度';
    case 'set_percentage':
      return typeof params.percentage === 'number'
        ? `风速 ${Math.round(params.percentage)}%`
        : '调节风速';
    case 'set_preset_mode':
      return typeof params.preset_mode === 'string' ? `预设：${params.preset_mode}` : '切换预设';
    case 'oscillate':
      return params.oscillating === true ? '开启摇头' : '关闭摇头';
    case 'set_direction':
      return params.direction === 'reverse' ? '反转送风' : '正转送风';
    case 'start':
      return '开始充电';
    case 'play':
      return '播放';
    case 'pause':
      return '暂停';
    case 'play_pause':
      return '播放 / 暂停';
    case 'set_volume':
      return typeof params.volume === 'number' ? `音量 ${params.volume}%` : '调节音量';
    case 'set_current':
      return typeof params.current_a === 'number'
        ? `电流限制 ${params.current_a}A`
        : '调节充电电流';
    case 'schedule':
      return typeof params.delay_minutes === 'number'
        ? `预约 ${params.delay_minutes} 分钟后启动`
        : '预约延时充电';
    case 'cancel_schedule':
      return '取消预约充电';
    case 'set_duration_limit':
      return params.hours === 0
        ? '充电时长不限时'
        : typeof params.hours === 'number'
          ? `充电限时 ${params.hours} 小时`
          : '设置充电限时';
    case 'set_target_soc':
      return params.target_soc === null
        ? '目标电量不限制'
        : typeof params.target_soc === 'number'
          ? `目标电量 ${params.target_soc}%`
          : '设置目标电量';
    default:
      return action;
  }
}
