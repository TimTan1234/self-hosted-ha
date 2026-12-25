import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useWakeWord } from '@/composables/useWakeWord';
import { clearToken, getToken, notifyUnauthorized } from '@/api/auth';
import {
  acceptAssistantSuggestion,
  ApiHttpError,
  confirmAssistantPending,
  deleteAssistantConversation,
  dismissAssistantSuggestion,
  getAssistantPending,
  getAssistantStatus,
  getAssistantSuggestions,
  postAssistantChat,
  postAssistantVoice,
  refreshAssistantSuggestions,
  rejectAssistantPending,
} from '@/api/http';
import type {
  AssistantAcceptSuggestionResponse,
  AssistantActionDone,
  AssistantInlineError,
  AssistantPendingItem,
  AssistantStatus,
  AssistantSuggestion,
  LiveServerMessage,
  Scene,
  WeeklySchedule,
  WsAssistantPendingMessage,
  WsAssistantWakeMessage,
} from '@/api/types';
import type { AssistantLiveClient } from '@/api/assistantLive';
import {
  ASSISTANT_VOICE_MAX_BYTES,
  formatAssistantError,
  getPendingRemainingMs,
} from '@/utils/assistant';
import {
  applyLiveTranscript,
  attachLiveAction,
  attachLivePending,
  createLiveTranscriptState,
  finalizeLiveMessages,
  formatLiveDividerTitle,
  formatLiveEndReason,
  formatLiveError,
  formatLiveWarning,
  getLastConversationMessage,
  getOrCreateLiveClientId,
  LIVE_BACKGROUND_GRACE_MS,
  LIVE_CONVERSATION_WINDOW_MS,
  LIVE_DIVIDER_SUBTEXT,
  type LiveMessageItem,
  type LiveSessionState,
  matchesWakeTarget,
  shouldContinueLiveConversation,
} from '@/utils/assistantLive';
import type { LiveAudioEngine } from '@/utils/liveAudio';
import { useDevicesStore } from './devices';
import { useScenesStore } from './scenes';
import { useSchedulesStore } from './schedules';
import { useUiStore } from './ui';

export const ASSISTANT_SPEAKER_TARGET_KEY = 'ha_assistant_speaker_target';
export const ASSISTANT_TERMINAL_ID_KEY = 'ha_assistant_terminal_id';

export type AssistantChatMessage = LiveMessageItem;

function readStoredString(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function saveStoredString(key: string, value: string): void {
  try {
    if (!value) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage failures
  }
}

function resolveCurrentRoomFallback(): string | null {
  if (typeof window === 'undefined') return null;
  const match = /^\/room\/([^/?#]+)/.exec(window.location.pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

let msgSeq = 0;
function nextMsgId(): string {
  msgSeq += 1;
  return `amsg-${msgSeq}`;
}

export const useAssistantStore = defineStore('assistant', () => {
  const status = ref<AssistantStatus | null>(null);
  const statusLoaded = ref(false);
  const statusLoading = ref(false);
  const enabled = computed(() => status.value?.enabled === true);
  const name = computed(() => status.value?.name || '管家');
  const speakerPlayback = computed(() => status.value?.speaker_playback === true);
  const suggestionsLastRefresh = computed(() => status.value?.suggestions_last_refresh ?? null);
  const speakerTarget = ref<string>(readStoredString(ASSISTANT_SPEAKER_TARGET_KEY));
  const terminalId = ref<string>(readStoredString(ASSISTANT_TERMINAL_ID_KEY));

  const panelOpen = ref(false);
  const conversationId = ref<string | null>(null);
  const messages = ref<AssistantChatMessage[]>([]);
  const sending = ref(false);
  const chatError = ref('');

  const liveState = ref<LiveSessionState>('idle');
  const liveActive = computed(
    () =>
      liveState.value === 'connecting' ||
      liveState.value === 'listening' ||
      liveState.value === 'speaking',
  );
  const liveModel = ref('');
  const liveInputLevel = ref(0);
  const liveOutputLevel = ref(0);
  const liveNotice = ref('');
  const liveWarning = ref('');
  const liveError = ref('');
  const liveEndReason = ref<string | null>(null);
  const liveStartedByWake = ref(false);

  const ui = useUiStore();
  const conversationRoom = ref<string | null>(null);
  const conversationTerminalId = ref<string>(terminalId.value);
  const screensaverEnteredAt = ref<number | null>(ui.screensaverActive ? Date.now() : null);
  const nightEnteredAt = ref<number | null>(ui.isNight ? Date.now() : null);
  const contextInvalidated = ref(false);

  watch(
    () => ui.screensaverActive,
    (active) => {
      const now = Date.now();
      if (active) {
        screensaverEnteredAt.value = now;
      } else {
        if (
          screensaverEnteredAt.value !== null &&
          now - screensaverEnteredAt.value >= LIVE_CONVERSATION_WINDOW_MS
        ) {
          contextInvalidated.value = true;
        }
        screensaverEnteredAt.value = null;
      }
    },
  );

  watch(
    () => ui.isNight,
    (night) => {
      const now = Date.now();
      if (night) {
        nightEnteredAt.value = now;
      } else {
        const lastMsg = getLastConversationMessage(messages.value);
        if (
          nightEnteredAt.value !== null &&
          lastMsg &&
          lastMsg.createdAt <= nightEnteredAt.value &&
          now - nightEnteredAt.value >= LIVE_CONVERSATION_WINDOW_MS
        ) {
          contextInvalidated.value = true;
        }
        nightEnteredAt.value = null;
      }
    },
  );

  let liveTranscriptState = createLiveTranscriptState();
  let pendingContinuationDivider = false;
  let liveClient: AssistantLiveClient | null = null;
  let liveAudio: LiveAudioEngine | null = null;
  let liveSessionSeq = 0;
  let lifecycleBound = false;
  let bgGraceTimer: ReturnType<typeof setTimeout> | null = null;

  const recordingActive = ref(false);
  const pageRoom = ref(resolveCurrentRoomFallback());
  const currentRoom = () => ui.kioskRoom ?? pageRoom.value;
  const wake = useWakeWord({
    configured: () => enabled.value && status.value?.wakeword_enabled === true,
    quotaAvailable: () => status.value?.live_quota_available !== false,
    terminal: () => terminalId.value,
    room: currentRoom,
    live: () => liveActive.value,
    busy: () => sending.value || recordingActive.value,
    acquire: acquireAudio,
    release: releaseAudio,
    stopLive,
    refresh: refreshStatus,
    onAuthFailed: () => {
      clearToken();
      notifyUnauthorized();
    },
    wake: () => {
      ui.setScreensaverActive(false);
      liveAudio?.playCue('wake');
      panelOpen.value = true;
      void startLive({ fromWake: true, room: currentRoom() });
    },
  });

  // Both transports consume identical PCM. Close invalidates even a pending permission request.
  let capture: Promise<LiveAudioEngine | null> | null = null;
  let captureGeneration = 0;

  function releaseAudio(playEndCue = false): void {
    captureGeneration++;
    capture = null;
    const audio = liveAudio;
    liveAudio = null;
    audio?.stop({ playEndCue });
  }

  function acquireAudio(): Promise<LiveAudioEngine | null> {
    if (capture) return capture;
    const id = ++captureGeneration;
    capture = openAudio(id).catch((err) => {
      if (id === captureGeneration) releaseAudio();
      throw err;
    });
    return capture;
  }

  async function openAudio(id: number): Promise<LiveAudioEngine | null> {
    const { LiveAudioEngine, checkLiveVoiceSupport } = await import('@/utils/liveAudio');
    if (id !== captureGeneration) return null;
    const support = checkLiveVoiceSupport();
    if (!support.ok) throw new Error(support.reason);
    const audio = new LiveAudioEngine({
      onPlaybackDrain: () => {
        if (liveAudio !== audio) return;
        liveOutputLevel.value = 0;
        if (liveState.value === 'speaking') liveState.value = 'listening';
      },
      onPlaybackLevel: (level) => {
        if (liveAudio === audio) liveOutputLevel.value = level;
      },
      onInputEnded: () => {
        if (liveAudio !== audio) return;
        const message = '麦克风已断开，请检查权限或设备后重新开启';
        const wasLive = liveActive.value;
        wake.inputFailed(message);
        if (wasLive) {
          stopLive();
          liveError.value = message;
        }
      },
    });
    liveAudio = audio;
    audio.prepareContext();
    await audio.startCapture((pcm, rms) => {
      if (liveAudio !== audio || document.visibilityState !== 'visible') return;
      if (liveActive.value) {
        liveInputLevel.value = rms;
        liveClient?.sendAudio(pcm);
      } else {
        wake.sendAudio(pcm);
      }
    });
    if (liveAudio !== audio) return null;
    audio.setInputEnabled?.(document.visibilityState === 'visible');
    return audio;
  }

  const pendingById = ref<Record<string, AssistantPendingItem>>({});
  const pendingOrder = ref<string[]>([]);
  const pendingBusy = ref<Record<string, boolean>>({});
  const pendingErrors = ref<Record<string, string>>({});

  const suggestions = ref<AssistantSuggestion[]>([]);
  const suggestionsLoaded = ref(false);
  const suggestionsLoading = ref(false);
  const suggestionsRefreshing = ref(false);
  const suggestionsError = ref('');
  const suggestionBusy = ref<Record<string, boolean>>({});

  const nowTick = ref(Date.now());
  let tickTimer: ReturnType<typeof setInterval> | null = null;

  function hasAnyLivePending(): boolean {
    const now = nowTick.value;
    return pendingOrder.value.some((id) => {
      const item = pendingById.value[id];
      return item?.status === 'pending' && getPendingRemainingMs(item.expires_at, now) > 0;
    });
  }

  function syncTickTimer(): void {
    if (hasAnyLivePending()) {
      if (tickTimer === null) {
        tickTimer = setInterval(() => {
          nowTick.value = Date.now();
          if (!hasAnyLivePending() && tickTimer !== null) {
            clearInterval(tickTimer);
            tickTimer = null;
          }
        }, 1000);
      }
    } else if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  const openPending = computed<AssistantPendingItem[]>(() => {
    const now = nowTick.value;
    const items: AssistantPendingItem[] = [];
    for (let i = pendingOrder.value.length - 1; i >= 0; i -= 1) {
      const id = pendingOrder.value[i]!;
      const item = pendingById.value[id];
      if (item && item.status === 'pending' && getPendingRemainingMs(item.expires_at, now) > 0) {
        items.push(item);
      }
    }
    return items;
  });

  function mergePendingItems(list: AssistantPendingItem[]): void {
    if (!list.length) return;
    const nextMap = { ...pendingById.value };
    const nextOrder = [...pendingOrder.value];
    for (const item of list) {
      nextMap[item.id] = item;
      if (!nextOrder.includes(item.id)) {
        nextOrder.push(item.id);
      }
    }
    pendingById.value = nextMap;
    pendingOrder.value = nextOrder;
    nowTick.value = Date.now();
    syncTickTimer();
  }

  function effectiveSpeakerTarget(): string | null {
    if (!speakerPlayback.value || !speakerTarget.value) return null;
    const dev = useDevicesStore().byAlias[speakerTarget.value];
    if (!dev || dev.type !== 'media_player') return null;
    return speakerTarget.value;
  }

  function setSpeakerTarget(alias: string): void {
    speakerTarget.value = alias;
    saveStoredString(ASSISTANT_SPEAKER_TARGET_KEY, alias);
  }

  function setTerminalId(raw: string): string {
    const cleaned = raw.trim().slice(0, 64);
    if (cleaned !== terminalId.value && conversationId.value) {
      contextInvalidated.value = true;
    }
    terminalId.value = cleaned;
    saveStoredString(ASSISTANT_TERMINAL_ID_KEY, cleaned);
    return cleaned;
  }

  function resetConversationIfContextChanged(nextRoom: string | null): void {
    if (!conversationId.value) {
      conversationRoom.value = nextRoom;
      conversationTerminalId.value = terminalId.value;
      contextInvalidated.value = false;
      return;
    }
    const prevRoom = (conversationRoom.value ?? '').trim();
    const curRoom = (nextRoom ?? '').trim();
    const prevTerm = (conversationTerminalId.value ?? '').trim();
    const curTerm = terminalId.value.trim();
    const now = Date.now();
    const lastMsg = getLastConversationMessage(messages.value);
    const expiredScreensaver =
      screensaverEnteredAt.value !== null &&
      now - screensaverEnteredAt.value >= LIVE_CONVERSATION_WINDOW_MS;
    const expiredNight =
      nightEnteredAt.value !== null &&
      Boolean(lastMsg && lastMsg.createdAt <= nightEnteredAt.value) &&
      now - nightEnteredAt.value >= LIVE_CONVERSATION_WINDOW_MS;

    if (
      contextInvalidated.value ||
      prevRoom !== curRoom ||
      prevTerm !== curTerm ||
      expiredScreensaver ||
      expiredNight
    ) {
      conversationId.value = null;
      messages.value = [];
      liveTranscriptState = createLiveTranscriptState();
      contextInvalidated.value = false;
    }
    conversationRoom.value = nextRoom;
    conversationTerminalId.value = terminalId.value;
  }

  let statusEpoch = 0;

  async function refreshStatus(): Promise<AssistantStatus> {
    const epoch = statusEpoch;
    const next = await getAssistantStatus();
    if (epoch === statusEpoch) status.value = next;
    return next;
  }

  async function fetchStatus(): Promise<AssistantStatus> {
    const epoch = statusEpoch;
    statusLoading.value = true;
    try {
      const next = await refreshStatus();
      if (epoch !== statusEpoch) return next;
      statusLoaded.value = true;
      if (next.enabled) {
        void fetchPending().catch(() => {});
      }
      return next;
    } catch (err) {
      if (epoch !== statusEpoch) return status.value ?? {
        enabled: false,
        name: '管家',
        requests_today: 0,
        daily_limit: 0,
        speaker_playback: false,
      };
      if (err instanceof ApiHttpError && err.status === 404) {
        const fallback: AssistantStatus = {
          enabled: false,
          name: '管家',
          requests_today: 0,
          daily_limit: 0,
          speaker_playback: false,
        };
        status.value = fallback;
        statusLoaded.value = true;
        return fallback;
      }
      return status.value ?? {
        enabled: false,
        name: '管家',
        requests_today: 0,
        daily_limit: 0,
        speaker_playback: false,
      };
    } finally {
      if (epoch === statusEpoch) statusLoading.value = false;
    }
  }

  function openPanel(): void {
    if (!enabled.value) return;
    panelOpen.value = true;
    void fetchPending().catch(() => {});
  }

  function closePanel(): void {
    if (liveActive.value) {
      stopLive();
    }
    liveNotice.value = '';
    liveWarning.value = '';
    liveError.value = '';
    liveEndReason.value = null;
    if (liveState.value === 'ended') {
      liveState.value = 'idle';
    }
    panelOpen.value = false;
  }

  function startNewConversation(): void {
    if (liveActive.value) {
      stopLive();
    }
    const cid = conversationId.value;
    conversationId.value = null;
    messages.value = [];
    chatError.value = '';
    liveNotice.value = '';
    liveWarning.value = '';
    liveError.value = '';
    liveEndReason.value = null;
    contextInvalidated.value = false;
    pendingContinuationDivider = false;
    liveTranscriptState = createLiveTranscriptState();
    if (liveState.value === 'ended') {
      liveState.value = 'idle';
    }
    if (cid) {
      void deleteAssistantConversation(cid).catch(() => {});
    }
  }

  function pushAssistantReply(res: {
    conversation_id: string;
    reply_text: string;
    actions_done: AssistantActionDone[];
    pending: AssistantPendingItem[];
    audio_url?: string;
    played_on?: string;
    audio_error?: AssistantInlineError;
    error?: AssistantInlineError;
  }): void {
    conversationId.value = res.conversation_id;
    mergePendingItems(res.pending ?? []);
    messages.value = [
      ...messages.value,
      {
        id: nextMsgId(),
        role: 'assistant',
        text: res.reply_text,
        createdAt: Date.now(),
        actionsDone: res.actions_done ?? [],
        pendingIds: (res.pending ?? []).map((p) => p.id),
        audioUrl: res.audio_url,
        playedOn: res.played_on,
        audioError: res.audio_error,
        partialError: res.error,
      },
    ];
    void refreshStatus().catch(() => {});
  }

  function prepareRestTurn(): void {
    resetConversationIfContextChanged(ui.kioskRoom ?? resolveCurrentRoomFallback());
    liveNotice.value = '';
    liveWarning.value = '';
    liveError.value = '';
    liveEndReason.value = null;
    if (liveState.value === 'ended') {
      liveState.value = 'idle';
    }
    chatError.value = '';
    sending.value = true;
  }

  async function sendText(rawText: string, opts: { speak?: boolean } = {}): Promise<boolean> {
    const text = rawText.trim();
    if (!text || !enabled.value || sending.value) return false;

    prepareRestTurn();
    messages.value = [
      ...messages.value,
      {
        id: nextMsgId(),
        role: 'user',
        text,
        createdAt: Date.now(),
      },
    ];

    const target = effectiveSpeakerTarget();
    try {
      let res;
      try {
        res = await postAssistantChat({
          conversation_id: conversationId.value,
          text,
          speak: Boolean(opts.speak || target),
          target,
        });
      } catch (err) {
        if (err instanceof ApiHttpError && err.status === 404 && err.code === 'assistant_conversation_not_found') {
          conversationId.value = null;
          res = await postAssistantChat({
            conversation_id: null,
            text,
            speak: Boolean(opts.speak || target),
            target,
          });
        } else {
          throw err;
        }
      }
      pushAssistantReply(res);
      return true;
    } catch (err) {
      chatError.value = formatAssistantError(err);
      return false;
    } finally {
      sending.value = false;
    }
  }

  async function sendVoice(audio: Blob, contentType: string): Promise<boolean> {
    if (!enabled.value || sending.value) return false;
    if (audio.size === 0) {
      chatError.value = '未录到有效语音，请按住后再说话';
      return false;
    }
    if (audio.size > ASSISTANT_VOICE_MAX_BYTES) {
      chatError.value = '录音超过 5 MB 上限，请缩短说话时间';
      return false;
    }

    prepareRestTurn();
    const placeholderId = nextMsgId();
    messages.value = [
      ...messages.value,
      {
        id: placeholderId,
        role: 'user',
        text: '（语音识别中…）',
        voice: true,
        createdAt: Date.now(),
      },
    ];

    const target = effectiveSpeakerTarget();
    try {
      let res;
      try {
        res = await postAssistantVoice(audio, contentType, {
          conversation_id: conversationId.value,
          speak: true,
          target,
        });
      } catch (err) {
        if (err instanceof ApiHttpError && err.status === 404 && err.code === 'assistant_conversation_not_found') {
          conversationId.value = null;
          res = await postAssistantVoice(audio, contentType, {
            conversation_id: null,
            speak: true,
            target,
          });
        } else {
          throw err;
        }
      }

      const transcriptText = res.transcript?.trim() || '（语音）';
      messages.value = messages.value.map((m) =>
        m.id === placeholderId ? { ...m, text: transcriptText } : m,
      );
      pushAssistantReply(res);
      return true;
    } catch (err) {
      messages.value = messages.value.map((m) =>
        m.id === placeholderId ? { ...m, text: '（语音）' } : m,
      );
      chatError.value = formatAssistantError(err);
      return false;
    } finally {
      sending.value = false;
    }
  }

  async function fetchPending(): Promise<AssistantPendingItem[]> {
    if (!enabled.value) return [];
    const prevOpenIds = Object.values(pendingById.value)
      .filter((p) => p.status === 'pending')
      .map((p) => p.id);
    const list = await getAssistantPending();
    const freshIds = new Set(list.map((p) => p.id));
    const nextMap = { ...pendingById.value };
    for (const oldId of prevOpenIds) {
      if (!freshIds.has(oldId) && nextMap[oldId]?.status === 'pending') {
        nextMap[oldId] = { ...nextMap[oldId]!, status: 'expired' };
      }
    }
    pendingById.value = nextMap;
    mergePendingItems(list);
    return list;
  }

  async function confirmPending(id: string): Promise<boolean> {
    if (pendingBusy.value[id]) return false;
    const ui = useUiStore();
    pendingBusy.value = { ...pendingBusy.value, [id]: true };
    const nextErrs = { ...pendingErrors.value };
    delete nextErrs[id];
    pendingErrors.value = nextErrs;
    try {
      const res = await confirmAssistantPending(id);
      mergePendingItems([res.pending]);
      ui.pushToast('已确认并执行', 'success');
      return true;
    } catch (err) {
      const msg = formatAssistantError(err);
      pendingErrors.value = { ...pendingErrors.value, [id]: msg };
      if (err instanceof ApiHttpError && err.status === 410) {
        const existing = pendingById.value[id];
        if (existing) {
          mergePendingItems([{ ...existing, status: 'expired' }]);
        }
      } else if (err instanceof ApiHttpError && err.status === 404) {
        void fetchPending().catch(() => {});
      }
      ui.pushToast(msg, 'error');
      return false;
    } finally {
      const next = { ...pendingBusy.value };
      delete next[id];
      pendingBusy.value = next;
    }
  }

  async function rejectPending(id: string): Promise<boolean> {
    if (pendingBusy.value[id]) return false;
    const ui = useUiStore();
    pendingBusy.value = { ...pendingBusy.value, [id]: true };
    const nextErrs = { ...pendingErrors.value };
    delete nextErrs[id];
    pendingErrors.value = nextErrs;
    try {
      const res = await rejectAssistantPending(id);
      mergePendingItems([res.pending]);
      ui.pushToast('已取消该操作', 'info');
      return true;
    } catch (err) {
      const msg = formatAssistantError(err);
      pendingErrors.value = { ...pendingErrors.value, [id]: msg };
      if (err instanceof ApiHttpError && err.status === 404) {
        void fetchPending().catch(() => {});
      }
      ui.pushToast(msg, 'error');
      return false;
    } finally {
      const next = { ...pendingBusy.value };
      delete next[id];
      pendingBusy.value = next;
    }
  }

  function applyPendingWsEvent(msg: WsAssistantPendingMessage): void {
    if (!msg.pending?.id) return;
    mergePendingItems([msg.pending]);
    if (msg.pending.status !== 'pending' && pendingErrors.value[msg.pending.id]) {
      const nextErrs = { ...pendingErrors.value };
      delete nextErrs[msg.pending.id];
      pendingErrors.value = nextErrs;
    }
  }

  async function fetchSuggestions(): Promise<AssistantSuggestion[]> {
    if (!enabled.value) return [];
    suggestionsLoading.value = true;
    suggestionsError.value = '';
    try {
      const list = await getAssistantSuggestions();
      suggestions.value = Array.isArray(list) ? list : [];
      suggestionsLoaded.value = true;
      return suggestions.value;
    } catch (err) {
      suggestionsError.value = formatAssistantError(err);
      throw err;
    } finally {
      suggestionsLoading.value = false;
    }
  }

  async function refreshSuggestions(): Promise<AssistantSuggestion[]> {
    if (!enabled.value || suggestionsRefreshing.value) return suggestions.value;
    const ui = useUiStore();
    suggestionsRefreshing.value = true;
    suggestionsError.value = '';
    try {
      const list = await refreshAssistantSuggestions();
      suggestions.value = Array.isArray(list) ? list : [];
      suggestionsLoaded.value = true;
      try {
        await refreshStatus();
      } catch {
        // Keep refreshed suggestions even if status follow-up fails
      }
      return suggestions.value;
    } catch (err) {
      const msg = formatAssistantError(err);
      suggestionsError.value = msg;
      ui.pushToast(msg, 'error');
      throw err;
    } finally {
      suggestionsRefreshing.value = false;
    }
  }

  async function acceptSuggestion(id: string): Promise<AssistantAcceptSuggestionResponse | null> {
    if (suggestionBusy.value[id]) return null;
    const ui = useUiStore();
    suggestionBusy.value = { ...suggestionBusy.value, [id]: true };
    try {
      const res = await acceptAssistantSuggestion(id);
      suggestions.value = suggestions.value.filter((s) => s.id !== id);
      if (res.kind === 'schedule') {
        const schedulesStore = useSchedulesStore();
        const created = res.created as WeeklySchedule;
        schedulesStore.applySchedules([
          ...schedulesStore.schedules.filter((x) => x.id !== created.id),
          created,
        ]);
        ui.pushToast('已采纳并创建每周定时', 'success');
      } else {
        const scenesStore = useScenesStore();
        const created = res.created as Scene;
        scenesStore.applyScenes([
          ...scenesStore.scenes.filter((s) => s.id !== created.id),
          created,
        ]);
        ui.pushToast('已采纳并创建场景', 'success');
      }
      return res;
    } catch (err) {
      const msg = formatAssistantError(err);
      ui.pushToast(msg, 'error');
      return null;
    } finally {
      const next = { ...suggestionBusy.value };
      delete next[id];
      suggestionBusy.value = next;
    }
  }

  async function dismissSuggestion(id: string): Promise<void> {
    if (suggestionBusy.value[id]) return;
    const ui = useUiStore();
    suggestionBusy.value = { ...suggestionBusy.value, [id]: true };
    try {
      await dismissAssistantSuggestion(id);
      suggestions.value = suggestions.value.filter((s) => s.id !== id);
      ui.pushToast('已忽略该推荐', 'info');
    } catch (err) {
      ui.pushToast(formatAssistantError(err), 'error');
    } finally {
      const next = { ...suggestionBusy.value };
      delete next[id];
      suggestionBusy.value = next;
    }
  }

  function applySuggestionsWsEvent(): void {
    if (!enabled.value) return;
    void fetchSuggestions().catch(() => {});
  }

  function clearBgGraceTimer(): void {
    if (bgGraceTimer !== null) {
      clearTimeout(bgGraceTimer);
      bgGraceTimer = null;
    }
  }

  function onVisibilityChange(): void {
    if (typeof document === 'undefined') return;
    liveAudio?.setInputEnabled?.(document.visibilityState === 'visible');
    if (document.visibilityState === 'hidden') {
      if (liveActive.value && bgGraceTimer === null) {
        bgGraceTimer = setTimeout(() => {
          bgGraceTimer = null;
          if (liveActive.value && document.visibilityState === 'hidden') {
            stopLive();
          }
        }, LIVE_BACKGROUND_GRACE_MS);
      }
    } else if (document.visibilityState === 'visible') {
      clearBgGraceTimer();
    }
  }

  function onPageHide(): void {
    stopLive();
  }

  function attachLiveLifecycle(): void {
    if (lifecycleBound || typeof window === 'undefined') return;
    lifecycleBound = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    window.addEventListener('pagehide', onPageHide);
  }

  function detachLiveLifecycle(): void {
    clearBgGraceTimer();
    if (!lifecycleBound || typeof window === 'undefined') return;
    lifecycleBound = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    window.removeEventListener('pagehide', onPageHide);
  }

  function teardownLiveTransport(opts: { playEndCue?: boolean } = {}): void {
    detachLiveLifecycle();
    if (wake.keepInput.value && liveAudio) {
      liveAudio.interruptPlayback();
      if (opts.playEndCue) liveAudio.playCue('end');
    } else {
      releaseAudio(opts.playEndCue);
    }
    liveInputLevel.value = 0;
    liveOutputLevel.value = 0;
    liveModel.value = '';
    liveClient = null;
  }

  function appendContinuationDividerIfNeeded(): void {
    if (!pendingContinuationDivider) return;
    pendingContinuationDivider = false;
    const last = messages.value[messages.value.length - 1];
    if (last?.kind === 'divider') return;
    messages.value = [
      ...messages.value,
      {
        id: nextMsgId(),
        kind: 'divider',
        role: 'assistant',
        text: formatLiveDividerTitle(),
        subtext: LIVE_DIVIDER_SUBTEXT,
        createdAt: Date.now(),
        live: true,
      },
    ];
  }

  function handleLiveServerMessage(msg: LiveServerMessage): void {
    switch (msg.type) {
      case 'ready': {
        conversationId.value = msg.conversation_id;
        liveModel.value = msg.model;
        liveState.value = 'listening';
        appendContinuationDividerIfNeeded();
        liveAudio?.playCue('ready');
        break;
      }
      case 'warning': {
        liveWarning.value = formatLiveWarning(msg.code, msg.seconds_left);
        liveAudio?.playCue('warning');
        break;
      }
      case 'transcript': {
        liveError.value = '';
        const applied = applyLiveTranscript(
          messages.value,
          liveTranscriptState,
          msg,
          nextMsgId,
        );
        messages.value = applied.messages;
        liveTranscriptState = applied.state;
        break;
      }
      case 'interrupted': {
        liveAudio?.interruptPlayback();
        liveOutputLevel.value = 0;
        if (liveState.value === 'speaking') {
          liveState.value = 'listening';
        }
        break;
      }
      case 'turn_complete': {
        const fin = finalizeLiveMessages(messages.value, liveTranscriptState);
        messages.value = fin.messages;
        liveTranscriptState = fin.state;
        if (!liveAudio?.isPlaying && liveState.value === 'speaking') {
          liveState.value = 'listening';
        }
        break;
      }
      case 'action': {
        const applied = attachLiveAction(
          messages.value,
          liveTranscriptState,
          msg.action,
          nextMsgId,
        );
        messages.value = applied.messages;
        liveTranscriptState = applied.state;
        break;
      }
      case 'pending': {
        mergePendingItems([msg.pending]);
        const applied = attachLivePending(
          messages.value,
          liveTranscriptState,
          msg.pending,
          nextMsgId,
        );
        messages.value = applied.messages;
        liveTranscriptState = applied.state;
        break;
      }
      case 'error': {
        liveError.value = formatLiveError(msg.code, msg.message);
        break;
      }
      default:
        break;
    }
  }

  function handleLiveEnded(sessionSeq: number, reason: string): void {
    if (sessionSeq !== liveSessionSeq) return;
    const formatted = formatLiveEndReason(reason);
    pendingContinuationDivider = false;
    liveWarning.value = '';
    liveEndReason.value = reason;
    if (reason === 'quota' && status.value) status.value.live_quota_available = false;
    teardownLiveTransport({ playEndCue: formatted.playEndCue });

    const fin = finalizeLiveMessages(messages.value, liveTranscriptState);
    messages.value = fin.messages;
    liveTranscriptState = fin.state;

    void refreshStatus().catch(() => {});

    if (reason === 'idle' || reason === 'farewell') {
      liveState.value = 'idle';
      liveNotice.value = '';
      if (liveStartedByWake.value && openPending.value.length === 0) {
        panelOpen.value = false;
      }
    } else if (reason === 'replaced' || reason === 'client') {
      liveState.value = 'idle';
      liveNotice.value = '';
    } else {
      liveState.value = 'ended';
      liveNotice.value = formatted.notice ?? '连接中断，请重试';
      if (!panelOpen.value && liveNotice.value) {
        ui.pushToast(liveNotice.value, 'info');
      }
    }
    liveStartedByWake.value = false;
  }

  async function startLive(opts: { room?: string | null; fromWake?: boolean } = {}): Promise<boolean> {
    if (!enabled.value || sending.value || liveActive.value || recordingActive.value) return false;

    const fromWake = Boolean(opts.fromWake);
    const nextRoom =
      opts.room !== undefined ? opts.room : ui.kioskRoom ?? resolveCurrentRoomFallback();
    const willContinue = shouldContinueLiveConversation({
      fromWake,
      conversationId: conversationId.value,
      messages: messages.value,
      conversationRoom: conversationRoom.value,
      nextRoom,
      conversationTerminalId: conversationTerminalId.value,
      currentTerminalId: terminalId.value,
      contextInvalidated: contextInvalidated.value,
      screensaverEnteredAt: screensaverEnteredAt.value,
      nightEnteredAt: nightEnteredAt.value,
    });

    if (!willContinue) {
      conversationId.value = null;
      messages.value = [];
    }
    pendingContinuationDivider = willContinue;
    conversationRoom.value = nextRoom;
    conversationTerminalId.value = terminalId.value;
    contextInvalidated.value = false;

    liveSessionSeq += 1;
    const seq = liveSessionSeq;
    liveState.value = 'connecting';
    liveError.value = '';
    liveNotice.value = '';
    liveWarning.value = '';
    liveEndReason.value = null;
    chatError.value = '';
    liveInputLevel.value = 0;
    liveOutputLevel.value = 0;
    liveStartedByWake.value = fromWake;
    liveTranscriptState = createLiveTranscriptState();

    attachLiveLifecycle();
    try {
      const [audio, { AssistantLiveClient }] = await Promise.all([
        acquireAudio(), import('@/api/assistantLive'),
      ]);
      if (!audio || seq !== liveSessionSeq || liveState.value !== 'connecting') return false;
      const client = new AssistantLiveClient({
        token: getToken(),
        conversationId: willContinue ? conversationId.value : null,
        room: nextRoom ?? null,
        clientId: getOrCreateLiveClientId(),
        onMessage: (msg) => {
          if (seq === liveSessionSeq) handleLiveServerMessage(msg);
        },
        onAudio: (pcm24kLe) => {
          if (seq !== liveSessionSeq) return;
          liveState.value = 'speaking';
          audio.playPcm24k(pcm24kLe);
        },
        onEnded: (reason) => handleLiveEnded(seq, reason),
        onAuthFailed: () => {
          clearToken();
          notifyUnauthorized();
        },
      });
      liveClient = client;
      client.connect();
      return true;
    } catch (err) {
      if (seq === liveSessionSeq) {
        stopLive();
        const message = err instanceof Error ? err.message : '无法启动实时语音';
        liveError.value = message;
        if (!panelOpen.value) ui.pushToast(message, 'error');
      }
      return false;
    }
  }

  function stopLive(): void {
    liveSessionSeq += 1;
    pendingContinuationDivider = false;
    liveWarning.value = '';
    const client = liveClient;
    teardownLiveTransport({ playEndCue: false });
    if (client) {
      client.end('client');
    }
    const fin = finalizeLiveMessages(messages.value, liveTranscriptState);
    messages.value = fin.messages;
    liveTranscriptState = fin.state;
    liveState.value = 'idle';
    liveEndReason.value = null;
    liveStartedByWake.value = false;
  }

  function sendLiveText(rawText: string): boolean {
    const text = rawText.trim();
    if (!text) return false;
    if (!liveClient || !(liveState.value === 'listening' || liveState.value === 'speaking')) {
      liveError.value = formatLiveError('not_ready');
      return false;
    }
    if (!liveClient.sendText(text)) {
      liveError.value = formatLiveError('not_ready');
      return false;
    }
    liveError.value = '';
    return true;
  }

  async function openPanelAndStartLive(room?: string | null): Promise<boolean> {
    if (!enabled.value) return false;
    openPanel();
    return await startLive({ room, fromWake: false });
  }

  async function handleWakeEvent(
    msg: WsAssistantWakeMessage,
    ctx?: {
      currentRoom?: string | null;
      visibilityState?: DocumentVisibilityState;
      isMicGranted?: () => Promise<boolean>;
      chime?: () => void;
    },
  ): Promise<boolean> {
    if (!enabled.value) return false;

    const visibility =
      ctx?.visibilityState ??
      (typeof document !== 'undefined' ? document.visibilityState : 'visible');
    if (visibility !== 'visible') return false;

    if (liveActive.value || sending.value) return false;

    const currentRoom =
      ctx?.currentRoom !== undefined ? ctx.currentRoom : ui.kioskRoom ?? resolveCurrentRoomFallback();
    if (!matchesWakeTarget(msg, { terminalId: terminalId.value, currentRoom })) {
      return false;
    }

    const seq = liveSessionSeq;
    const liveAudioMod = await import('@/utils/liveAudio');
    const micGranted = ctx?.isMicGranted
      ? await ctx.isMicGranted()
      : await liveAudioMod.isMicrophonePermissionGranted();
    if (!micGranted || seq !== liveSessionSeq || !enabled.value || recordingActive.value) return false;
    if (liveActive.value || sending.value || status.value?.live_quota_available === false) return false;
    if ((ctx?.visibilityState ?? document.visibilityState) !== 'visible') return false;

    if (ui.screensaverActive) {
      ui.setScreensaverActive(false);
    }

    (ctx?.chime ?? liveAudioMod.playWakeChime)();
    panelOpen.value = true;
    return await startLive({
      room: currentRoom || msg.room || null,
      fromWake: true,
    });
  }

  function reset(): void {
    statusEpoch++;
    wake.reset();
    recordingActive.value = false;
    stopLive();
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    status.value = null;
    statusLoaded.value = false;
    statusLoading.value = false;
    panelOpen.value = false;
    conversationId.value = null;
    messages.value = [];
    sending.value = false;
    chatError.value = '';
    liveNotice.value = '';
    liveWarning.value = '';
    liveError.value = '';
    liveEndReason.value = null;
    conversationRoom.value = null;
    contextInvalidated.value = false;
    pendingContinuationDivider = false;
    pendingById.value = {};
    pendingOrder.value = [];
    pendingBusy.value = {};
    pendingErrors.value = {};
    suggestions.value = [];
    suggestionsLoaded.value = false;
    suggestionsLoading.value = false;
    suggestionsRefreshing.value = false;
    suggestionsError.value = '';
    suggestionBusy.value = {};
  }

  return {
    status,
    statusLoaded,
    statusLoading,
    enabled,
    name,
    speakerPlayback,
    speakerTarget,
    terminalId,
    pageRoom,
    recordingActive,
    wakeConfigured: wake.configured,
    wakeEnabled: wake.selected,
    wakeListening: wake.listening,
    wakeLabel: wake.label,
    wakeError: wake.error,
    beginWakeSession: wake.begin,
    setWakeEnabled: wake.setEnabled,
    panelOpen,
    conversationId,
    messages,
    sending,
    chatError,
    liveState,
    liveActive,
    liveModel,
    liveInputLevel,
    liveOutputLevel,
    liveNotice,
    liveWarning,
    liveError,
    liveEndReason,
    pendingById,
    pendingOrder,
    pendingBusy,
    pendingErrors,
    openPending,
    nowTick,
    suggestions,
    suggestionsLoaded,
    suggestionsLoading,
    suggestionsRefreshing,
    suggestionsError,
    suggestionsLastRefresh,
    suggestionBusy,
    setSpeakerTarget,
    setTerminalId,
    fetchStatus,
    openPanel,
    closePanel,
    startNewConversation,
    sendText,
    sendVoice,
    startLive,
    stopLive,
    sendLiveText,
    openPanelAndStartLive,
    handleWakeEvent,
    fetchPending,
    confirmPending,
    rejectPending,
    applyPendingWsEvent,
    fetchSuggestions,
    refreshSuggestions,
    acceptSuggestion,
    dismissSuggestion,
    applySuggestionsWsEvent,
    reset,
  };
});
