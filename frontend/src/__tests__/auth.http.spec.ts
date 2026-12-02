import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearToken,
  consumeUrlToken,
  getToken,
  onUnauthorized,
  setToken,
} from '@/api/auth';
import { apiFetch, ApiHttpError, runDeviceAction, runScene } from '@/api/http';

describe('auth and http client', () => {
  beforeEach(() => {
    clearToken();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearToken();
  });

  it('consumeUrlToken stores token and strips only token param from URL', () => {
    const replaceState = vi.fn();
    const fakeWin = {
      location: {
        href: 'https://ha.local/?token=secret123&kiosk=1&room=r1#top',
      },
      history: {
        state: { idx: 0 },
        replaceState,
      },
    } as unknown as Window;

    const extracted = consumeUrlToken(fakeWin);
    expect(extracted).toBe('secret123');
    expect(getToken()).toBe('secret123');
    expect(replaceState).toHaveBeenCalledWith({ idx: 0 }, '', '/?kiosk=1&room=r1#top');
  });

  it('apiFetch injects Bearer token and triggers unauthorized cleanup on 401', async () => {
    setToken('my-token');
    const unauthSpy = vi.fn();
    const off = onUnauthorized(unauthSpy);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ id: 'r1', name: 'R1', icon: null }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const rooms = await apiFetch('/api/rooms');
    expect(rooms).toHaveLength(1);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer my-token',
    });

    await expect(apiFetch('/api/devices')).rejects.toBeInstanceOf(ApiHttpError);
    expect(getToken()).toBeNull();
    expect(unauthSpy).toHaveBeenCalledTimes(1);
    off();
  });

  it('runDeviceAction and runScene preserve structured error payloads on 502/504', async () => {
    setToken('dev-token');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: false,
            alias: 'd1',
            action: 'toggle',
            error: 'timeout',
            message: 'timeout',
            context_id: null,
            superseded: false,
          }),
          { status: 504 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: false,
            scene: 's1',
            results: [
              {
                ok: false,
                alias: 'd1',
                action: 'turn_on',
                error: 'ha_error',
                message: 'boom',
                context_id: null,
                superseded: false,
              },
            ],
          }),
          { status: 502 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const actionRes = await runDeviceAction('d1', 'toggle');
    expect(actionRes.ok).toBe(false);
    expect(actionRes.error).toBe('timeout');

    const sceneRes = await runScene('s1');
    expect(sceneRes.ok).toBe(false);
    expect(sceneRes.results).toHaveLength(1);
  });
});
