import type {
  BinarySensorDevice,
  ClimateDevice,
  Device,
  EventDevice,
  SceneAutoBetween,
  SceneAutoConfig,
  SceneAutoDeviceCondition,
  SceneAutoTrigger,
  SensorDevice,
} from '@/api/types';
import { formatScheduleDays, HHMM_RE } from './actionSchema';
import { formatChargerStatus, formatEventType, formatHvacMode } from './deviceMeta';

export const MAX_AUTO_TRIGGERS = 10;
export const MAX_AUTO_DEVICE_CONDITIONS = 5;
export const MAX_AUTO_NUMBER = 1e12;

export const AUTO_PRIMARY_KEYS: Record<string, string> = {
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

export interface TriggerStateOption {
  value: boolean | string;
  label: string;
}

export interface TriggerFieldOption {
  attr: string | null;
  fieldKey: string;
  label: string;
  valueKind: 'bool' | 'num' | 'str';
  unit?: string;
  stateOptions?: TriggerStateOption[];
}

export interface ParsedSceneErrors {
  rawSummary: string;
  general: string[];
  actions: Record<number, string>;
  triggers: Record<number, string>;
  deviceConditions: Record<number, string>;
  triggersGeneral: string;
  between: string;
  days: string;
  cooldown: string;
}

export function emptyParsedSceneErrors(): ParsedSceneErrors {
  return {
    rawSummary: '',
    general: [],
    actions: {},
    triggers: {},
    deviceConditions: {},
    triggersGeneral: '',
    between: '',
    days: '',
    cooldown: '',
  };
}

function binarySensorStateOptions(deviceClass: string | null | undefined): TriggerStateOption[] {
  const dc = deviceClass ?? '';
  if (dc === 'motion' || dc === 'occupancy' || dc === 'presence') {
    return [
      { value: false, label: '无人' },
      { value: true, label: '有人' },
    ];
  }
  if (dc === 'door' || dc === 'window' || dc === 'garage_door' || dc === 'opening') {
    return [
      { value: true, label: '打开' },
      { value: false, label: '关闭' },
    ];
  }
  if (dc === 'moisture') {
    return [
      { value: true, label: '有水' },
      { value: false, label: '干燥' },
    ];
  }
  if (dc === 'smoke' || dc === 'gas' || dc === 'problem') {
    return [
      { value: true, label: '告警' },
      { value: false, label: '正常' },
    ];
  }
  return [
    { value: true, label: '触发' },
    { value: false, label: '正常' },
  ];
}

export function getTriggerFieldsForDevice(device: Device | undefined): TriggerFieldOption[] {
  if (!device) {
    return [
      {
        attr: null,
        fieldKey: 'on',
        label: '状态',
        valueKind: 'bool',
        stateOptions: [
          { value: true, label: '开' },
          { value: false, label: '关' },
        ],
      },
    ];
  }

  switch (device.type) {
    case 'binary_sensor': {
      const b = device as BinarySensorDevice;
      return [
        {
          attr: null,
          fieldKey: 'active',
          label: '感应状态',
          valueKind: 'bool',
          stateOptions: binarySensorStateOptions(b.occupied != null ? 'occupancy' : b.device_class),
        },
      ];
    }
    case 'switch':
      return [
        {
          attr: null,
          fieldKey: 'on',
          label: '开关状态',
          valueKind: 'bool',
          stateOptions: [
            { value: true, label: '开' },
            { value: false, label: '关' },
          ],
        },
      ];
    case 'light':
      return [
        {
          attr: null,
          fieldKey: 'on',
          label: '开关状态',
          valueKind: 'bool',
          stateOptions: [
            { value: true, label: '开' },
            { value: false, label: '关' },
          ],
        },
        { attr: 'brightness', fieldKey: 'brightness', label: '亮度', valueKind: 'num', unit: '%' },
        { attr: 'color_temp_k', fieldKey: 'color_temp_k', label: '色温', valueKind: 'num', unit: 'K' },
      ];
    case 'fan':
      return [
        {
          attr: null,
          fieldKey: 'on',
          label: '开关状态',
          valueKind: 'bool',
          stateOptions: [
            { value: true, label: '开' },
            { value: false, label: '关' },
          ],
        },
        { attr: 'percentage', fieldKey: 'percentage', label: '风速', valueKind: 'num', unit: '%' },
        {
          attr: 'oscillating',
          fieldKey: 'oscillating',
          label: '摇头',
          valueKind: 'bool',
          stateOptions: [
            { value: true, label: '开启' },
            { value: false, label: '关闭' },
          ],
        },
      ];
    case 'sensor': {
      const s = device as SensorDevice;
      if (s.available && typeof s.value === 'string') {
        return [
          {
            attr: null,
            fieldKey: 'value',
            label: '状态文本',
            valueKind: 'str',
          },
        ];
      }
      return [
        {
          attr: null,
          fieldKey: 'value',
          label: '传感器数值',
          valueKind: 'num',
          unit: s.unit ?? '',
        },
      ];
    }
    case 'climate': {
      const c = device as ClimateDevice;
      const modes = c.modes.length ? c.modes : ['off', 'cool', 'heat', 'auto'];
      return [
        {
          attr: null,
          fieldKey: 'mode',
          label: '运行模式',
          valueKind: 'str',
          stateOptions: modes.map((m) => ({ value: m, label: formatHvacMode(m) })),
        },
        { attr: 'current_temp', fieldKey: 'current_temp', label: '当前温度', valueKind: 'num', unit: '°C' },
        { attr: 'target_temp', fieldKey: 'target_temp', label: '目标温度', valueKind: 'num', unit: '°C' },
      ];
    }
    case 'cover':
      return [
        {
          attr: null,
          fieldKey: 'state',
          label: '窗帘状态',
          valueKind: 'str',
          stateOptions: [
            { value: 'open', label: '打开' },
            { value: 'closed', label: '关闭' },
            { value: 'opening', label: '打开中' },
            { value: 'closing', label: '关闭中' },
          ],
        },
        { attr: 'position', fieldKey: 'position', label: '开合度', valueKind: 'num', unit: '%' },
      ];
    case 'ev_charger':
      return [
        {
          attr: null,
          fieldKey: 'status',
          label: '充电桩状态',
          valueKind: 'str',
          stateOptions: ['idle', 'plugged_in', 'waiting', 'charging', 'paused', 'finished', 'stopped', 'fault'].map(
            (st) => ({ value: st, label: formatChargerStatus(st) }),
          ),
        },
        { attr: 'power_kw', fieldKey: 'power_kw', label: '充电功率', valueKind: 'num', unit: 'kW' },
        { attr: 'current_a', fieldKey: 'current_a', label: '充电电流', valueKind: 'num', unit: 'A' },
        { attr: 'session_energy_kwh', fieldKey: 'session_energy_kwh', label: '本次电量', valueKind: 'num', unit: 'kWh' },
      ];
    case 'vehicle':
      return [
        { attr: null, fieldKey: 'soc', label: '车辆电量', valueKind: 'num', unit: '%' },
        { attr: 'range_km', fieldKey: 'range_km', label: '续航里程', valueKind: 'num', unit: 'km' },
        {
          attr: 'charging',
          fieldKey: 'charging',
          label: '充电状态',
          valueKind: 'bool',
          stateOptions: [
            { value: true, label: '充电中' },
            { value: false, label: '未充电' },
          ],
        },
      ];
    case 'media_player':
      return [
        {
          attr: null,
          fieldKey: 'state',
          label: '播放状态',
          valueKind: 'str',
          stateOptions: [
            { value: 'playing', label: '播放中' },
            { value: 'paused', label: '已暂停' },
            { value: 'idle', label: '空闲' },
            { value: 'off', label: '关闭' },
          ],
        },
        { attr: 'volume', fieldKey: 'volume', label: '音量', valueKind: 'num', unit: '%' },
        {
          attr: 'playing',
          fieldKey: 'playing',
          label: '是否播放',
          valueKind: 'bool',
          stateOptions: [
            { value: true, label: '是' },
            { value: false, label: '否' },
          ],
        },
      ];
    case 'camera':
      return [
        {
          attr: null,
          fieldKey: 'streaming',
          label: '串流状态',
          valueKind: 'bool',
          stateOptions: [
            { value: true, label: '串流中' },
            { value: false, label: '未串流' },
          ],
        },
      ];
    default:
      return [
        {
          attr: null,
          fieldKey: AUTO_PRIMARY_KEYS[device.type] ?? 'state',
          label: '状态',
          valueKind: 'str',
        },
      ];
  }
}

export function resolveFieldForLeg(
  device: Device | undefined,
  attr: string | null | undefined,
): TriggerFieldOption {
  const fields = getTriggerFieldsForDevice(device);
  const normalized = attr || null;
  return (
    fields.find((f) => f.attr === normalized || (normalized !== null && f.fieldKey === normalized)) ??
    fields[0]!
  );
}

export function pickDefaultTriggerDevice(devices: Device[]): Device | undefined {
  return (
    devices.find((d) => d.type === 'binary_sensor') ??
    devices.find((d) => d.type === 'sensor') ??
    devices[0]
  );
}

export function makeDefaultAutoTrigger(
  device: Device | undefined,
  attr: string | null = null,
  withFor = true,
): SceneAutoTrigger {
  const alias = device?.alias ?? '';
  if (device?.type === 'event') {
    const ev = device as EventDevice;
    return {
      device: alias,
      kind: 'event',
      event_type: ev.event_types.length === 1 ? ev.event_types[0]! : null,
    };
  }
  const field = resolveFieldForLeg(device, attr);
  if (field.valueKind === 'num') {
    let defaultVal = 30;
    if (field.fieldKey === 'brightness' || field.fieldKey === 'percentage' || field.fieldKey === 'position') {
      defaultVal = 50;
    } else if (field.fieldKey === 'soc') {
      defaultVal = 80;
    } else if (field.fieldKey === 'color_temp_k') {
      defaultVal = 4000;
    } else if (device?.type === 'sensor') {
      const s = device as SensorDevice;
      if (typeof s.value === 'number' && Number.isFinite(s.value)) {
        defaultVal = s.value;
      }
    }
    return {
      device: alias,
      kind: 'above',
      value: defaultVal,
      ...(field.attr ? { attr: field.attr } : {}),
      ...(withFor ? { for_minutes: 0 } : {}),
    };
  }

  const firstOpt = field.stateOptions?.[0];
  const defaultTo = firstOpt ? firstOpt.value : field.valueKind === 'bool' ? true : 'on';
  return {
    device: alias,
    kind: 'state',
    to: defaultTo,
    ...(field.attr ? { attr: field.attr } : {}),
    ...(withFor ? { for_minutes: 0 } : {}),
  };
}

export function makeDefaultDeviceCondition(
  device: Device | undefined,
  attr: string | null = null,
): SceneAutoDeviceCondition {
  const trig = makeDefaultAutoTrigger(device, attr, false);
  if (trig.kind === 'event') {
    return {
      device: trig.device,
      kind: 'state',
      to: true,
    };
  }
  if (trig.kind === 'state') {
    return {
      device: trig.device,
      kind: 'state',
      to: trig.to,
      ...(trig.attr ? { attr: trig.attr } : {}),
    };
  }
  return {
    device: trig.device,
    kind: trig.kind,
    value: trig.value,
    ...(trig.attr ? { attr: trig.attr } : {}),
  };
}

export function isCrossMidnightWindow(between: SceneAutoBetween | null | undefined): boolean {
  if (!between) return false;
  return HHMM_RE.test(between.from) && HHMM_RE.test(between.to) && between.to < between.from;
}

export function validateSceneAutoDraft(
  auto: SceneAutoConfig,
  devicesByAlias: Record<string, Device>,
): ParsedSceneErrors {
  const parsed = emptyParsedSceneErrors();

  if (!auto.triggers.length || auto.triggers.length > MAX_AUTO_TRIGGERS) {
    parsed.triggersGeneral = `请添加 1–${MAX_AUTO_TRIGGERS} 条触发条件`;
  }

  auto.triggers.forEach((t, idx) => {
    const dev = devicesByAlias[t.device];
    if (!t.device || !dev) {
      parsed.triggers[idx] = '请选择有效的触发设备';
      return;
    }
    if (t.kind === 'event') {
      if (dev.type !== 'event') {
        parsed.triggers[idx] = '只有无线按钮支持按钮事件触发';
      }
      return;
    }
    const field = resolveFieldForLeg(dev, t.attr);
    if (t.kind === 'state') {
      if (field.valueKind === 'num') {
        parsed.triggers[idx] = '数值字段请使用高于或低于条件';
        return;
      }
      if (t.to === undefined || t.to === null || t.to === '') {
        parsed.triggers[idx] = '请选择或输入目标状态';
        return;
      }
    } else {
      if (field.valueKind !== 'num') {
        parsed.triggers[idx] = '该字段不是数值，请使用状态等于';
        return;
      }
      if (typeof t.value !== 'number' || !Number.isFinite(t.value) || Math.abs(t.value) > MAX_AUTO_NUMBER) {
        parsed.triggers[idx] = '请输入有效的触发数值';
        return;
      }
    }
    const fm = t.for_minutes ?? 0;
    if (typeof fm !== 'number' || !Number.isFinite(fm) || fm < 0 || fm > 1440) {
      parsed.triggers[idx] = '持续时间须在 0–1440 分钟之间';
    }
  });

  const cond = auto.conditions;
  if (cond?.between) {
    if (!HHMM_RE.test(cond.between.from) || !HHMM_RE.test(cond.between.to)) {
      parsed.between = '限制时段格式必须为 HH:MM';
    } else if (cond.between.from === cond.between.to) {
      parsed.between = '限制时段的开始与结束时间不能相同';
    }
  }

  if (cond?.days !== undefined && cond?.days !== null) {
    const uniq = new Set(cond.days);
    if (
      cond.days.length === 0 ||
      uniq.size !== cond.days.length ||
      cond.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
    ) {
      parsed.days = '请至少选择一个星期';
    }
  }

  if (cond?.devices) {
    if (cond.devices.length > MAX_AUTO_DEVICE_CONDITIONS) {
      parsed.general.push(`限制条件中的其他设备最多 ${MAX_AUTO_DEVICE_CONDITIONS} 条`);
    }
    cond.devices.forEach((d, idx) => {
      const dev = devicesByAlias[d.device];
      if (!d.device || !dev) {
        parsed.deviceConditions[idx] = '请选择有效的设备';
        return;
      }
      const field = resolveFieldForLeg(dev, d.attr);
      if (d.kind === 'state') {
        if (field.valueKind === 'num') {
          parsed.deviceConditions[idx] = '数值字段请使用高于或低于条件';
        } else if (d.to === undefined || d.to === null || d.to === '') {
          parsed.deviceConditions[idx] = '请选择或输入目标状态';
        }
      } else if (field.valueKind !== 'num') {
        parsed.deviceConditions[idx] = '该字段不是数值，请使用状态等于';
      } else if (
        typeof d.value !== 'number' ||
        !Number.isFinite(d.value) ||
        Math.abs(d.value) > MAX_AUTO_NUMBER
      ) {
        parsed.deviceConditions[idx] = '请输入有效的限制数值';
      }
    });
  }

  const cd = auto.cooldown_minutes ?? 5;
  if (typeof cd !== 'number' || !Number.isFinite(cd) || cd < 0 || cd > 1440) {
    parsed.cooldown = '冷却时间须在 0–1440 分钟之间';
  }

  const allMsgs = [
    ...parsed.general,
    parsed.triggersGeneral,
    ...Object.values(parsed.triggers),
    parsed.between,
    parsed.days,
    ...Object.values(parsed.deviceConditions),
    parsed.cooldown,
  ].filter(Boolean);
  parsed.rawSummary = allMsgs.join('；');
  return parsed;
}

export function hasParsedSceneErrors(parsed: ParsedSceneErrors): boolean {
  return (
    parsed.general.length > 0 ||
    Boolean(parsed.triggersGeneral) ||
    Boolean(parsed.between) ||
    Boolean(parsed.days) ||
    Boolean(parsed.cooldown) ||
    Object.keys(parsed.actions).length > 0 ||
    Object.keys(parsed.triggers).length > 0 ||
    Object.keys(parsed.deviceConditions).length > 0
  );
}

function routeErrorSegment(segment: string, out: ParsedSceneErrors): void {
  const actMatch = /^actions\[(\d+)\]:\s*(.+)$/.exec(segment);
  if (actMatch) {
    out.actions[Number(actMatch[1])] = segment;
    return;
  }
  const trigMatch = /^auto\.triggers\[(\d+)\]:\s*(.+)$/.exec(segment);
  if (trigMatch) {
    out.triggers[Number(trigMatch[1])] = trigMatch[2]!.trim();
    return;
  }
  if (segment.startsWith('auto.triggers:')) {
    out.triggersGeneral = segment.slice('auto.triggers:'.length).trim() || segment;
    return;
  }
  const devCondMatch = /^auto\.conditions\.devices\[(\d+)\]:\s*(.+)$/.exec(segment);
  if (devCondMatch) {
    out.deviceConditions[Number(devCondMatch[1])] = devCondMatch[2]!.trim();
    return;
  }
  if (segment.startsWith('auto.conditions.between')) {
    out.between = segment.replace(/^auto\.conditions\.between(?:\.(?:from|to))?:\s*/, '').trim() || segment;
    return;
  }
  if (segment.startsWith('auto.conditions.days')) {
    out.days = segment.replace(/^auto\.conditions\.days:\s*/, '').trim() || segment;
    return;
  }
  if (segment.startsWith('auto.cooldown_minutes')) {
    out.cooldown = segment.replace(/^auto\.cooldown_minutes:\s*/, '').trim() || segment;
    return;
  }
  out.general.push(segment);
}

export function parseSceneValidationErrors(detail: unknown): ParsedSceneErrors {
  const out = emptyParsedSceneErrors();

  if (typeof detail === 'string') {
    out.rawSummary = detail;
    for (const part of detail.split(/;\s*/).map((s) => s.trim()).filter(Boolean)) {
      routeErrorSegment(part, out);
    }
    return out;
  }

  if (Array.isArray(detail)) {
    const parts: string[] = [];
    for (const item of detail) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { loc?: unknown; msg?: unknown };
      const msg = typeof obj.msg === 'string' ? obj.msg : '';
      if (!msg) continue;
      const locArr = Array.isArray(obj.loc)
        ? obj.loc.filter((seg) => seg !== 'body')
        : [];
      let path = '';
      for (const seg of locArr) {
        if (typeof seg === 'number') {
          path += `[${seg}]`;
        } else if (typeof seg === 'string') {
          path += path ? `.${seg}` : seg;
        }
      }
      const combined = path ? `${path}: ${msg}` : msg;
      parts.push(combined);
      routeErrorSegment(combined, out);
    }
    out.rawSummary = parts.join('；');
    return out;
  }

  if (detail && typeof detail === 'object') {
    const msg = (detail as { message?: unknown }).message;
    if (typeof msg === 'string' && msg) {
      out.rawSummary = msg;
      out.general.push(msg);
    }
  }
  return out;
}

export function formatAutoLegChinese(
  leg: SceneAutoTrigger | SceneAutoDeviceCondition,
  devicesByAlias: Record<string, Device>,
): string {
  const dev = devicesByAlias[leg.device];
  const devName = dev?.name ?? leg.device;
  if (leg.kind === 'event') {
    const parentDev = dev?.parent ? devicesByAlias[dev.parent] : undefined;
    const baseName = parentDev?.name ?? devName;
    if (leg.event_type) {
      return `${baseName} ${formatEventType(leg.event_type)}时`;
    }
    return `${baseName} 按下时`;
  }
  const field = resolveFieldForLeg(dev, leg.attr);
  const showField = Boolean(leg.attr) || (dev?.type !== 'binary_sensor' && dev?.type !== 'sensor' && dev?.type !== 'switch' && dev?.type !== 'light' && dev?.type !== 'fan');
  const subject = showField ? `${devName}${field.label}` : devName;

  let clause = '';
  if (leg.kind === 'state') {
    const matchedOpt = field.stateOptions?.find((o) => o.value === leg.to);
    const valLabel = matchedOpt
      ? matchedOpt.label
      : leg.to === true
        ? '开'
        : leg.to === false
          ? '关'
          : String(leg.to);
    if (dev?.type === 'binary_sensor' && !leg.attr && matchedOpt) {
      clause = `${devName}${valLabel}`;
    } else if (!leg.attr && (dev?.type === 'switch' || dev?.type === 'light' || dev?.type === 'fan')) {
      clause = `${devName}${leg.to === true ? '开启' : '关闭'}`;
    } else {
      clause = `${subject} = ${valLabel}`;
    }
  } else {
    const op = leg.kind === 'above' ? '>' : '<';
    const unit = field.unit ?? '';
    clause = `${subject} ${op} ${leg.value}${unit}`;
  }

  const fm = 'for_minutes' in leg ? leg.for_minutes : undefined;
  if (typeof fm === 'number' && fm > 0) {
    clause += ` ${fm} 分钟`;
  }
  return clause;
}

export function formatSceneAutoSummary(
  auto: SceneAutoConfig,
  devicesByAlias: Record<string, Device>,
): string {
  const trigText =
    auto.triggers.map((t) => formatAutoLegChinese(t, devicesByAlias)).join(' 或 ') || '未设置条件';

  const extras: string[] = [];
  if (auto.conditions?.between) {
    extras.push(`${auto.conditions.between.from}–${auto.conditions.between.to}`);
  }
  if (auto.conditions?.days && auto.conditions.days.length > 0 && auto.conditions.days.length < 7) {
    extras.push(formatScheduleDays(auto.conditions.days));
  }
  if (auto.conditions?.devices && auto.conditions.devices.length > 0) {
    extras.push(
      auto.conditions.devices.map((d) => formatAutoLegChinese(d, devicesByAlias)).join(' 且 '),
    );
  }

  return extras.length ? `${trigText}（限 ${extras.join(' · ')}）` : trigText;
}
