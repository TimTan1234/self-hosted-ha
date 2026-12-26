import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useUiStore } from '@/stores/ui';
import { isControllableActive } from '@/utils/deviceMeta';
import type { EVChargerDevice } from '@/api/types';

function makeCharger(status: string): EVChargerDevice {
  return {
    alias: 'garage.charger',
    name: '充电桩',
    room: 'garage',
    type: 'ev_charger',
    available: true,
    pending: false,
    favorite: true,
    icon: null,
    options: {},
    last_changed: null,
    actions: ['start', 'stop'],
    status,
    power_kw: status === 'charging' || status === 'charger_charging' ? 7.1 : 0,
    current_a: 16,
    current_limit_a: 16,
    session_energy_kwh: 0,
    charge_duration_s: 0,
    duration_limit_hours: null,
    faults: [],
    schedule: { active: false, start_at: null, source: null },
  };
}

describe('garage 3D room mode', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
  });

  it('defaults to car mode and persists room mode selection', () => {
    const ui = useUiStore();
    expect(ui.garage3dMode).toBe('car');

    ui.selectGarage3dMode('room');
    expect(ui.garage3dMode).toBe('room');
    expect(localStorage.getItem('ha_garage_3d')).toBe('room');

    setActivePinia(createPinia());
    const restored = useUiStore();
    expect(restored.garage3dMode).toBe('room');

    restored.selectGarage3dMode('car');
    expect(restored.garage3dMode).toBe('car');
    expect(localStorage.getItem('ha_garage_3d')).toBe('car');
  });

  it('treats both charging and charger_charging as active for ev_charger', () => {
    expect(isControllableActive(makeCharger('charging'))).toBe(true);
    expect(isControllableActive(makeCharger('charger_charging'))).toBe(true);
    expect(isControllableActive(makeCharger('plugged_in'))).toBe(false);
    expect(isControllableActive(makeCharger('idle'))).toBe(false);
  });
});
