import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeWsClient, type SocketLike } from '@/api/ws';

class MockWebSocket implements SocketLike {
  static instances: MockWebSocket[] = [];
  static readonly OPEN = 1;

  readonly url: string;
  readyState = 0;
  sent: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  triggerUnexpectedClose(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: 'lost' } as CloseEvent);
  }
}

describe('HomeWsClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('builds ws/wss URL with encoded token from location', () => {
    const client = new HomeWsClient({
      WebSocketCtor: MockWebSocket,
      location: { protocol: 'https:', host: 'home.example.com' },
    });
    expect(client.buildUrl('tok a/b')).toBe('wss://home.example.com/ws?token=tok%20a%2Fb');
  });

  it('uses exponential backoff 1s -> 2s -> 4s capped at 30s', () => {
    const client = new HomeWsClient({
      WebSocketCtor: MockWebSocket,
      random: () => 0.5, // zero jitter
      initialRetryMs: 1000,
      maxRetryMs: 30_000,
    });

    client.connect('abc');
    expect(MockWebSocket.instances).toHaveLength(1);

    const expectedDelays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
      const delay = expectedDelays[i]!;
      const current = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
      current.triggerUnexpectedClose(1006);

      vi.advanceTimersByTime(delay - 1);
      expect(MockWebSocket.instances).toHaveLength(i + 1);

      vi.advanceTimersByTime(1);
    }

    expect(MockWebSocket.instances).toHaveLength(expectedDelays.length + 1);
    client.disconnect();
  });

  it('sends 25s heartbeat ping and reconnects if pong misses 10s deadline', () => {
    const statuses: string[] = [];
    const client = new HomeWsClient({
      WebSocketCtor: MockWebSocket,
      random: () => 0.5,
      onStatus: (s) => statuses.push(s),
    });

    client.connect('abc');
    const ws1 = MockWebSocket.instances[0]!;
    ws1.triggerOpen();

    // First heartbeat: 25s ping + prompt pong keeps socket alive
    vi.advanceTimersByTime(25_000);
    expect(JSON.parse(ws1.sent[0]!)).toEqual({ type: 'ping' });
    ws1.triggerMessage({ type: 'pong' });
    vi.advanceTimersByTime(10_000);
    expect(MockWebSocket.instances).toHaveLength(1);

    // Second heartbeat: missing pong -> 10s later closes and schedules reconnect (1s)
    vi.advanceTimersByTime(15_000); // reach 50s total
    expect(JSON.parse(ws1.sent[1]!)).toEqual({ type: 'ping' });
    vi.advanceTimersByTime(10_000);
    expect(statuses).toContain('disconnected');

    vi.advanceTimersByTime(1000);
    expect(MockWebSocket.instances).toHaveLength(2);
    client.disconnect();
  });

  it('reconnects immediately on visibilitychange (visible) and online events', () => {
    const docListeners: Record<string, Array<() => void>> = {};
    const winListeners: Record<string, Array<() => void>> = {};
    const docTarget = {
      visibilityState: 'hidden' as DocumentVisibilityState,
      addEventListener: (ev: string, cb: EventListenerOrEventListenerObject) => {
        (docListeners[ev] ??= []).push(cb as () => void);
      },
      removeEventListener: (ev: string, cb: EventListenerOrEventListenerObject) => {
        docListeners[ev] = (docListeners[ev] ?? []).filter((fn) => fn !== cb);
      },
    };
    const winTarget = {
      addEventListener: (ev: string, cb: EventListenerOrEventListenerObject) => {
        (winListeners[ev] ??= []).push(cb as () => void);
      },
      removeEventListener: (ev: string, cb: EventListenerOrEventListenerObject) => {
        winListeners[ev] = (winListeners[ev] ?? []).filter((fn) => fn !== cb);
      },
    };

    const client = new HomeWsClient({
      WebSocketCtor: MockWebSocket,
      documentTarget: docTarget,
      windowTarget: winTarget,
      random: () => 0.5,
    });

    client.connect('abc');
    MockWebSocket.instances[0]!.triggerUnexpectedClose(1006);

    docTarget.visibilityState = 'visible';
    docListeners.visibilitychange?.forEach((fn) => fn());
    expect(MockWebSocket.instances).toHaveLength(2);

    MockWebSocket.instances[1]!.triggerUnexpectedClose(1006);
    winListeners.online?.forEach((fn) => fn());
    expect(MockWebSocket.instances).toHaveLength(3);

    client.disconnect();
  });

  it('stops reconnecting and triggers onAuthFailed on close code 4401', () => {
    const onAuthFailed = vi.fn();
    const client = new HomeWsClient({
      WebSocketCtor: MockWebSocket,
      onAuthFailed,
    });

    client.connect('bad-token');
    MockWebSocket.instances[0]!.triggerUnexpectedClose(4401);

    vi.advanceTimersByTime(60_000);
    expect(onAuthFailed).toHaveBeenCalledTimes(1);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it('sendAction emits JSON frame when OPEN and returns null when closed', () => {
    const client = new HomeWsClient({ WebSocketCtor: MockWebSocket });
    expect(client.sendAction('a.b', 'toggle')).toBeNull();

    client.connect('tok');
    const ws = MockWebSocket.instances[0]!;
    expect(client.sendAction('a.b', 'toggle')).toBeNull();

    ws.triggerOpen();
    const id = client.sendAction('a.b', 'turn_on', { brightness: 60 }, 'fixed-1');
    expect(id).toBe('fixed-1');
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      type: 'action',
      request_id: 'fixed-1',
      alias: 'a.b',
      action: 'turn_on',
      params: { brightness: 60 },
    });
    client.disconnect();
  });
});
