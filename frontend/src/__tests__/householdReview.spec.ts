import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createRouter, createMemoryHistory } from 'vue-router';
import { afterEach, expect, it, vi } from 'vitest';
import * as http from '@/api/http';
import type { Device } from '@/api/types';
import HouseholdReview from '@/components/HouseholdReview.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';

afterEach(() => { vi.restoreAllMocks(); });

async function review() {
  setActivePinia(createPinia());
  const connection = useConnectionStore();
  connection.setWsStatus('connected');
  connection.setHaConnected(true);
  connection.markLiveSnapshot();
  useDevicesStore().applySnapshot({
    lamp: { alias: 'lamp', name: '灯', room: 'home', type: 'light', available: true } as Device,
    filter: { alias: 'filter', name: '净化器', room: 'home', type: 'sensor', available: true,
      unit: '%', filter_threshold: 10, filter_level: 0 } as Device,
  });
  useScenesStore().applyScenes(['a', 'b', 'c'].map((id, i) => ({
    id, name: id, icon: null, actions: [],
    last_run: { id: i + 1, at: '', ok: false, failures: i === 2 ? [] :
      [{ alias: 'lamp', action: 'turn_on', error: 'timeout' }] },
  })));
  useSchedulesStore().applyCountdowns([{ id: 'timer', device: 'lamp', source: '手机',
    due: '2026-12-22T21:45:00+08:00', status: 'review', reason: '已错过' }]);
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { name: 'device', path: '/device/:alias' }, { name: 'scenes', path: '/scenes' },
    { name: 'automations', path: '/automations' },
  ].map(route => ({ ...route, component: { template: '<div />' } })) });
  await router.push('/scenes');
  return mount(HouseholdReview, { global: { plugins: [router] } });
}

it.each([true, false])('links each issue and processes acknowledgements in order (failure %s)', async fail => {
  const view = await review();
  try {
    expect(view.findAll('a').map(link => link.attributes('href'))).toEqual([
      '/device/lamp', '/device/lamp', '/scenes#scene-c',
      '/automations?filter=filter#household-templates', '/device/lamp',
    ]);
    const call = vi.spyOn(http, 'apiFetch').mockResolvedValue(undefined);
    if (fail) call.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    expect(view.get('summary').text()).toContain('3 个场景未完成');
    for (const label of ['a', 'b', ...(fail ? [] : ['灯 倒计时'])]) {
      await view.get('button[aria-label="' + label + ' 已核对"]').trigger('click');
      await flushPromises();
    }
    if (!fail) expect(view.get('summary').text()).toContain('c未完成');
    expect(call.mock.calls[0]).toEqual(['/api/scenes/a/acknowledge', { method: 'POST', body: { run_id: 1, alias: 'lamp' } }]);
    expect(call.mock.calls[1]).toEqual(['/api/scenes/b/acknowledge', { method: 'POST', body: { run_id: 2, alias: 'lamp' } }]);
    expect(call).toHaveBeenCalledTimes(fail ? 2 : 3);
    if (!fail) expect(call.mock.calls[2]).toEqual(['/api/countdowns/lamp', { method: 'DELETE', version: 'timer' }]);
    expect(view.find('a[href="/device/lamp"]').exists()).toBe(fail);
  } finally { view.unmount(); }
});

it('同场景每台设备只列一次，一次核对全组，保留其他场景和倒计时', async () => {
  const view = await review();
  try {
    const run = useScenesStore().sceneById('a')!.last_run!;
    run.failures.push(run.failures[0], { ...run.failures[0], alias: 'filter' });
    await flushPromises();
    const group = view.get('li');
    expect(group.findAll('a').map(a => a.text())).toEqual(['灯', '净化器']);
    const call = vi.spyOn(http, 'apiFetch').mockResolvedValue(undefined);
    await group.get('button').trigger('click');
    await flushPromises();
    expect(call.mock.calls).toEqual(['lamp', 'filter'].map(alias => [
      '/api/scenes/a/acknowledge', { method: 'POST', body: { run_id: 1, alias } },
    ]));
    expect(view.get('summary').text()).toContain('2 个场景未完成');
    expect(view.find('button[aria-label="灯 倒计时 已核对"]').exists()).toBe(true);
  } finally { view.unmount(); }
});
