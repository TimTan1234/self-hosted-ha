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
    expect(wrapper.text()).toContain('执行场景 · BU测试');
    expect(wrapper.text()).toContain('删除场景 · BU测试');
    expect(wrapper.text()).not.toContain('bu_test');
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
