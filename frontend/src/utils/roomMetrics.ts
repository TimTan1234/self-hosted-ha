import type { Device, SensorDevice } from '@/api/types';
import { effectiveDisplayType, formatSensorValue, isAirPurifierDevice, isControllableActive } from './deviceMeta';

export function roomStyleFor(id: string) {
  if (id === 'gaming_room') return 'studio';
  if (id === 'living_room') return 'living';
  if (id.startsWith('bedroom')) return 'bedroom';
  return 'other';
}

export function roomMetrics(id: string, list: Device[], confirmed: (d: Device) => boolean) {
  const style = roomStyleFor(id);
  const result: { alias: string; label: string; value: string }[] = [];
  function add(d: Device | undefined, label: string) {
    if (!d) return;
    let value = '待确认';
    if (confirmed(d)) {
      if (d.type === 'sensor') value = formatSensorValue(d as SensorDevice);
      else if (!isControllableActive(d)) value = '已关闭';
      else if ('brightness' in d && d.brightness != null) value = d.brightness + '%';
      else if ('percentage' in d && d.percentage != null) value = d.percentage + '%';
      else value = '已开启';
    }
    result.push({ alias: d.alias, label, value });
  }
  const sensor = (kind: string) => list.find(d => d.type === 'sensor' &&
    (('device_class' in d && d.device_class === kind) || d.alias.endsWith('.' + kind)));
  if (style === 'studio') {
    add(sensor('temperature'), '温度');
    add(sensor('humidity'), '湿度');
    add(sensor('pm25'), 'PM2.5');
  } else if (style === 'living') {
    add(sensor('pm25'), 'PM2.5');
    add(sensor('purifier_filter'), '滤芯');
    add(list.find(isAirPurifierDevice), '净化器');
  } else if (style === 'bedroom') {
    for (const d of list.filter(d => effectiveDisplayType(d) === 'light').slice(0, 2)) add(d, d.name);
    add(list.find(d => effectiveDisplayType(d) === 'fan' && !isAirPurifierDevice(d)), '风扇');
  }
  return result;
}
