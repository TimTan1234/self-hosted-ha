import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { clearToken, setToken } from '@/api/auth';
import type { ActivityItem, Room, SwitchDevice } from '@/api/types';
import { MAX_ACTIVITY_ITEMS, useActivityStore } from '@/stores/activity';
import { SNAPSHOT_CACHE_KEY, useConnectionStore } from '@/stores/connection';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';

describe('scenes, activity, and connection stores', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    clearToken();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearToken();
  });

  it('scenesStore surfaces partial failure count and failed items on 502 response', async () => {
    setToken('dev-token');
    const scenesStore = useScenesStore();
    const ui = useUiStore();

    scenesStore.scenes = [{ id: 's_night', name: '晚安', icon: null, actions: [] }];

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: false,
            scene: 's_night',
            results: [
              {
                ok: true,
                alias: 'd1',
                action: 'turn_off',
                error: null,
                message: null,
                context_id: null,
                superseded: false,
              },
              {
                ok: false,
                alias: 'd2',
                action: 'turn_off',
                error: 'ha_error',
                message: 'timeout',
                context_id: null,
                superseded: false,
              },
            ],
          }),
          { status: 502 },
        ),
      ),
    );

    await scenesStore.executeScene('s_night');
    expect(ui.toasts[0]?.title).toBe('晚安：1 项失败');
    expect(ui.toasts[0]?.items).toHaveLength(1);
    expect(ui.toasts[0]?.items?.[0]?.alias).toBe('d2');
  });

  it('activityStore prepends items, caps at 200 entries, and extracts tokenName', () => {
    const activityStore = useActivityStore();
    const ui = useUiStore();

    const makeItem = (id: number, source = 'scene:auto'): ActivityItem => ({
      id,
      ts: '2026-12-02T01:00:00Z',
      kind: 'action',
      source,
      alias: 'd1',
      action: 'toggle',
      params: {},
      ok: true,
      error: null,
      message: null,
      context_id: null,
      latency_ms: 12,
    });

    for (let i = 1; i <= 205; i += 1) {
      activityStore.prependItem(makeItem(i, i === 205 ? 'user:tablet' : 'scene:auto'));
    }

    expect(activityStore.items).toHaveLength(MAX_ACTIVITY_ITEMS);
    expect(activityStore.items[0]?.id).toBe(205);
    expect(ui.tokenName).toBe('tablet');
  });

  it('connectionStore computes 3 display states and persists offline snapshot cache', () => {
    const conn = useConnectionStore();
    expect(conn.status).toBe('offline');

    conn.setWsStatus('connected');
    conn.setHaConnected(false);
    expect(conn.status).toBe('ha_offline');

    conn.setHaConnected(true);
    expect(conn.status).toBe('connected');

    const rooms: Room[] = [{ id: 'r1', name: '书房', icon: null }];
    const devices: Record<string, SwitchDevice> = {
      'r1.plug': {
        alias: 'r1.plug',
        name: '桌面插座',
        room: 'r1',
        type: 'switch',
        favorite: true,
        icon: null,
        options: {},
        actions: ['toggle'],
        available: true,
        last_changed: null,
        pending: false,
        on: true,
      },
    };
    conn.saveSnapshotCache(devices, rooms, true);
    expect(window.localStorage.getItem(SNAPSHOT_CACHE_KEY)).toBeTruthy();

    conn.reset();
    const loaded = conn.loadSnapshotCache();
    expect(loaded?.rooms).toHaveLength(1);
    expect(conn.usingCachedSnapshot).toBe(true);
  });
});
