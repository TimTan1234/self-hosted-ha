import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToken, setToken, WAKE_WORD_KEY } from '@/api/auth';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useUiStore } from '@/stores/ui';

const mic = {
  start: vi.fn<() => Promise<void>>(),
  stop: vi.fn(),
  cue: vi.fn(),
  send: (_frame: ArrayBuffer) => {},
  lost: () => {},
};

vi.mock('@/utils/liveAudio', () => ({
  checkLiveVoiceSupport: () => ({ ok: true }),
  LiveAudioEngine: class {
    constructor(opts: { onInputEnded: () => void }) { mic.lost = opts.onInputEnded; }
    prepareContext() {}
    startCapture(send: (frame: ArrayBuffer) => void) { mic.send = send; return mic.start(); }
    stop = mic.stop;
    interruptPlayback() {}
    playCue = mic.cue;
  },
}));

vi.mock('@/api/http', async (original) => ({
  ...await original<typeof import('@/api/http')>(),
  getAssistantStatus: async () => { throw new Error('offline'); },
  getAssistantPending: async () => [],
}));

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  sent: (string | ArrayBuffer)[] = [];
  onopen?: () => void;
  onmessage?: (msg: { data: string }) => void;
  onclose?: () => void;

  constructor(readonly url: string) { Socket.all.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  close() { this.readyState = 3; this.onclose?.(); }
  send(value: string | ArrayBuffer) { this.sent.push(value); }
  message(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  status(wakeword: string) { this.message({ type: 'status', wakeword }); }
}

function visibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

const frame = new ArrayBuffer(1280);
const cap = {
  enabled: true, name: '管家', requests_today: 0, daily_limit: 100,
  speaker_playback: false, wakeword_enabled: true, live_quota_available: true,
};
let assistant: ReturnType<typeof useAssistantStore>;

function openDetector() {
  assistant.setWakeEnabled(true);
  const socket = Socket.all.at(-1)!;
  socket.open();
  socket.status('ok');
  return socket;
}

describe('optional local wake word', () => {
  beforeEach(() => {
    localStorage.clear();
    setToken('a+b');
    setActivePinia(createPinia());
    Socket.all = [];
    vi.stubGlobal('WebSocket', Socket);
    visibility('visible');
    useConnectionStore().setWsStatus('connected');
    useUiStore().setKiosk(true, 'bedroom');
    assistant = useAssistantStore();
    assistant.setTerminalId('wall');
    assistant.status = { ...cap };
    assistant.beginWakeSession('a+b');
  });

  afterEach(() => {
    assistant.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, 'visibilityState');
    clearToken();
  });

  it('requires explicit consent and authenticated sync, then waits for a ready detector', async () => {
    expect(Socket.all).toHaveLength(0);
    const connection = useConnectionStore();
    connection.setWsStatus('disconnected');
    assistant.setWakeEnabled(true);
    expect(localStorage.getItem(WAKE_WORD_KEY)).toBe('1');
    connection.setWsStatus('connected');
    expect(Socket.all).toHaveLength(0);
    connection.markLiveSnapshot();
    const ws = Socket.all[0]!;
    expect(new URL(ws.url).searchParams.get('token')).toBe('a+b');
    ws.open();
    expect(JSON.parse(String(ws.sent[0]))).toEqual({ type: 'hello', terminal: 'wall', room: 'bedroom' });
    ws.status('unavailable');
    expect(assistant.wakeLabel).toContain('暂不可用');
    expect(mic.start).not.toHaveBeenCalled();
    ws.status('ok');
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    mic.send(new ArrayBuffer(4));
    mic.send(new ArrayBuffer(641));
    ws.bufferedAmount = 1_000_000;
    mic.send(frame);
    expect(ws.sent).toHaveLength(1);
    ws.bufferedAmount = 0;
    mic.send(frame);
    expect(ws.sent.at(-1)).toBe(frame);
    ws.status('unavailable');
    expect(mic.stop).toHaveBeenCalledTimes(1);
    ws.status('disabled');
    expect(assistant.wakeConfigured).toBe(false);
    expect(assistant.wakeLabel).toBe('后端未启用唤醒词');
    expect(ws.readyState).toBe(3);
  });

  it('routes audio to exactly one socket through repeated wake, pause, Live and resume', async () => {
    const detector = openDetector();
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    useUiStore().setScreensaverActive(true);
    detector.message({ type: 'wake' });
    detector.message({ type: 'wake' });
    expect(detector.sent.at(-1)).toBe('{"type":"pause"}');
    expect(useUiStore().screensaverActive).toBe(false);
    expect(mic.cue).toHaveBeenCalledExactlyOnceWith('wake');
    await vi.waitFor(() => expect(Socket.all).toHaveLength(2));
    const live = Socket.all[1]!;
    live.open();
    expect(JSON.parse(String(live.sent[0]))).toMatchObject({ type: 'start', room: 'bedroom' });
    live.message({ type: 'ready', conversation_id: '1', model: 'test' });
    mic.send(frame);
    expect(live.sent.at(-1)).toBe(frame);
    expect(detector.sent).not.toContain(frame);
    live.message({ type: 'ended', reason: 'farewell' });
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    expect(assistant.panelOpen).toBe(false);
    expect(detector.sent.at(-1)).toBe('{"type":"resume"}');
    mic.send(frame);
    expect(detector.sent.at(-1)).toBe(frame);
    expect(mic.start).toHaveBeenCalledOnce();
    expect(mic.stop).not.toHaveBeenCalled();
    assistant.setWakeEnabled(false);
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(detector.readyState).toBe(3);
    expect(localStorage.getItem(WAKE_WORD_KEY)).toBeNull();
  });

  it('releases on background, manual recording, lost sync or revoked consent', async () => {
    const detector = openDetector();
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    const oldSend = mic.send;
    visibility('hidden');
    expect(detector.sent.at(-1)).toBe('{"type":"pause"}');
    expect(mic.stop).toHaveBeenCalledOnce();
    detector.message({ type: 'wake' });
    expect(assistant.liveActive).toBe(false);
    visibility('visible');
    expect(detector.sent.at(-1)).toBe('{"type":"resume"}');
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    oldSend(frame);
    expect(detector.sent).not.toContain(frame);
    assistant.recordingActive = true;
    expect(mic.stop).toHaveBeenCalledTimes(2);
    assistant.recordingActive = false;
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    useConnectionStore().setWsStatus('disconnected');
    expect(detector.readyState).toBe(3);
    expect(mic.stop).toHaveBeenCalledTimes(3);
    setToken('another');
    expect(localStorage.getItem(WAKE_WORD_KEY)).toBeNull();
    useConnectionStore().setWsStatus('connected');
    useConnectionStore().markLiveSnapshot();
    expect(Socket.all).toHaveLength(1);
  });

  it('does not re-prompt after denial and quits if the browser later ends the track', async () => {
    mic.start.mockRejectedValueOnce(new Error('麦克风权限被拒绝'));
    const first = openDetector();
    await vi.waitFor(() => expect(assistant.wakeLabel).toContain('被拒绝'));
    expect(first.readyState).toBe(3);
    expect(assistant.wakeEnabled).toBe(false);
    visibility('hidden');
    visibility('visible');
    expect(Socket.all).toHaveLength(1);
    openDetector();
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    mic.lost();
    expect(assistant.wakeListening).toBe(false);
    expect(assistant.wakeLabel).toContain('断开');
  });

  it('ignores a stale permission grant after logout and cancels the pending input', async () => {
    let allow!: () => void;
    mic.start.mockImplementationOnce(() => new Promise<void>((resolve) => { allow = resolve; }));
    const detector = openDetector();
    await vi.waitFor(() => expect(mic.start).toHaveBeenCalledOnce());
    clearToken();
    assistant.reset();
    allow();
    await Promise.resolve();
    mic.send(frame);
    expect(detector.readyState).toBe(3);
    expect(detector.sent).not.toContain(frame);
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(assistant.wakeListening).toBe(false);
  });

  it('closes the detector and input even if the store scope is disposed before logout', async () => {
    const detector = openDetector();
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    assistant.$dispose();
    expect(detector.readyState).toBe(3);
    expect(mic.stop).toHaveBeenCalledOnce();
  });

  it('suspends on Live quota exhaustion and can resume once the quota resets', async () => {
    const ws = openDetector();
    await vi.waitFor(() => expect(assistant.wakeListening).toBe(true));
    await assistant.startLive();
    const live = Socket.all[1]!;
    live.open();
    live.message({ type: 'ended', reason: 'quota' });
    expect(ws.readyState).toBe(3);
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(assistant.wakeLabel).toContain('额度已用完');
    assistant.status = { ...cap };
    expect(Socket.all).toHaveLength(3);
  });

  it('uses capped backoff, suspends retries while hidden and cancels them when disabled', () => {
    vi.useFakeTimers();
    assistant.setWakeEnabled(true);
    for (const delay of [1, 2, 4, 8, 16, 30, 30]) {
      const count = Socket.all.length;
      const ws = Socket.all.at(-1)!;
      ws.open();
      ws.message({ type: 'error', code: 'too_many_streams' });
      expect(assistant.wakeLabel).toContain('设备太多');
      vi.advanceTimersByTime(1000 * delay - 1);
      expect(Socket.all).toHaveLength(count);
      vi.advanceTimersByTime(1);
      expect(Socket.all).toHaveLength(count + 1);
    }
    Socket.all.at(-1)!.close();
    visibility('hidden');
    vi.advanceTimersByTime(90_000);
    expect(Socket.all).toHaveLength(8);
    visibility('visible');
    expect(Socket.all).toHaveLength(9);
    vi.advanceTimersByTime(15_000);
    expect(assistant.wakeLabel).toContain('暂不可用');
    assistant.setWakeEnabled(false);
    vi.advanceTimersByTime(60_000);
    expect(Socket.all).toHaveLength(9);
  });
});
