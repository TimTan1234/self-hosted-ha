import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import type { Device, Room } from '@/api/types';
import KioskOverlay, { KIOSK_IDLE_MS } from '@/components/KioskOverlay.vue';
import { useWakeLock } from '@/composables/useWakeLock';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';

function flushAsync(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

describe('useWakeLock', () => {
  const originalWakeLock = Object.getOwnPropertyDescriptor(Navigator.prototype, 'wakeLock');
  const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');

  afterEach(() => {
    if (originalWakeLock) {
      Object.defineProperty(Navigator.prototype, 'wakeLock', originalWakeLock);
    } else {
      Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, 'wakeLock');
    }
    if (originalVisibility) {
      Object.defineProperty(document, 'visibilityState', originalVisibility);
    } else {
      Reflect.deleteProperty(document as unknown as Record<string, unknown>, 'visibilityState');
    }
  });

  it('requests wake lock, re-acquires on visibility resume, and releases on disable', async () => {
    let releaseListener: (() => void) | null = null;
    const releaseMock = vi.fn(async () => {
      releaseListener?.();
    });
    const requestMock = vi.fn(async () => ({
      released: false,
      type: 'screen' as WakeLockType,
      release: releaseMock,
      addEventListener: (_type: string, cb: () => void) => {
        releaseListener = cb;
      },
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
      onrelease: null,
    }));

    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestMock },
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    const Host = defineComponent({
      setup() {
        return useWakeLock();
      },
      template: '<div />',
    });
    const wrapper = mount(Host);

    await wrapper.vm.enable();
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith('screen');
    expect(wrapper.vm.active).toBe(true);

    // Simulate OS releasing wake lock when tab hides, then coming back visible
    expect(releaseListener).not.toBeNull();
    (releaseListener as (() => void) | null)?.();
    expect(wrapper.vm.active).toBe(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await flushAsync();
    expect(requestMock).toHaveBeenCalledTimes(2);

    await wrapper.vm.disable();
    expect(releaseMock).toHaveBeenCalled();
    expect(wrapper.vm.active).toBe(false);
    wrapper.unmount();
  });

  it('recovers revocations while visible, backs off and ignores stale releases after re-enable', async () => {
    vi.useFakeTimers();
    const callbacks: Array<() => void> = [];
    const request = vi.fn(async () => ({
      released: false,
      addEventListener: (_name: string, callback: () => void) => callbacks.push(callback),
      release: async () => {},
    }));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    const host = mount(defineComponent({ setup: useWakeLock, template: '<div />' }));
    try {
      await host.vm.enable();
      callbacks[0]();
      expect(host.vm.active).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(host.vm.active).toBe(true);
      callbacks[1]();
      await vi.advanceTimersByTimeAsync(3999);
      expect(request).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(request).toHaveBeenCalledTimes(3);
      await host.vm.disable();
      await host.vm.enable();
      callbacks[2]();
      expect(host.vm.active).toBe(true);
      callbacks[3]();
      await host.vm.disable();
      await vi.advanceTimersByTimeAsync(60000);
      expect(request).toHaveBeenCalledTimes(4);
    } finally {
      host.unmount();
      vi.useRealTimers();
    }
  });

  it('degrades silently when wakeLock API is missing or rejects', async () => {
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: undefined,
    });
    const Host = defineComponent({
      setup() {
        return useWakeLock();
      },
      template: '<div />',
    });
    const wrapper = mount(Host);
    expect(wrapper.vm.supported).toBe(false);
    await expect(wrapper.vm.enable()).resolves.toBeUndefined();
    expect(wrapper.vm.active).toBe(false);
    wrapper.unmount();

    const rejectMock = vi.fn(async () => {
      throw new DOMException('Denied', 'NotAllowedError');
    });
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: rejectMock },
    });
    const wrapper2 = mount(Host);
    await expect(wrapper2.vm.enable()).resolves.toBeUndefined();
    expect(wrapper2.vm.active).toBe(false);
    wrapper2.unmount();
  });

  it('releases newly resolved sentinel immediately when disable happens mid-request', async () => {
    let resolveRequest!: (sentinel: WakeLockSentinel) => void;
    const releaseMock = vi.fn(async () => {});
    const pendingRequest = vi.fn(
      () =>
        new Promise<WakeLockSentinel>((resolve) => {
          resolveRequest = resolve;
        }),
    );

    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: pendingRequest },
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    const Host = defineComponent({
      setup() {
        return useWakeLock();
      },
      template: '<div />',
    });
    const wrapper = mount(Host);

    const enablePromise = wrapper.vm.enable();
    expect(pendingRequest).toHaveBeenCalledTimes(1);

    await wrapper.vm.disable();
    resolveRequest({
      released: false,
      type: 'screen',
      onrelease: null,
      release: releaseMock,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    });

    await enablePromise;
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.active).toBe(false);
    wrapper.unmount();
  });
});

describe('KioskOverlay', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function seedStores(): { ui: ReturnType<typeof useUiStore> } {
    const roomsStore = useRoomsStore();
    const devicesStore = useDevicesStore();
    const ui = useUiStore();

    const rooms: Room[] = [
      { id: 'room_a', name: '客厅', icon: null },
      { id: 'room_ext', name: '室外阳台', icon: null },
    ];
    roomsStore.setRooms(rooms);

    const devices: Record<string, Device> = {
      'room_a.temp': {
        alias: 'room_a.temp',
        name: '客厅温度',
        room: 'room_a',
        type: 'sensor',
        favorite: false,
        icon: null,
        options: { precision: 1 },
        actions: [],
        available: true,
        last_changed: null,
        pending: false,
        value: 23.4,
        unit: '°C',
        device_class: 'temperature',
      },
      'room_ext.temp': {
        alias: 'room_ext.temp',
        name: '阳台温度',
        room: 'room_ext',
        type: 'sensor',
        favorite: false,
        icon: null,
        options: { precision: 1 },
        actions: [],
        available: true,
        last_changed: null,
        pending: false,
        value: 16.2,
        unit: '°C',
        device_class: 'temperature',
      },
      'room_a.hum': {
        alias: 'room_a.hum',
        name: '客厅湿度',
        room: 'room_a',
        type: 'sensor',
        favorite: false,
        icon: null,
        options: {},
        actions: [],
        available: true,
        last_changed: null,
        pending: false,
        value: 58,
        unit: '%',
        device_class: 'humidity',
      },
    };
    devicesStore.applySnapshot(devices);
    ui.setKiosk(true, 'room_a');
    return { ui };
  }

  it('activates screensaver after 60s inactivity and resets timer on activity', async () => {
    const { ui } = seedStores();
    const wrapper = mount(KioskOverlay);

    await vi.advanceTimersByTimeAsync(50_000);
    expect(ui.screensaverActive).toBe(false);

    // Activity at 50s resets the 60s countdown
    window.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(ui.screensaverActive).toBe(false);
    expect(document.body.querySelector('.kiosk-screensaver')).toBeNull();

    await vi.advanceTimersByTimeAsync(KIOSK_IDLE_MS - 59_000);
    expect(ui.screensaverActive).toBe(true);

    const overlay = document.body.querySelector('.kiosk-screensaver') as HTMLElement | null;
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain('23.4°C');
    expect(overlay?.textContent).not.toContain('16.2°C');
    expect(overlay?.textContent).toContain('58%');

    wrapper.unmount();
  });

  it('removes stale readings while the wall display has no live snapshot', async () => {
    seedStores();
    const connection = useConnectionStore();
    const wrapper = mount(KioskOverlay);
    await vi.advanceTimersByTimeAsync(KIOSK_IDLE_MS);
    const overlay = document.body.querySelector('.kiosk-screensaver')!;
    expect(overlay.textContent).toContain('23.4°C');
    connection.setWsStatus('disconnected');
    await flushAsync();
    expect(overlay.textContent).not.toContain('23.4°C');
    expect(overlay.textContent).not.toContain('58%');
    connection.setWsStatus('connected');
    await flushAsync();
    expect(overlay.textContent).not.toContain('23.4°C');
    connection.markLiveSnapshot();
    await flushAsync();
    expect(overlay.textContent).toContain('23.4°C');
    wrapper.unmount();
  });

  it('supports night dimming and minute repositioning without dismissing screensaver', async () => {
    const { ui } = seedStores();
    ui.setNightPreview(true);
    ui.setScreensaverActive(true);

    const wrapper = mount(KioskOverlay);
    await flushAsync();

    const overlay = document.body.querySelector('.kiosk-screensaver') as HTMLElement;
    const stage = document.body.querySelector('.screensaver-stage') as HTMLElement;
    expect(overlay.dataset.night).toBe('true');
    const start = stage.style.transform;
    expect(stage.classList.contains('moving')).toBe(false);
    await vi.advanceTimersByTimeAsync(59999);
    expect(stage.style.transform).toBe(start);
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.classList.contains('moving')).toBe(true);
    await vi.advanceTimersByTimeAsync(1800);
    expect(ui.screensaverActive).toBe(true);
    expect(stage.style.transform).not.toBe(start);
    expect(stage.classList.contains('moving')).toBe(false);

    wrapper.unmount();
  });

  it('absorbs the wake tap so underlying device controls never fire', async () => {
    const { ui } = seedStores();
    ui.setScreensaverActive(true);

    const underClick = vi.fn();
    const Host = defineComponent({
      components: { KioskOverlay },
      setup() {
        const clicks = ref(0);
        return {
          clicks,
          onUnderClick() {
            clicks.value += 1;
            underClick();
          },
        };
      },
      template: `
        <div>
          <button type="button" class="under-btn" @click="onUnderClick">控制按钮</button>
          <KioskOverlay />
        </div>
      `,
    });

    // Mount into attached body container so happy-dom capture listeners on window/document intercept events
    const container = document.createElement('div');
    document.body.appendChild(container);
    const wrapper = mount(Host, { attachTo: container });
    await flushAsync();

    const overlay = document.body.querySelector('.kiosk-screensaver') as HTMLElement;
    const underBtn = wrapper.find('.under-btn').element as HTMLButtonElement;
    expect(overlay).not.toBeNull();

    // Browser touch/click sequence: pointerdown hits overlay, trailing click targets underlying button
    overlay.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    await flushAsync();
    expect(ui.screensaverActive).toBe(false);

    // Trailing click from the same physical tap MUST be swallowed
    underBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(underClick).toHaveBeenCalledTimes(0);

    // Next distinct click once awake works normally
    underBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(underClick).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  it('moves focus to screensaver, wakes on Escape, and restores previous focus', async () => {
    const { ui } = seedStores();

    const Host = defineComponent({
      components: { KioskOverlay },
      template: `
        <div>
          <button type="button" class="host-focus-btn">房间设置</button>
          <KioskOverlay />
        </div>
      `,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const wrapper = mount(Host, { attachTo: container });

    const hostBtn = wrapper.find('.host-focus-btn').element as HTMLButtonElement;
    hostBtn.focus();
    expect(document.activeElement).toBe(hostBtn);

    ui.setScreensaverActive(true);
    await flushAsync();

    const overlay = document.body.querySelector('.kiosk-screensaver') as HTMLElement | null;
    expect(overlay).not.toBeNull();
    expect(document.activeElement).toBe(overlay);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await flushAsync();

    expect(ui.screensaverActive).toBe(false);
    expect(document.body.querySelector('.kiosk-screensaver')).toBeNull();
    expect(document.activeElement).toBe(hostBtn);

    wrapper.unmount();
  });
});
