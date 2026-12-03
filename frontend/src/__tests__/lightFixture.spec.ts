import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import type { LightDevice } from '@/api/types';
import LightDetailPanel from '@/components/details/LightDetailPanel.vue';
import LightStage from '@/components/stages/LightStage.vue';
import { LIGHT_FIXTURES_STORAGE_KEY, useUiStore } from '@/stores/ui';
import { inferLightFixture, LIGHT_FIXTURES, type LightFixture } from '@/utils/lightFixture';

function makeLight(overrides: Partial<LightDevice> = {}): LightDevice {
  return {
    alias: 'study.ceiling',
    name: '书房吸顶灯',
    room: 'study',
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle', 'set_brightness', 'set_color_temp'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: 72,
    color_temp_k: 3400,
    rgb: null,
    min_color_temp_k: 2000,
    max_color_temp_k: 6500,
    color_modes: ['color_temp', 'rgb'],
    ...overrides,
  };
}

describe('Light fixture models & per-device overrides', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('infers monitor_bar, strip, bedside, pendant, floor, and ceiling from name/alias/icon/options', () => {
    expect(inferLightFixture(makeLight({ name: '显示屏挂灯', alias: 'game.screen' }))).toBe(
      'monitor_bar',
    );
    expect(inferLightFixture(makeLight({ name: '显示器挂灯', alias: 'desk.light' }))).toBe(
      'monitor_bar',
    );
    expect(inferLightFixture(makeLight({ name: '灯带', alias: 'game.strip' }))).toBe('strip');
    expect(inferLightFixture(makeLight({ name: '电视背光', alias: 'tv.backlight' }))).toBe(
      'strip',
    );
    expect(inferLightFixture(makeLight({ name: '床头灯', alias: 'bed.main' }))).toBe('bedside');
    expect(inferLightFixture(makeLight({ name: '餐厅吊灯', alias: 'dining.light' }))).toBe(
      'pendant',
    );
    expect(inferLightFixture(makeLight({ name: '客厅落地灯', alias: 'living.corner' }))).toBe(
      'floor',
    );
    expect(inferLightFixture(makeLight({ name: '主卫灯', alias: 'bath.main' }))).toBe('ceiling');

    // Icon hints win when name is generic
    expect(
      inferLightFixture(
        makeLight({ name: '游戏室主灯', alias: 'game.l1', icon: 'mdi:led-strip-variant' }),
      ),
    ).toBe('strip');

    // Explicit options.fixture overrides icon & name
    expect(
      inferLightFixture(
        makeLight({
          name: '床头灯',
          alias: 'bed.l1',
          icon: 'mdi:lamp',
          options: { fixture: 'screenbar' },
        }),
      ),
    ).toBe('monitor_bar');
  });

  it('LightStage renders all 6 fixture models in both ON and OFF states', () => {
    for (const meta of LIGHT_FIXTURES) {
      const onWrapper = mount(LightStage, {
        props: {
          fixture: meta.id as LightFixture,
          on: true,
          brightness: 70,
          colorTempK: 3400,
        },
      });
      expect(onWrapper.get('.hw-stage-light').attributes('data-fixture')).toBe(meta.id);
      expect(onWrapper.text()).toContain(`${meta.caption} · 3400K`);
      onWrapper.unmount();

      const offWrapper = mount(LightStage, {
        props: {
          fixture: meta.id as LightFixture,
          on: false,
          brightness: null,
          colorTempK: null,
        },
      });
      expect(offWrapper.get('.hw-stage-light').attributes('data-fixture')).toBe(meta.id);
      expect(offWrapper.text()).toContain(`${meta.caption} · 已关闭`);
      offWrapper.unmount();
    }
  });

  it('LightDetailPanel lets user switch fixture model, persists override per alias, and resets to auto', async () => {
    const ui = useUiStore();
    const light = makeLight({ alias: 'game.monitor_bar', name: '显示屏挂灯', on: false, brightness: null });

    const w = mount(LightDetailPanel, {
      props: { device: light, offline: false },
    });

    expect(w.get('.hw-stage-light').attributes('data-fixture')).toBe('monitor_bar');
    expect(w.text()).not.toContain('千焦');

    // Open model switcher tray
    await w.get('button.hw-model-btn').trigger('click');
    const pills = w.findAll('button.hw-picker-pill');
    expect(pills).toHaveLength(LIGHT_FIXTURES.length);

    // Switch from monitor_bar to strip
    const stripBtn = pills.find((p) => p.text() === '灯带');
    expect(stripBtn).toBeTruthy();
    await stripBtn!.trigger('click');

    expect(w.get('.hw-stage-light').attributes('data-fixture')).toBe('strip');
    expect(ui.getLightFixtureOverride('game.monitor_bar')).toBe('strip');
    expect(JSON.parse(window.localStorage.getItem(LIGHT_FIXTURES_STORAGE_KEY) || '{}')).toEqual({
      'game.monitor_bar': 'strip',
    });

    // Re-open tray and reset back to inferred monitor_bar
    await w.get('button.hw-model-btn').trigger('click');
    await w.get('button.hw-picker-reset').trigger('click');
    expect(ui.getLightFixtureOverride('game.monitor_bar')).toBeNull();
    expect(w.get('.hw-stage-light').attributes('data-fixture')).toBe('monitor_bar');
  });
});
