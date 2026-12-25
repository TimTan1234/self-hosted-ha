import { mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, expect, it, vi } from 'vitest';
import { flight, usePageMotion } from '@/utils/flight';

afterEach(() => {
  flight.room = '';
  flight.spatial = false;
  flight.pair = false;
  flight.instant = false;
  flight.from = '';
  flight.to = '';
  flight.lift = undefined;
  flight.cancel = undefined;
  flight.land = undefined;
  vi.unstubAllGlobals();
});

it('treats room-to-garage switches as page transitions, but not room-to-room switches', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/room/:id?', name: 'room', component: { template: '<div />' } },
      { path: '/settings', name: 'settings', component: { template: '<div />' } },
    ],
  });
  await router.push('/room/living_room');
  await router.isReady();

  const host = mount(defineComponent({
    setup() {
      usePageMotion(() => 'living_room', () => true, () => 'garage');
      return () => null;
    },
  }), { global: { plugins: [router] } });

  try {
    await router.push('/room/bedroom');
    expect(flight.pair).toBe(false);
    expect(flight.room).toBe('bedroom');

    await router.push('/room/garage');
    expect(flight.pair).toBe(true);
    expect(flight.room).toBe('garage');

    await router.push('/room/living_room');
    expect(flight.pair).toBe(true);
    expect(flight.room).toBe('living_room');

    await router.push('/room');
    expect(flight.pair).toBe(false);
    expect(flight.room).toBe('living_room');

    await router.push('/room/garage');
    expect(flight.pair).toBe(true);

    await router.push('/');
    expect(flight.pair).toBe(true);

    await router.push('/room/garage');
    expect(flight.pair).toBe(true);

    await router.push('/settings');
    expect(flight.pair).toBe(false);
  } finally {
    host.unmount();
  }
});

it('fades late-mounted room parts with remaining delay and stops once inert', async () => {
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  const calls: Array<{ el: Element; options: KeyframeAnimationOptions }> = [];
  const originalAnimate = Element.prototype.animate;
  Element.prototype.animate = function (_frames, options) {
    calls.push({ el: this, options: options as KeyframeAnimationOptions });
    return { cancel: vi.fn() } as unknown as Animation;
  };
  const flushObserver = () => new Promise(resolve => setTimeout(resolve, 0));

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/room/:id?', name: 'room', component: { template: '<div />' } },
    ],
  });
  await router.push('/');
  await router.isReady();

  let motion!: ReturnType<typeof usePageMotion>;
  const host = mount(defineComponent({
    setup() {
      motion = usePageMotion(() => 'living_room', () => true, () => 'garage');
      return () => null;
    },
  }), { global: { plugins: [router] } });

  const page = document.createElement('div');
  page.className = 'room-page';
  const header = document.createElement('header');
  page.append(header);
  document.body.append(page);

  try {
    flight.pair = true;
    const done = vi.fn();
    motion.onEnter(page, done);
    expect(done).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].el).toBe(header);
    expect(calls[0].options).toMatchObject({ duration: 200, delay: 110 });

    now += 40;
    const other = document.createElement('button');
    other.className = 'other';
    page.append(other);
    await flushObserver();
    expect(calls).toHaveLength(2);
    expect(calls[1].el).toBe(other);
    expect(calls[1].options).toMatchObject({ duration: 200, delay: 70 });

    now += 110;
    const dock = document.createElement('div');
    dock.className = 'room-dock';
    page.append(dock);
    await flushObserver();
    expect(calls).toHaveLength(3);
    expect(calls[2].el).toBe(dock);
    expect(calls[2].options).toMatchObject({ duration: 200, delay: 0 });

    page.inert = true;
    now += 20;
    const whileInert = document.createElement('div');
    whileInert.className = 'room-dock';
    page.append(whileInert);
    await flushObserver();
    expect(calls).toHaveLength(3);
  } finally {
    page.inert = true;
    host.unmount();
    page.remove();
    await flushObserver();
    Element.prototype.animate = originalAnimate;
    vi.restoreAllMocks();
  }
});
