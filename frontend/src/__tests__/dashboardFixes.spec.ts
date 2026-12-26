import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue';
import type { EnergyTelemetry, EvTelemetry, RoomPortal } from '@/composables/useDashboardTelemetry';
import { MOTION_IDLE_MS, useUiStore } from '@/stores/ui';
import EnergyNasCard from '@/components/dashboard/EnergyNasCard.vue';
import EvEnergyCard from '@/components/dashboard/EvEnergyCard.vue';
import RoomsMatrixCard from '@/components/dashboard/RoomsMatrixCard.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';

const getDeviceHistoryMock = vi.fn();

vi.mock('@/api/http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/http')>();
  return {
    ...actual,
    getDeviceHistory: (...args: unknown[]) => getDeviceHistoryMock(...args),
  };
});

function baseEnergy(overrides: Partial<EnergyTelemetry> = {}): EnergyTelemetry {
  return {
    hasData: true,
    powerAlias: 'gaming_room.moes_power',
    powerWatts: 32.5,
    powerText: '32.5 W',
    powerLabel: '游戏室 功率',
    energyText: '128.6 kWh',
    energyLabel: '游戏室 电量',
    sparklineTarget: {
      alias: 'gaming_room.moes_power',
      label: '游戏室 功率',
      unit: 'W',
      rawUnit: 'W',
      offline: false,
    },
    nas: { tempC: null, cpuPct: null },
    ...overrides,
  };
}

function makeHistory(baseSec: number) {
  return {
    points: [
      { t: baseSec - 3600, v: 12 },
      { t: baseSec - 1800, v: 36 },
      { t: baseSec - 600, v: 24 },
    ],
  };
}

const RouterLinkStub = defineComponent({
  name: 'RouterLink',
  props: { to: { type: [String, Object], required: true } },
  setup(props, { slots }) {
    return () => h('a', { href: typeof props.to === 'string' ? props.to : '#' }, slots.default?.());
  },
});

describe('DASH-R1 regressions', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
    setActivePinia(createPinia());
    getDeviceHistoryMock.mockReset();
    delete document.documentElement.dataset.motionIdle;
    delete document.documentElement.dataset.kiosk;
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.motionIdle;
    delete document.documentElement.dataset.kiosk;
  });

  it('pauses root motion attribute after 10s idle, wakes on input, and stays paused in kiosk', () => {
    const ui = useUiStore();
    const cleanup = ui.initThemeSync();
    try {
      expect(document.documentElement.dataset.motionIdle).toBeUndefined();

      vi.advanceTimersByTime(MOTION_IDLE_MS - 1);
      expect(document.documentElement.dataset.motionIdle).toBeUndefined();

      vi.advanceTimersByTime(1);
      expect(document.documentElement.dataset.motionIdle).toBe('true');

      window.dispatchEvent(new Event('pointerdown'));
      expect(document.documentElement.dataset.motionIdle).toBeUndefined();
      vi.advanceTimersByTime(MOTION_IDLE_MS);
      expect(document.documentElement.dataset.motionIdle).toBe('true');

      window.dispatchEvent(new Event('keydown'));
      expect(document.documentElement.dataset.motionIdle).toBeUndefined();
      vi.advanceTimersByTime(MOTION_IDLE_MS);
      expect(document.documentElement.dataset.motionIdle).toBe('true');

      window.dispatchEvent(new Event('scroll'));
      expect(document.documentElement.dataset.motionIdle).toBeUndefined();

      ui.setKiosk(true, 'living_room');
      expect(document.documentElement.dataset.kiosk).toBe('true');
      expect(document.documentElement.dataset.motionIdle).toBe('true');

      window.dispatchEvent(new Event('pointerdown'));
      expect(document.documentElement.dataset.motionIdle).toBe('true');

      ui.setKiosk(false);
      expect(document.documentElement.dataset.kiosk).toBeUndefined();
      expect(document.documentElement.dataset.motionIdle).toBeUndefined();
      vi.advanceTimersByTime(MOTION_IDLE_MS);
      expect(document.documentElement.dataset.motionIdle).toBe('true');
    } finally {
      cleanup();
    }
    expect(document.documentElement.dataset.motionIdle).toBeUndefined();
  });

  it('keeps data-motion-idle true across minute circadian clock ticks without interaction', () => {
    const ui = useUiStore();
    const cleanup = ui.initThemeSync();
    try {
      vi.advanceTimersByTime(MOTION_IDLE_MS);
      expect(document.documentElement.dataset.motionIdle).toBe('true');

      for (const targetMs of [60_000, 120_000]) {
        const currentMs = (targetMs === 60_000 ? MOTION_IDLE_MS : 60_000);
        const step = targetMs - currentMs;
        for (let elapsed = 0; elapsed < step; elapsed += 1_000) {
          vi.advanceTimersByTime(1_000);
          expect(document.documentElement.dataset.motionIdle).toBe('true');
        }
      }
    } finally {
      cleanup();
    }
  });

  it('EnergyNasCard switches title by NAS availability and refreshes when stale or failed', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    getDeviceHistoryMock.mockResolvedValueOnce(makeHistory(nowSec));

    const show = ref(true);
    const energy = ref<EnergyTelemetry>(baseEnergy());
    const Host = defineComponent({
      setup() {
        return () => h(KeepAlive, null, [
          show.value ? h(EnergyNasCard, { key: 'energy', energy: energy.value }) : null,
        ]);
      },
    });
    const wrapper = mount(Host, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    });
    await flushPromises();

    expect(wrapper.find('h2').text()).toBe('能源');
    expect(wrapper.text()).toContain('游戏室 电量 128.6 kWh');
    expect(wrapper.text()).toContain('游戏室 功率');
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(1);

    // NAS present -> full title
    energy.value = baseEnergy({ nas: { tempC: 45, cpuPct: 22 } });
    await nextTick();
    expect(wrapper.find('h2').text()).toBe('能源与主机');

    // Reactivate within 10 min -> no extra fetch
    show.value = false;
    await nextTick();
    vi.advanceTimersByTime(9 * 60_000);
    show.value = true;
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(1);

    // Reactivate after >= 10 min -> re-fetches while keeping curve rendered
    let resolveRefresh!: (v: unknown) => void;
    getDeviceHistoryMock.mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));
    show.value = false;
    await nextTick();
    vi.advanceTimersByTime(2 * 60_000);
    show.value = true;
    await nextTick();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(2);
    expect(wrapper.find('.spark-svg').exists()).toBe(true);
    resolveRefresh(makeHistory(Math.floor(Date.now() / 1000)));
    await flushPromises();

    // Failed fetch retries on next activation even inside 10 min
    getDeviceHistoryMock.mockRejectedValueOnce(new Error('network'));
    show.value = false;
    await nextTick();
    vi.advanceTimersByTime(11 * 60_000);
    show.value = true;
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(3);

    getDeviceHistoryMock.mockResolvedValueOnce(makeHistory(Math.floor(Date.now() / 1000)));
    show.value = false;
    await nextTick();
    vi.advanceTimersByTime(1000);
    show.value = true;
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(4);

    // Returning to foreground when stale also refreshes (and does not fetch while hidden)
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(11 * 60_000);
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(4);

    getDeviceHistoryMock.mockResolvedValueOnce(makeHistory(Math.floor(Date.now() / 1000)));
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(5);
    wrapper.unmount();
  });

  it('EnergyNasCard refreshes every 10 minutes while visible, and pauses in background or when deactivated', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    getDeviceHistoryMock.mockImplementation(() => Promise.resolve(makeHistory(Math.floor(Date.now() / 1000))));

    const show = ref(true);
    const Host = defineComponent({
      setup() {
        return () => h(KeepAlive, null, [
          show.value ? h(EnergyNasCard, { key: 'energy', energy: baseEnergy() }) : null,
        ]);
      },
    });
    const wrapper = mount(Host, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    });
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(1);

    // Stays visible -> refreshes at 10m and 20m
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(3);

    // Background tab -> no refreshes over 20m
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(3);

    // Return to foreground -> refreshes once immediately, then deactivate -> no refreshes over 20m
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(4);

    show.value = false;
    await nextTick();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await flushPromises();
    expect(getDeviceHistoryMock).toHaveBeenCalledTimes(4);
    expect(nowSec).toBeGreaterThan(0);
    wrapper.unmount();
  });

  it('EvEnergyCard draws an empty ring when charging with unknown SOC', () => {
    const ev: EvTelemetry = {
      roomId: 'garage',
      state: 'charging',
      statusLabel: '充电中',
      charging: true,
      offline: false,
      soc: null,
      targetSoc: 80,
      rangeKm: null,
      powerKw: 7.1,
      sessionKwh: 3.4,
    };
    const wrapper = mount(EvEnergyCard, {
      props: { ev },
      global: { stubs: { RouterLink: RouterLinkStub } },
    });
    expect(wrapper.find('.arc-track').exists()).toBe(true);
    expect(wrapper.find('.arc-fill').exists()).toBe(false);
  });

  it('RoomsMatrixCard omits 静默 and stray separator when no device is active', () => {
    const rooms: RoomPortal[] = [
      { id: 'r1', name: '次卧', icon: null, activeCount: 0, occupied: false, totalControls: 2, temp: '24°', pm25: null, tint: null, hudDot: null, hudTint: null, hudStatus: null, has3d: false, isGarage: false },
      { id: 'r2', name: '储物间', icon: null, activeCount: 0, occupied: false, totalControls: 1, temp: null, pm25: null, tint: null, hudDot: null, hudTint: null, hudStatus: null, has3d: false, isGarage: false },
    ];
    const wrapper = mount(RoomsMatrixCard, {
      props: { rooms },
      global: { stubs: { RouterLink: RouterLinkStub } },
    });
    expect(wrapper.text()).not.toContain('静默');
    const links = wrapper.findAll('a.room-portal');
    expect(links[0]!.find('.portal-meta').text()).toBe('24°');
    expect(links[1]!.find('.portal-meta').exists()).toBe(false);
  });

  it('SceneChip gives 离开游戏室 the neutral exit glow instead of gaming blue', () => {
    const wrapper = mount(SceneChip, {
      props: {
        scene: {
          id: 'leave_gaming',
          name: '离开游戏室',
          icon: null,
          actions: [],
        },
      },
    });
    const style = wrapper.find('.scene-chip-run').attributes('style') ?? '';
    expect(style).toContain('148 163 184');
    expect(style).not.toContain('56 189 248');
  });
});
