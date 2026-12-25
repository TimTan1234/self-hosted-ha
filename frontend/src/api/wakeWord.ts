export type WakeConnection = 'connecting' | 'ready' | 'unavailable' | 'full' | 'disabled';

interface Options {
  token: string;
  room: string | null;
  terminal: string;
  status: (value: WakeConnection) => void;
  wake: () => void;
  onAuthFailed?: () => void;
}

const MAX_RETRY_MS = 30_000;

/** One local detector stream. Audio is never buffered for later transmission. */
export class WakeWordClient {
  private socket: WebSocket | null = null;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private handshakeTimer?: ReturnType<typeof setTimeout>;
  private readyAt = 0;
  private retryMs = 1000;
  private paused = false;
  private stopped = false;
  private ready = false;

  constructor(private readonly opts: Options) {}

  connect() {
    if (this.stopped || this.paused || this.socket || this.retryTimer) return;
    this.opts.status('connecting');
    const url = new URL('/ws/assistant/wake', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('token', this.opts.token);
    let ws: WebSocket;
    try {
      ws = new WebSocket(url.href);
    } catch {
      this.retry();
      return;
    }
    this.socket = ws;
    this.handshakeTimer = setTimeout(() => this.retry(), 15_000);
    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.send(JSON.stringify({ type: 'hello', terminal: this.opts.terminal, room: this.opts.room }));
      if (this.paused) this.send('{"type":"pause"}');
    };
    ws.onmessage = ({ data }) => {
      if (this.socket !== ws || typeof data !== 'string') return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg?.type === 'status') {
        clearTimeout(this.handshakeTimer);
        if (msg.wakeword === 'disabled') {
          this.stop();
          this.opts.status('disabled');
          return;
        }
        this.ready = msg.wakeword === 'ok';
        this.readyAt = this.ready ? Date.now() : 0;
        // The hub retries its NAS connection itself, keeping this socket alive.
        this.opts.status(this.ready ? 'ready' : 'unavailable');
      } else if (msg?.type === 'wake' && this.ready && !this.paused) {
        this.opts.wake();
      } else if (msg?.type === 'error') {
        this.retry(msg.code === 'too_many_streams' ? 'full' : 'unavailable');
      }
    };
    ws.onerror = () => {
      if (this.socket === ws) this.retry();
    };
    ws.onclose = (ev?: CloseEvent) => {
      if (this.socket !== ws) return;
      if (ev?.code === 4401) {
        this.stop();
        this.opts.onAuthFailed?.();
        return;
      }
      this.retry();
    };
  }

  pause(paused: boolean) {
    if (this.stopped || paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.send(paused ? '{"type":"pause"}' : '{"type":"resume"}');
    } else if (!paused) {
      this.connect();
    }
  }

  sendAudio(data: ArrayBuffer) {
    if (!this.ready || this.paused || !this.socket || this.socket.bufferedAmount > 16_000) return;
    if (data.byteLength < 640 || data.byteLength > 3200 || data.byteLength % 2) return;
    this.send(data);
  }

  private send(data: string | ArrayBuffer) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    try { this.socket.send(data); } catch { this.retry(); }
  }

  private retry(state: WakeConnection = 'unavailable') {
    if (this.stopped) return;
    if (this.readyAt && Date.now() - this.readyAt >= 10_000) this.retryMs = 1000;
    this.disconnect();
    this.opts.status(state);
    if (this.paused || this.stopped) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(MAX_RETRY_MS, this.retryMs * 2);
  }

  private disconnect() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.handshakeTimer);
    this.retryTimer = undefined;
    this.readyAt = 0;
    this.ready = false;
    const ws = this.socket;
    this.socket = null;
    if (!ws) return;
    ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null;
    try { ws.close(); } catch { /* already closed */ }
  }

  stop() {
    this.stopped = true;
    this.disconnect();
  }
}
