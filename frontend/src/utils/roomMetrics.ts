import type { Device, SensorDevice } from '@/api/types';
import { formatSensorValue } from './deviceMeta';

export function roomMetrics(list: Device[], confirmed: (d: Device) => boolean) {
  const sensors = list.filter((d): d is SensorDevice => 'value' in d && confirmed(d) && d.value != null);
  return Object.entries({ temperature: '温度', humidity: '湿度', pm25: 'PM2.5', purifier_filter: '滤芯' })
    .flatMap(([kind, label]) => {
      const sensor = sensors.find(d => d.device_class === kind || d.alias.endsWith('.' + kind));
      if (!sensor) return [];
      const value = formatSensorValue(sensor);
      return value === '--' ? [] : [{ label, alias: sensor.alias, value }];
    });
}
