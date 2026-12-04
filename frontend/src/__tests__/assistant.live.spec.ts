import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { clearToken, setToken } from '@/api/auth';
import type { LiveServerMessage } from '@/api/types';
import { useAssistantStore } from '@/stores/assistant';
import { useUiStore } from '@/stores/ui';
import {
  applyLiveTranscript,
  ASSISTANT_CLIENT_ID_KEY,
  attachLiveAction,
  attachLivePending,
  createLiveTranscriptState,
  finalizeLiveMessages,
  formatLiveDividerTitle,
  formatLiveEndReason,
  formatLiveError,
  formatLiveWarning,
  getOrCreateLiveClientId,
  LIVE_CLIENT_ID_RE,
  LIVE_DIVIDER_SUBTEXT,
  type LiveMessageItem,
  matchesWakeTarget,
  shouldContinueLiveConversation,
} from '@/utils/assistantLive';
import {
  type AudioBufferLike,
  type AudioBufferSourceLike,
  type AudioContextLike,
  computeRmsLevel,
  decodePcm16LeToFloat32,
  encodeInt16Le,
  LIVE_INPUT_SAMPLE_RATE,
  LIVE_OUTPUT_SAMPLE_RATE,
  PcmPlaybackQueue,
  PcmResampler,
  resampleAndEncodePcm16,
} from '@/utils/pcmAudio';

const mockControl = {
  lastClientOpts: null as {
    conversationId?: string | null;
    room?: string | null;
    clientId?: string | null;
    onMessage?: (msg: LiveServerMessage) => void;
    onAudio?: (buf: ArrayBuffer) => void;
    onEnded?: (reason: string) => void;
  } | null,
  endSpy: vi.fn<(reason?: string) => void>(),
  sendTextSpy: vi.fn<(text: string) => boolean>(() => true),
  audioStopSpy: vi.fn<(opts?: { playEndCue?: boolean }) => void>(),
  playCueSpy: vi.fn<(kind: string) => void>(),
  interruptSpy: vi.fn<() => void>(),
  playSpy: vi.fn<(buf: ArrayBuffer) => number>(() => 0.4),
  micGranted: true,
};

vi.mock('@/utils/liveAudio', () => ({
  checkLiveVoiceSupport: () => ({ ok: true }),
  isMicrophonePermissionGranted: async () => mockControl.micGranted,
  markMicrophonePermissionGranted: () => {},
  playWakeChime: vi.fn(),
  playLiveCue: vi.fn(),
  LiveAudioEngine: class {
    isPlaying = false;
    prepareContext(): void {}
    async startCapture(): Promise<void> {}
    playCue(kind: string): void {
      mockControl.playCueSpy(kind);
    }
    playPcm24k(buf: ArrayBuffer): number {
      return mockControl.playSpy(buf);
    }
    interruptPlayback(): void {
      mockControl.interruptSpy();
    }
    stop(opts?: { playEndCue?: boolean }): void {
      mockControl.audioStopSpy(opts);
    }
  },
}));

vi.mock('@/api/assistantLive', () => ({
  AssistantLiveClient: class {
    isReady = true;
    constructor(opts: typeof mockControl.lastClientOpts) {
      mockControl.lastClientOpts = opts;
    }
    connect(): void {
      mockControl.lastClientOpts?.onMessage?.({
        type: 'ready',
        model: 'gemini-4-live',
        conversation_id: 'cid-live-1',
      });
    }
    sendAudio(): boolean {
      return true;
    }
    sendText(text: string): boolean {
      return mockControl.sendTextSpy(text);
    }
    end(reason = 'client'): void {
      mockControl.endSpy(reason);
    }
  },
}));

function makeFakeAudioContext(): {
  ctx: AudioContextLike;
  sources: Array<
    AudioBufferSourceLike & { startedAt?: number; stopped: boolean; disconnected: boolean }
  >;
} {
  const sources: Array<
    AudioBufferSourceLike & { startedAt?: number; stopped: boolean; disconnected: boolean }
  > = [];
  const ctx: AudioContextLike = {
    currentTime: 10.0,
    destination: {},
    createGain() {
      return { connect: vi.fn(), disconnect: vi.fn() };
    },
    createBuffer(_channels, length, sampleRate) {
      const data = new Float32Array(length);
      const buf: AudioBufferLike = {
        duration: length / sampleRate,
        getChannelData: () => data,
      };
      return buf;
    },
    createBufferSource() {
      const src: AudioBufferSourceLike & {
        startedAt?: number;
        stopped: boolean;
        disconnected: boolean;
      } = {
        buffer: null,
        onended: null,
        stopped: false,
        disconnected: false,
        connect: vi.fn(),
        start(when?: number) {
          this.startedAt = when;
        },
        stop() {
          this.stopped = true;
        },
        disconnect() {
          this.disconnected = true;
        },
      };
      sources.push(src);
      return src;
    },
  };
  return { ctx, sources };
}

describe('§13.14 Gemini Live PCM DSP, playback queue, transcripts & wake rules', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    window.localStorage.clear();
    clearToken();
    mockControl.lastClientOpts = null;
    mockControl.micGranted = true;
    mockControl.endSpy.mockClear();
    mockControl.sendTextSpy.mockClear();
    mockControl.audioStopSpy.mockClear();
    mockControl.playCueSpy.mockClear();
    mockControl.interruptSpy.mockClear();
    mockControl.playSpy.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearToken();
  });

  it('resamples 48 kHz and 44.1 kHz Float32 audio into 16 kHz little-endian PCM16 without boundary drops', () => {
    // 960 samples @ 48 kHz (20 ms) -> exact 320 samples @ 16 kHz
    const input48k = new Float32Array(960);
    for (let i = 0; i < input48k.length; i += 1) {
      input48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    }
    const pcm48 = resampleAndEncodePcm16(input48k, 48000, LIVE_INPUT_SAMPLE_RATE);
    expect(pcm48.length).toBe(320);

    // Stateful 44.1 kHz multi-quantum stream (10 quanta of 128 samples = 1280 samples -> ~464 @ 16 kHz)
    const resampler44 = new PcmResampler(44100, LIVE_INPUT_SAMPLE_RATE);
    let total44 = 0;
    for (let q = 0; q < 10; q += 1) {
      const chunk = new Float32Array(128).fill(0.25);
      const out = resampler44.process(chunk);
      total44 += out.length;
    }
    expect(total44).toBeGreaterThanOrEqual(463);
    expect(total44).toBeLessThanOrEqual(465);

    // Clamping and explicit little-endian byte order
    const edgeSamples = new Float32Array([-2.0, 0, 2.0]);
    const clamped = resampleAndEncodePcm16(edgeSamples, 16000, 16000);
    expect(Array.from(clamped)).toEqual([-32768, 0, 32767]);

    const leBuf = encodeInt16Le(new Int16Array([-32768, 1234, 32767]));
    expect(Array.from(new Uint8Array(leBuf))).toEqual([0x00, 0x80, 0xd2, 0x04, 0xff, 0x7f]);
    const roundTrip = decodePcm16LeToFloat32(leBuf);
    expect(roundTrip[0]).toBeCloseTo(-1, 4);
    expect(roundTrip[1]).toBeCloseTo(1234 / 32768, 4);
    expect(roundTrip[2]).toBeCloseTo(32767 / 32768, 4);

    expect(computeRmsLevel(new Float32Array(160))).toBe(0);
    expect(computeRmsLevel(roundTrip)).toBeGreaterThan(0);
  });

  it('merges incremental transcripts, preserves user order on delayed final, and attaches action/pending cleanly', () => {
    let seq = 0;
    const nextId = () => {
      seq += 1;
      return `m-${seq}`;
    };

    let msgs: LiveMessageItem[] = [];
    let state = createLiveTranscriptState();

    // User partial fragments
    ({ messages: msgs, state } = applyLiveTranscript(
      msgs,
      state,
      { role: 'user', text: '打开', final: false },
      nextId,
      1000,
    ));
    ({ messages: msgs, state } = applyLiveTranscript(
      msgs,
      state,
      { role: 'user', text: '床头灯', final: false },
      nextId,
      1001,
    ));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.text).toBe('打开床头灯');
    expect(msgs[0]!.streaming).toBe(true);

    // Tool executes before assistant speaks a word
    ({ messages: msgs, state } = attachLiveAction(
      msgs,
      state,
      { alias: 'bedroom.bed_light', action: 'turn_on', ok: true },
      nextId,
      1002,
    ));
    ({ messages: msgs, state } = attachLivePending(
      msgs,
      state,
      {
        id: 'p-1',
        kind: 'control',
        summary: '关闭装饰灯',
        status: 'pending',
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
      nextId,
      1003,
    ));
    expect(msgs).toHaveLength(2);
    expect(msgs[1]!.actionsDone).toHaveLength(1);
    expect(msgs[1]!.pendingIds).toEqual(['p-1']);

    // Assistant transcript fragments populate that same assistant turn bubble
    ({ messages: msgs, state } = applyLiveTranscript(
      msgs,
      state,
      { role: 'assistant', text: '好的，', final: false },
      nextId,
      1004,
    ));
    ({ messages: msgs, state } = applyLiveTranscript(
      msgs,
      state,
      { role: 'assistant', text: '已打开床头灯。', final: true },
      nextId,
      1005,
    ));
    expect(msgs).toHaveLength(2);
    expect(msgs[1]!.text).toBe('已打开床头灯。');
    expect(msgs[1]!.streaming).toBe(false);

    // Delayed final user transcript arrives at turn_complete and updates msgs[0] in place
    ({ messages: msgs, state } = applyLiveTranscript(
      msgs,
      state,
      { role: 'user', text: '帮我打开床头灯', final: true },
      nextId,
      1006,
    ));
    expect(msgs).toHaveLength(2);
    expect(msgs[0]!.role).toBe('user');
    expect(msgs[0]!.text).toBe('帮我打开床头灯');
    expect(msgs[0]!.streaming).toBe(false);

    ({ messages: msgs, state } = finalizeLiveMessages(msgs, state));
    expect(state).toEqual({ userMsgId: null, assistantMsgId: null });
  });

  it('flushes queued 24 kHz playback immediately when interrupted without draining late ended callbacks', () => {
    const onDrain = vi.fn();
    const onLevel = vi.fn();
    const { ctx, sources } = makeFakeAudioContext();
    const queue = new PcmPlaybackQueue(ctx, { onDrain, onLevel });

    const oneFrame = encodeInt16Le(new Int16Array(LIVE_OUTPUT_SAMPLE_RATE * 0.1).fill(4000)); // 100ms
    queue.enqueue(oneFrame);
    queue.enqueue(oneFrame);
    queue.enqueue(oneFrame);

    expect(queue.isPlaying).toBe(true);
    expect(queue.pendingCount).toBe(3);
    expect(sources[0]!.startedAt).toBeCloseTo(10.025, 3);
    expect(sources[1]!.startedAt).toBeCloseTo(10.125, 3);
    expect(sources[2]!.startedAt).toBeCloseTo(10.225, 3);

    queue.interrupt();

    expect(queue.isPlaying).toBe(false);
    expect(queue.pendingCount).toBe(0);
    for (const src of sources) {
      expect(src.stopped).toBe(true);
      expect(src.disconnected).toBe(true);
    }
    expect(onLevel).toHaveBeenLastCalledWith(0);
    expect(onDrain).toHaveBeenCalledTimes(1);

    // New utterance after barge-in works cleanly
    queue.enqueue(oneFrame);
    expect(queue.isPlaying).toBe(true);
    expect(sources[3]!.startedAt).toBeCloseTo(10.025, 3);
    sources[3]!.onended?.();
    expect(queue.isPlaying).toBe(false);
    expect(onDrain).toHaveBeenCalledTimes(2);
  });

  it('evaluates wake target rules accurately and enforces background/mic/active/screensaver guards', async () => {
    expect(
      matchesWakeTarget(
        { room: 'living_room', terminal: 'kitchen-tablet' },
        { terminalId: 'kitchen-tablet', currentRoom: 'bedroom' },
      ),
    ).toBe(true);
    expect(
      matchesWakeTarget(
        { room: 'living_room', terminal: 'kitchen-tablet' },
        { terminalId: 'hall-tablet', currentRoom: 'living_room' },
      ),
    ).toBe(false);
    expect(
      matchesWakeTarget(
        { room: 'living_room', terminal: null },
        { terminalId: '', currentRoom: 'living_room' },
      ),
    ).toBe(true);
    expect(
      matchesWakeTarget(
        { room: 'living_room', terminal: '' },
        { terminalId: 'kitchen-tablet', currentRoom: 'bedroom' },
      ),
    ).toBe(false);
    expect(
      matchesWakeTarget({ room: null, terminal: null }, { terminalId: 'a', currentRoom: 'b' }),
    ).toBe(false);

    setToken('dev-token');
    const store = useAssistantStore();
    const ui = useUiStore();
    store.status = {
      enabled: true,
      name: '管家',
      requests_today: 0,
      daily_limit: 500,
      speaker_playback: false,
    };
    store.statusLoaded = true;
    store.setTerminalId('kitchen-tablet');

    // Ignored while tab is hidden
    expect(
      await store.handleWakeEvent(
        { type: 'assistant.wake', room: 'living_room', terminal: 'kitchen-tablet' },
        { visibilityState: 'hidden', isMicGranted: async () => true, chime: vi.fn() },
      ),
    ).toBe(false);

    // Ignored while mic permission not granted
    expect(
      await store.handleWakeEvent(
        { type: 'assistant.wake', room: 'living_room', terminal: 'kitchen-tablet' },
        { visibilityState: 'visible', isMicGranted: async () => false, chime: vi.fn() },
      ),
    ).toBe(false);

    // Ignored when terminal does not match
    expect(
      await store.handleWakeEvent(
        { type: 'assistant.wake', room: 'living_room', terminal: 'other-tablet' },
        {
          visibilityState: 'visible',
          currentRoom: 'living_room',
          isMicGranted: async () => true,
          chime: vi.fn(),
        },
      ),
    ).toBe(false);

    // Wakes screensaver first, chimes, opens panel, starts live
    ui.setKiosk(true, 'living_room');
    ui.setScreensaverActive(true);
    const chimeSpy = vi.fn();

    const woke = await store.handleWakeEvent(
      { type: 'assistant.wake', room: 'living_room', terminal: 'kitchen-tablet' },
      { visibilityState: 'visible', isMicGranted: async () => true, chime: chimeSpy },
    );
    expect(woke).toBe(true);
    expect(ui.screensaverActive).toBe(false);
    expect(chimeSpy).toHaveBeenCalledTimes(1);
    expect(store.panelOpen).toBe(true);
    expect(store.liveState).toBe('listening');

    // Already active -> ignores second wake
    expect(
      await store.handleWakeEvent(
        { type: 'assistant.wake', room: 'living_room', terminal: 'kitchen-tablet' },
        { visibilityState: 'visible', isMicGranted: async () => true, chime: chimeSpy },
      ),
    ).toBe(false);
    expect(chimeSpy).toHaveBeenCalledTimes(1);

    // Leaving page (pagehide) sends end and frees mic
    window.dispatchEvent(new Event('pagehide'));
    expect(mockControl.endSpy).toHaveBeenCalledWith('client');
    expect(mockControl.audioStopSpy).toHaveBeenCalled();
    expect(store.liveState).toBe('idle');
  });

  it('maps every Live ended reason, warning & audio cues cleanly', async () => {
    expect(formatLiveEndReason('idle')).toEqual({
      notice: null,
      quiet: true,
      playEndCue: true,
      suggestFallback: false,
    });
    expect(formatLiveEndReason('farewell')).toEqual({
      notice: null,
      quiet: true,
      playEndCue: true,
      suggestFallback: false,
    });
    expect(formatLiveEndReason('replaced')).toEqual({
      notice: null,
      quiet: true,
      playEndCue: false,
      suggestFallback: false,
    });
    expect(formatLiveEndReason('client')).toEqual({
      notice: null,
      quiet: true,
      playEndCue: false,
      suggestFallback: false,
    });
    expect(formatLiveEndReason('max_duration')).toEqual({
      notice: '对话已达 5 分钟上限',
      quiet: false,
      playEndCue: true,
      suggestFallback: false,
    });
    expect(formatLiveEndReason('quota')).toEqual({
      notice: '今日实时语音时长已用完，可以改用按住说话或打字',
      quiet: false,
      playEndCue: false,
      suggestFallback: true,
    });
    expect(formatLiveEndReason('busy')).toEqual({
      notice: 'AI 正在其他设备上通话',
      quiet: false,
      playEndCue: false,
      suggestFallback: false,
    });
    expect(formatLiveEndReason('unavailable')).toEqual({
      notice: 'AI 暂不可用',
      quiet: false,
      playEndCue: false,
      suggestFallback: false,
    });
    expect(formatLiveEndReason('upstream_error')).toEqual({
      notice: '连接中断，请重试',
      quiet: false,
      playEndCue: false,
      suggestFallback: false,
    });
    expect(formatLiveWarning('max_duration', 30)).toContain('30 秒');
    expect(formatLiveWarning('quota', 25)).toContain('今日实时语音额度');
    expect(formatLiveError('rate_limited')).toContain('每秒最多发送一条');

    const store = useAssistantStore();
    store.status = {
      enabled: true,
      name: '管家',
      requests_today: 0,
      daily_limit: 500,
      speaker_playback: false,
    };
    store.statusLoaded = true;
    store.setTerminalId('t-1');

    // Wake session ending with farewell plays end cue and closes dialog quietly
    await store.handleWakeEvent(
      { type: 'assistant.wake', room: null, terminal: 't-1' },
      { visibilityState: 'visible', isMicGranted: async () => true, chime: vi.fn() },
    );
    expect(mockControl.playCueSpy).toHaveBeenCalledWith('ready');
    expect(store.panelOpen).toBe(true);
    mockControl.lastClientOpts?.onEnded?.('farewell');
    expect(mockControl.audioStopSpy).toHaveBeenLastCalledWith({ playEndCue: true });
    expect(store.liveState).toBe('idle');
    expect(store.liveNotice).toBe('');
    expect(store.panelOpen).toBe(false);

    // Manual live session: warning plays cue, quota shows fallback hint, replaced stays silent
    await store.openPanelAndStartLive('living_room');
    mockControl.lastClientOpts?.onMessage?.({
      type: 'warning',
      code: 'quota',
      seconds_left: 30,
    });
    expect(mockControl.playCueSpy).toHaveBeenCalledWith('warning');
    expect(store.liveWarning).toContain('30 秒');

    mockControl.lastClientOpts?.onEnded?.('quota');
    expect(store.liveState).toBe('ended');
    expect(store.liveEndReason).toBe('quota');
    expect(store.liveNotice).toBe('今日实时语音时长已用完，可以改用按住说话或打字');
    expect(store.liveWarning).toBe('');
    expect(store.panelOpen).toBe(true);

    await store.startLive({ room: 'living_room' });
    mockControl.lastClientOpts?.onEnded?.('replaced');
    expect(mockControl.audioStopSpy).toHaveBeenLastCalledWith({ playEndCue: false });
    expect(store.liveState).toBe('idle');
    expect(store.liveNotice).toBe('');
  });

  it('persists client_id, applies 10m continuation & divider rules, and enforces 5s background grace period', async () => {
    vi.useFakeTimers();
    const baseNow = new Date(2026, 11, 4, 9, 30, 0).getTime();
    vi.setSystemTime(baseNow);

    const cid1 = getOrCreateLiveClientId();
    const cid2 = getOrCreateLiveClientId();
    expect(cid1).toMatch(LIVE_CLIENT_ID_RE);
    expect(cid2).toBe(cid1);
    expect(window.localStorage.getItem(ASSISTANT_CLIENT_ID_KEY)).toBe(cid1);

    const sampleMsg: LiveMessageItem[] = [
      { id: '1', kind: 'message', role: 'user', text: '开灯', createdAt: baseNow - 60_000 },
    ];
    expect(
      shouldContinueLiveConversation({
        fromWake: false,
        conversationId: 'c-1',
        messages: sampleMsg,
        conversationRoom: 'living_room',
        nextRoom: 'living_room',
        conversationTerminalId: 'k-1',
        currentTerminalId: 'k-1',
        contextInvalidated: false,
        screensaverEnteredAt: null,
        nightEnteredAt: null,
        nowMs: baseNow,
      }),
    ).toBe(true);

    // Wake, switched room, switched terminal, or >10m -> false
    expect(
      shouldContinueLiveConversation({
        fromWake: true,
        conversationId: 'c-1',
        messages: sampleMsg,
        conversationRoom: 'living_room',
        nextRoom: 'living_room',
        conversationTerminalId: 'k-1',
        currentTerminalId: 'k-1',
        contextInvalidated: false,
        screensaverEnteredAt: null,
        nightEnteredAt: null,
        nowMs: baseNow,
      }),
    ).toBe(false);
    expect(
      shouldContinueLiveConversation({
        fromWake: false,
        conversationId: 'c-1',
        messages: sampleMsg,
        conversationRoom: 'living_room',
        nextRoom: 'bedroom',
        conversationTerminalId: 'k-1',
        currentTerminalId: 'k-1',
        contextInvalidated: false,
        screensaverEnteredAt: null,
        nightEnteredAt: null,
        nowMs: baseNow,
      }),
    ).toBe(false);
    expect(
      shouldContinueLiveConversation({
        fromWake: false,
        conversationId: 'c-1',
        messages: sampleMsg,
        conversationRoom: 'living_room',
        nextRoom: 'living_room',
        conversationTerminalId: 'k-1',
        currentTerminalId: 'k-1',
        contextInvalidated: false,
        screensaverEnteredAt: null,
        nightEnteredAt: null,
        nowMs: baseNow + 11 * 60_000,
      }),
    ).toBe(false);

    const store = useAssistantStore();
    store.reset();
    // client_id survives store.reset()
    expect(window.localStorage.getItem(ASSISTANT_CLIENT_ID_KEY)).toBe(cid1);

    store.status = {
      enabled: true,
      name: '管家',
      requests_today: 0,
      daily_limit: 500,
      speaker_playback: false,
    };
    store.statusLoaded = true;

    await store.startLive({ room: 'living_room' });
    expect(mockControl.lastClientOpts?.clientId).toBe(cid1);
    expect(mockControl.lastClientOpts?.conversationId).toBeNull();
    mockControl.lastClientOpts?.onMessage?.({
      type: 'transcript',
      role: 'user',
      text: '打开吸顶灯',
      final: true,
    });

    // Background < 5s -> stays connected when back to visible
    let visState: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visState);
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(3000);
    expect(store.liveActive).toBe(true);

    visState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(5000);
    expect(store.liveActive).toBe(true);

    // Background >= 5s -> sends end & stops mic
    visState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(5000);
    expect(mockControl.endSpy).toHaveBeenCalledWith('client');
    expect(store.liveState).toBe('idle');

    // Re-tapping mic within 10 min in same room continues conversation with divider
    visState = 'visible';
    await store.startLive({ room: 'living_room' });
    expect(mockControl.lastClientOpts?.conversationId).toBe('cid-live-1');
    const divider = store.messages.find((m) => m.kind === 'divider');
    expect(divider?.text).toBe(formatLiveDividerTitle(Date.now()));
    expect(divider?.subtext).toBe(LIVE_DIVIDER_SUBTEXT);

    // Switching room starts fresh without divider
    store.stopLive();
    await store.startLive({ room: 'bedroom' });
    expect(mockControl.lastClientOpts?.conversationId).toBeNull();
    expect(store.messages.find((m) => m.kind === 'divider')).toBeUndefined();
  });
});
