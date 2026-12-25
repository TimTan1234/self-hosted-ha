import { createAgent } from '@ui-sdk/vue/agent';
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import * as http from '@/api/http';
import type { BinarySensorDevice, SensorDevice } from '@/api/types';
import HouseholdTemplates from '@/components/controls/HouseholdTemplates.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import { isPresenceSensor, needsFilterChange } from '@/utils/householdTemplates';

const base = { icon: null, room: '书房', actions: [], options: {}, available: true,
  last_changed: null, pending: false, favorite: false };
const filter: SensorDevice = { ...base, type: 'sensor', alias: 'filter', name: '滤芯',
  value: 10, unit: '%', device_class: null, filter_level: 10.4, filter_threshold: 10 };
const presence: BinarySensorDevice = { ...base, type: 'binary_sensor', alias: 'sensor',
  name: '人体存在', active: false, device_class: 'occupancy', occupied: false };

async function render() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { name: 'automations', path: '/', component: HouseholdTemplates },
  ] });
  await router.push('/');
  return mount(HouseholdTemplates, { attachTo: document.body, global: { plugins: [router] } });
}

describe('shared templates', () => {
  beforeEach(() => {
    Element.prototype.getAnimations ??= () => [];
    setActivePinia(createPinia());
    useConnectionStore().setWsStatus('connected');
    useConnectionStore().markLiveSnapshot();
    useDevicesStore().applySnapshot({ filter, sensor: presence });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useDevicesStore().reset();
    useUiStore().reset();
  });

  it('compares the exact percentage, never a rounded, unavailable or invalid reading', () => {
    expect(needsFilterChange(filter)).toBe(false);
    for (const level of [0, 5.5, 10]) expect(needsFilterChange({ ...filter, filter_level: level })).toBe(true);
    for (const level of [-1, NaN, Infinity, null, 100.1]) {
      expect(needsFilterChange({ ...filter, filter_level: level })).toBe(false);
    }
    expect(needsFilterChange({ ...filter, filter_level: 0, filter_threshold: 0 })).toBe(true);
    expect(needsFilterChange({ ...filter, filter_level: 1, filter_threshold: null })).toBe(false);
    expect(needsFilterChange({ ...filter, filter_level: 1, unit: 'h' })).toBe(false);
    expect(needsFilterChange({ ...filter, filter_level: 1, available: false })).toBe(false);
  });

  it('does not consider a generic binary sensor or an offline sensor a presence source', () => {
    expect(isPresenceSensor(presence)).toBe(true);
    expect(isPresenceSensor({ ...presence, device_class: 'motion', occupied: null })).toBe(false);
    expect(isPresenceSensor({ ...presence, available: false })).toBe(false);
    expect(isPresenceSensor({ ...presence, room: '' })).toBe(false);
  });

  it('keeps a newer reading and another phone’s edit if the HTTP reply arrives late', async () => {
    const store = useDevicesStore();
    let finish!: (result: SensorDevice) => void;
    vi.spyOn(http, 'setFilterReminder').mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const save = store.setFilterReminder('filter', 20, 10);
    store.applyDeviceUpdate('filter', { ...filter, filter_threshold: 15, filter_level: 8 });
    finish({ ...filter, filter_threshold: 20 });
    await save;
    expect(store.byAlias.filter).toMatchObject({ filter_threshold: 15, filter_level: 8 });
  });

  it('requires human confirmation and rejects a stale confirmation after disconnect', async () => {
    const write = vi.spyOn(http, 'setFilterReminder');
    const agent = createAgent({ allow: step => !step.confirm });
    const wrapper = await render();
    try {
      await wrapper.get('.filter-row').trigger('click');
      await flushPromises();
      const form = new DOMWrapper(document.querySelector('form')!);
      await form.get('input[type=number]').setValue('5');
      await form.trigger('submit');
      await flushPromises();
      const action = { steps: [{ ref: '保存滤芯提醒？', action: 'press', args: ['确认保存'] }] };
      expect(agent.snapshot().map(item => item.label)).toContain(action.steps[0].ref);
      expect((await agent.act(action)).ok).toBe(false);
      useConnectionStore().setWsStatus('disconnected');
      await flushPromises();
      document.querySelector<HTMLButtonElement>('[data-agent-confirm]')!.click();
      await flushPromises();
      expect(form.text()).toContain('请重新核对');
      expect(write).not.toHaveBeenCalled();
    } finally { wrapper.unmount(); }
  });

  it('keeps the draft and error if saving fails, and never writes from a cached snapshot', async () => {
    const write = vi.spyOn(http, 'setFilterReminder').mockRejectedValueOnce(new Error('稍后再试'));
    const wrapper = await render();
    try {
      await wrapper.get('.filter-row').trigger('click');
      await flushPromises();
      const form = new DOMWrapper(document.querySelector('form')!);
      await form.get('input[type=number]').setValue('5');
      await form.trigger('submit');
      await flushPromises();
      document.querySelector<HTMLButtonElement>('[data-agent-confirm]')!.click();
      await flushPromises();
      expect(write).toHaveBeenCalledWith('filter', 5, 10);
      expect(form.text()).toContain('稍后再试');
      expect((form.get('input[type=number]').element as HTMLInputElement).value).toBe('5');
      useConnectionStore().usingCachedSnapshot = true;
      await form.trigger('submit');
      await flushPromises();
      expect(document.querySelector('[role=alertdialog]')).toBeNull();
      expect(write).toHaveBeenCalledTimes(1);
    } finally { wrapper.unmount(); }
  });
});
