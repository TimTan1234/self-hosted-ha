import { mdiAirConditioner, mdiAirPurifier, mdiCar, mdiCeilingLight, mdiFan, mdiFloorLamp,
  mdiLamp, mdiLedStripVariant, mdiLightbulb, mdiPowerPlug, mdiStop, mdiStringLights, mdiThermostat, mdiWallSconceFlat } from '@mdi/js';
import type { Device, LightDevice } from '@/api/types';
import { kelvinToRgb, type RgbColor } from '@/utils/colorTemp';
import { mediaStatus, mediaVolume } from '@/utils/media';
import { formatChargerStatus, formatHvacAction, formatHvacMode, formatVehicleCharging, formatBinarySensorState, formatChargerFault, formatClimateTarget, formatEventType,
  formatSensorValue, isAirPurifierDevice, resolveDeviceIcon } from '@/utils/deviceMeta';

export function lampColor(d: LightDevice) {
  if (!d.rgb) return kelvinToRgb(d.color_temp_k);
  const [r, g, b] = d.rgb;
  return { r, g, b };
}

export function lampContrast({ r, g, b }: RgbColor) {
  function linear(channel: number) {
    const x = channel / 255;
    return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
  }
  const lum = .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
  return { ink: lum >= .19 ? 'var(--lamp-ink)' : 'var(--lamp-highlight)', pale: lum > .8 };
}

export function tileIcon(d: Device) {
  const label = [d.name, d.icon, d.alias].join(' ');
  if (d.display_as && d.display_as !== 'light') return resolveDeviceIcon(d);
  if (d.type === 'vehicle') return mdiCar;
  if (d.type === 'cover' && 'moving' in d && d.moving) return mdiStop;
  if (d.type === 'climate') return /温控|thermostat/i.test(label) ? mdiThermostat : mdiAirConditioner;
  if (isAirPurifierDevice(d)) return mdiAirPurifier;
  if (d.type === 'fan') return mdiFan;
  if (d.type === 'switch' && /插座|socket|outlet/i.test(d.name + ' ' + d.alias)) return mdiPowerPlug;
  if (d.type === 'switch' && /装饰灯|串灯|string.lights/i.test(label)) return mdiStringLights;
  if (d.type === 'light') {
    if (/吸顶|顶灯|ceiling/i.test(label)) return mdiCeilingLight;
    if (/灯带|strip/i.test(label)) return mdiLedStripVariant;
    if (/落地|floor.lamp/i.test(label)) return mdiFloorLamp;
    if (/床头|台灯|lamp/i.test(label)) return mdiLamp;
    if (/壁灯|wall.light/i.test(label)) return mdiWallSconceFlat;
    return mdiLightbulb;
  }
  return resolveDeviceIcon(d);
}

export function tileLevel(d: Device) {
  if ('brightness' in d && d.display_as && d.display_as !== 'light' && !d.actions.includes('set_brightness')) return null;
  if ('brightness' in d) return d.on ? (d.actions.includes('set_brightness') ? d.brightness ?? 100 : 100) : 0;
  if ('percentage' in d) return d.on ? d.percentage : 0;
  if ('position' in d) return d.position;
  if ('soc' in d) return d.soc;
  return null;
}

export function tileValue(d: Device, level = tileLevel(d)): string {
  if ('brightness' in d && !d.actions.includes('set_brightness')) return '';
  if (level != null && (level > 0 || d.type === 'vehicle')) return Math.round(level) + '%';
  if ('mode' in d && d.mode && d.mode !== 'off') return formatClimateTarget(d).replace('.0°', '°').replace('--', '');
  if ('faults' in d) {
    if (d.faults.length || d.status?.includes('fault')) return formatChargerFault(d.faults[0]);
    if (d.status === 'charging' && d.power_kw != null) return d.power_kw.toFixed(1) + ' kW';
  }
  if ('value' in d) return formatSensorValue(d).replace('--', '').replace('°C', '°');
  if ('active' in d) return formatBinarySensorState(d);
  if ('last_event' in d && d.last_event) return formatEventType(d.last_event);
  return '';
}

export function supportsColor(d: LightDevice) {
  return d.actions.includes('turn_on') && d.color_modes.some(m => ['hs','rgb','rgbw','rgbww','xy'].includes(m));
}

export function tileStatus(d: Device, active: boolean, value: string) {
  if ('last_event' in d) return value ? '上次：' + value : '尚未按过';
  if ('playing' in d) return [mediaStatus(d), mediaVolume(d) != null && '音量 ' + mediaVolume(d) + '%'].filter(Boolean).join('，');
  if ('soc' in d) return [value, d.range_km != null && d.range_km + ' km', formatVehicleCharging(d.charging)].filter(Boolean).join(' · ');
  if ('faults' in d) return [formatChargerStatus(d.status), value].filter(Boolean).join('，');
  if ('mode' in d) return [formatHvacAction(d.hvac_action) || formatHvacMode(d.mode), value].filter(Boolean).join('，');
  if ('position' in d) return [d.moving ? '移动中' : active ? '已打开' : '已关闭', value].filter(Boolean).join('，');
  if ('on' in d) return active ? '已开启' + (value ? ('brightness' in d ? '，亮度 ' : '，风速 ') + value : '') : '已关闭';
  return value;
}
