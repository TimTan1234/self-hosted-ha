import { ApiHttpError } from '@/api/http';
import type {
  AssistantActionDone,
  AssistantPendingStatus,
  AssistantSuggestion,
  Device,
  Scene,
  SceneAction,
  SceneAutoConfig,
  ScheduleTarget,
} from '@/api/types';
import { formatScheduleDays, formatScheduleTarget } from './actionSchema';
import { formatActionChinese } from './deviceMeta';
import { failureDetail } from './actionResult';
import { formatSceneAutoSummary } from './sceneAuto';

export const ASSISTANT_VOICE_MAX_BYTES = 5 * 1024 * 1024;
export const ASSISTANT_VOICE_MAX_SECONDS = 60;
export const ASSISTANT_VOICE_MIN_MS = 350;

const UNAVAILABLE_CODES = new Set([
  'assistant_auth',
  'assistant_upstream',
  'assistant_timeout',
  'assistant_unreachable',
  'assistant_model',
  'assistant_bad_response',
  'assistant_empty',
]);

export function formatAssistantError(err: unknown): string {
  if (err && typeof err === 'object') {
    const maybeErr = err as { name?: unknown; status?: unknown; code?: unknown; message?: unknown };
    if (maybeErr.name === 'AbortError' || maybeErr.name === 'TimeoutError') {
      return 'AI 服务暂时不可用，请稍后再试';
    }
    const status =
      typeof maybeErr.status === 'number'
        ? maybeErr.status
        : err instanceof ApiHttpError
          ? err.status
          : undefined;
    const code =
      typeof maybeErr.code === 'string'
        ? maybeErr.code
        : err instanceof ApiHttpError
          ? err.code
          : undefined;

    if (code === 'assistant_quota' || (status === 429 && code !== 'assistant_busy' && code !== 'assistant_rate_limited')) {
      return '今日 AI 次数已用完';
    }
    if (code === 'assistant_rate_limited') {
      return 'AI 请求过于频繁，请稍后再试';
    }
    if (code === 'assistant_busy' && status === 429) {
      return '当前语音请求过多，请稍后再试';
    }
    if (code === 'assistant_busy' || (status === 409 && code !== 'assistant_stale')) {
      return '上一条请求仍在处理中，请稍候';
    }
    if (code === 'assistant_stale') {
      return '目标场景或定时已被修改，请重新向管家发起';
    }
    if (code === 'assistant_pending_expired' || status === 410) {
      return '该待确认操作已过期，请重新向管家发起';
    }
    if (code === 'assistant_pending_not_found') {
      return '该待确认操作已处理或已过期';
    }
    if (code === 'assistant_disabled' || status === 503) {
      return 'AI 管家未启用';
    }
    if (status === 502 || status === 504 || (code && UNAVAILABLE_CODES.has(code))) {
      return 'AI 服务暂时不可用，请稍后再试';
    }
    if (code === 'assistant_audio_too_large' || status === 413) {
      return '录音超过 5 MB 上限，请缩短说话时间';
    }
    if (code === 'assistant_bad_audio' || status === 415) {
      return '不支持当前录音格式，请更换浏览器重试';
    }
    if (code === 'assistant_upload_timeout' || status === 408) {
      return '语音上传超时，请检查网络后重试';
    }
    if (code === 'assistant_blocked') {
      return '请求被安全策略拦截，请换个说法重试';
    }
    if (code === 'assistant_no_public_url') {
      return '后端未配置 HUB_PUBLIC_URL，无法在音箱播报';
    }
    if (code === 'assistant_bad_target') {
      return '所选音箱设备不可用，请在设置中重新选择';
    }
    if (typeof maybeErr.message === 'string' && maybeErr.message) {
      return maybeErr.message;
    }
  }
  return '操作失败，请稍后重试';
}

export function formatActionDoneLabel(
  item: AssistantActionDone,
  devicesByAlias: Record<string, Device>,
): string {
  if (item.scene) {
    const label = item.name || item.scene;
    return item.ok ? `场景 ${label}` : `${label}，${failureDetail(item.message, devicesByAlias, item.message)}`;
  }
  const alias = item.alias ?? '';
  const dev = alias ? devicesByAlias[alias] : undefined;
  const devName = dev?.name ?? (alias || '设备');
  const action = item.action ?? '';
  const params = item.params ?? {};

  if (!item.ok) {
    return `${devName}，${failureDetail(item.message, devicesByAlias, item.message)}`;
  }
  return `${devName} ${formatActionChinese(action, params, dev?.type)}`;
}

const PENDING_STATUS_LABELS: Record<AssistantPendingStatus, string> = {
  pending: '待确认',
  executing: '执行中…',
  confirmed: '已执行',
  rejected: '已取消',
  expired: '已过期',
  failed: '没有执行成功',
  interrupted: '已中断',
};

export function formatPendingStatusLabel(status: AssistantPendingStatus): string {
  return PENDING_STATUS_LABELS[status] ?? status;
}

export function getPendingRemainingMs(expiresAt: string, nowMs: number = Date.now()): number {
  const ts = Date.parse(expiresAt);
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, ts - nowMs);
}

export function formatRemainingTtl(remainingMs: number): string {
  if (remainingMs <= 0) return '已过期';
  const totalSec = Math.ceil(remainingMs / 1000);
  return remainingMs < 60000 ? `还有 ${totalSec} 秒` : `还有 ${Math.floor(totalSec / 60)} 分钟`;
}


export function formatSuggestionSummary(
  suggestion: AssistantSuggestion,
  devicesByAlias: Record<string, Device>,
  scenesById: Record<string, Scene>,
): string {
  const payload = suggestion.payload ?? {};
  if (suggestion.kind === 'schedule') {
    const days = Array.isArray(payload.days)
      ? payload.days.filter((d): d is number => typeof d === 'number')
      : [];
    const at = typeof payload.at === 'string' ? payload.at : '';
    const thenTarget = payload.then as ScheduleTarget | undefined;
    const until = payload.until as { at?: string; then?: ScheduleTarget } | undefined;
    const parts: string[] = [];
    if (days.length) parts.push(formatScheduleDays(days));
    if (at) parts.push(at);
    if (thenTarget && typeof thenTarget === 'object') {
      parts.push(formatScheduleTarget(thenTarget, devicesByAlias, scenesById));
    }
    if (until?.at && until.then) {
      parts.push(`到 ${until.at} ${formatScheduleTarget(until.then, devicesByAlias, scenesById)}`);
    }
    return parts.join(' · ') || String(payload.name ?? suggestion.title);
  }

  const actionsRaw = Array.isArray(payload.actions) ? (payload.actions as SceneAction[]) : [];
  const actionsText = actionsRaw
    .map((act) => {
      const dev = devicesByAlias[act.device];
      return `${dev?.name ?? act.device} → ${formatActionChinese(act.action, act.params ?? {}, dev?.type)}`;
    })
    .join('；');

  if (payload.auto && typeof payload.auto === 'object') {
    const autoText = formatSceneAutoSummary(payload.auto as SceneAutoConfig, devicesByAlias);
    return actionsText ? `触发：${autoText}\n动作：${actionsText}` : `触发：${autoText}`;
  }
  return actionsText || String(payload.name ?? suggestion.title);
}

export function inputMode(text: string, recording: boolean, live: boolean) {
  if (recording) return 'recording';
  if (live) return 'live';
  return text.trim() ? 'text' : 'idle';
}
