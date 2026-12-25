import type {
  BinarySensorDevice,
  Device,
  KioskLayout,
  KioskLayoutPayload,
  KioskReading,
  KioskScreensaverConfig,
  ScheduleTarget,
  SensorDevice,
  WeeklySchedule,
} from '@/api/types';
import {
  formatBinarySensorState,
  isControllableActive,
} from './deviceMeta';

export const MAX_KIOSK_TILES = 12;
export const MAX_KIOSK_READINGS = 6;
export const MAX_KIOSK_SCENES = 6;
export const MAX_KIOSK_WALLPAPERS = 20;
export const WALLPAPER_MAX_BYTES = 10 * 1024 * 1024;
export const ALLOWED_WALLPAPER_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const KIOSK_PRIMARY_KEYS: Record<string, string> = {
  light: 'on',
  switch: 'on',
  fan: 'on',
  binary_sensor: 'active',
  cover: 'state',
  climate: 'mode',
  sensor: 'value',
  media_player: 'state',
  camera: 'streaming',
  ev_charger: 'status',
  vehicle: 'soc',
};

export interface ReadingAttrSpec {
  attr: string | null;
  fieldKey: string;
  label: string;
  unit?: string;
}

const NUMERIC_READING_SPECS: Record<string, ReadingAttrSpec[]> = {
  sensor: [{ attr: null, fieldKey: 'value', label: '' }],
  climate: [
    { attr: 'current_temp', fieldKey: 'current_temp', label: '当前温度', unit: '°C' },
    { attr: 'target_temp', fieldKey: 'target_temp', label: '目标温度', unit: '°C' },
  ],
  light: [{ attr: 'brightness', fieldKey: 'brightness', label: '亮度', unit: '%' }],
  fan: [{ attr: 'percentage', fieldKey: 'percentage', label: '风速', unit: '%' }],
  cover: [{ attr: 'position', fieldKey: 'position', label: '开合度', unit: '%' }],
  media_player: [{ attr: 'volume', fieldKey: 'volume', label: '音量', unit: '%' }],
  ev_charger: [
    { attr: 'power_kw', fieldKey: 'power_kw', label: '充电功率', unit: 'kW' },
    { attr: 'current_a', fieldKey: 'current_a', label: '充电电流', unit: 'A' },
    { attr: 'session_energy_kwh', fieldKey: 'session_energy_kwh', label: '本次电量', unit: 'kWh' },
  ],
  vehicle: [
    { attr: null, fieldKey: 'soc', label: '电量', unit: '%' },
    { attr: 'range_km', fieldKey: 'range_km', label: '续航', unit: 'km' },
  ],
};

export interface AvailableReadingOption {
  device: string;
  attr: string | null;
  key: string;
  room: string;
  deviceName: string;
  fieldLabel: string;
  previewText: string;
}

export interface FormattedKioskReading {
  key: string;
  valueText: string;
  unitText: string;
  pm25Level?: string;
  shortLabel?: string;
  label: string;
  tone: 'default' | 'good' | 'warn' | 'danger';
}

export interface NextKioskScheduleInfo {
  schedule: WeeklySchedule;
  hhmm: string;
  text: string;
}

export function resolveWallpaperMime(file: { type?: string; name?: string }): string | null {
  const rawType = (file.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if ((ALLOWED_WALLPAPER_MIME as readonly string[]).includes(rawType)) {
    return rawType;
  }
  if (!rawType && file.name) {
    const idx = file.name.lastIndexOf('.');
    if (idx !== -1) {
      const ext = file.name.slice(idx + 1).toLowerCase();
      return EXT_TO_MIME[ext] ?? null;
    }
  }
  return null;
}

export function validateWallpaperFile(file: {
  type?: string;
  size: number;
  name?: string;
}): string | null {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return '壁纸文件不能为空';
  }
  const mime = resolveWallpaperMime(file);
  if (!mime) {
    return '仅支持 JPG、PNG 或 WebP 格式图片';
  }
  if (file.size > WALLPAPER_MAX_BYTES) {
    return '图片大小不能超过 10 MB';
  }
  return null;
}

export function formatWallpaperUploadError(err: unknown): string {
  const status =
    err && typeof err === 'object' && 'status' in err
      ? (err as { status?: number }).status
      : undefined;
  const raw = err instanceof Error ? err.message : '';
  if (status === 413) return '图片大小超过 10 MB 上限，无法上传';
  if (status === 415) return '图片格式无效或文件头损坏，仅支持 JPG / PNG / WebP';
  if (status === 409) return '壁纸库已满（最多 50 张），请先删除旧壁纸';
  if (status === 422) return '图片尺寸超过限制（最大 8192×8192 像素）';
  if (status === 429) return '当前上传人数过多，请稍后再试';
  if (status === 408) return '上传超时，请重试';
  return raw || '上传壁纸失败';
}

export function defaultKioskScreensaver(): KioskScreensaverConfig {
  return {
    mode: 'clock',
    wallpapers: [],
    interval_s: 60,
    night_dim: true,
    idle_s: 120,
  };
}

export function cloneKioskDraft(layout: KioskLayout): KioskLayoutPayload {
  return {
    tiles: [...layout.tiles],
    readings: layout.readings.map((r) => ({ device: r.device, attr: r.attr ?? null })),
    scenes: [...layout.scenes],
    screensaver: {
      mode: layout.screensaver?.mode === 'wallpaper' ? 'wallpaper' : 'clock',
      wallpapers: [...(layout.screensaver?.wallpapers ?? [])],
      interval_s: layout.screensaver?.interval_s ?? 60,
      night_dim: layout.screensaver?.night_dim ?? true,
      idle_s: layout.screensaver?.idle_s ?? 120,
    },
  };
}

export function normalizeReadingKey(
  reading: KioskReading,
  device: Pick<Device, 'type'> | undefined,
): string {
  const primary = device ? (KIOSK_PRIMARY_KEYS[device.type] ?? 'on') : '';
  const effAttr = reading.attr || primary;
  return `${reading.device}/${effAttr}`;
}

export function draftAddTile(draft: KioskLayoutPayload, alias: string): KioskLayoutPayload {
  if (!alias || draft.tiles.includes(alias) || draft.tiles.length >= MAX_KIOSK_TILES) {
    return draft;
  }
  return { ...draft, tiles: [...draft.tiles, alias] };
}

export function draftRemoveTile(draft: KioskLayoutPayload, alias: string): KioskLayoutPayload {
  return { ...draft, tiles: draft.tiles.filter((a) => a !== alias) };
}

export function draftReorderTiles(
  draft: KioskLayoutPayload,
  fromIndex: number,
  toIndex: number,
): KioskLayoutPayload {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= draft.tiles.length ||
    toIndex >= draft.tiles.length ||
    fromIndex === toIndex
  ) {
    return draft;
  }
  const next = [...draft.tiles];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return { ...draft, tiles: next };
}

export function draftAddReading(
  draft: KioskLayoutPayload,
  reading: KioskReading,
  devicesByAlias: Record<string, Device>,
): KioskLayoutPayload {
  if (draft.readings.length >= MAX_KIOSK_READINGS) return draft;
  const targetKey = normalizeReadingKey(reading, devicesByAlias[reading.device]);
  const exists = draft.readings.some(
    (item) => normalizeReadingKey(item, devicesByAlias[item.device]) === targetKey,
  );
  if (exists) return draft;
  return {
    ...draft,
    readings: [...draft.readings, { device: reading.device, attr: reading.attr ?? null }],
  };
}

export function draftRemoveReading(draft: KioskLayoutPayload, index: number): KioskLayoutPayload {
  return {
    ...draft,
    readings: draft.readings.filter((_, i) => i !== index),
  };
}

export function draftAddScene(draft: KioskLayoutPayload, sceneId: string): KioskLayoutPayload {
  if (!sceneId || draft.scenes.includes(sceneId) || draft.scenes.length >= MAX_KIOSK_SCENES) {
    return draft;
  }
  return { ...draft, scenes: [...draft.scenes, sceneId] };
}

export function draftRemoveScene(draft: KioskLayoutPayload, sceneId: string): KioskLayoutPayload {
  return { ...draft, scenes: draft.scenes.filter((s) => s !== sceneId) };
}

export function draftUpdateScreensaver(
  draft: KioskLayoutPayload,
  patch: Partial<KioskScreensaverConfig>,
): KioskLayoutPayload {
  return {
    ...draft,
    screensaver: {
      ...draft.screensaver,
      ...patch,
      wallpapers: patch.wallpapers ? [...patch.wallpapers] : [...draft.screensaver.wallpapers],
    },
  };
}

export function draftToggleWallpaper(
  draft: KioskLayoutPayload,
  wallpaperId: string,
): KioskLayoutPayload {
  const list = draft.screensaver.wallpapers;
  if (list.includes(wallpaperId)) {
    return draftUpdateScreensaver(draft, {
      wallpapers: list.filter((id) => id !== wallpaperId),
    });
  }
  if (list.length >= MAX_KIOSK_WALLPAPERS) return draft;
  return draftUpdateScreensaver(draft, {
    wallpapers: [...list, wallpaperId],
  });
}

export function parseKiosk422Errors(detail: unknown): string[] {
  if (typeof detail === 'string') {
    return detail
      .split(/;\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const obj = item as { loc?: unknown; msg?: unknown };
          const loc = Array.isArray(obj.loc)
            ? obj.loc.filter((p) => p !== 'body').join('.')
            : '';
          const msg = typeof obj.msg === 'string' ? obj.msg : '';
          return loc && msg ? `${loc}: ${msg}` : msg;
        }
        return '';
      })
      .filter(Boolean);
  }
  return [];
}

function scheduleTargetMatchesLayout(
  target: ScheduleTarget | undefined,
  tileSet: Set<string>,
  sceneSet: Set<string>,
): boolean {
  if (!target) return false;
  if ('scene' in target) {
    return sceneSet.has(target.scene);
  }
  return tileSet.has(target.device);
}

export function selectNextKioskSchedule(
  schedules: WeeklySchedule[],
  layout: Pick<KioskLayout, 'tiles' | 'scenes'>,
): NextKioskScheduleInfo | null {
  const tileSet = new Set(layout.tiles);
  const sceneSet = new Set(layout.scenes);

  let best: WeeklySchedule | null = null;
  let bestMs = Infinity;

  for (const sched of schedules) {
    if (!sched.enabled || !sched.next_run) continue;
    const ms = Date.parse(sched.next_run);
    if (Number.isNaN(ms)) continue;
    const matches =
      scheduleTargetMatchesLayout(sched.then, tileSet, sceneSet) ||
      scheduleTargetMatchesLayout(sched.until?.then, tileSet, sceneSet);
    if (!matches) continue;
    if (ms < bestMs) {
      bestMs = ms;
      best = sched;
    }
  }

  if (!best || !best.next_run) return null;
  const dt = new Date(best.next_run);
  const hhmm = dt.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return {
    schedule: best,
    hhmm,
    text: `${hhmm} 自动运行“${best.name}”`,
  };
}

function isPm25Device(device: SensorDevice): boolean {
  if (device.device_class === 'pm25') return true;
  if (/pm2\.?5/i.test(`${device.alias} ${device.name}`)) return true;
  return false;
}

function stripRoomPrefix(deviceName: string, roomName: string | undefined): string {
  const trimmed = deviceName.trim();
  if (roomName && trimmed.startsWith(roomName) && trimmed.length > roomName.length) {
    return trimmed.slice(roomName.length).trim() || trimmed;
  }
  return trimmed;
}

export function formatKioskReading(
  reading: KioskReading,
  device: Device | undefined,
  roomName?: string,
): FormattedKioskReading {
  const key = normalizeReadingKey(reading, device);
  if (!device) {
    return {
      key,
      valueText: '--',
      unitText: '',
      label: reading.attr ? `${reading.device}.${reading.attr}` : reading.device,
      tone: 'default',
    };
  }

  const shortName = stripRoomPrefix(device.name, roomName);

  if (device.type === 'binary_sensor') {
    const bs = device as BinarySensorDevice;
    return {
      key,
      valueText: bs.available ? formatBinarySensorState(bs) : '--',
      unitText: '',
      label: shortName,
      tone: bs.active ? 'warn' : 'default',
    };
  }

  if (device.type === 'sensor' && !reading.attr) {
    const s = device as SensorDevice;
    const specsPm25 = isPm25Device(s);
    const val = s.available ? s.value : null;
    if (val === null || val === undefined || val === '') {
      return {
        key,
        valueText: '--',
        unitText: s.unit ?? '',
        label: shortName,
        tone: 'default',
      };
    }

    if (typeof val === 'number' && Number.isFinite(val)) {
      const precision = s.options?.precision;
      const numText =
        typeof precision === 'number' && Number.isInteger(precision) && precision >= 0
          ? val.toFixed(Math.min(6, precision))
          : String(val);
      if (specsPm25) {
        let level = '优';
        let tone: FormattedKioskReading['tone'] = 'good';
        if (val > 115) {
          level = '污染';
          tone = 'danger';
        } else if (val > 75) {
          level = '轻度';
          tone = 'warn';
        } else if (val > 35) {
          level = '良';
          tone = 'good';
        }
        return {
          key,
          valueText: String(Math.round(val)),
          unitText: '',
          label: `PM2.5 · ${level}`,
          pm25Level: level,
          tone,
        };
      }
      return {
        key,
        valueText: numText,
        unitText: s.unit ?? '',
        label: shortName,
        tone: 'default',
      };
    }

    return {
      key,
      valueText: String(val),
      unitText: s.unit ?? '',
      label: shortName,
      tone: 'default',
    };
  }

  const specs = NUMERIC_READING_SPECS[device.type] ?? [];
  const primary = KIOSK_PRIMARY_KEYS[device.type];
  const matchedSpec =
    specs.find((sp) => (sp.attr ?? primary) === (reading.attr ?? primary)) ?? null;
  const rawKey = reading.attr ?? primary ?? 'value';
  const rawVal = (device as unknown as Record<string, unknown>)[rawKey];

  const valueText =
    device.available && typeof rawVal === 'number' && Number.isFinite(rawVal)
      ? Number.isInteger(rawVal)
        ? String(rawVal)
        : rawVal.toFixed(1)
      : '--';

  return {
    key,
    valueText,
    unitText: matchedSpec?.unit ?? '',
    shortLabel: matchedSpec?.unit === '°C' ? '' : matchedSpec?.label || shortName,
    label: matchedSpec ? `${shortName} · ${matchedSpec.label}` : shortName,
    tone: 'default',
  };
}

export function availableReadingOptions(
  devices: Device[],
  existing: KioskReading[],
): AvailableReadingOption[] {
  const byAlias: Record<string, Device> = {};
  for (const d of devices) byAlias[d.alias] = d;
  const usedKeys = new Set(existing.map((r) => normalizeReadingKey(r, byAlias[r.device])));

  const options: AvailableReadingOption[] = [];
  for (const dev of devices) {
    if (dev.type === 'binary_sensor') {
      const r: KioskReading = { device: dev.alias, attr: null };
      const key = normalizeReadingKey(r, dev);
      if (!usedKeys.has(key)) {
        const formatted = formatKioskReading(r, dev);
        options.push({
          device: dev.alias,
          attr: null,
          key,
          room: dev.room,
          deviceName: dev.name,
          fieldLabel: '状态',
          previewText: formatted.valueText,
        });
      }
      continue;
    }

    const specs = NUMERIC_READING_SPECS[dev.type];
    if (!specs) continue;
    for (const sp of specs) {
      const r: KioskReading = { device: dev.alias, attr: sp.attr };
      const key = normalizeReadingKey(r, dev);
      if (usedKeys.has(key)) continue;
      const formatted = formatKioskReading(r, dev);
      options.push({
        device: dev.alias,
        attr: sp.attr,
        key,
        room: dev.room,
        deviceName: dev.name,
        fieldLabel: sp.label || '数值',
        previewText: `${formatted.valueText}${formatted.unitText}`,
      });
    }
  }
  return options;
}

export function defaultVehicleTiles(tiles: string[], room: Device[], customized: boolean) {
  if (customized) return tiles;
  const vehicles = room.filter(d => d.type === 'vehicle' && !tiles.includes(d.alias));
  if (!vehicles.length) return tiles;
  const charger = room.find(d => d.type === 'ev_charger' && tiles.includes(d.alias));
  const result = [...tiles];
  while (result.length + vehicles.length > MAX_KIOSK_TILES && result.length > 1) {
    result.splice(result.at(-1) === charger?.alias ? -2 : -1, 1);
  }
  result.splice(charger ? result.indexOf(charger.alias) + 1 : result.length, 0, ...vehicles.map(d => d.alias));
  return result.slice(0, MAX_KIOSK_TILES);
}

export function offActionForKioskDevice(
  device: Device,
): { action: string; params: Record<string, unknown> } | null {
  if (!isControllableActive(device)) return null;
  if (device.type === 'ev_charger' || device.type === 'vehicle') return null;
  if (device.type === 'climate' && device.actions.includes('set_mode')) {
    return { action: 'set_mode', params: { mode: 'off' } };
  }
  if (device.type === 'cover' && device.actions.includes('close')) {
    return { action: 'close', params: {} };
  }
  if (device.actions.includes('turn_off')) {
    return { action: 'turn_off', params: {} };
  }
  return null;
}
