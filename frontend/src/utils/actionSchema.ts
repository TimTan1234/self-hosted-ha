import type {
  ClimateDevice,
  Device,
  EVChargerDevice,
  FanDevice,
  LightDevice,
  Scene,
  SceneAction,
  ScheduleDeviceTarget,
  ScheduleTarget,
  ScheduleUntil,
} from '@/api/types';
import { formatActionChinese, resolveColorTempRange, resolveTempRange } from './deviceMeta';

export const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export const WEEKDAYS: ReadonlyArray<{ day: number; short: string; label: string }> = [
  { day: 1, short: '一', label: '周一' },
  { day: 2, short: '二', label: '周二' },
  { day: 3, short: '三', label: '周三' },
  { day: 4, short: '四', label: '周四' },
  { day: 5, short: '五', label: '周五' },
  { day: 6, short: '六', label: '周六' },
  { day: 7, short: '日', label: '周日' },
];

export const SCENE_ICON_OPTIONS: ReadonlyArray<{ value: string | null; label: string }> = [
  { value: null, label: '默认' },
  { value: 'mdi:home', label: '回家' },
  { value: 'mdi:home-export-outline', label: '离家' },
  { value: 'mdi:sleep', label: '睡眠' },
  { value: 'mdi:movie', label: '观影' },
  { value: 'mdi:weather-night', label: '夜间' },
  { value: 'mdi:lightbulb', label: '照明' },
  { value: 'mdi:lightbulb-off', label: '关灯' },
  { value: 'mdi:thermostat', label: '空调' },
  { value: 'mdi:curtains', label: '窗帘' },
  { value: 'mdi:fan', label: '风扇' },
];

export function isForbiddenSceneAction(deviceType: string, action: string): boolean {
  return (
    deviceType === 'ev_charger' &&
    (action === 'start' || action === 'stop' || action === 'schedule')
  );
}

export function allowedActionsForDevice(device: Pick<Device, 'type' | 'actions' | 'protect_power'>): string[] {
  return device.actions.filter((action) => !isForbiddenSceneAction(device.type, action) &&
    !(device.protect_power && (action === 'turn_off' || action === 'toggle')));
}

export function controllableDevicesForActions(devices: Device[]): Device[] {
  return devices.filter(
    (dev) => dev.type !== 'event' && allowedActionsForDevice(dev).length > 0,
  );
}

export function actionLabel(action: string, deviceType?: string): string {
  switch (action) {
    case 'turn_on':
      return '打开';
    case 'turn_off':
      return '关闭';
    case 'toggle':
      return '切换开关';
    case 'set_brightness':
      return '设置亮度';
    case 'set_color_temp':
      return '设置色温';
    case 'set_mode':
      return '切换模式';
    case 'set_target_temp':
      return '设置目标温度';
    case 'set_target_temp_range':
      return '设置温度区间';
    case 'set_fan_mode':
      return '切换空调风速';
    case 'open':
      return '打开';
    case 'close':
      return '关闭';
    case 'stop':
      return deviceType === 'ev_charger' ? '停止充电' : '停止';
    case 'set_position':
      return '设置开合度';
    case 'set_percentage':
      return '设置风速百分比';
    case 'set_preset_mode':
      return '切换预设模式';
    case 'oscillate':
      return '设置摇头';
    case 'set_direction':
      return '设置送风方向';
    case 'set_current':
      return '设置充电电流';
    case 'cancel_schedule':
      return '取消预约充电';
    case 'set_duration_limit':
      return '设置充电限时';
    case 'set_target_soc':
      return '设置目标电量';
    case 'play':
      return '播放';
    case 'pause':
      return '暂停';
    case 'play_pause':
      return '播放 / 暂停';
    case 'set_volume':
      return '设置音量';
    default:
      return action;
  }
}

export function lightSupportsDimming(device: Device): boolean {
  if (device.type !== 'light') return false;
  const light = device as LightDevice;
  return (
    device.actions.includes('set_brightness') &&
    (light.color_modes.length === 0 || light.color_modes.some((m) => m !== 'onoff'))
  );
}

export function lightSupportsColorTemp(device: Device): boolean {
  if (device.type !== 'light') return false;
  const light = device as LightDevice;
  return light.color_modes.includes('color_temp');
}

export function defaultParamsForAction(
  device: Device,
  action: string,
): Record<string, unknown> {
  switch (action) {
    case 'set_brightness':
      return { brightness: 80 };
    case 'set_color_temp': {
      const [minK, maxK] = resolveColorTempRange(device as LightDevice);
      const val = Math.max(minK, Math.min(maxK, 4000));
      return { color_temp_k: val };
    }
    case 'set_mode': {
      const c = device as ClimateDevice;
      const mode = c.modes.find((m) => m !== 'off') ?? c.modes[0] ?? 'cool';
      return { mode };
    }
    case 'set_target_temp': {
      const [minT, maxT] = resolveTempRange(device as ClimateDevice);
      const currentTarget = (device as ClimateDevice).target_temp ?? 24;
      return { temperature: Math.max(minT, Math.min(maxT, currentTarget)) };
    }
    case 'set_target_temp_range': {
      const [minT, maxT] = resolveTempRange(device as ClimateDevice);
      const low = Math.max(minT, Math.min(maxT - 1, 20));
      const high = Math.max(low + 1, Math.min(maxT, 24));
      return { target_temp_low: low, target_temp_high: high };
    }
    case 'set_fan_mode': {
      const c = device as ClimateDevice;
      return { fan_mode: c.fan_modes[0] ?? 'auto' };
    }
    case 'set_position':
      return { position: 50 };
    case 'set_percentage':
      return { percentage: 50 };
    case 'set_preset_mode': {
      const fan = device as FanDevice;
      return { preset_mode: fan.preset_modes[0] ?? 'normal' };
    }
    case 'oscillate':
      return { oscillating: true };
    case 'set_direction':
      return { direction: 'forward' };
    case 'set_current': {
      const ev = device as EVChargerDevice;
      const cap = typeof ev.current_limit_a === 'number' && ev.current_limit_a >= 1
        ? Math.min(80, Math.round(ev.current_limit_a))
        : 32;
      return { current_a: Math.min(16, cap) };
    }
    case 'set_duration_limit':
      return { hours: 0 };
    case 'set_target_soc':
      return { target_soc: 80 };
    case 'set_volume':
      return { volume: 50 };
    default:
      return {};
  }
}

export function defaultActionForDevice(
  device: Device,
  preferOff = false,
): { action: string; params: Record<string, unknown> } | null {
  const allowed = allowedActionsForDevice(device);
  if (!allowed.length) return null;

  if (preferOff) {
    if (allowed.includes('turn_off')) return { action: 'turn_off', params: {} };
    if (allowed.includes('close')) return { action: 'close', params: {} };
    if (device.type === 'climate' && allowed.includes('set_mode')) {
      const c = device as ClimateDevice;
      if (c.modes.includes('off') || c.modes.length === 0) {
        return { action: 'set_mode', params: { mode: 'off' } };
      }
    }
  } else {
    if (allowed.includes('turn_on')) return { action: 'turn_on', params: {} };
    if (allowed.includes('open')) return { action: 'open', params: {} };
    if (device.type === 'climate' && allowed.includes('set_mode')) {
      return { action: 'set_mode', params: defaultParamsForAction(device, 'set_mode') };
    }
  }

  const first = allowed[0]!;
  return { action: first, params: defaultParamsForAction(device, first) };
}

export function validateDeviceName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '设备名称不能为空';
  if (trimmed.length > 64) return '设备名称不能超过 64 个字符';
  return null;
}

function finiteNumberInRange(
  val: unknown,
  label: string,
  min: number,
  max: number,
): string | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return `${label}必须是有效数字`;
  }
  if (val < min || val > max) {
    return `${label}必须在 ${min} 到 ${max} 之间`;
  }
  return null;
}

export function validateActionDraft(
  device: Device | undefined,
  action: string,
  params: Record<string, unknown>,
  labelPrefix = '动作',
): string | null {
  if (!device) {
    return `${labelPrefix}选择了不存在的设备`;
  }
  if (device.protect_power && (action === 'turn_off' || action === 'toggle')) {
    return `${labelPrefix}：“${device.name}”受断电保护，请在设备页手动确认关闭`;
  }
  if (isForbiddenSceneAction(device.type, action)) {
    return `${labelPrefix}：出于安全考虑，充电桩的启停和延时预约不能放入场景或定时`;
  }
  if (!device.actions.includes(action)) {
    return `${labelPrefix}：设备“${device.name}”不支持动作“${actionLabel(action, device.type)}”`;
  }

  switch (action) {
    case 'turn_on': {
      if (device.type === 'light') {
        if ('brightness' in params && params.brightness !== undefined) {
          if (!lightSupportsDimming(device)) return `${labelPrefix}：该灯不支持调节亮度`;
          const err = finiteNumberInRange(params.brightness, '亮度', 0, 100);
          if (err) return `${labelPrefix}：${err}`;
        }
        if ('color_temp_k' in params && params.color_temp_k !== undefined) {
          if (!lightSupportsColorTemp(device)) return `${labelPrefix}：该灯不支持调节色温`;
          const err = finiteNumberInRange(params.color_temp_k, '色温', 1000, 40000);
          if (err) return `${labelPrefix}：${err}`;
        }
      } else if (device.type === 'fan') {
        if ('percentage' in params && params.percentage !== undefined) {
          if (!device.actions.includes('set_percentage')) {
            return `${labelPrefix}：该风扇不支持风速百分比`;
          }
          const err = finiteNumberInRange(params.percentage, '风速', 0, 100);
          if (err) return `${labelPrefix}：${err}`;
        }
        if ('preset_mode' in params && params.preset_mode !== undefined) {
          if (!device.actions.includes('set_preset_mode')) {
            return `${labelPrefix}：该风扇不支持预设模式`;
          }
          if (typeof params.preset_mode !== 'string' || !params.preset_mode) {
            return `${labelPrefix}：请选择有效的预设模式`;
          }
        }
      }
      return null;
    }
    case 'set_brightness': {
      const err = finiteNumberInRange(params.brightness, '亮度', 0, 100);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_color_temp': {
      const err = finiteNumberInRange(params.color_temp_k, '色温', 1000, 40000);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_mode': {
      if (typeof params.mode !== 'string' || !params.mode) {
        return `${labelPrefix}：请选择运行模式`;
      }
      return null;
    }
    case 'set_target_temp': {
      const c = device as ClimateDevice;
      if (c.mode === 'heat_cool') {
        return `${labelPrefix}：设备当前处于冷暖区间模式，请使用“设置温度区间”`;
      }
      const [minT, maxT] = resolveTempRange(c);
      const err = finiteNumberInRange(params.temperature, '目标温度', minT, maxT);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_target_temp_range': {
      const [minT, maxT] = resolveTempRange(device as ClimateDevice);
      const lowErr = finiteNumberInRange(params.target_temp_low, '最低温度', minT, maxT);
      if (lowErr) return `${labelPrefix}：${lowErr}`;
      const highErr = finiteNumberInRange(params.target_temp_high, '最高温度', minT, maxT);
      if (highErr) return `${labelPrefix}：${highErr}`;
      if (Number(params.target_temp_low) > Number(params.target_temp_high)) {
        return `${labelPrefix}：最低温度不能高于最高温度`;
      }
      return null;
    }
    case 'set_fan_mode': {
      if (typeof params.fan_mode !== 'string' || !params.fan_mode) {
        return `${labelPrefix}：请选择风速档位`;
      }
      return null;
    }
    case 'set_position': {
      const err = finiteNumberInRange(params.position, '开合度', 0, 100);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_percentage': {
      const err = finiteNumberInRange(params.percentage, '风速', 0, 100);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_preset_mode': {
      if (typeof params.preset_mode !== 'string' || !params.preset_mode) {
        return `${labelPrefix}：请选择预设模式`;
      }
      return null;
    }
    case 'oscillate': {
      if (typeof params.oscillating !== 'boolean') {
        return `${labelPrefix}：请选择摇头开关状态`;
      }
      return null;
    }
    case 'set_direction': {
      if (params.direction !== 'forward' && params.direction !== 'reverse') {
        return `${labelPrefix}：请选择送风方向`;
      }
      return null;
    }
    case 'set_current': {
      const err = finiteNumberInRange(params.current_a, '充电电流', 1, 80);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_duration_limit': {
      const err = finiteNumberInRange(params.hours, '充电限时', 0, 24);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_target_soc': {
      if (params.target_soc === null) return null;
      const err = finiteNumberInRange(params.target_soc, '目标电量', 50, 100);
      return err ? `${labelPrefix}：${err}` : null;
    }
    case 'set_volume': {
      const err = finiteNumberInRange(params.volume, '音量', 0, 100);
      return err ? `${labelPrefix}：${err}` : null;
    }
    default:
      return null;
  }
}

export function validateSceneDraft(
  draft: { name: string; actions: SceneAction[] },
  devicesByAlias: Record<string, Device>,
): string | null {
  const trimmed = draft.name.trim();
  if (!trimmed) return '请输入场景名称';
  if (trimmed.length > 40) return '场景名称不能超过 40 个字符';
  if (draft.actions.length < 1 || draft.actions.length > 50) {
    return '场景需要包含 1–50 个设备动作';
  }
  for (let i = 0; i < draft.actions.length; i += 1) {
    const act = draft.actions[i]!;
    const err = validateActionDraft(
      devicesByAlias[act.device],
      act.action,
      act.params ?? {},
      `第 ${i + 1} 项动作`,
    );
    if (err) return err;
  }
  return null;
}

export function validateScheduleTarget(
  target: ScheduleTarget,
  devicesByAlias: Record<string, Device>,
  scenesById: Record<string, Scene>,
  labelPrefix: string,
): string | null {
  if ('scene' in target) {
    if (!target.scene || !scenesById[target.scene]) {
      return `${labelPrefix}请选择有效的目标场景`;
    }
    return null;
  }
  const dt = target as ScheduleDeviceTarget;
  if (!dt.device || !dt.action) {
    return `${labelPrefix}请选择目标设备与动作`;
  }
  return validateActionDraft(devicesByAlias[dt.device], dt.action, dt.params ?? {}, labelPrefix);
}

export function validateScheduleDraft(
  draft: {
    name: string;
    days: number[];
    at: string;
    then: ScheduleTarget;
    until: ScheduleUntil | null;
  },
  devicesByAlias: Record<string, Device>,
  scenesById: Record<string, Scene>,
): string | null {
  const trimmed = draft.name.trim();
  if (!trimmed) return '请输入定时名称';
  if (trimmed.length > 40) return '定时名称不能超过 40 个字符';

  const uniqueDays = new Set(draft.days);
  if (
    draft.days.length === 0 ||
    uniqueDays.size !== draft.days.length ||
    draft.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
  ) {
    return '请至少选择一个重复星期';
  }

  if (!HHMM_RE.test(draft.at)) {
    return '开始时间格式必须为 HH:MM';
  }

  const thenErr = validateScheduleTarget(draft.then, devicesByAlias, scenesById, '开始动作');
  if (thenErr) return thenErr;

  if (draft.until) {
    if (!HHMM_RE.test(draft.until.at)) {
      return '结束时间格式必须为 HH:MM';
    }
    if (draft.until.at === draft.at) {
      return '结束时间不能与开始时间相同';
    }
    const untilErr = validateScheduleTarget(
      draft.until.then,
      devicesByAlias,
      scenesById,
      '结束动作',
    );
    if (untilErr) return untilErr;
  }

  return null;
}

export function isCrossMidnight(at: string, untilAt: string): boolean {
  return HHMM_RE.test(at) && HHMM_RE.test(untilAt) && untilAt < at;
}

export function formatScheduleDays(days: number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return '每天';
  if (sorted.length === 5 && sorted.every((d, i) => d === i + 1)) return '工作日';
  if (sorted.length === 2 && sorted[0] === 6 && sorted[1] === 7) return '周末';
  const labels = sorted.map((d) => WEEKDAYS.find((w) => w.day === d)?.label ?? `${d}`);
  return labels.join('、');
}

export function formatScheduleTarget(
  target: ScheduleTarget,
  devicesByAlias: Record<string, Device>,
  scenesById: Record<string, Scene>,
): string {
  if ('scene' in target) {
    const sc = scenesById[target.scene];
    return `场景：${sc?.name ?? target.scene}`;
  }
  const dev = devicesByAlias[target.device];
  const devName = dev?.name ?? target.device;
  return `${devName} → ${formatActionChinese(target.action, target.params ?? {}, dev?.type)}`;
}

export function scheduleSummary(target: ScheduleTarget, devices: Record<string, Device>, scenes: Record<string, Scene>, alias?: string): string {
  if ('scene' in target) return scenes[target.scene]?.name ?? target.scene;
  const device = devices[target.device];
  const action = formatActionChinese(target.action, target.params, device?.type)
    .replace(/^开启(?: · 亮度)?/, '打开');
  return target.device === alias ? action : (device?.name ?? target.device) + ' ' + action;
}

export function automaticScheduleName(target: ScheduleTarget, devices: Record<string, Device>, scenes: Record<string, Scene>) {
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
  const clip = (text: string, limit: number) => text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
  if ('scene' in target) return clip(normalize(scheduleSummary(target, devices, scenes)), 40);
  const action = normalize(scheduleSummary(target, devices, scenes, target.device));
  const name = normalize(devices[target.device]?.name ?? target.device);
  // The form validates the final length in UTF-16 units.
  const room = 39 - action.length;
  if (room <= 0) return clip(action, 40);
  const chars = [...name];
  const prefix = chars.length > 20 || name.length > room
    ? clip(chars.slice(0, 19).join(''), room - 1) + '…'
    : name;
  return prefix + ' ' + action;
}
