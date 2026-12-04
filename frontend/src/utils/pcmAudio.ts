export const LIVE_INPUT_SAMPLE_RATE = 16000;
export const LIVE_OUTPUT_SAMPLE_RATE = 24000;
export const LIVE_CHUNK_SAMPLES = 640; // 40 ms @ 16 kHz = 1280 bytes
export const LIVE_MAX_AUDIO_FRAME_BYTES = 65536;

export function float32ToInt16Sample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

export class PcmResampler {
  private readonly inputRate: number;
  private readonly targetRate: number;
  private pos = 0;
  private prevSample = 0;
  private hasPrev = false;

  constructor(inputRate: number, targetRate: number = LIVE_INPUT_SAMPLE_RATE) {
    if (!Number.isFinite(inputRate) || inputRate <= 0) {
      throw new Error(`Invalid input sample rate: ${String(inputRate)}`);
    }
    if (!Number.isFinite(targetRate) || targetRate <= 0) {
      throw new Error(`Invalid target sample rate: ${String(targetRate)}`);
    }
    this.inputRate = inputRate;
    this.targetRate = targetRate;
  }

  process(input: Float32Array): Int16Array {
    if (input.length === 0) return new Int16Array(0);
    if (this.inputRate === this.targetRate) {
      const direct = new Int16Array(input.length);
      for (let i = 0; i < input.length; i += 1) {
        direct[i] = float32ToInt16Sample(input[i]!);
      }
      this.prevSample = input[input.length - 1]!;
      this.hasPrev = true;
      return direct;
    }

    const len = input.length;
    const step = this.inputRate / this.targetRate;
    if (!this.hasPrev) {
      this.prevSample = input[0]!;
      this.hasPrev = true;
    }

    const out: number[] = [];
    while (this.pos < len) {
      let sample: number;
      if (this.pos < 0) {
        const t = this.pos + 1;
        sample = this.prevSample + (input[0]! - this.prevSample) * t;
      } else {
        const idx = Math.floor(this.pos);
        const frac = this.pos - idx;
        if (frac === 0) {
          sample = input[idx]!;
        } else if (idx + 1 < len) {
          sample = input[idx]! + (input[idx + 1]! - input[idx]!) * frac;
        } else {
          break;
        }
      }
      out.push(float32ToInt16Sample(sample));
      this.pos += step;
    }

    this.prevSample = input[len - 1]!;
    this.pos -= len;
    return Int16Array.from(out);
  }
}

export function resampleAndEncodePcm16(
  input: Float32Array,
  inputRate: number,
  targetRate: number = LIVE_INPUT_SAMPLE_RATE,
): Int16Array {
  return new PcmResampler(inputRate, targetRate).process(input);
}

export function encodeInt16Le(samples: Int16Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(i * 2, samples[i]!, true);
  }
  return buffer;
}

export function decodePcm16LeToFloat32(buffer: ArrayBuffer): Float32Array {
  const sampleCount = Math.floor(buffer.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(buffer);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i]!;
    sumSq += v * v;
  }
  return Math.min(1, Math.sqrt(sumSq / samples.length) * 3.2);
}

export interface AudioBufferLike {
  readonly duration: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceLike {
  buffer: AudioBufferLike | null;
  onended: ((...args: never[]) => unknown) | null;
  connect(destination: unknown): void;
  start(when?: number): void;
  stop(when?: number): void;
  disconnect(): void;
}

export interface AudioGainLike {
  connect(destination: unknown): void;
  disconnect?(): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly destination: unknown;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceLike;
  createGain(): AudioGainLike;
}

export class PcmPlaybackQueue {
  private readonly ctx: AudioContextLike;
  private readonly gain: AudioGainLike;
  private readonly onDrain?: () => void;
  private readonly onLevel?: (level: number) => void;
  private readonly activeSources = new Set<AudioBufferSourceLike>();
  private nextStartTime = 0;
  private generation = 0;

  constructor(
    ctx: AudioContextLike,
    callbacks: { onDrain?: () => void; onLevel?: (level: number) => void } = {},
  ) {
    this.ctx = ctx;
    this.gain = ctx.createGain();
    this.gain.connect(ctx.destination);
    this.onDrain = callbacks.onDrain;
    this.onLevel = callbacks.onLevel;
  }

  get isPlaying(): boolean {
    return this.activeSources.size > 0;
  }

  get pendingCount(): number {
    return this.activeSources.size;
  }

  enqueue(pcm24kLe: ArrayBuffer): number {
    const samples = decodePcm16LeToFloat32(pcm24kLe);
    if (samples.length === 0) return 0;

    const rms = computeRmsLevel(samples);
    const buffer = this.ctx.createBuffer(1, samples.length, LIVE_OUTPUT_SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);

    if (this.activeSources.size === 0 || this.nextStartTime < this.ctx.currentTime + 0.015) {
      this.nextStartTime = this.ctx.currentTime + 0.025;
    }

    const gen = this.generation;
    this.activeSources.add(source);
    source.onended = () => {
      if (gen !== this.generation) return;
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {
        // Ignore teardown errors
      }
      if (this.activeSources.size === 0) {
        this.nextStartTime = 0;
        this.onLevel?.(0);
        this.onDrain?.();
      }
    };

    source.start(this.nextStartTime);
    this.nextStartTime += buffer.duration;
    this.onLevel?.(rms);
    return rms;
  }

  interrupt(): void {
    this.generation += 1;
    const sources = Array.from(this.activeSources);
    this.activeSources.clear();
    this.nextStartTime = 0;
    for (const source of sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped
      }
      try {
        source.disconnect();
      } catch {
        // Already disconnected
      }
    }
    this.onLevel?.(0);
    this.onDrain?.();
  }
}
