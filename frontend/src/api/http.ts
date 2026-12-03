import { clearToken, getToken, notifyUnauthorized } from './auth';
import type {
  ActionResult,
  ActivityItem,
  AdminMetrics,
  AutomationRule,
  AutomationRunResponse,
  Device,
  DeviceTokenInfo,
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
  ScheduleRunResponse,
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

function extractErrorMessage(parsed: unknown): { message?: string; detail?: unknown } {
  if (!parsed || typeof parsed !== 'object') {
    return { message: typeof parsed === 'string' && parsed ? parsed : undefined, detail: parsed };
  }
  const obj = parsed as { detail?: unknown; message?: unknown };
  const rawDetail = 'detail' in obj ? obj.detail : obj;

  if (typeof rawDetail === 'string' && rawDetail) {
    return { message: rawDetail, detail: rawDetail };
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
    return { message: joined || undefined, detail: rawDetail };
  }
  if (rawDetail && typeof rawDetail === 'object') {
    const msg = (rawDetail as { message?: unknown }).message;
    if (typeof msg === 'string' && msg) {
      return { message: msg, detail: rawDetail };
    }
  }
  if (typeof obj.message === 'string' && obj.message) {
    return { message: obj.message, detail: rawDetail };
  }
  return { detail: rawDetail };
}

export interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  skipAuth?: boolean;
  tokenOverride?: string;
  suppressUnauthorizedHandler?: boolean;
  allowErrorStatuses?: number[];
  signal?: AbortSignal;
}

export async function apiFetch<T>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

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

  const timeoutSignal =
    !options.signal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(15_000)
      : undefined;

  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: encodedBody,
    signal: options.signal ?? timeoutSignal,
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
      undefined,
      extracted.detail,
    );
  }

  return parsed as T;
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

export function runDeviceAction(
  alias: string,
  action: string,
  params: Record<string, unknown> = {},
): Promise<ActionResult> {
  return apiFetch<ActionResult>(
    `/api/devices/${encodeURIComponent(alias)}/actions/${encodeURIComponent(action)}`,
    {
      method: 'POST',
      body: params,
      allowErrorStatuses: [400, 404, 429, 500, 502, 503, 504],
    },
  );
}

export function getDeviceHistory(alias: string, hours = 24): Promise<History> {
  return apiFetch<History>(
    `/api/devices/${encodeURIComponent(alias)}/history?hours=${hours}`,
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

export function updateScene(sceneId: string, body: SceneUpsertPayload): Promise<Scene> {
  return apiFetch<Scene>(`/api/scenes/${encodeURIComponent(sceneId)}`, {
    method: 'PUT',
    body,
  });
}

export function deleteScene(sceneId: string): Promise<void> {
  return apiFetch<void>(`/api/scenes/${encodeURIComponent(sceneId)}`, {
    method: 'DELETE',
  });
}

export function reorderScenes(ids: string[]): Promise<Scene[]> {
  return apiFetch<Scene[]>('/api/scenes/reorder', {
    method: 'POST',
    body: { ids },
  });
}

export function runScene(sceneId: string): Promise<SceneRunResponse> {
  return apiFetch<SceneRunResponse>(
    `/api/scenes/${encodeURIComponent(sceneId)}/run`,
    {
      method: 'POST',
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
): Promise<WeeklySchedule> {
  return apiFetch<WeeklySchedule>(`/api/schedules/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body,
  });
}

export function deleteSchedule(id: string): Promise<void> {
  return apiFetch<void>(`/api/schedules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function runSchedule(id: string): Promise<ScheduleRunResponse> {
  return apiFetch<ScheduleRunResponse>(`/api/schedules/${encodeURIComponent(id)}/run`, {
    method: 'POST',
    allowErrorStatuses: [502],
  });
}

export function getActivity(limit = 50): Promise<ActivityItem[]> {
  return apiFetch<ActivityItem[]>(`/api/activity?limit=${limit}`);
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

export function getDeviceTokens(): Promise<DeviceTokenInfo[]> {
  return apiFetch<DeviceTokenInfo[]>('/api/tokens');
}

export function createDeviceToken(name: string): Promise<IssuedDeviceToken> {
  return apiFetch<IssuedDeviceToken>('/api/tokens', {
    method: 'POST',
    body: { name },
  });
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

  const timeoutSignal =
    !signal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(65_000)
      : undefined;

  const response = await fetch(path, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'Content-Type': contentType,
    },
    body: file,
    signal: signal ?? timeoutSignal,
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
      undefined,
      extracted.detail,
    );
  }

  return parsed as WallpaperItem;
}
