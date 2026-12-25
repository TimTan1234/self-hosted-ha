import { clearToken, getToken, notifyUnauthorized } from './auth';
import type {
  ActionResult,
  ActivityItem,
  AdminMetrics,
  AssistantAcceptSuggestionResponse,
  AssistantChatResponse,
  AssistantPendingConfirmResponse,
  AssistantPendingItem,
  AssistantPendingRejectResponse,
  AssistantStatus,
  AssistantSuggestion,
  AssistantVoiceResponse,
  AutomationRule,
  AutomationRunResponse,
  Device,
  DeviceEntitiesResponse,
  DeviceTokenInfo,
  TerminalProfile,
  DiscoveryAddPayload,
  DiscoveryResponse,
  DisplayAs,
  HealthResponse,
  History,
  IssuedDeviceToken,
  KioskLayout,
  KioskLayoutPayload,
  Room,
  Scene,
  SceneRunResponse,
  SceneUpsertPayload,
  SensorDevice,
  ScheduleRunResponse,
  ScheduleRunScope,
  ScheduleUpsertPayload,
  WallpaperItem,
  WeeklySchedule,
} from './types';

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly detail?: unknown;

  constructor(status: number, message: string, code?: string, detail?: unknown) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

function extractErrorMessage(parsed: unknown): {
  message?: string;
  code?: string;
  detail?: unknown;
} {
  if (!parsed || typeof parsed !== 'object') {
    return { message: typeof parsed === 'string' && parsed ? parsed : undefined, detail: parsed };
  }
  const obj = parsed as { detail?: unknown; message?: unknown; code?: unknown };
  const rawDetail = 'detail' in obj ? obj.detail : obj;
  const topCode = typeof obj.code === 'string' && obj.code ? obj.code : undefined;

  if (typeof rawDetail === 'string' && rawDetail) {
    return { message: rawDetail, code: topCode, detail: rawDetail };
  }
  if (Array.isArray(rawDetail)) {
    const joined = rawDetail
      .map((item) =>
        item && typeof item === 'object' && typeof (item as { msg?: unknown }).msg === 'string'
          ? (item as { msg: string }).msg
          : '',
      )
      .filter(Boolean)
      .join('；');
    return { message: joined || undefined, code: topCode, detail: rawDetail };
  }
  if (rawDetail && typeof rawDetail === 'object') {
    const msg = (rawDetail as { message?: unknown }).message;
    const detailCode = (rawDetail as { code?: unknown }).code;
    const code = (typeof detailCode === 'string' && detailCode ? detailCode : topCode) || undefined;
    if (typeof msg === 'string' && msg) {
      return { message: msg, code, detail: rawDetail };
    }
    if (code) {
      return {
        message: typeof obj.message === 'string' && obj.message ? obj.message : undefined,
        code,
        detail: rawDetail,
      };
    }
  }
  if (typeof obj.message === 'string' && obj.message) {
    return { message: obj.message, code: topCode, detail: rawDetail };
  }
  return { code: topCode, detail: rawDetail };
}

export interface ApiFetchOptions {
  version?: string;
  powerTicket?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  skipAuth?: boolean;
  tokenOverride?: string;
  suppressUnauthorizedHandler?: boolean;
  allowErrorStatuses?: number[];
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function createRequestSignal(
  timeoutMs: number,
  external?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort(external?.reason);
  };
  if (external) {
    if (external.aborted) {
      controller.abort(external.reason);
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          controller.abort(new DOMException('Request timed out', 'TimeoutError'));
        }, timeoutMs)
      : undefined;
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export async function apiFetch<T>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.version) headers['If-Match'] = '"' + options.version + '"';
  if (options.powerTicket) headers['X-Power-Confirmation'] = options.powerTicket;

  if (!options.skipAuth) {
    const token = options.tokenOverride ?? getToken();
    if (!token) {
      if (!options.suppressUnauthorizedHandler) {
        clearToken();
        notifyUnauthorized();
      }
      throw new ApiHttpError(401, '缺少访问令牌');
    }
    headers.Authorization = `Bearer ${token}`;
  }

  let encodedBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    encodedBody = JSON.stringify(options.body);
  }

  const reqSignal = createRequestSignal(options.timeoutMs ?? 15_000, options.signal);
  try {
    const response = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: encodedBody,
      signal: reqSignal.signal,
    });

    if (response.status === 401) {
      if (!options.suppressUnauthorizedHandler) {
        clearToken();
        notifyUnauthorized();
      }
      throw new ApiHttpError(401, '访问令牌无效或已过期', 'unauthorized');
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    const allowed = options.allowErrorStatuses?.includes(response.status) ?? false;
    if (!response.ok && !allowed) {
      const extracted = extractErrorMessage(parsed);
      throw new ApiHttpError(
        response.status,
        extracted.message || `请求失败 (${response.status})`,
        extracted.code,
        extracted.detail,
      );
    }

    return parsed as T;
  } finally {
    reqSignal.cleanup();
  }
}

export function verifyToken(token: string): Promise<Room[]> {
  return apiFetch<Room[]>('/api/rooms', {
    tokenOverride: token.trim(),
    suppressUnauthorizedHandler: true,
  });
}

export function getHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>('/health', { skipAuth: true });
}

export function getRooms(): Promise<Room[]> {
  return apiFetch<Room[]>('/api/rooms');
}

export function getDevices(): Promise<Record<string, Device>> {
  return apiFetch<Record<string, Device>>('/api/devices');
}

export function getDevice(alias: string): Promise<Device> {
  return apiFetch<Device>(`/api/devices/${encodeURIComponent(alias)}`);
}

export function renameDevice(alias: string, name: string | null): Promise<Device> {
  return apiFetch<Device>(`/api/devices/${encodeURIComponent(alias)}/name`, {
    method: 'PUT',
    body: { name },
  });
}

export function moveDeviceRoom(alias: string, room: string | null): Promise<Device> {
  return apiFetch<Device>(`/api/devices/${encodeURIComponent(alias)}/room`, {
    method: 'PUT',
    body: { room },
  });
}

export function setDeviceDisplay(alias: string, displayAs: DisplayAs | null): Promise<Device> {
  return apiFetch<Device>(`/api/devices/${encodeURIComponent(alias)}/display`, {
    method: 'PUT',
    body: { display_as: displayAs },
  });
}

export function preparePowerOff(alias: string): Promise<{ ticket: string }> {
  return apiFetch(`/api/devices/${encodeURIComponent(alias)}/power-off-confirmation`, { method: 'POST' });
}

export function runDeviceAction(
  alias: string,
  action: string,
  params: Record<string, unknown> = {},
  powerTicket?: string,
): Promise<ActionResult> {
  return apiFetch<ActionResult>(
    `/api/devices/${encodeURIComponent(alias)}/actions/${encodeURIComponent(action)}`,
    {
      method: 'POST',
      body: params,
      powerTicket,
      allowErrorStatuses: [400, 404, 409, 429, 500, 502, 503, 504],
    },
  );
}

export function getDeviceHistory(alias: string, hours = 24, signal?: AbortSignal): Promise<History> {
  return apiFetch<History>(
    `/api/devices/${encodeURIComponent(alias)}/history?hours=${hours}`,
    { signal },
  );
}

export function getScenes(): Promise<Scene[]> {
  return apiFetch<Scene[]>('/api/scenes');
}

export function createScene(body: SceneUpsertPayload): Promise<Scene> {
  return apiFetch<Scene>('/api/scenes', {
    method: 'POST',
    body,
  });
}

export function updateScene(sceneId: string, body: SceneUpsertPayload, version?: string): Promise<Scene> {
  return apiFetch<Scene>(`/api/scenes/${encodeURIComponent(sceneId)}`, {
    version, method: 'PUT',
    body,
  });
}

export function deleteScene(sceneId: string, version?: string): Promise<void> {
  return apiFetch<void>(`/api/scenes/${encodeURIComponent(sceneId)}`, {
    version, method: 'DELETE',
  });
}

export function reorderScenes(ids: string[]): Promise<Scene[]> {
  return apiFetch<Scene[]>('/api/scenes/reorder', {
    method: 'POST',
    body: { ids },
  });
}

export function runScene(sceneId: string, version?: string, rooms?: Record<string, string | null>): Promise<SceneRunResponse> {
  return apiFetch<SceneRunResponse>(
    `/api/scenes/${encodeURIComponent(sceneId)}/run`,
    {
      method: 'POST', version, body: rooms ? { rooms } : undefined,
      allowErrorStatuses: [502],
    },
  );
}

export function getSchedules(): Promise<WeeklySchedule[]> {
  return apiFetch<WeeklySchedule[]>('/api/schedules');
}

export function createSchedule(body: ScheduleUpsertPayload): Promise<WeeklySchedule> {
  return apiFetch<WeeklySchedule>('/api/schedules', {
    method: 'POST',
    body,
  });
}

export function updateSchedule(
  id: string,
  body: ScheduleUpsertPayload,
  version?: string,
): Promise<WeeklySchedule> {
  return apiFetch<WeeklySchedule>(`/api/schedules/${encodeURIComponent(id)}`, {
    version, method: 'PUT',
    body,
  });
}

export function deleteSchedule(id: string, version?: string): Promise<void> {
  return apiFetch<void>(`/api/schedules/${encodeURIComponent(id)}`, {
    version, method: 'DELETE',
  });
}

export function runSchedule(id: string, version?: string, scope?: ScheduleRunScope): Promise<ScheduleRunResponse> {
  return apiFetch<ScheduleRunResponse>(`/api/schedules/${encodeURIComponent(id)}/run`, {
    method: 'POST', version, body: scope,
    allowErrorStatuses: [502],
  });
}

export function getActivity(limit = 50): Promise<ActivityItem[]> {
  return apiFetch<ActivityItem[]>(`/api/activity?limit=${limit}`);
}

export async function getLatestDeviceAction(alias: string): Promise<ActivityItem | null> {
  const [item] = await apiFetch<ActivityItem[]>(`/api/activity?limit=1&device=${encodeURIComponent(alias)}`);
  // Older servers ignore the filter. Never attribute another device's command.
  return item?.alias === alias && item.kind === 'action' ? item : null;
}

export function getAutomations(): Promise<AutomationRule[]> {
  return apiFetch<AutomationRule[]>('/api/automations');
}

export function enableAutomation(name: string): Promise<AutomationRule> {
  return apiFetch<AutomationRule>(`/api/automations/${encodeURIComponent(name)}/enable`, {
    method: 'POST',
  });
}

export function disableAutomation(name: string): Promise<AutomationRule> {
  return apiFetch<AutomationRule>(`/api/automations/${encodeURIComponent(name)}/disable`, {
    method: 'POST',
  });
}

export function runAutomation(name: string): Promise<AutomationRunResponse> {
  return apiFetch<AutomationRunResponse>(`/api/automations/${encodeURIComponent(name)}/run`, {
    method: 'POST',
    allowErrorStatuses: [500],
  });
}

export function getMe(): Promise<TerminalProfile> {
  return apiFetch<TerminalProfile>('/api/me');
}

export function getDeviceTokens(): Promise<DeviceTokenInfo[]> {
  return apiFetch<DeviceTokenInfo[]>('/api/tokens');
}

export function createDeviceToken(name: string, person?: string): Promise<IssuedDeviceToken> {
  return apiFetch<IssuedDeviceToken>('/api/tokens', {
    method: 'POST',
    body: { name, person: person || undefined },
  });
}

export function setTokenPerson(id: number, person: string | null): Promise<DeviceTokenInfo> {
  return apiFetch<DeviceTokenInfo>('/api/tokens/' + id, { method: 'PATCH', body: { person } });
}

export function revokeDeviceToken(id: number): Promise<void> {
  return apiFetch<void>(`/api/tokens/${id}`, {
    method: 'DELETE',
  });
}

export function getAdminMetrics(): Promise<AdminMetrics> {
  return apiFetch<AdminMetrics>('/api/metrics');
}

export function getKioskLayout(room: string): Promise<KioskLayout> {
  return apiFetch<KioskLayout>(`/api/kiosk/${encodeURIComponent(room)}`);
}

export function putKioskLayout(room: string, body: KioskLayoutPayload): Promise<KioskLayout> {
  return apiFetch<KioskLayout>(`/api/kiosk/${encodeURIComponent(room)}`, {
    method: 'PUT',
    body,
  });
}

export function resetKioskLayout(room: string): Promise<KioskLayout> {
  return apiFetch<KioskLayout>(`/api/kiosk/${encodeURIComponent(room)}`, {
    method: 'DELETE',
  });
}

export function getWallpapers(): Promise<WallpaperItem[]> {
  return apiFetch<WallpaperItem[]>('/api/wallpapers');
}

export function getWallpaperInfo(id: string): Promise<WallpaperItem> {
  return apiFetch<WallpaperItem>(`/api/wallpapers/${encodeURIComponent(id)}/info`);
}

export function deleteWallpaper(id: string): Promise<void> {
  return apiFetch<void>(`/api/wallpapers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function uploadWallpaper(
  file: Blob,
  contentType: string,
  name?: string,
  signal?: AbortSignal,
): Promise<WallpaperItem> {
  const token = getToken();
  if (!token) {
    clearToken();
    notifyUnauthorized();
    throw new ApiHttpError(401, '缺少访问令牌');
  }

  const trimmedName = name?.trim();
  const path = trimmedName
    ? `/api/wallpapers?name=${encodeURIComponent(trimmedName)}`
    : '/api/wallpapers';

  const reqSignal = createRequestSignal(65_000, signal);
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Content-Type': contentType,
      },
      body: file,
      signal: reqSignal.signal,
    });

    if (response.status === 401) {
      clearToken();
      notifyUnauthorized();
      throw new ApiHttpError(401, '访问令牌无效或已过期', 'unauthorized');
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const extracted = extractErrorMessage(parsed);
      throw new ApiHttpError(
        response.status,
        extracted.message || `上传失败 (${response.status})`,
        extracted.code,
        extracted.detail,
      );
    }

    return parsed as WallpaperItem;
  } finally {
    reqSignal.cleanup();
  }
}

export function getAssistantStatus(): Promise<AssistantStatus> {
  return apiFetch<AssistantStatus>('/api/assistant/status');
}

export function postAssistantChat(body: {
  conversation_id?: string | null;
  text: string;
  speak?: boolean;
  target?: string | null;
}): Promise<AssistantChatResponse> {
  return apiFetch<AssistantChatResponse>('/api/assistant/chat', {
    method: 'POST',
    body: {
      text: body.text,
      speak: body.speak ?? false,
      ...(body.conversation_id ? { conversation_id: body.conversation_id } : {}),
      ...(body.target ? { target: body.target } : {}),
    },
    timeoutMs: 75_000,
  });
}

export async function postAssistantVoice(
  audio: Blob,
  contentType: string,
  options: {
    conversation_id?: string | null;
    speak?: boolean;
    target?: string | null;
    signal?: AbortSignal;
  } = {},
): Promise<AssistantVoiceResponse> {
  const token = getToken();
  if (!token) {
    clearToken();
    notifyUnauthorized();
    throw new ApiHttpError(401, '缺少访问令牌');
  }

  const params = new URLSearchParams();
  if (options.conversation_id) params.set('conversation_id', options.conversation_id);
  params.set('speak', String(options.speak ?? true));
  if (options.target) params.set('target', options.target);

  const reqSignal = createRequestSignal(75_000, options.signal);
  try {
    const response = await fetch(`/api/assistant/voice?${params.toString()}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Content-Type': contentType,
      },
      body: audio,
      signal: reqSignal.signal,
    });

    if (response.status === 401) {
      clearToken();
      notifyUnauthorized();
      throw new ApiHttpError(401, '访问令牌无效或已过期', 'unauthorized');
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const extracted = extractErrorMessage(parsed);
      throw new ApiHttpError(
        response.status,
        extracted.message || `语音发送失败 (${response.status})`,
        extracted.code,
        extracted.detail,
      );
    }

    return parsed as AssistantVoiceResponse;
  } finally {
    reqSignal.cleanup();
  }
}

export function deleteAssistantConversation(conversationId: string): Promise<void> {
  return apiFetch<void>(`/api/assistant/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
  });
}

export function getAssistantPending(): Promise<AssistantPendingItem[]> {
  return apiFetch<AssistantPendingItem[]>('/api/assistant/pending');
}

export function confirmAssistantPending(id: string): Promise<AssistantPendingConfirmResponse> {
  return apiFetch<AssistantPendingConfirmResponse>(
    `/api/assistant/pending/${encodeURIComponent(id)}/confirm`,
    {
      method: 'POST',
      timeoutMs: 30_000,
    },
  );
}

export function rejectAssistantPending(id: string): Promise<AssistantPendingRejectResponse> {
  return apiFetch<AssistantPendingRejectResponse>(
    `/api/assistant/pending/${encodeURIComponent(id)}/reject`,
    { method: 'POST' },
  );
}

export function getAssistantSuggestions(): Promise<AssistantSuggestion[]> {
  return apiFetch<AssistantSuggestion[]>('/api/assistant/suggestions');
}

export function refreshAssistantSuggestions(): Promise<AssistantSuggestion[]> {
  return apiFetch<AssistantSuggestion[]>('/api/assistant/suggestions/refresh', {
    method: 'POST',
    timeoutMs: 90_000,
  });
}

export function acceptAssistantSuggestion(id: string): Promise<AssistantAcceptSuggestionResponse> {
  return apiFetch<AssistantAcceptSuggestionResponse>(
    `/api/assistant/suggestions/${encodeURIComponent(id)}/accept`,
    {
      method: 'POST',
      timeoutMs: 30_000,
    },
  );
}

export function dismissAssistantSuggestion(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(
    `/api/assistant/suggestions/${encodeURIComponent(id)}/dismiss`,
    { method: 'POST' },
  );
}

export function getDiscovery(): Promise<DiscoveryResponse> {
  return apiFetch<DiscoveryResponse>('/api/discovery');
}

export function refreshDiscovery(): Promise<DiscoveryResponse> {
  return apiFetch<DiscoveryResponse>('/api/discovery/refresh', {
    method: 'POST',
    timeoutMs: 25_000,
  });
}

export function addDiscoveredDevice(
  entityId: string,
  body: DiscoveryAddPayload,
): Promise<Device> {
  return apiFetch<Device>(`/api/discovery/${encodeURIComponent(entityId)}/add`, {
    method: 'POST',
    body,
  });
}

export function ignoreDiscoveryCandidate(entityId: string): Promise<DiscoveryResponse> {
  return apiFetch<DiscoveryResponse>(`/api/discovery/${encodeURIComponent(entityId)}/ignore`, {
    method: 'POST',
  });
}

export function unignoreDiscoveryCandidate(entityId: string): Promise<DiscoveryResponse> {
  return apiFetch<DiscoveryResponse>(`/api/discovery/${encodeURIComponent(entityId)}/ignore`, {
    method: 'DELETE',
  });
}

export function removeDevice(alias: string): Promise<void> {
  return apiFetch<void>(`/api/devices/${encodeURIComponent(alias)}`, {
    method: 'DELETE',
  });
}

export function getDeviceEntities(
  alias: string,
  signal?: AbortSignal,
): Promise<DeviceEntitiesResponse> {
  return apiFetch<DeviceEntitiesResponse>(`/api/devices/${encodeURIComponent(alias)}/entities`, {
    signal,
    timeoutMs: 20_000,
  });
}

export function setMainDevice(alias: string): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(`/api/devices/${encodeURIComponent(alias)}/main`, {
    method: 'POST',
  });
}

export function setDeviceFavorite(alias: string, favorite: boolean | null): Promise<Device> {
  return apiFetch<Device>(`/api/devices/${encodeURIComponent(alias)}/favorite`, {
    method: 'PUT',
    body: { favorite },
  });
}

export function setFilterReminder(alias: string, threshold: number | null, previous: number | null) {
  return apiFetch<SensorDevice>(`/api/devices/${encodeURIComponent(alias)}/filter-reminder`, {
    method: 'PUT',
    body: { threshold, previous },
  });
}

export function saveSharedFavorites(aliases: string[], previous: string[]): Promise<Device[]> {
  return apiFetch<Device[]>('/api/devices/favorites', {
    method: 'PUT',
    body: { aliases, previous },
  });
}
