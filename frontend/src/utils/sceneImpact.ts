import type { Device, SceneAction } from '@/api/types';

export function sceneImpact(item: SceneAction, device: Device | undefined, ready: boolean) {
  if (!device || !ready || device.pending || !device.actions.includes(item.action)) return '无法确认';
  const state = device as unknown as Record<string, unknown>;
  const check: Record<string, unknown> = {};
  const { action, params = {} } = item;
  if (action === 'turn_off' || action === 'turn_on') check.on = action === 'turn_on';
  else if (action === 'toggle' && typeof state.on === 'boolean') return '将改变';
  else if (action === 'set_mode') check.mode = params.mode;
  else if (action === 'set_target_temp') check.target_temp = params.temperature;
  else if (action === 'set_position') check.position = params.position;
  else if (action === 'set_volume') check.volume = params.volume;
  else if (action === 'play' || action === 'pause') {
    const current = state.state;
    if (!current || current === 'unknown' || current === 'unavailable') return '无法确认';
    const playing = current === 'playing' || current === 'buffering';
    if (playing !== (action === 'play')) return '将改变';
    return Object.keys(params).length ? '无法确认' : '已符合';
  }
  for (const key of ['brightness', 'percentage']) {
    if ((action === 'turn_on' || action === 'set_' + key) && key in params) {
      check.on = params[key] !== 0;
      if (params[key]) check[key] = params[key];
    }
  }
  const keys = Object.keys(check);
  if (keys.some(k => state[k] != null && check[k] != null && state[k] !== check[k])) return '将改变';
  if (!keys.length || keys.some(k => state[k] == null || check[k] == null)) return '无法确认';
  // Other parameters (e.g. colour) may still affect a light that's already on.
  if (Object.keys(params).some(k => !(k in check) && k !== 'temperature' &&
      !(['brightness', 'percentage'].includes(k) && params[k] === 0))) return '无法确认';
  return '已符合';
}
