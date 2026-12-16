import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { ActivityItem } from '@/api/types';
import * as http from '@/api/http';
import ToastHost from '@/components/ToastHost.vue';
import { useUiStore } from '@/stores/ui';
import { useActivityStore } from '@/stores/activity';

describe('desktop interaction feedback', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
  });
  afterEach(() => {
    useUiStore().reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('resumes the remaining toast lifetime only after hover, details and focus end', async () => {
    const ui = useUiStore();
    const host = mount(ToastHost);
    ui.pushToast('执行失败', 'error', { durationMs: 3000, items: [{
      alias: 'lamp', ok: false, action: 'turn_on', error: 'timeout',
      message: '设备未响应', context_id: null, superseded: false,
    }] });
    await nextTick();
    const card = host.get('.toast-card');
    const more = host.get('.toast-action-btn');
    vi.advanceTimersByTime(2000);
    await card.trigger('mouseenter');
    await more.trigger('click');
    await card.trigger('mouseleave');
    vi.advanceTimersByTime(10000);
    expect(host.text()).toContain('设备未响应');
    await card.trigger('focusin');
    await more.trigger('click');
    vi.advanceTimersByTime(3000);
    expect(ui.toasts).toHaveLength(1);
    await card.trigger('focusout');
    vi.advanceTimersByTime(999);
    expect(ui.toasts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(ui.toasts).toHaveLength(0);
    host.unmount();
  });

  it('removes held timers on eviction and keeps persistent messages until dismissed', () => {
    const ui = useUiStore();
    const first = ui.pushToast('first');
    ui.holdToast(first, 'hover', true);
    for (let i = 0; i < 4; i++) ui.pushToast('next');
    const last = ui.pushToast('last', 'info', { durationMs: 0 });
    ui.holdToast(first, 'hover', false);
    ui.holdToast(last, 'focus', false);
    expect(ui.toasts).toHaveLength(5);
    vi.advanceTimersByTime(10000);
    expect(ui.toasts.map(t => t.id)).toEqual([last]);
    ui.dismissToast(last);
    expect(ui.toasts).toHaveLength(0);
  });

  it('avoids duplicate live activity and ignores late responses after reset', async () => {
    const store = useActivityStore();
    const item: ActivityItem = {
      id: 23, ts: new Date().toISOString(), alias: 'lamp', kind: 'action', action: 'turn_on',
      params: {}, ok: true, message: null, error: null, source: 'auto:light', context_id: null, latency_ms: 20,
    };
    vi.spyOn(http, 'getActivity').mockResolvedValue([item, { ...item, id: 22 }]);
    const pending = store.fetchActivity();
    store.prependItem(item);
    await pending;
    expect(store.items.map(i => i.id)).toEqual([23, 22]);
    const stale = store.fetchActivity();
    store.reset();
    await stale;
    expect(store.items).toHaveLength(0);
    expect(store.loaded).toBe(false);
  });
});
