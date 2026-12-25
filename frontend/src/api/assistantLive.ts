import type { LiveClientMessage, LiveEndReason, LiveServerMessage } from './types';
import { LIVE_MAX_AUDIO_FRAME_BYTES } from '@/utils/pcmAudio';

export interface LiveSocketLike {
  binaryType: BinaryType;
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
}

export type LiveSocketCtor = {
  new (url: string): LiveSocketLike;
  readonly OPEN?: number;
};

export interface AssistantLiveClientOptions {
  token: string | null;
  conversationId?: string | null;
  room?: string | null;
  clientId?: string | null;
  WebSocketCtor?: LiveSocketCtor;
  location?: Pick<Location, 'protocol' | 'host'>;
  onMessage?: (msg: LiveServerMessage) => void;
  onAudio?: (pcm24kLe: ArrayBuffer) => void;
  onEnded?: (reason: LiveEndReason | string) => void;
  onAuthFailed?: () => void;
  handshakeTimeoutMs?: number;
}

export function buildAssistantLiveWsUrl(
  token: string | null,
  loc: Pick<Location, 'protocol' | 'host'> = window.location,
): string {
  const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = `${scheme}//${loc.host}/ws/assistant/live`;
  const trimmed = token?.trim() ?? '';
  return trimmed ? `${base}?token=${encodeURIComponent(trimmed)}` : base;
}

export class AssistantLiveClient {
  private readonly wsCtor: LiveSocketCtor;
  private readonly opts: AssistantLiveClientOptions;
  private ws: LiveSocketLike | null = null;
  private ready = false;
  private closed = false;
  private endedDelivered = false;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: AssistantLiveClientOptions) {
    this.opts = opts;
    this.wsCtor = opts.WebSocketCtor ?? (WebSocket as unknown as LiveSocketCtor);
  }

  get isReady(): boolean {
    return this.ready && !this.closed;
  }

  connect(): void {
    const url = buildAssistantLiveWsUrl(this.opts.token, this.opts.location);
    let socket: LiveSocketLike;
    try {
      socket = new this.wsCtor(url);
    } catch {
      this.deliverEnded('upstream_error');
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.ws = socket;
    const timeoutMs = this.opts.handshakeTimeoutMs ?? 15_000;
    if (timeoutMs > 0) {
      this.handshakeTimer = setTimeout(() => {
        if (!this.ready && !this.endedDelivered) {
          this.deliverEnded('upstream_error');
        }
      }, timeoutMs);
    }

    const openState = this.wsCtor.OPEN ?? 1;

    socket.onopen = () => {
      if (this.closed || this.ws !== socket) return;
      const startPayload: LiveClientMessage = { type: 'start' };
      if (this.opts.conversationId) startPayload.conversation_id = this.opts.conversationId;
      if (this.opts.room) startPayload.room = this.opts.room;
      if (this.opts.clientId) startPayload.client_id = this.opts.clientId;
      try {
        socket.send(JSON.stringify(startPayload));
      } catch {
        this.deliverEnded('upstream_error');
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.closed || this.ws !== socket) return;
      if (event.data instanceof ArrayBuffer) {
        this.opts.onAudio?.(event.data);
        return;
      }
      if (typeof Blob !== 'undefined' && event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => {
          if (!this.closed && this.ws === socket) {
            this.opts.onAudio?.(buf);
          }
        });
        return;
      }
      if (typeof event.data !== 'string') return;
      let parsed: LiveServerMessage;
      try {
        parsed = JSON.parse(event.data) as LiveServerMessage;
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) return;

      if (parsed.type === 'ready') {
        this.ready = true;
        this.clearHandshakeTimer();
      }
      this.opts.onMessage?.(parsed);
      if (parsed.type === 'ended') {
        this.deliverEnded(parsed.reason);
      }
    };

    socket.onclose = (event?: CloseEvent) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.ready = false;
      this.clearHandshakeTimer();
      if (event?.code === 4401 && !this.endedDelivered) {
        this.opts.onAuthFailed?.();
        this.deliverEnded('unauthorized');
        return;
      }
      if (!this.endedDelivered) {
        this.deliverEnded(this.closed ? 'client' : 'upstream_error');
      }
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      if (socket.readyState !== openState && !this.endedDelivered) {
        this.deliverEnded(this.closed ? 'client' : 'upstream_error');
      }
    };
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private deliverEnded(reason: LiveEndReason | string): void {
    if (this.endedDelivered) return;
    this.endedDelivered = true;
    this.ready = false;
    this.closed = true;
    this.clearHandshakeTimer();
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        // Already closing/closed
      }
    }
    this.opts.onEnded?.(reason);
  }

  sendAudio(pcm16Le: ArrayBuffer): boolean {
    const openState = this.wsCtor.OPEN ?? 1;
    if (
      !this.ready ||
      this.closed ||
      !this.ws ||
      this.ws.readyState !== openState ||
      pcm16Le.byteLength === 0 ||
      pcm16Le.byteLength > LIVE_MAX_AUDIO_FRAME_BYTES
    ) {
      return false;
    }
    try {
      this.ws.send(pcm16Le);
      return true;
    } catch {
      this.deliverEnded('upstream_error');
      return false;
    }
  }

  sendText(text: string): boolean {
    const openState = this.wsCtor.OPEN ?? 1;
    const trimmed = text.trim();
    if (!trimmed || !this.ready || this.closed || !this.ws || this.ws.readyState !== openState) {
      return false;
    }
    const payload: LiveClientMessage = { type: 'text', text: trimmed };
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      this.deliverEnded('upstream_error');
      return false;
    }
  }

  end(reason: LiveEndReason = 'client'): void {
    if (this.closed) return;
    this.closed = true;
    const socket = this.ws;
    const openState = this.wsCtor.OPEN ?? 1;
    if (socket && socket.readyState === openState) {
      try {
        const endMsg: LiveClientMessage = { type: 'end' };
        socket.send(JSON.stringify(endMsg));
      } catch {
        // Ignore send failure on closing socket
      }
    }
    this.deliverEnded(reason);
  }
}
