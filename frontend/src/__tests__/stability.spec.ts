import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { defineComponent, nextTick } from 'vue';
import { apiFetch } from '@/api/http';
import { clearToken, getToken, setToken } from '@/api/auth';
import { WakeWordClient } from '@/api/wakeWord';
import { AssistantLiveClient } from '@/api/assistantLive';
import { copyToClipboard } from '@/utils/clipboard';
import { useAssistantStore } from '@/stores/assistant';
import { useWakeLock } from '@/composables/useWakeLock';
import { loadRoom } from '@/spatial/room';
import KioskOverlay from '@/components/KioskOverlay.vue';
import { useUiStore } from '@/stores/ui';

describe('stability fixes', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('copyToClipboard falls back to execCommand when clipboard API is absent', async () => {
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const origExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const execMock = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execMock });
    try {
      await expect(copyToClipboard('http://192.168.1.2:8080/?token=abc')).resolves.toBe(true);
      expect(execMock).toHaveBeenCalledWith('copy');
    } finally {
      if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
      if (origExec) Object.defineProperty(document, 'execCommand', origExec);
      else Reflect.deleteProperty(document, 'execCommand');
    }
  });

  it('assistant fetchStatus keeps prior enabled state on transient failure and recovers', async () => {
    setToken('tok-1');
    const store = useAssistantStore();
    let statusCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/assistant/pending')) {
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      statusCalls += 1;
      if (statusCalls === 1) {
        return new Response(
          JSON.stringify({
            enabled: true,
            name: '管家',
            requests_today: 1,
            daily_limit: 500,
            speaker_playback: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (statusCalls === 2) {
        return new Response('bad gateway', { status: 502 });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await store.fetchStatus();
    expect(store.enabled).toBe(true);
    expect(store.statusLoaded).toBe(true);

    store.statusLoaded = false;
    await store.fetchStatus();
    expect(store.enabled).toBe(true);
    expect(store.statusLoaded).toBe(false);

    await store.fetchStatus();
    expect(store.enabled).toBe(false);
    expect(store.statusLoaded).toBe(true);
  });

  it('auth keeps an in-memory token fallback when localStorage throws', () => {
    const spyGet = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const spySet = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const spyRemove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      setToken('mem-tok');
      expect(getToken()).toBe('mem-tok');
      clearToken();
      expect(getToken()).toBeNull();

      spyGet.mockImplementation(() => null);
      setToken('quota-tok');
      expect(getToken()).toBe('quota-tok');
      clearToken();
      expect(getToken()).toBeNull();
    } finally {
      spyGet.mockRestore();
      spySet.mockRestore();
      spyRemove.mockRestore();
    }
  });

  it('apiFetch enforces timeoutMs even when an external AbortSignal is passed', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
    })));
    const external = new AbortController();
    const promise = apiFetch('/api/rooms', {
      tokenOverride: 'tok',
      signal: external.signal,
      timeoutMs: 100,
    });
    const assertion = expect(promise).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await assertion;
  });

  it('useWakeLock keeps retrying after a transient failure once previously granted', async () => {
    vi.useFakeTimers();
    let releaseCb: (() => void) | null = null;
    const request = vi.fn()
      .mockResolvedValueOnce({
        released: false,
        addEventListener: (_n: string, cb: () => void) => { releaseCb = cb; },
        release: async () => {},
      })
      .mockRejectedValueOnce(new DOMException('busy', 'NotAllowedError'))
      .mockResolvedValueOnce({
        released: false,
        addEventListener: vi.fn(),
        release: async () => {},
      });
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    const host = mount(defineComponent({ setup: useWakeLock, template: '<div />' }));
    try {
      await host.vm.enable();
      expect(host.vm.active).toBe(true);
      releaseCb!();
      await vi.advanceTimersByTimeAsync(2000);
      expect(request).toHaveBeenCalledTimes(2);
      expect(host.vm.active).toBe(false);
      await vi.advanceTimersByTimeAsync(4000);
      expect(request).toHaveBeenCalledTimes(3);
      expect(host.vm.active).toBe(true);
    } finally {
      host.unmount();
    }
  });

  it('WakeWordClient stops reconnecting and fires onAuthFailed on 4401', () => {
    vi.useFakeTimers();
    const sockets: Array<{ onclose: ((ev: CloseEvent) => void) | null; close: () => void }> = [];
    class FakeWS {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      constructor() { sockets.push(this); }
    }
    vi.stubGlobal('WebSocket', FakeWS);
    const onAuthFailed = vi.fn();
    const client = new WakeWordClient({
      token: 'bad', room: 'living', terminal: 't1', status: vi.fn(), wake: vi.fn(), onAuthFailed,
    });
    client.connect();
    sockets[0]!.onclose?.({ code: 4401 } as CloseEvent);
    vi.advanceTimersByTime(60_000);
    expect(onAuthFailed).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);
  });

  it('AssistantLiveClient triggers onAuthFailed on 4401 and times out stalled handshake', () => {
    vi.useFakeTimers();
    const instances: FakeLiveWS[] = [];
    class FakeLiveWS {
      static OPEN = 1;
      binaryType: BinaryType = 'arraybuffer';
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      constructor() { instances.push(this); }
    }

    const onAuthFailed = vi.fn();
    const onEnded = vi.fn();
    const c1 = new AssistantLiveClient({
      token: 'bad',
      WebSocketCtor: FakeLiveWS,
      onAuthFailed,
      onEnded,
    });
    c1.connect();
    instances[0]!.onclose?.({ code: 4401 } as CloseEvent);
    expect(onAuthFailed).toHaveBeenCalledTimes(1);
    expect(onEnded).toHaveBeenCalledWith('unauthorized');

    const onTimeoutEnded = vi.fn();
    const c2 = new AssistantLiveClient({
      token: 'ok',
      WebSocketCtor: FakeLiveWS,
      handshakeTimeoutMs: 500,
      onEnded: onTimeoutEnded,
    });
    c2.connect();
    vi.advanceTimersByTime(500);
    expect(onTimeoutEnded).toHaveBeenCalledWith('upstream_error');
  });

  it('loadRoom isolates aborts across concurrent waiters', async () => {
    const mockData = { S: { version: 1 } };
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn((_url, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      resolveFetch = resolve;
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    const mod = await import('@/spatial/roomFile');
    vi.spyOn(mod, 'readRoom').mockResolvedValue(mockData as never);

    const a = new AbortController();
    const b = new AbortController();
    const p1 = loadRoom('shared-waiters.bin', a.signal);
    const p2 = loadRoom('shared-waiters.bin', b.signal);
    expect(p1).toBe(p2);

    a.abort();
    resolveFetch(new Response(new Uint8Array([1, 2, 3])));
    expect((await p2).S.version).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('KioskOverlay promotes popover when supported', async () => {
    const showPopover = vi.fn();
    const hidePopover = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: showPopover });
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value: hidePopover });
    try {
      const ui = useUiStore();
      ui.setKiosk(true, 'living_room');
      const wrapper = mount(KioskOverlay);
      ui.setScreensaverActive(true);
      await nextTick();
      await nextTick();
      expect(document.body.querySelector('.kiosk-screensaver')?.getAttribute('popover')).toBe('manual');
      wrapper.unmount();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
      Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
    }
  });
});
