import { clearToken, getToken, notifyUnauthorized } from './auth';
import type {
  ActionResult,
  ActivityItem,
  AdminMetrics,
  AutomationRule,
  AutomationRunResponse,
  Device,
  DeviceTokenInfo,
  HealthResponse,
  History,
  IssuedDeviceToken,
  Room,
  Scene,
  SceneRunResponse,
} from './types';

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
  }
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
    const detail =
      typeof parsed === 'object' && parsed !== null
        ? ((parsed as { detail?: string; message?: string }).detail ??
          (parsed as { message?: string }).message)
        : undefined;
    throw new ApiHttpError(
      response.status,
      detail || `请求失败 (${response.status})`,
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

export function runScene(sceneId: string): Promise<SceneRunResponse> {
  return apiFetch<SceneRunResponse>(
    `/api/scenes/${encodeURIComponent(sceneId)}/run`,
    {
      method: 'POST',
      allowErrorStatuses: [502],
    },
  );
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
