import type { Device, EVChargerDevice, VehicleDevice } from '@/api/types';

export function garagePair(devices: Device[]) {
  const charger = devices.find((d): d is EVChargerDevice => d.type === 'ev_charger');
  const vehicle = devices.find((d): d is VehicleDevice => d.type === 'vehicle');
  return charger || vehicle ? { charger, vehicle } : undefined;
}

export const garageLabels = {
  unplugged: '未插枪', plugged: '已插枪', charging: '充电中', paused: '暂停',
  finished: '完成', fault: '故障', offline: '离线',
};
type GarageState = keyof typeof garageLabels;

export function garageState(charger: EVChargerDevice, offline = false): GarageState {
  if (offline || !charger.available) return 'offline';
  if (charger.faults?.length) return 'fault';
  switch (charger.status) {
    case 'idle': case 'available': case 'unplugged': case 'charger_free': return 'unplugged';
    case 'plugged_in': case 'waiting': case 'stopped': case 'charger_insert': case 'charger_wait': return 'plugged';
    case 'charging': case 'charger_charging': return 'charging';
    case 'paused': case 'charger_pause': return 'paused';
    case 'completed': case 'finished': case 'charger_end': return 'finished';
    case 'fault': case 'error': case 'charger_fault': case 'charger_free_fault': return 'fault';
    default: return 'offline';
  }
}

export function garageCommand(charger: EVChargerDevice, offline = false) {
  const state = garageState(charger, offline);
  if (state === 'offline' || state === 'unplugged') return;
  if (state === 'fault' && !((charger.power_kw ?? 0) > 0 || (charger.current_a ?? 0) > 0)) return;
  const action = state === 'charging' || state === 'fault' ? 'stop' : 'start';
  if (charger.actions.includes(action)) return action;
}

export function delayMinutes(time: string, now = new Date()) {
  const [hours, minutes] = time.split(':').map(Number);
  const delta = hours * 60 + minutes - now.getHours() * 60 - now.getMinutes();
  return delta > 0 ? delta : delta + 1440;
}

export function garageScene(charger?: EVChargerDevice, vehicle?: VehicleDevice, offline = false, vehicleOffline = !vehicle?.available) {
  const state = charger ? garageState(charger, offline) : 'offline';
  const last = charger && state === 'offline' ? garageState({ ...charger, available: true }) : state;
  const tone = state === 'charging' ? 'ok' : state === 'paused' ? 'half' : state === 'fault' ? 'danger' : 'idle';
  const fraction = (n?: number | null) => n == null ? null : Math.max(0, Math.min(n / 100, 1));
  return {
    wired: charger?.status !== 'charger_free_fault' && last !== 'unplugged' && last !== 'offline', tone, dim: state === 'offline',
    level: fraction(vehicle?.soc), target: vehicleOffline ? null : fraction(vehicle?.target_soc), flow: state === 'charging',
  } as const;
}

export function supportsSpatial(canvas = document.createElement('canvas')) {
  const gl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (!gl) return false;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const supported = !info || !/swiftshader|llvmpipe|software|basic render/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return supported;
}
