import type {
  AssistantActionDone,
  AssistantInlineError,
  AssistantPendingItem,
  LiveEndReason,
} from '@/api/types';

export const ASSISTANT_CLIENT_ID_KEY = 'ha_assistant_client_id';
export const LIVE_CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const LIVE_CONVERSATION_WINDOW_MS = 10 * 60 * 1000;
export const LIVE_BACKGROUND_GRACE_MS = 5_000;
export const LIVE_DIVIDER_SUBTEXT = '她不记得这条线以上的内容';

export type LiveSessionState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'ended';

export interface LiveMessageItem {
  id: string;
  kind?: 'message' | 'divider';
  role: 'user' | 'assistant';
  text: string;
  subtext?: string;
  createdAt: number;
  voice?: boolean;
  live?: boolean;
  streaming?: boolean;
  actionsDone?: AssistantActionDone[];
  pendingIds?: string[];
  audioUrl?: string;
  playedOn?: string;
  audioError?: AssistantInlineError;
  partialError?: AssistantInlineError;
}

export interface LiveTranscriptState {
  userMsgId: string | null;
  assistantMsgId: string | null;
}

export function createLiveTranscriptState(): LiveTranscriptState {
  return { userMsgId: null, assistantMsgId: null };
}

const CLIENT_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

export function generateLiveClientId(length = 24): string {
  const safeLen = Math.max(8, Math.min(64, Math.floor(length)));
  const chars: string[] = [];
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(safeLen);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < safeLen; i += 1) {
      chars.push(CLIENT_ID_ALPHABET[bytes[i]! % CLIENT_ID_ALPHABET.length]!);
    }
    return chars.join('');
  }
  for (let i = 0; i < safeLen; i += 1) {
    chars.push(
      CLIENT_ID_ALPHABET[Math.floor(Math.random() * CLIENT_ID_ALPHABET.length)]!,
    );
  }
  return chars.join('');
}

export function getOrCreateLiveClientId(): string {
  try {
    const existing = window.localStorage.getItem(ASSISTANT_CLIENT_ID_KEY)?.trim() ?? '';
    if (LIVE_CLIENT_ID_RE.test(existing)) {
      return existing;
    }
  } catch {
    // Ignore storage read failure
  }
  const fresh = generateLiveClientId(24);
  try {
    window.localStorage.setItem(ASSISTANT_CLIENT_ID_KEY, fresh);
  } catch {
    // Ignore storage write failure
  }
  return fresh;
}

export function formatLiveDividerTitle(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `语音对话 · ${hh}:${mm}`;
}

export function getLastConversationMessage(messages: LiveMessageItem[]): LiveMessageItem | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!;
    if (msg.kind !== 'divider') {
      return msg;
    }
  }
  return null;
}

export function shouldContinueLiveConversation(input: {
  fromWake: boolean;
  conversationId: string | null;
  messages: LiveMessageItem[];
  conversationRoom: string | null;
  nextRoom: string | null;
  conversationTerminalId: string;
  currentTerminalId: string;
  contextInvalidated: boolean;
  screensaverEnteredAt: number | null;
  nightEnteredAt: number | null;
  nowMs?: number;
}): boolean {
  if (input.fromWake) return false;
  if (!input.conversationId || input.contextInvalidated) return false;

  const prevTerminal = (input.conversationTerminalId ?? '').trim();
  const nextTerminal = (input.currentTerminalId ?? '').trim();
  if (prevTerminal !== nextTerminal) return false;

  const prevRoom = (input.conversationRoom ?? '').trim();
  const nextRoom = (input.nextRoom ?? '').trim();
  if (prevRoom !== nextRoom) return false;

  const lastMsg = getLastConversationMessage(input.messages);
  if (!lastMsg) return false;

  const now = input.nowMs ?? Date.now();
  if (now - lastMsg.createdAt > LIVE_CONVERSATION_WINDOW_MS) return false;

  if (
    input.screensaverEnteredAt !== null &&
    now - input.screensaverEnteredAt >= LIVE_CONVERSATION_WINDOW_MS
  ) {
    return false;
  }

  if (
    input.nightEnteredAt !== null &&
    lastMsg.createdAt <= input.nightEnteredAt &&
    now - input.nightEnteredAt >= LIVE_CONVERSATION_WINDOW_MS
  ) {
    return false;
  }

  return true;
}

export function matchesWakeTarget(
  event: { room?: string | null; terminal?: string | null },
  local: { terminalId?: string | null; currentRoom?: string | null },
): boolean {
  const wakeTerminal = (event.terminal ?? '').trim();
  const localTerminal = (local.terminalId ?? '').trim();
  if (wakeTerminal) {
    return localTerminal !== '' && wakeTerminal === localTerminal;
  }

  const wakeRoom = (event.room ?? '').trim();
  const localRoom = (local.currentRoom ?? '').trim();
  if (wakeRoom) {
    return localRoom !== '' && wakeRoom === localRoom;
  }

  return false;
}

export function formatLiveEndReason(reason: LiveEndReason | string): {
  notice: string | null;
  quiet: boolean;
  playEndCue: boolean;
  suggestFallback: boolean;
} {
  switch (reason) {
    case 'idle':
    case 'farewell':
      return { notice: null, quiet: true, playEndCue: true, suggestFallback: false };
    case 'replaced':
    case 'client':
      return { notice: null, quiet: true, playEndCue: false, suggestFallback: false };
    case 'max_duration':
      return {
        notice: '对话已达 5 分钟上限',
        quiet: false,
        playEndCue: true,
        suggestFallback: false,
      };
    case 'quota':
      return {
        notice: '今日实时语音时长已用完，可以改用按住说话或打字',
        quiet: false,
        playEndCue: false,
        suggestFallback: true,
      };
    case 'busy':
      return {
        notice: 'AI 正在其他设备上通话',
        quiet: false,
        playEndCue: false,
        suggestFallback: false,
      };
    case 'unavailable':
      return {
        notice: 'AI 暂不可用',
        quiet: false,
        playEndCue: false,
        suggestFallback: false,
      };
    case 'upstream_error':
    default:
      return {
        notice: '连接中断，请重试',
        quiet: false,
        playEndCue: false,
        suggestFallback: false,
      };
  }
}

export function formatLiveWarning(code: string, secondsLeft: number): string {
  const secs = Math.max(1, Math.round(secondsLeft));
  if (code === 'quota') {
    return `今日实时语音额度剩余约 ${secs} 秒`;
  }
  return `本次实时对话剩余约 ${secs} 秒`;
}

export function formatLiveError(code: string, fallback?: string): string {
  switch (code) {
    case 'rate_limited':
      return '发送太快，每秒最多发送一条文字消息';
    case 'not_ready':
      return '实时语音正在建立连接，请稍候再试';
    case 'assistant_conversation_not_found':
      return '原对话已失效，请重新发起实时对话';
    case 'assistant_upstream':
      return '连接中断，请重试';
    case 'invalid_message':
    case 'expected_start':
      return fallback || '实时语音消息格式异常';
    default:
      return fallback || '实时语音发生错误，请重试';
  }
}

export function applyLiveTranscript(
  messages: LiveMessageItem[],
  state: LiveTranscriptState,
  event: { role: 'user' | 'assistant'; text: string; final: boolean },
  makeId: () => string,
  nowMs: number = Date.now(),
): { messages: LiveMessageItem[]; state: LiveTranscriptState } {
  if (!event.text && !event.final) {
    return { messages, state };
  }

  const key = event.role === 'user' ? 'userMsgId' : 'assistantMsgId';
  const targetId = state[key];

  if (targetId) {
    let found = false;
    const nextMessages = messages.map((msg) => {
      if (msg.id !== targetId) return msg;
      found = true;
      return {
        ...msg,
        text: event.final ? event.text : `${msg.text}${event.text}`,
        streaming: !event.final,
      };
    });
    if (found) {
      return {
        messages: nextMessages,
        state: event.final ? { ...state, [key]: null } : state,
      };
    }
  }

  if (!event.text) {
    return { messages, state };
  }

  const newId = makeId();
  const nextMsg: LiveMessageItem = {
    id: newId,
    kind: 'message',
    role: event.role,
    text: event.text,
    createdAt: nowMs,
    voice: event.role === 'user' ? true : undefined,
    live: true,
    streaming: !event.final,
  };

  return {
    messages: [...messages, nextMsg],
    state: event.final ? { ...state, [key]: null } : { ...state, [key]: newId },
  };
}

export function attachLiveAction(
  messages: LiveMessageItem[],
  state: LiveTranscriptState,
  action: AssistantActionDone,
  makeId: () => string,
  nowMs: number = Date.now(),
): { messages: LiveMessageItem[]; state: LiveTranscriptState } {
  const targetId = state.assistantMsgId;
  if (targetId && messages.some((m) => m.id === targetId)) {
    return {
      messages: messages.map((msg) =>
        msg.id === targetId
          ? { ...msg, actionsDone: [...(msg.actionsDone ?? []), action] }
          : msg,
      ),
      state,
    };
  }

  const newId = makeId();
  const nextMsg: LiveMessageItem = {
    id: newId,
    kind: 'message',
    role: 'assistant',
    text: '',
    createdAt: nowMs,
    live: true,
    streaming: true,
    actionsDone: [action],
  };
  return {
    messages: [...messages, nextMsg],
    state: { ...state, assistantMsgId: newId },
  };
}

export function attachLivePending(
  messages: LiveMessageItem[],
  state: LiveTranscriptState,
  pending: AssistantPendingItem,
  makeId: () => string,
  nowMs: number = Date.now(),
): { messages: LiveMessageItem[]; state: LiveTranscriptState } {
  const targetId = state.assistantMsgId;
  if (targetId && messages.some((m) => m.id === targetId)) {
    return {
      messages: messages.map((msg) => {
        if (msg.id !== targetId) return msg;
        const existing = msg.pendingIds ?? [];
        if (existing.includes(pending.id)) return msg;
        return { ...msg, pendingIds: [...existing, pending.id] };
      }),
      state,
    };
  }

  const newId = makeId();
  const nextMsg: LiveMessageItem = {
    id: newId,
    kind: 'message',
    role: 'assistant',
    text: '',
    createdAt: nowMs,
    live: true,
    streaming: true,
    pendingIds: [pending.id],
  };
  return {
    messages: [...messages, nextMsg],
    state: { ...state, assistantMsgId: newId },
  };
}

export function finalizeLiveMessages(
  messages: LiveMessageItem[],
  state: LiveTranscriptState,
): { messages: LiveMessageItem[]; state: LiveTranscriptState } {
  const ids = new Set([state.userMsgId, state.assistantMsgId].filter(Boolean));
  const nextMessages = messages.map((msg) =>
    msg.streaming || ids.has(msg.id) ? { ...msg, streaming: false } : msg,
  );
  return {
    messages: nextMessages,
    state: createLiveTranscriptState(),
  };
}
