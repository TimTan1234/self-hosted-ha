import type { MediaPlayerDevice } from '@/api/types';

const states = new Map([
  ['playing', '播放中'], ['paused', '已暂停'], ['buffering', '缓冲中'],
  ['idle', '空闲'], ['on', '已开启'], ['off', '已关闭'], ['standby', '待机'],
]);

export function mediaStatus(device: MediaPlayerDevice, fallback = '播放状态待确认') {
  return states.get(device.state ?? '') ?? fallback;
}

export function mediaVolume(device: MediaPlayerDevice): number | null {
  const { volume } = device;
  return typeof volume === 'number' && volume >= 0 && volume <= 100 ? Math.round(volume) : null;
}

export function playback(device: MediaPlayerDevice) {
  const { actions, state } = device;
  if (!state || !['playing', 'paused', 'idle', 'on', 'buffering'].includes(state)) return null;
  const pause = state === 'playing' || state === 'buffering';
  const action = pause ? 'pause' : 'play';
  const explicit = actions.includes('pause') || actions.includes('play');
  if (!actions.includes(action) && (explicit || !actions.includes('play_pause'))) return null;
  return { action: explicit ? action : 'play_pause', label: pause ? '暂停' : '播放', pause };
}
