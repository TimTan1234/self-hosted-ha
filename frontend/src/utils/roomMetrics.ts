import type { ClimateDevice, Device, SensorDevice } from '@/api/types';
import { formatSensorValue } from './deviceMeta';
import { readingKind } from './insights';
import { numericSensorValue } from './sensorValues';

export function environmentSummary(available: Device[], isOutdoor?: (device: SensorDevice) => boolean) {
  const sensors = available.filter((d): d is SensorDevice => numericSensorValue(d) != null);
  const outside = isOutdoor ? sensors.filter(isOutdoor) : [];
  const source = outside.some(d => readingKind(d) === 'temperature') ? outside : sensors;
  const temp = source.find(d => readingKind(d) === 'temperature') ??
    available.find((d): d is ClimateDevice => d.type === 'climate' && 'current_temp' in d && Number.isFinite(d.current_temp));
  const humidity = source.find(d => readingKind(d) === 'humidity');
  const tempText = temp && (temp.type === 'sensor' ? formatSensorValue(temp) : `${temp.current_temp}°C`);
  return { temp, humidity, tempText, humidityText: humidity && formatSensorValue(humidity) };
}

export function roomMetrics(list: Device[], confirmed: (d: Device) => boolean) {
  const sensors = list.filter((d): d is SensorDevice => confirmed(d) && numericSensorValue(d) != null);
  return Object.entries({ temperature: '温度', humidity: '湿度', pm25: 'PM2.5', purifier_filter: '滤芯' })
    .flatMap(([kind, label]) => {
      const sensor = sensors.find(d => kind === 'purifier_filter'
        ? d.device_class === kind || d.alias.endsWith('.' + kind)
        : readingKind(d) === kind);
      if (!sensor) return [];
      const value = formatSensorValue(sensor);
      return value === '--' ? [] : [{ label, alias: sensor.alias, value }];
    });
}
