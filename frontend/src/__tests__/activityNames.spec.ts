import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useActivitySource } from '@/composables/useActivitySource';
import type { ActivityItem } from '@/api/types';
import { useActivityStore } from '@/stores/activity';
import { useScenesStore } from '@/stores/scenes';
import ActivityView from '@/views/ActivityView.vue';

function entry(overrides: Partial<ActivityItem>): ActivityItem {
  return {
    id: 1,
    ts: '2026-12-22T01:05:00Z',
    kind: 'scene',
    source: 'scene:bu_test',
    alias: null,
    action: 'bu_test',
    params: {},
    ok: true,
    error: null,
    message: null,
    context_id: null,
    latency_ms: 0,
    ...overrides,
  };
}

describe('deleted scenes in activity', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useActivityStore().loaded = true;
  });

  it('shows the scene name recorded with a run after the scene is deleted', async () => {
    useScenesStore().loaded = true;
    useActivityStore().items = [
      entry({ params: { name: 'BU测试' } }),
      entry({ id: 2, kind: 'scene_edit', source: 'user:phone', action: 'delete',
        params: { scene: 'bu_test', name: 'BU测试' } }),
    ];
    const wrapper = mount(ActivityView);
    await flushPromises();
    expect(wrapper.get('.entry-item').text()).toContain('BU测试');
    expect(wrapper.text()).toContain('删除场景 BU测试');
    expect(wrapper.text()).not.toContain('bu_test');
    wrapper.unmount();
  });

  it('shows a single line for an old partial scene run without a failure list', () => {
    useActivityStore().items = [entry({
      ok: false, action: 'gaming_room_off', message: "scene '离开游戏室' run (8/9 ok)",
    })];
    const wrapper = mount(ActivityView);
    const row = wrapper.get('.entry-item');
    expect(row.text()).toContain('离开游戏室 1 项未完成');
    expect(row.find('.list-error').exists()).toBe(false);
    expect(row.text()).not.toContain('8/9');
    wrapper.unmount();
  });

  it('labels a deleted scene source only after the scene list has loaded', () => {
    const scenes = useScenesStore();
    const label = useActivitySource();
    scenes.loaded = true;
    expect(label('scene:bu_test')).toBe('场景 · 已删除的场景');
    expect(label('auto:bu_test')).toBe('自动场景 · 已删除的场景');
    scenes.loaded = false;
    expect(label('scene:bu_test')).toBe('场景 · bu_test');
  });
});
