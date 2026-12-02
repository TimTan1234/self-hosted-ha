import type { WsServerMessage } from './types';

export type WsConnectionStatus = 'idle' | 'connecting' | 'connected' | 'disconnected';

export interface SocketLike {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketConstructor = {
  new (url: string): SocketLike;
  readonly OPEN?: number;
};

export interface WsClientOptions {
  WebSocketCtor?: SocketConstructor;
  location?: Pick<Location, 'protocol' | 'host'>;
  windowTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  documentTarget?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  random?: () => number;
  initialRetryMs?: number;
  maxRetryMs?: number;
  jitterRatio?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  onStatus?: (status: WsConnectionStatus) => void;
  onMessage?: (message: WsServerMessage) => void;
  onAuthFailed?: () => void;
}

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class HomeWsClient {
  private readonly wsCtor: SocketConstructor;
  private readonly loc: Pick<Location, 'protocol' | 'host'>;
  private readonly win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  private readonly doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  private readonly random: () => number;
  private readonly initialRetryMs: number;
  private readonly maxRetryMs: number;
  private readonly jitterRatio: number;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly onStatus?: (status: WsConnectionStatus) => void;
  private readonly onMessage?: (message: WsServerMessage) => void;
  private readonly onAuthFailed?: () => void;

  private ws: SocketLike | null = null;
  private token: string | null = null;
  private shouldReconnect = false;
  private retryAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private listenersAttached = false;
  private status: WsConnectionStatus = 'idle';

  constructor(options: WsClientOptions = {}) {
    this.wsCtor = options.WebSocketCtor ?? (WebSocket as unknown as SocketConstructor);
    this.loc = options.location ?? window.location;
    this.win = options.windowTarget ?? window;
    this.doc = options.documentTarget ?? document;
    this.random = options.random ?? Math.random;
    this.initialRetryMs = options.initialRetryMs ?? 1000;
    this.maxRetryMs = options.maxRetryMs ?? 30_000;
    this.jitterRatio = options.jitterRatio ?? 0.25;
    this.pingIntervalMs = options.pingIntervalMs ?? 25_000;
    this.pongTimeoutMs = options.pongTimeoutMs ?? 10_000;
    this.onStatus = options.onStatus;
    this.onMessage = options.onMessage;
    this.onAuthFailed = options.onAuthFailed;
  }

  get currentStatus(): WsConnectionStatus {
    return this.status;
  }

  get isOpen(): boolean {
    const openState = this.wsCtor.OPEN ?? 1;
    return this.ws !== null && this.ws.readyState === openState;
  }

  buildUrl(token: string): string {
    const scheme = this.loc.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${scheme}//${this.loc.host}/ws?token=${encodeURIComponent(token)}`;
  }

  connect(token: string): void {
    const trimmed = token.trim();
    if (!trimmed) return;
    this.token = trimmed;
    this.shouldReconnect = true;
    this.retryAttempt = 0;
    this.attachEnvironmentListeners();
    this.openSocket();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.token = null;
    this.retryAttempt = 0;
    this.clearTimers();
    this.detachEnvironmentListeners();
    this.teardownSocket(true);
    this.setStatus('idle');
  }

  sendAction(
    alias: string,
    action: string,
    params: Record<string, unknown> = {},
    requestId: string = generateRequestId(),
  ): string | null {
    if (!this.isOpen || !this.ws) return null;
    try {
      this.ws.send(
        JSON.stringify({
          type: 'action',
          request_id: requestId,
          alias,
          action,
          params,
        }),
      );
      return requestId;
    } catch {
      return null;
    }
  }

  private setStatus(next: WsConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatus?.(next);
  }

  private openSocket(): void {
    if (!this.token || !this.shouldReconnect) return;
    this.clearReconnectTimer();
    this.teardownSocket(true);
    this.setStatus('connecting');

    const socket = new this.wsCtor(this.buildUrl(this.token));
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.retryAttempt = 0;
      this.setStatus('connected');
      this.startHeartbeat();
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.ws !== socket) return;
      if (typeof event.data !== 'string') return;
      let parsed: WsServerMessage;
      try {
        parsed = JSON.parse(event.data) as WsServerMessage;
      } catch {
        return;
      }
      if (parsed.type === 'pong') {
        this.clearPongTimer();
        return;
      }
      this.onMessage?.(parsed);
    };

    socket.onerror = () => {
      // Close event handles teardown and reconnect scheduling
    };

    socket.onclose = (event: CloseEvent) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.stopHeartbeat();

      if (event.code === 4401) {
        this.shouldReconnect = false;
        this.setStatus('disconnected');
        this.onAuthFailed?.();
        return;
      }

      if (!this.shouldReconnect) {
        this.setStatus('idle');
        return;
      }

      this.setStatus('disconnected');
      this.scheduleReconnect();
    };
  }

  private teardownSocket(closeExisting: boolean): void {
    const existing = this.ws;
    this.ws = null;
    this.stopHeartbeat();
    if (!existing) return;
    existing.onopen = null;
    existing.onmessage = null;
    existing.onclose = null;
    existing.onerror = null;
    if (closeExisting) {
      try {
        existing.close(1000, 'client close');
      } catch {
        // Ignore already-closed sockets
      }
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (!this.isOpen || !this.ws) return;
      this.ws.send(JSON.stringify({ type: 'ping' }));
      this.clearPongTimer();
      this.pongTimer = setTimeout(() => {
        // Missed pong: assume stalled connection and reconnect
        this.teardownSocket(true);
        if (this.shouldReconnect) {
          this.setStatus('disconnected');
          this.scheduleReconnect();
        }
      }, this.pongTimeoutMs);
    }, this.pingIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.clearPongTimer();
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    this.clearReconnectTimer();
  }

  private computeNextDelayMs(): number {
    const base = Math.min(this.maxRetryMs, this.initialRetryMs * 2 ** this.retryAttempt);
    this.retryAttempt += 1;
    const jitterFactor = 1 + (this.random() * 2 - 1) * this.jitterRatio;
    return Math.max(200, Math.min(this.maxRetryMs, Math.round(base * jitterFactor)));
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect || this.reconnectTimer !== null) return;
    const delay = this.computeNextDelayMs();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private readonly handleResume = (): void => {
    if (!this.shouldReconnect || !this.token) return;
    if (this.doc.visibilityState !== undefined && this.doc.visibilityState !== 'visible') {
      return;
    }
    if (this.isOpen || this.status === 'connecting') return;
    this.retryAttempt = 0;
    this.openSocket();
  };

  private readonly handleOnline = (): void => {
    if (!this.shouldReconnect || !this.token) return;
    if (this.isOpen || this.status === 'connecting') return;
    this.retryAttempt = 0;
    this.openSocket();
  };

  private attachEnvironmentListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    this.doc.addEventListener('visibilitychange', this.handleResume);
    this.win.addEventListener('online', this.handleOnline);
  }

  private detachEnvironmentListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    this.doc.removeEventListener('visibilitychange', this.handleResume);
    this.win.removeEventListener('online', this.handleOnline);
  }
}
