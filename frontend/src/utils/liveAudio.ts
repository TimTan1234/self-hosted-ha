import {
  type AudioContextLike,
  computeRmsLevel,
  encodeInt16Le,
  LIVE_CHUNK_SAMPLES,
  PcmPlaybackQueue,
  PcmResampler,
} from './pcmAudio';
import { classifyMicError } from './voiceRecorder';

const CAPTURE_WORKLET_URL = '/worklets/pcm-capture-worklet.js';

let sessionMicGranted = false;

export function markMicrophonePermissionGranted(): void {
  sessionMicGranted = true;
}

export interface LiveVoiceEnvCheck {
  isSecureContext?: boolean;
  hostname?: string;
  hasMediaDevices?: boolean;
  hasAudioContext?: boolean;
}

export function checkLiveVoiceSupport(
  env?: LiveVoiceEnvCheck,
): { ok: true } | { ok: false; reason: string } {
  const isSecure =
    env?.isSecureContext ??
    (typeof window !== 'undefined' ? window.isSecureContext : false);
  const hostname =
    env?.hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

  if (!isSecure && !isLocalhost) {
    return {
      ok: false,
      reason: '实时语音需要 HTTPS 安全连接（或本地 localhost 访问）',
    };
  }

  const hasMediaDevices =
    env?.hasMediaDevices ??
    (typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function');

  const win =
    typeof window !== 'undefined'
      ? (window as Window & {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        })
      : null;
  const hasAudioContext =
    env?.hasAudioContext ?? Boolean(win && (win.AudioContext || win.webkitAudioContext));

  if (!hasMediaDevices || !hasAudioContext) {
    return {
      ok: false,
      reason: '当前浏览器不支持实时语音采集或播放',
    };
  }

  return { ok: true };
}

export async function isMicrophonePermissionGranted(): Promise<boolean> {
  if (typeof navigator === 'undefined') return false;

  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    try {
      const status = await navigator.permissions.query({
        name: 'microphone' as PermissionName,
      });
      if (status.state === 'granted') {
        sessionMicGranted = true;
        return true;
      }
      if (status.state === 'denied' || status.state === 'prompt') {
        return false;
      }
    } catch {
      // Safari does not always allow querying 'microphone' permission via Permissions API
    }
  }

  if (sessionMicGranted) return true;

  if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (devices.some((d) => d.kind === 'audioinput' && Boolean(d.label))) {
        sessionMicGranted = true;
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

export type LiveCueKind = 'wake' | 'ready' | 'warning' | 'end';

export function playLiveCue(kind: LiveCueKind, existingCtx?: AudioContext | null): void {
  try {
    const Ctor = getAudioContextConstructor();
    const ownCtx = !existingCtx && Ctor ? new Ctor() : null;
    const ctx = existingCtx ?? ownCtx;
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const gain = ctx.createGain();
    const osc = ctx.createOscillator();
    osc.type = 'sine';

    if (kind === 'wake') {
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.14, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.09);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.24);
    } else if (kind === 'ready') {
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.11, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.setValueAtTime(780, now + 0.055);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    } else if (kind === 'warning') {
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      gain.gain.setValueAtTime(0.001, now + 0.12);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.135);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.frequency.setValueAtTime(587, now);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.23);
    } else {
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.09, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
      osc.frequency.setValueAtTime(580, now);
      osc.frequency.setValueAtTime(420, now + 0.07);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.18);
    }

    if (ownCtx) {
      setTimeout(() => {
        void ownCtx.close().catch(() => {});
      }, 350);
    }
  } catch {
    // Ignore autoplay restrictions for audio cues
  }
}

export function playWakeChime(existingCtx?: AudioContext | null): void {
  playLiveCue('wake', existingCtx);
}

export class LiveAudioEngine {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private captureNode: AudioNode | null = null;
  private silentSink: GainNode | null = null;
  private playbackQueue: PcmPlaybackQueue | null = null;
  private stopped = false;

  private readonly onDrain?: () => void;
  private readonly onPlaybackLevel?: (level: number) => void;
  private readonly onInputEnded?: () => void;

  constructor(callbacks: {
    onPlaybackDrain?: () => void;
    onPlaybackLevel?: (level: number) => void;
    onInputEnded?: () => void;
  } = {}) {
    this.onInputEnded = callbacks.onInputEnded;
    this.onDrain = callbacks.onPlaybackDrain;
    this.onPlaybackLevel = callbacks.onPlaybackLevel;
  }

  get isPlaying(): boolean {
    return this.playbackQueue?.isPlaying ?? false;
  }

  prepareContext(): void {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    this.ctx = new Ctor();
    this.playbackQueue = new PcmPlaybackQueue(this.ctx as unknown as AudioContextLike, {
      onDrain: () => this.onDrain?.(),
      onLevel: (level) => this.onPlaybackLevel?.(level),
    });
    return this.ctx;
  }

  async startCapture(onFrame: (pcm16Le: ArrayBuffer, rms: number) => void): Promise<void> {
    this.stopped = false;
    const support = checkLiveVoiceSupport();
    if (!support.ok) {
      throw new Error(support.reason);
    }

    const ctx = this.ensureContext();
    if (!ctx) {
      throw new Error('当前浏览器不支持实时音频处理');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      throw new Error(classifyMicError(err));
    }

    markMicrophonePermissionGranted();

    if (this.stopped) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    this.stream = stream;
    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (!this.stopped && this.stream === stream) this.onInputEnded?.();
      };
    }
    if (ctx.state === 'suspended') {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          ctx.resume(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('浏览器暂停了音频，请点按重新开启')), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    }
    if (this.stopped) {
      this.cleanupNodes();
      return;
    }

    const source = ctx.createMediaStreamSource(stream);
    this.sourceNode = source;
    const silent = ctx.createGain();
    silent.gain.value = 0;
    this.silentSink = silent;

    let workletReady = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        await ctx.audioWorklet.addModule(CAPTURE_WORKLET_URL);
        if (this.stopped) {
          this.cleanupNodes();
          return;
        }
        const workletNode = new AudioWorkletNode(ctx, 'pcm-capture-processor');
        workletNode.port.onmessage = (event: MessageEvent<{ pcm?: ArrayBuffer; rms?: number }>) => {
          if (this.stopped) return;
          const pcm = event.data?.pcm;
          if (pcm instanceof ArrayBuffer && pcm.byteLength > 0) {
            onFrame(pcm, typeof event.data?.rms === 'number' ? event.data.rms : 0);
          }
        };
        source.connect(workletNode);
        workletNode.connect(silent);
        silent.connect(ctx.destination);
        this.captureNode = workletNode;
        workletReady = true;
      } catch {
        workletReady = false;
      }
    }

    if (!this.stopped && !workletReady) {
      this.attachScriptProcessorFallback(ctx, source, silent, onFrame);
    }
  }

  private attachScriptProcessorFallback(
    ctx: AudioContext,
    source: MediaStreamAudioSourceNode,
    silent: GainNode,
    onFrame: (pcm16Le: ArrayBuffer, rms: number) => void,
  ): void {
    const resampler = new PcmResampler(ctx.sampleRate);
    const pending: number[] = [];
    const processor = ctx.createScriptProcessor(2048, 1, 1);

    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (this.stopped) return;
      const input = event.inputBuffer.getChannelData(0);
      const resampled = resampler.process(input);
      for (let i = 0; i < resampled.length; i += 1) {
        pending.push(resampled[i]!);
      }
      while (pending.length >= LIVE_CHUNK_SAMPLES) {
        const chunk = Int16Array.from(pending.splice(0, LIVE_CHUNK_SAMPLES));
        const floatSamples = new Float32Array(chunk.length);
        for (let i = 0; i < chunk.length; i += 1) {
          floatSamples[i] = chunk[i]! / 32768;
        }
        onFrame(encodeInt16Le(chunk), computeRmsLevel(floatSamples));
      }
    };

    source.connect(processor);
    processor.connect(silent);
    silent.connect(ctx.destination);
    this.captureNode = processor;
  }

  playCue(kind: LiveCueKind): void {
    playLiveCue(kind, this.ctx);
  }

  playPcm24k(buffer: ArrayBuffer): number {
    if (this.stopped) return 0;
    const ctx = this.ensureContext();
    if (!ctx || !this.playbackQueue) return 0;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return this.playbackQueue.enqueue(buffer);
  }

  interruptPlayback(): void {
    this.playbackQueue?.interrupt();
  }

  setInputEnabled(enabled: boolean): void {
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = enabled;
  }

  private cleanupNodes(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.stream = null;
    }
    try {
      this.captureNode?.disconnect();
    } catch {
      // Ignore
    }
    this.captureNode = null;
    try {
      this.sourceNode?.disconnect();
    } catch {
      // Ignore
    }
    this.sourceNode = null;
    try {
      this.silentSink?.disconnect();
    } catch {
      // Ignore
    }
    this.silentSink = null;
  }

  stop(opts: { playEndCue?: boolean } = {}): void {
    this.stopped = true;
    this.cleanupNodes();
    this.playbackQueue?.interrupt();
    this.playbackQueue = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) {
      if (opts.playEndCue && ctx.state !== 'closed') {
        playLiveCue('end', ctx);
        setTimeout(() => {
          void ctx.close().catch(() => {});
        }, 260);
      } else {
        void ctx.close().catch(() => {});
      }
    }
  }
}
