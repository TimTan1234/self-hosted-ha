import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import type { DiscoveryCandidate, EventDevice } from '@/api/types';
import SceneAutoLegRow from '@/components/controls/SceneAutoLegRow.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import { useDevicesStore } from '@/stores/devices';
import { controllableDevicesForActions } from '@/utils/actionSchema';
import { formatEventType } from '@/utils/deviceMeta';
import { defaultSelectedEntityIds } from '@/utils/discovery';
import { availableReadingOptions } from '@/utils/kiosk';
import {
  formatAutoLegChinese,
  makeDefaultAutoTrigger,
  validateSceneAutoDraft,
} from '@/utils/sceneAuto';

function makeEventButton(overrides: Partial<EventDevice> = {}): EventDevice {
  return {
    alias: 'game.v5_click',
    name: 'V5 无线开关',
    room: 'game',
    type: 'event',
    favorite: true,
    parent: null,
    icon: null,
    options: {},
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
    last_event: null,
    last_event_at: null,
    event_types: ['Click'],
    device_class: 'button',
    ...overrides,
  };
}

describe('§13.18 wireless button (event device) & event scene triggers', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    useDevicesStore().reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('formats standard event types to Chinese and passes custom types through', () => {
    expect(formatEventType('Click')).toBe('单击');
    expect(formatEventType('Double Click')).toBe('双击');
    expect(formatEventType('Long Press')).toBe('长按');
    expect(formatEventType('Triple Click')).toBe('Triple Click');
  });

  it('defaultSelectedEntityIds checks sibling event candidates on the same device_id', () => {
    const candidates: DiscoveryCandidate[] = [
      {
        entity_id: 'event.v5_click',
        type: 'event',
        name: 'V5 单击',
        device_id: 'dev-v5',
        device_name: 'V5 无线开关',
        area: '游戏室',
        room: 'game',
        alias: 'game.v5_click',
        manufacturer: 'Xiaomi',
        model: 'V5',
        state: 'unknown',
        first_seen: null,
        primary: true,
        parent_alias: null,
      },
      {
        entity_id: 'event.v5_double',
        type: 'event',
        name: 'V5 双击',
        device_id: 'dev-v5',
        device_name: 'V5 无线开关',
        area: '游戏室',
        room: 'game',
        alias: 'game.v5_double',
        manufacturer: 'Xiaomi',
        model: 'V5',
        state: 'unknown',
        first_seen: null,
        primary: false,
        parent_alias: null,
      },
      {
        entity_id: 'sensor.v5_battery',
        type: 'sensor',
        name: 'V5 电量',
        device_id: 'dev-v5',
        device_name: 'V5 无线开关',
        area: '游戏室',
        room: 'game',
        alias: 'game.v5_battery',
        manufacturer: 'Xiaomi',
        model: 'V5',
        state: '95',
        first_seen: null,
        primary: false,
        parent_alias: null,
      },
    ];

    expect(defaultSelectedEntityIds(candidates)).toEqual([
      'event.v5_click',
      'event.v5_double',
    ]);
  });

  it('EventTile renders read-only without power button and flashes briefly on last_event_at change', async () => {
    vi.useFakeTimers();
    const btn = makeEventButton();
    const devicesStore = useDevicesStore();
    devicesStore.applySnapshot({ [btn.alias]: btn });

    const wrapper = mount(DeviceTile, { props: { device: btn, context: 'room' } });
    expect(wrapper.get('.tile-open-btn').attributes('aria-label')).toContain('尚未按过');
    expect(wrapper.find('.tile-power-btn').exists()).toBe(false);
    expect(wrapper.find('.tile').attributes('data-on')).toBeUndefined();

    const pressed = makeEventButton({
      last_event: 'Double Click',
      last_event_at: new Date().toISOString(),
    });
    await wrapper.setProps({ device: pressed });
    await nextTick();

    expect(wrapper.get('.tile-open-btn').attributes('aria-label')).toContain('上次：双击');
    expect(wrapper.find('.tile').attributes('data-on')).toBe('true');

    vi.advanceTimersByTime(1050);
    await nextTick();
    expect(wrapper.find('.tile').attributes('data-on')).toBeUndefined();
    wrapper.unmount();
  });

  it('supports event triggers in sceneAuto and hides for_minutes in SceneAutoLegRow', () => {
    const mainBtn = makeEventButton();
    const childBtn = makeEventButton({
      alias: 'game.v5_double',
      name: 'V5 无线开关 Double Click',
      parent: mainBtn.alias,
      event_types: ['Double Click'],
    });
    const byAlias = { [mainBtn.alias]: mainBtn, [childBtn.alias]: childBtn };

    const trig = makeDefaultAutoTrigger(mainBtn, null, true);
    expect(trig).toEqual({ device: 'game.v5_click', kind: 'event', event_type: 'Click' });
    expect(formatAutoLegChinese(trig, byAlias)).toBe('V5 无线开关 单击时');
    expect(
      formatAutoLegChinese({ device: childBtn.alias, kind: 'event', event_type: null }, byAlias),
    ).toBe('V5 无线开关 按下时');

    const errs = validateSceneAutoDraft(
      { enabled: true, triggers: [trig], cooldown_minutes: 0 },
      byAlias,
    );
    expect(errs.triggers[0]).toBeUndefined();

    const row = mount(SceneAutoLegRow, {
      props: {
        modelValue: trig,
        devices: [mainBtn, childBtn],
        idPrefix: 'test-ev',
        withFor: true,
      },
    });
    expect(row.find('#test-ev-for').exists()).toBe(false);
    expect(row.find('#test-ev-event-type').exists()).toBe(true);
    expect(row.text()).toContain('V5 无线开关 · 双击');
    row.unmount();
  });

  it('excludes event devices from controllable actions and kiosk readings', () => {
    const btn = makeEventButton();
    expect(controllableDevicesForActions([btn])).toEqual([]);
    expect(availableReadingOptions([btn], [])).toEqual([]);
  });
});
