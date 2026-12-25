import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { clearToken, setToken } from '@/api/auth';
import type { ActivityItem, Room, Scene, SwitchDevice } from '@/api/types';
import { MAX_ACTIVITY_ITEMS, useActivityStore } from '@/stores/activity';
import { SNAPSHOT_CACHE_KEY, useConnectionStore } from '@/stores/connection';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import { failureDetail, failureLabel } from '@/utils/actionResult';

describe('household command results', () => {
  it.each([
    ['timeout', '待核对'],
    ['timed out after 30s', '待核对'],
    ['等待响应超时，请核对设备状态', '待核对'],
    ['1/2 actions failed: room.lamp (已发送，设备状态尚未确认)', '待核对'],
    ['1/2 actions failed: room.lamp (已被后续操作替代)', '已替代'],
    ['ha_unavailable', '失败'],
  ])('labels %s consistently across schedules and scenes', (error, label) => {
    expect(failureLabel(error)).toBe(label);
  });

  it('hides driver codes and English messages from device and scene failures', () => {
    expect(failureDetail('ha_error', {}, 'home_assistant_error')).toBe('设备没有执行');
    expect(failureDetail('err_10', {}, 'Timeout: 设备过热')).toBe('设备过热');
    expect(failureDetail('1/1 actions failed: old.lamp (connection refused)', {})).toBe('1/1 项未完成，未知设备（设备没有执行）');
  });

  it('keeps mixed results distinct and shows the household name or unknown device', () => {
    const error = '2/3 actions failed: room.lamp (已被后续操作替代)、old.light (设备离线，未发送指令)';
    expect(failureLabel(error)).toBe('未完成');
    expect(failureDetail(error, { 'room.lamp': { name: '卧室灯' } }))
      .toBe('2/3 项未完成，卧室灯（已被后续操作替代）、未知设备（设备离线，未发送指令）');
    expect(failureDetail('timeout', {})).toContain('请核对设备状态');
  });
});

describe('scenes, activity, and connection stores', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    clearToken();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearToken();
  });

  const initial: Scene = { id: 'night', name: '晚安', icon: null, actions: [] };
  const newer: Scene = { ...initial, name: '入睡', last_run: {
    id: 100, at: '2026-12-07T12:00:00Z', ok: false, reviewed: ['lamp'],
    failures: [{ alias: 'lamp', action: 'turn_off', error: 'timeout' }],
  } };

  it('restores the prior order when saving a drop fails', async () => {
    setToken('dev-token');
    const scenes = useScenesStore();
    const list = [initial, { ...initial, id: 'day', name: '早安' }];
    scenes.applyScenes(list);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 409 })));
    const save = scenes.reorderScenes(['day', initial.id]);
    expect(scenes.scenes[0].id).toBe('day');
    await expect(save).rejects.toThrow();
    expect(scenes.scenes).toEqual(list);
  });

  it.each(['load', 'reorder', 'delete', 'failed reorder'])(
    'keeps a newer household snapshot when a %s response arrives late', async (op) => {
      setToken('dev-token');
      const scenes = useScenesStore();
      scenes.applyScenes([initial]);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(op === 'delete'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify([initial]), { status: op === 'failed reorder' ? 409 : 200 })));
      const response = op === 'load' ? scenes.fetchScenes()
        : op === 'delete' ? scenes.deleteScene(initial.id) : scenes.reorderScenes([initial.id]);
      scenes.applyScenes([newer]);
      if (op === 'failed reorder') await expect(response).rejects.toThrow();
      else await response;
      expect(scenes.scenes).toEqual([newer]);
    },
  );

  it('retains the newer run on the card when the previous response arrives late', async () => {
    setToken('dev-token');
    const scenes = useScenesStore();
    scenes.applyScenes([initial]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      ok: true, scene: initial.id, results: [],
    }))));
    const response = scenes.executeScene(initial.id);
    scenes.applyScenes([newer]);
    await response;
    expect(scenes.lastResults[initial.id]).toBeUndefined();
    expect(scenes.sceneById(initial.id)?.last_run?.failures).toEqual(newer.last_run!.failures);
    expect(scenes.scenes).toEqual([newer]);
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
    expect(ui.toasts[0]?.title).toBe('晚安：1 项未完成');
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
