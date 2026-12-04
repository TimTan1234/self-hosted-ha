const TARGET_SAMPLE_RATE = 16000;
const TARGET_CHUNK_SAMPLES = 640; // 40 ms @ 16 kHz = 1280 bytes LE

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pos = 0;
    this.prevSample = 0;
    this.hasPrev = false;
    this.outBuf = new Int16Array(TARGET_CHUNK_SAMPLES);
    this.outCount = 0;
  }

  emitFrame() {
    const ab = new ArrayBuffer(TARGET_CHUNK_SAMPLES * 2);
    const view = new DataView(ab);
    let sumSq = 0;
    for (let i = 0; i < TARGET_CHUNK_SAMPLES; i += 1) {
      const s = this.outBuf[i];
      view.setInt16(i * 2, s, true);
      const norm = s / 32768;
      sumSq += norm * norm;
    }
    const rms = Math.min(1, Math.sqrt(sumSq / TARGET_CHUNK_SAMPLES) * 3.2);
    this.port.postMessage({ pcm: ab, rms }, [ab]);
    this.outCount = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) return true;

    const len = channel.length;
    const step = sampleRate / TARGET_SAMPLE_RATE;

    if (!this.hasPrev) {
      this.prevSample = channel[0];
      this.hasPrev = true;
    }

    while (this.pos < len) {
      let sample;
      if (this.pos < 0) {
        const t = this.pos + 1;
        sample = this.prevSample + (channel[0] - this.prevSample) * t;
      } else {
        const idx = Math.floor(this.pos);
        const frac = this.pos - idx;
        if (frac === 0) {
          sample = channel[idx];
        } else if (idx + 1 < len) {
          sample = channel[idx] + (channel[idx + 1] - channel[idx]) * frac;
        } else {
          break;
        }
      }

      const clamped = Math.max(-1, Math.min(1, sample));
      const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      this.outBuf[this.outCount] = int16;
      this.outCount += 1;
      if (this.outCount >= TARGET_CHUNK_SAMPLES) {
        this.emitFrame();
      }
      this.pos += step;
    }

    this.prevSample = channel[len - 1];
    this.pos -= len;
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
