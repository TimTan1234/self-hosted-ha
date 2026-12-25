import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { Scene } from 'three';
import { createMemoryHistory, createRouter } from 'vue-router';
import { readRoom } from '@/spatial/roomFile';
import * as view from '@/spatial/view';
import { room } from '@/spatial/room';
import { lighting, type Layout } from '@/utils/room3d';
import { useDevicesStore } from '@/stores/devices';
import { useConnectionStore } from '@/stores/connection';
import type { Device } from '@/api/types';
import RoomStage from '@/components/RoomStage.vue';

const bytes = new Uint8Array(readFileSync('src/assets/rooms/living_room.bin')).buffer;

describe('3D room free orbit & spring API', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('orbit persists angle on release, applies rubber-band overshoot, and resets cleanly', async () => {
    const create = vi.spyOn(view, 'createView').mockReturnValue({
      scene: new Scene(),
      renderer: {},
      stop: vi.fn(),
      invalidate: vi.fn(),
      dispose: vi.fn(),
      start: vi.fn(async () => {}),
      drawNow: vi.fn(),
      cover: vi.fn(),
      animate: (_ms: number, draw: (t: number) => void) => draw(1),
    } as unknown as ReturnType<typeof view.createView>);

    const canvas = { clientWidth: 390, clientHeight: 844 } as HTMLCanvasElement;
    const stage = room(canvas, false, () => ({ x: 8, y: 148, width: 374, height: 400 } as DOMRect));
    try {
      const data = await readRoom(bytes.slice(0));
      const layout: Layout = {
        room: 'living_room',
        size: data.S.size as [number, number, number],
        wall: { azimuth: 34, elevation: 32 },
        phone: { azimuth: 34, elevation: 40 },
        devices: [],
      };
      stage.set(data, layout, lighting(data.S, layout, [], 1));

      // Orbit within safe range stays put after release instead of snapping to 0.
      stage.orbit(20, 8);
      expect(stage.angles().turn).toBeCloseTo(20, 3);
      expect(stage.angles().tilt).toBeCloseTo(8, 3);
      stage.releaseOrbit(0, 0);
      expect(stage.angles().turn).toBeCloseTo(20, 3);
      expect(stage.angles().tilt).toBeCloseTo(8, 3);

      // Overshooting past maxTurn is softened by rubberBand and snaps back to maxTurn on release.
      const { maxTurn } = stage.angles();
      stage.orbit(maxTurn + 40, 0);
      expect(stage.angles().turn).toBeGreaterThan(maxTurn);
      expect(stage.angles().turn).toBeLessThan(maxTurn + 15);
      stage.releaseOrbit(0, 0);
      expect(stage.angles().turn).toBeCloseTo(maxTurn, 3);

      // resetView smoothly returns to 0,0.
      stage.resetView();
      expect(stage.angles().turn).toBe(0);
      expect(stage.angles().tilt).toBe(0);

      // Legacy rotate(15) stays compatible.
      stage.rotate(15);
      expect(stage.angles().turn).toBe(15);
    } finally {
      stage.dispose();
      create.mockRestore();
    }
  });
});

describe('RoomStage focus, unfocus & accidental tap guard', () => {
  const mockStage = {
    set: vi.fn(),
    prepare: vi.fn(async () => {}),
    update: vi.fn(),
    air: vi.fn(),
    focus: vi.fn(),
    angles: vi.fn(() => ({ turn: 0, tilt: 0, minTurn: -28, maxTurn: 50, minTilt: -24, maxTilt: 28 })),
    orbit: vi.fn(),
    releaseOrbit: vi.fn(),
    resetView: vi.fn(),
    rotate: vi.fn(),
    transitionIn: vi.fn(),
    enter: vi.fn(() => () => {}),
    position: vi.fn(),
    reframe: vi.fn(),
    cover: vi.fn(),
    dispose: vi.fn(),
  };

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function mountStage() {
    const modRoom = await import('@/spatial/room');
    vi.spyOn(modRoom, 'loadRoom').mockResolvedValue({ S: { size: [5, 2.7, 4], wall: 0.2, planes: [], max: [], width: 4, L: 1, lay: {} } } as never);
    vi.spyOn(modRoom, 'room').mockReturnValue(mockStage as never);

    const devices = useDevicesStore();
    const connection = useConnectionStore();
    connection.setWsStatus('connected');
    connection.markLiveSnapshot();

    const fan: Device = {
      alias: 'living_room.fan',
      name: '风扇',
      room: 'living_room',
      type: 'fan',
      on: true,
      percentage: 50,
      preset_mode: null,
      preset_modes: [],
      oscillating: false,
      direction: null,
      favorite: false,
      icon: null,
      options: {},
      actions: ['turn_on', 'turn_off', 'toggle', 'set_percentage'],
      available: true,
      last_changed: null,
      pending: false,
    };
    const lamp: Device = {
      alias: 'living_room.lamp',
      name: '吊灯',
      room: 'living_room',
      type: 'light',
      on: false,
      brightness: null,
      color_temp_k: null,
      rgb: null,
      color_modes: [],
      favorite: false,
      icon: null,
      options: {},
      actions: ['turn_on', 'turn_off', 'toggle'],
      available: true,
      last_changed: null,
      pending: false,
    };
    devices.applySnapshot({ [fan.alias]: fan, [lamp.alias]: lamp });
    const toggleSpy = vi.spyOn(devices, 'toggleDevicePower').mockResolvedValue(null as never);

    const layout: Layout = {
      room: 'living_room',
      size: [5, 2.7, 4],
      wall: { azimuth: 34, elevation: 32 },
      phone: { azimuth: 34, elevation: 40 },
      devices: [
        { alias: fan.alias, at: [1, 1, 1], fan: true },
        { alias: lamp.alias, at: [2, 2, 2] },
      ],
    };

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/room/:id', name: 'room', component: { template: '<div />' } }],
    });
    await router.push('/room/living_room');
    await router.isReady();

    const wrapper = mount(RoomStage, {
      props: { source: { layout, url: 'living_room.bin' }, devices: [fan, lamp] },
      global: { plugins: [router] },
      attachTo: document.body,
    });
    await nextTick();
    await new Promise(r => setTimeout(r, 20));
    await nextTick();
    return { wrapper, toggleSpy, fan, lamp };
  }

  it('unfocuses on canvas tap, close button, and outside tap, and prevents accidental light toggle while zoomed', async () => {
    const { wrapper, toggleSpy, fan, lamp } = await mountStage();
    try {
      const fanBtn = wrapper.find(`.marker[data-alias="${fan.alias}"]`);
      const lampBtn = wrapper.find(`.marker[data-alias="${lamp.alias}"]`);
      vi.spyOn(fanBtn.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 40, 44, 44));
      vi.spyOn(lampBtn.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 40, 44, 44));

      // Long-press / focus fan without toggling it.
      await fanBtn.trigger('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 62, clientY: 62 });
      await new Promise(r => setTimeout(r, 750));
      await fanBtn.trigger('pointerup', { button: 0, isPrimary: true, pointerId: 1, clientX: 62, clientY: 62 });
      await nextTick();
      expect(fanBtn.attributes('aria-current')).toBe('true');
      expect(toggleSpy).not.toHaveBeenCalled();

      // Clicking the lamp while zoomed on fan ONLY switches focus to lamp; does NOT turn on lamp!
      await lampBtn.trigger('pointerdown', { button: 0, isPrimary: true, pointerId: 3, clientX: 222, clientY: 62 });
      await lampBtn.trigger('pointerup', { button: 0, isPrimary: true, pointerId: 3, clientX: 222, clientY: 62 });
      await lampBtn.trigger('click', { detail: 1, clientX: 222, clientY: 62 });
      await nextTick();
      expect(lampBtn.attributes('aria-current')).toBe('true');
      expect(toggleSpy).not.toHaveBeenCalled();

      // Clicking the currently focused lamp again exits focus without toggling it!
      await lampBtn.trigger('click', { detail: 1, clientX: 222, clientY: 62 });
      await nextTick();
      expect(wrapper.find('.marker[aria-current="true"]').exists()).toBe(false);
      expect(toggleSpy).not.toHaveBeenCalled();

      // Re-focus lamp via click from panoramic view DOES toggle + focus (existing quick-toggle contract).
      await lampBtn.trigger('click', { detail: 1, clientX: 222, clientY: 62 });
      await nextTick();
      expect(lampBtn.attributes('aria-current')).toBe('true');
      expect(toggleSpy).toHaveBeenCalledTimes(1);
      expect(toggleSpy).toHaveBeenLastCalledWith(lamp.alias);

      // Clicking close button exits focus.
      await wrapper.find('.close-focus').trigger('click');
      await nextTick();
      expect(wrapper.find('.marker[aria-current="true"]').exists()).toBe(false);

      // Re-focus then tap canvas blank exits focus without toggling.
      toggleSpy.mockClear();
      await lampBtn.trigger('click', { detail: 1, clientX: 222, clientY: 62 });
      await nextTick();
      expect(lampBtn.attributes('aria-current')).toBe('true');
      const canvasEl = wrapper.find('canvas');
      await canvasEl.trigger('pointerdown', { button: 0, isPrimary: true, pointerId: 2, clientX: 10, clientY: 10 });
      await canvasEl.trigger('pointerup', { button: 0, isPrimary: true, pointerId: 2, clientX: 10, clientY: 10 });
      await nextTick();
      expect(wrapper.find('.marker[aria-current="true"]').exists()).toBe(false);

      // Re-focus then tap empty document area outside dock/markers exits focus.
      await lampBtn.trigger('click', { detail: 1, clientX: 222, clientY: 62 });
      await nextTick();
      const emptyDiv = document.createElement('div');
      document.body.appendChild(emptyDiv);
      emptyDiv.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
      await nextTick();
      expect(wrapper.find('.marker[aria-current="true"]').exists()).toBe(false);
      emptyDiv.remove();
    } finally {
      wrapper.unmount();
    }
  });
});
