import { ASSISTANT_VOICE_MAX_BYTES, ASSISTANT_VOICE_MAX_SECONDS } from './assistant';

export const PREFERRED_AUDIO_MIMES = [
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/wav',
] as const;

const ACCEPTED_AUDIO_BASES = new Set(['audio/ogg', 'audio/webm', 'audio/mp4', 'audio/wav']);

export function pickSupportedAudioMime(
  isTypeSupported?: (mime: string) => boolean,
): string | null {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null);
  if (!checker) return null;
  for (const mime of PREFERRED_AUDIO_MIMES) {
    try {
      if (checker(mime)) return mime;
    } catch {
      // Ignore browser-specific query exceptions
    }
  }
  return null;
}

export function normalizeUploadContentType(mime: string | null | undefined): string {
  const raw = (mime ?? '').trim();
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'audio/x-wav' || base === 'audio/wave') {
    return 'audio/wav';
  }
  if (ACCEPTED_AUDIO_BASES.has(base)) {
    return raw || base;
  }
  return 'audio/webm';
}

export interface VoiceEnvironmentCheckInput {
  isSecureContext?: boolean;
  hostname?: string;
  hasMediaDevices?: boolean;
  hasMediaRecorder?: boolean;
}

export function checkVoiceSupport(
  env?: VoiceEnvironmentCheckInput,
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
      reason: '语音输入需要 HTTPS 安全连接（或本地 localhost 访问）',
    };
  }

  const hasMediaDevices =
    env?.hasMediaDevices ??
    (typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function');
  const hasMediaRecorder =
    env?.hasMediaRecorder ?? typeof MediaRecorder !== 'undefined';

  if (!hasMediaDevices || !hasMediaRecorder) {
    return {
      ok: false,
      reason: '当前浏览器不支持麦克风录音，请改用文字输入',
    };
  }

  return { ok: true };
}

export function classifyMicError(err: unknown): string {
  if (err && typeof err === 'object') {
    const name = (err as { name?: unknown }).name;
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return '麦克风权限被拒绝，请在浏览器地址栏允许访问麦克风';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '未检测到可用麦克风设备，请检查硬件连接';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return '麦克风正被其他应用占用，请关闭后重试';
    }
  }
  return '无法启动麦克风录音，请检查权限或使用文字输入';
}

export function formatRecordDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export interface RecordedAudioResult {
  blob: Blob;
  contentType: string;
  durationMs: number;
}

export class VoiceRecorderController {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private totalBytes = 0;
  private startedAt = 0;
  private chosenMime = '';
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private stopPromise: Promise<RecordedAudioResult | null> | null = null;
  private cancelled = false;

  get isActive(): boolean {
    return this.recorder !== null && this.recorder.state !== 'inactive';
  }

  async start(callbacks: {
    onTick?: (elapsedMs: number) => void;
    onAutoStop?: (result: RecordedAudioResult | null) => void;
    onError?: (message: string) => void;
  }): Promise<void> {
    this.cleanup();
    this.cancelled = false;

    const support = checkVoiceSupport();
    if (!support.ok) {
      throw new Error(support.reason);
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      throw new Error(classifyMicError(err));
    }

    if (this.cancelled) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    this.stream = stream;
    const pickedMime = pickSupportedAudioMime();
    let recorder: MediaRecorder;
    try {
      recorder = pickedMime
        ? new MediaRecorder(stream, { mimeType: pickedMime })
        : new MediaRecorder(stream);
    } catch {
      recorder = new MediaRecorder(stream);
    }

    this.recorder = recorder;
    this.chunks = [];
    this.totalBytes = 0;
    this.startedAt = Date.now();
    this.chosenMime = normalizeUploadContentType(recorder.mimeType || pickedMime);

    recorder.ondataavailable = (event: BlobEvent) => {
      if (this.cancelled || !event.data || event.data.size === 0) return;
      this.chunks.push(event.data);
      this.totalBytes += event.data.size;
      if (this.totalBytes >= ASSISTANT_VOICE_MAX_BYTES - 64_000 && this.recorder?.state === 'recording') {
        void this.stop().then((res) => callbacks.onAutoStop?.(res));
      }
    };

    recorder.onerror = () => {
      this.cleanup();
      callbacks.onError?.('录音过程中发生错误，请重试');
    };

    recorder.start(250);
    callbacks.onTick?.(0);

    this.tickTimer = setInterval(() => {
      callbacks.onTick?.(Date.now() - this.startedAt);
    }, 200);

    this.maxTimer = setTimeout(() => {
      if (this.recorder?.state === 'recording') {
        void this.stop().then((res) => callbacks.onAutoStop?.(res));
      }
    }, ASSISTANT_VOICE_MAX_SECONDS * 1000);
  }

  stop(): Promise<RecordedAudioResult | null> {
    if (this.stopPromise) return this.stopPromise;
    const rec = this.recorder;
    if (!rec || rec.state === 'inactive') {
      this.cleanup();
      return Promise.resolve(null);
    }

    this.stopPromise = new Promise<RecordedAudioResult | null>((resolve) => {
      const durationMs = Date.now() - this.startedAt;
      const mime = normalizeUploadContentType(rec.mimeType || this.chosenMime);

      rec.onstop = () => {
        const chunks = this.cancelled ? [] : [...this.chunks];
        this.cleanup();
        if (this.cancelled || chunks.length === 0) {
          resolve(null);
          return;
        }
        const blob = new Blob(chunks, { type: mime });
        if (blob.size === 0) {
          resolve(null);
          return;
        }
        resolve({
          blob,
          contentType: mime,
          durationMs,
        });
      };

      try {
        rec.stop();
      } catch {
        this.cleanup();
        resolve(null);
      }
    }).finally(() => {
      this.stopPromise = null;
    });

    return this.stopPromise;
  }

  cancel(): void {
    this.cancelled = true;
    const rec = this.recorder;
    if (rec && rec.state !== 'inactive') {
      rec.ondataavailable = null;
      rec.onerror = null;
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        // Ignore stop failures on teardown
      }
    }
    this.cleanup();
  }

  private cleanup(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.maxTimer !== null) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop failures
        }
      }
      this.stream = null;
    }
    this.recorder = null;
    this.chunks = [];
    this.totalBytes = 0;
  }
}
