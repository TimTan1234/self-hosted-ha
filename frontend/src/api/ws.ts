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
  snapshotTimeoutMs?: number;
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
  private readonly snapshotTimeoutMs: number;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private hiddenAt: number | null = null;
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
    this.snapshotTimeoutMs = options.snapshotTimeoutMs ?? 0;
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
    this.hiddenAt = null;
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
    if (!this.isOpen || !this.ws) {
      // readyState can change before the browser delivers the close event.
      if (this.status === 'connected') this.retry();
      return null;
    }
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
      this.retry();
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

    let socket: SocketLike;
    try {
      socket = new this.wsCtor(this.buildUrl(this.token));
    } catch {
      this.retry();
      return;
    }
    this.ws = socket;
    // Cover both a stalled handshake and an open socket that never sends state.
    if (this.snapshotTimeoutMs > 0) {
      this.syncTimer = setTimeout(() => this.retry(), this.snapshotTimeoutMs);
    }

    socket.onopen = () => {
      if (this.ws !== socket) return;
      if (!this.snapshotTimeoutMs) this.retryAttempt = 0;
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
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.type === 'snapshot') {
        if (!Array.isArray(parsed.rooms) || !parsed.devices || typeof parsed.devices !== 'object' ||
            Array.isArray(parsed.devices) || typeof parsed.ha_connected !== 'boolean') return;
        this.clearSyncTimer();
        this.retryAttempt = 0;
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
      this.clearSyncTimer();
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
    this.clearSyncTimer();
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

  private clearSyncTimer(): void {
    if (this.syncTimer !== null) clearTimeout(this.syncTimer);
    this.syncTimer = null;
  }

  private retry(): void {
    this.teardownSocket(true);
    if (!this.shouldReconnect) return;
    this.setStatus('disconnected');
    this.scheduleReconnect();
  }

  reconnect(): void {
    if (!this.shouldReconnect || !this.token) return;
    this.setStatus('disconnected');
    this.retryAttempt = 0;
    this.openSocket();
  }

  private ping(): void {
    if (!this.isOpen || !this.ws || this.pongTimer !== null) return;
    try {
      this.ws.send(JSON.stringify({ type: 'ping' }));
      this.pongTimer = setTimeout(() => this.retry(), this.pongTimeoutMs);
    } catch {
      this.retry();
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => this.ping(), this.pingIntervalMs);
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
    if (this.doc.visibilityState === 'hidden') {
      this.hiddenAt = Date.now();
      return;
    }
    const slept = this.hiddenAt !== null && Date.now() - this.hiddenAt >= 30_000;
    this.hiddenAt = null;
    if (slept || (!this.isOpen && this.status !== 'connecting')) this.reconnect();
    else this.ping();
  };

  private readonly handleOffline = (): void => {
    if (this.shouldReconnect) this.retry();
  };

  private readonly handleOnline = (): void => {
    if (this.status !== 'connecting') this.reconnect();
  };

  private readonly handlePageShow = (event: PageTransitionEvent): void => {
    if (event.persisted && this.status !== 'connecting') this.reconnect();
  };

  private attachEnvironmentListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    this.doc.addEventListener('visibilitychange', this.handleResume);
    this.win.addEventListener('offline', this.handleOffline);
    this.win.addEventListener('online', this.handleOnline);
    this.win.addEventListener('pageshow', this.handlePageShow);
  }

  private detachEnvironmentListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    this.doc.removeEventListener('visibilitychange', this.handleResume);
    this.win.removeEventListener('offline', this.handleOffline);
    this.win.removeEventListener('online', this.handleOnline);
    this.win.removeEventListener('pageshow', this.handlePageShow);
  }
}
