import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  Device,
  EVChargerDevice,
  FanDevice,
  KioskLayout,
  KioskLayoutPayload,
  KioskReading,
  KioskScreensaverConfig,
  LightDevice,
  MediaPlayerDevice,
  ScheduleTarget,
  SensorDevice,
  VehicleDevice,
  WeeklySchedule,
} from '@/api/types';
import { mediaStatus, mediaVolume } from './media';
import { kelvinToRgb, mixRgb } from './colorTemp';
import {
  effectiveDisplayType,
  formatBinarySensorState,
  formatChargerStatus,
  formatClimateTarget,
  formatHvacMode,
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
  label: string;
  tone: 'default' | 'good' | 'warn' | 'danger';
}

export interface KioskTileVisual {
  tint: string;
  glow: string;
  pillInk: string;
}

export interface KioskTilePresentation {
  pill: string;
  subtitle: string;
  progressPct: number | null;
  canQuickToggle: boolean;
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
    text: `${hhmm} 自动运行「${best.name}」`,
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

function lightPillInk(r: number, g: number, b: number): string {
  // Compare black and white on the actual RGB tint, including saturated lights.
  const linear = (channel: number) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const y = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return (y + 0.05) / 0.05 >= 1.05 / (y + 0.05) ? '#000' : '#fff';
}

export function resolveKioskTileVisual(device: Device): KioskTileVisual {
  const visualType = effectiveDisplayType(device);
  if (visualType === 'light') {
    const light = device as Partial<LightDevice>;
    if (Array.isArray(light.rgb) && light.rgb.length === 3) {
      const [r, g, b] = light.rgb.map((n) => Math.max(0, Math.min(255, Math.round(Number(n)))));
      const safe = mixRgb({ r: r ?? 236, g: g ?? 160, b: b ?? 67 }, { r: 255, g: 245, b: 235 }, 0.12);
      return {
        tint: `rgb(${safe.r}, ${safe.g}, ${safe.b})`,
        glow: `rgba(${safe.r}, ${safe.g}, ${safe.b}, 0.24)`,
        pillInk: lightPillInk(safe.r, safe.g, safe.b),
      };
    }
    const rgb = kelvinToRgb(light.color_temp_k ?? 3000);
    return {
      tint: `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`,
      glow: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.22)`,
      pillInk: lightPillInk(rgb.r, rgb.g, rgb.b),
    };
  }

  let tone = 'accent';
  if (device.type === 'climate') {
    const mode = 'mode' in device ? device.mode : null;
    tone = mode === 'cool' ? 'cool' : mode === 'heat' ? 'warm' : 'ok';
  } else if (visualType === 'fan') {
    tone = 'cool';
  } else if (visualType === 'purifier' || visualType === 'ev_charger' || visualType === 'vehicle') {
    tone = 'ok';
  } else if (visualType === 'heater') {
    tone = 'warm';
  }
  return {
    tint: 'var(--color-' + tone + ')',
    glow: 'var(--color-' + tone + '-soft)',
    pillInk: 'var(--color-accent-ink)',
  };
}

export function formatKioskTilePresentation(
  device: Device,
  offline: boolean,
  pending: boolean,
): KioskTilePresentation {
  const active = isControllableActive(device);
  const canQuickToggle =
    device.type === 'light' ||
    device.type === 'switch' ||
    device.type === 'fan' ||
    device.type === 'climate' ||
    device.type === 'cover';

  if (offline) {
    return { pill: '离线', subtitle: '设备离线', progressPct: null, canQuickToggle };
  }
  if (device.type === 'media_player') {
    const player = device as MediaPlayerDevice;
    const volume = mediaVolume(player);
    return {
      pill: pending ? '同步中' : mediaStatus(player),
      subtitle: pending ? '等待设备回报' : volume === null ? '查看详情' : '音量 ' + volume + '%',
      progressPct: pending ? null : volume,
      canQuickToggle: false,
    };
  }
  if (pending) {
    return {
      pill: active ? '开' : '关',
      subtitle: '同步中…',
      progressPct: null,
      canQuickToggle,
    };
  }

  switch (device.type) {
    case 'light': {
      const l = device as LightDevice;
      if (!l.on) return { pill: '关', subtitle: '已关闭', progressPct: null, canQuickToggle };
      const parts: string[] = [];
      if (typeof l.brightness === 'number') parts.push(`${Math.round(l.brightness)}%`);
      if (Array.isArray(l.rgb) && l.rgb.length === 3) {
        parts.push('彩光');
      } else if (typeof l.color_temp_k === 'number') {
        const k = Math.round(l.color_temp_k);
        const desc = k <= 3300 ? '暖光' : k >= 5000 ? '冷白光' : '自然光';
        parts.push(`${desc} ${k}K`);
      }
      return {
        pill: '开',
        subtitle: parts.length ? parts.join(' · ') : '已开启',
        progressPct: typeof l.brightness === 'number' ? Math.max(0, Math.min(100, l.brightness)) : null,
        canQuickToggle,
      };
    }
    case 'fan': {
      const f = device as FanDevice;
      if (!f.on) return { pill: '关', subtitle: '已关闭', progressPct: null, canQuickToggle };
      const parts: string[] = [];
      if (typeof f.percentage === 'number') parts.push(`风速 ${Math.round(f.percentage)}%`);
      if (f.preset_mode) parts.push(f.preset_mode);
      return {
        pill: '开',
        subtitle: parts.length ? parts.join(' · ') : '运行中',
        progressPct: typeof f.percentage === 'number' ? Math.max(0, Math.min(100, f.percentage)) : null,
        canQuickToggle,
      };
    }
    case 'switch': {
      const visual = effectiveDisplayType(device);
      const onWord = visual === 'purifier' ? '净化中' : visual === 'heater' ? '加热中' : visual === 'plug' ? '通电中' : '已开启';
      return {
        pill: active ? '开' : '关',
        subtitle: active ? onWord : '已关闭',
        progressPct: null,
        canQuickToggle,
      };
    }
    case 'climate': {
      const c = device as ClimateDevice;
      if (!c.mode || c.mode === 'off') {
        return { pill: '关', subtitle: '已关闭', progressPct: null, canQuickToggle };
      }
      return {
        pill: formatHvacMode(c.mode),
        subtitle: `目标 ${formatClimateTarget(c)}${typeof c.current_temp === 'number' ? ` · 室温 ${c.current_temp}°` : ''}`,
        progressPct: null,
        canQuickToggle,
      };
    }
    case 'cover': {
      const cov = device as CoverDevice;
      const pct = typeof cov.position === 'number' ? Math.max(0, Math.min(100, cov.position)) : null;
      return {
        pill: cov.moving ? (cov.state === 'closing' ? '关闭中' : '开启中') : pct === 0 ? '已关' : '已开',
        subtitle: pct !== null ? `开合 ${Math.round(pct)}%` : (cov.state ?? '窗帘'),
        progressPct: pct,
        canQuickToggle,
      };
    }
    case 'ev_charger': {
      const ev = device as EVChargerDevice;
      const power = typeof ev.power_kw === 'number' && ev.power_kw > 0 ? ` · ${ev.power_kw.toFixed(1)} kW` : '';
      return {
        pill: formatChargerStatus(ev.status),
        subtitle: `${formatChargerStatus(ev.status)}${power}`,
        progressPct: null,
        canQuickToggle: false,
      };
    }
    case 'vehicle': {
      const v = device as VehicleDevice;
      return {
        pill: typeof v.soc === 'number' ? `${Math.round(v.soc)}%` : '—',
        subtitle: `${typeof v.range_km === 'number' ? `${Math.round(v.range_km)} km` : '续航未知'}${v.charging === true ? ' · 充电中' : ''}`,
        progressPct: typeof v.soc === 'number' ? Math.max(0, Math.min(100, v.soc)) : null,
        canQuickToggle: false,
      };
    }
    case 'sensor': {
      const s = device as SensorDevice;
      return {
        pill: '读数',
        subtitle: s.value !== null && s.value !== undefined ? `${s.value}${s.unit ?? ''}` : '--',
        progressPct: null,
        canQuickToggle: false,
      };
    }
    case 'binary_sensor': {
      const b = device as BinarySensorDevice;
      return {
        pill: b.active ? '触发' : '正常',
        subtitle: formatBinarySensorState(b),
        progressPct: null,
        canQuickToggle: false,
      };
    }
    default:
      return {
        pill: active ? '开' : '关',
        subtitle: active ? '已开启' : '已关闭',
        progressPct: null,
        canQuickToggle: device.actions.includes('toggle') || device.actions.includes('turn_off'),
      };
  }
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
