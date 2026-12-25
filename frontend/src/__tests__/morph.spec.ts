import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import ViewSwitch from '@/components/ViewSwitch.vue';
import { cancelMorph, morph } from '@/utils/morph';

interface RecordedAnimation {
  el: Element;
  frames: Keyframe[];
  options: number | KeyframeAnimationOptions | undefined;
  animation: Animation;
}

function rect(x: number, y: number, width: number, height: number) {
  return new DOMRect(x, y, width, height);
}

describe('morph', () => {
  let recorded: RecordedAnimation[];
  let reducedMotion: boolean;
  let originalAnimate: typeof Element.prototype.animate;
  let originalGetAnimations: typeof Element.prototype.getAnimations;

  beforeEach(() => {
    vi.useFakeTimers();
    recorded = [];
    reducedMotion = false;
    document.body.innerHTML = '';
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: reducedMotion })));
    originalAnimate = Element.prototype.animate;
    originalGetAnimations = Element.prototype.getAnimations;
    Element.prototype.animate = function (frames, options) {
      const animation = {
        cancel: vi.fn(),
        onfinish: null,
        oncancel: null,
      } as unknown as Animation;
      recorded.push({
        el: this,
        frames: Array.isArray(frames) ? frames : [],
        options,
        animation,
      });
      return animation;
    };
    Element.prototype.getAnimations = function () {
      return [];
    };
  });

  afterEach(() => {
    cancelMorph();
    Element.prototype.animate = originalAnimate;
    Element.prototype.getAnimations = originalGetAnimations;
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function buildStage(page: HTMLElement) {
    const stage = document.createElement('div');
    stage.className = 'room-stage';
    const canvas = document.createElement('canvas');
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    const dot = document.createElement('button');
    dot.id = 'dot-lamp';
    dot.className = 'marker active';
    dot.dataset.alias = 'living_room.lamp';
    vi.spyOn(dot, 'getBoundingClientRect').mockReturnValue(rect(180, 220, 44, 44));
    const dock = document.createElement('div');
    dock.className = 'room-dock';
    stage.append(canvas, sheet, dot, dock);
    page.append(stage);
    return { stage, dot };
  }

  function buildCards(page: HTMLElement) {
    const content = document.createElement('div');
    content.className = 'room-content';
    const grid = document.createElement('section');
    grid.className = 'tile-grid';
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue(rect(16, 160, 358, 220));

    const lamp = document.createElement('article');
    lamp.id = 'tile-lamp';
    lamp.className = 'tile';
    lamp.dataset.alias = 'living_room.lamp';
    vi.spyOn(lamp, 'getBoundingClientRect').mockReturnValue(rect(16, 160, 174, 100));
    Object.defineProperty(lamp, 'offsetWidth', { configurable: true, value: 174 });

    const fan = document.createElement('article');
    fan.id = 'tile-fan';
    fan.className = 'tile';
    fan.dataset.alias = 'living_room.fan';
    vi.spyOn(fan, 'getBoundingClientRect').mockReturnValue(rect(200, 160, 174, 100));
    Object.defineProperty(fan, 'offsetWidth', { configurable: true, value: 174 });

    grid.append(lamp, fan);
    const readings = document.createElement('section');
    readings.className = 'readings';
    vi.spyOn(readings, 'getBoundingClientRect').mockReturnValue(rect(16, 400, 358, 60));
    content.append(grid, readings);
    page.append(content);
    return { content, grid, lamp, fan, readings };
  }

  it('grows lit cards from their dots, fades cards without dots, strips id/data-alias on copies, and cleans up', async () => {
    const page = document.createElement('div');
    page.className = 'room-page';
    document.body.append(page);
    buildStage(page);

    let cards!: ReturnType<typeof buildCards>;
    await morph(page, false, () => {
      page.replaceChildren();
      cards = buildCards(page);
    });

    const ghost = document.body.querySelector<HTMLElement>('body > div[inert]');
    expect(ghost).not.toBeNull();
    expect(ghost?.getAttribute('aria-hidden')).toBe('true');
    expect(ghost?.querySelector('canvas')).toBeNull();
    expect(ghost?.querySelector('.sheet')).toBeNull();
    expect(ghost?.querySelector('[id]')).toBeNull();
    expect(ghost?.querySelector('[data-alias]')).toBeNull();
    expect(ghost?.querySelector<HTMLElement>('.room-stage')?.style.zIndex).toBe('21');

    const lampMove = recorded.find(item => item.el === cards.lamp && item.options === 480);
    expect(lampMove).toBeDefined();
    expect(lampMove?.frames).toHaveLength(31);
    expect(String(lampMove?.frames[0]?.transform)).toContain('scale(0.14)');

    const fanFade = recorded.find(item => item.el === cards.fan);
    expect(fanFade).toBeDefined();
    expect(fanFade?.frames).toEqual([
      { opacity: 0, transform: 'translate(0, 10px)' },
      { opacity: 1, transform: 'none' },
    ]);
    expect(fanFade?.options).toMatchObject({ duration: 300, fill: 'backwards' });

    await vi.advanceTimersByTimeAsync(160);
    expect(document.querySelector('[inert]')).toBeNull();
  });

  it('skips clones and swaps immediately when prefers-reduced-motion is enabled', async () => {
    reducedMotion = true;
    const page = document.createElement('div');
    document.body.append(page);
    buildStage(page);

    const swapToCards = vi.fn(() => {
      page.replaceChildren();
      buildCards(page);
    });
    await morph(page, false, swapToCards);
    expect(swapToCards).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[inert]')).toBeNull();
    expect(recorded).toHaveLength(0);

    const swapTo3d = vi.fn(() => {
      page.replaceChildren();
      buildStage(page);
    });
    await morph(page, true, swapTo3d);
    expect(swapTo3d).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[inert]')).toBeNull();
    expect(recorded).toHaveLength(0);
  });

  it('leaves no remnants after toggling back and forth, mid-transition reversal, or cancellation', async () => {
    const page = document.createElement('div');
    document.body.append(page);
    buildCards(page);

    await morph(page, true, () => {
      page.replaceChildren();
      buildStage(page);
    });

    const ghost = page.querySelector<HTMLElement>('[inert]');
    expect(ghost).not.toBeNull();
    expect(ghost?.getAttribute('aria-hidden')).toBe('true');
    expect(ghost?.querySelector('[id]')).toBeNull();
    expect(ghost?.querySelector('[data-alias]')).toBeNull();

    const copies = [...ghost!.querySelectorAll<HTMLElement>('.tile')];
    expect(copies).toHaveLength(2);
    const shrinkMove = recorded.find(item => item.el === copies[0] && typeof item.options === 'object' && item.options?.duration === 340);
    expect(String(shrinkMove?.frames[1]?.transform)).toContain('scale(0.14)');
    const fanFadeOut = recorded.find(item => item.el === copies[1] && typeof item.options === 'object' && item.options?.duration === 140);
    expect(fanFadeOut).toBeDefined();

    // Reverse halfway through shrink: previous ghost is replaced and mid-flight tile rect is reused.
    vi.spyOn(copies[0], 'getBoundingClientRect').mockReturnValue(rect(100, 190, 87, 50));
    Object.defineProperty(copies[0], 'offsetWidth', { configurable: true, value: 174 });
    await vi.advanceTimersByTimeAsync(100);
    let cards!: ReturnType<typeof buildCards>;
    await morph(page, false, () => {
      page.replaceChildren();
      cards = buildCards(page);
    });
    expect(page.querySelector('[inert]')).toBeNull();
    const reversedGrow = recorded.find(item => item.el === cards.lamp && item.options === 480);
    expect(String(reversedGrow?.frames[0]?.transform)).toContain('scale(0.5)');

    await vi.advanceTimersByTimeAsync(500);
    expect(document.querySelector('[inert]')).toBeNull();

    // Switching back and cancelling immediately cleans up the ghost layer.
    await morph(page, true, () => {
      page.replaceChildren();
      buildStage(page);
    });
    expect(page.querySelector('[inert] .tile')).not.toBeNull();
    cancelMorph();
    expect(document.querySelector('[inert]')).toBeNull();
  });
});

describe('ViewSwitch', () => {
  let rafQueue: FrameRequestCallback[];

  beforeEach(() => {
    vi.useFakeTimers();
    rafQueue = [];
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function flushFrames() {
    while (rafQueue.length) {
      const batch = rafQueue.splice(0);
      for (const cb of batch) cb(performance.now());
    }
    await vi.runAllTimersAsync();
    await nextTick();
  }

  it('emits only the last selection when clicking both options rapidly', async () => {
    const wrapper = mount(ViewSwitch, { props: { spatial: true } });
    const view3d = wrapper.get('button[aria-label="3D 视图"]');
    const cards = wrapper.get('button[aria-label="卡片视图"]');

    await cards.trigger('click');
    expect(cards.attributes('aria-checked')).toBe('true');
    await view3d.trigger('click');
    expect(view3d.attributes('aria-checked')).toBe('true');

    await flushFrames();
    expect(wrapper.emitted('select')).toEqual([[true]]);

    // Triple click before paint: false -> true -> false should emit only once with false.
    await cards.trigger('click');
    await view3d.trigger('click');
    await cards.trigger('click');
    await flushFrames();
    expect(wrapper.emitted('select')).toEqual([[true], [false]]);

    wrapper.unmount();
  });

  it('does not emit after unmount', async () => {
    const wrapper = mount(ViewSwitch, { props: { spatial: true } });
    await wrapper.get('button[aria-label="卡片视图"]').trigger('click');
    wrapper.unmount();
    await flushFrames();
    expect(wrapper.emitted('select')).toBeUndefined();
  });
});
