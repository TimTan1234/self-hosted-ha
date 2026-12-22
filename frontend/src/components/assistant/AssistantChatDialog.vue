<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import {
  mdiAlertCircleOutline,
  mdiChatPlusOutline,
  mdiClose,
  mdiCreation,
  mdiLightbulbOutline,
  mdiHomeOutline,
  mdiViewGridOutline,
  mdiMicrophoneOutline,
  mdiSend,
  mdiStopCircleOutline,
  mdiVolumeHigh,
  mdiWaveform,
} from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import MdiIcon from '@/components/MdiIcon.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { ASSISTANT_VOICE_MIN_MS, formatActionDoneLabel } from '@/utils/assistant';
import { formatRecordDuration, VoiceRecorderController } from '@/utils/voiceRecorder';
import AssistantPendingCard from './AssistantPendingCard.vue';

const assistantStore = useAssistantStore();
const devicesStore = useDevicesStore();
const ui = useUiStore();

const draftText = ref('');
const messagesEl = ref<HTMLElement | null>(null);
const textInputEl = ref<HTMLInputElement | null>(null);
const audioEl = ref<HTMLAudioElement | null>(null);
const playingMsgId = ref<string | null>(null);
const audioPlayHint = ref('');

const recording = ref(false);
const recordElapsedMs = ref(0);
const voiceError = ref('');

const recorder = new VoiceRecorderController();
let activePointerId: number | null = null;
let stopRequested = false;

const openModel = computed({
  get: () => assistantStore.panelOpen,
  set: (val: boolean) => {
    if (val) assistantStore.openPanel();
    else assistantStore.closePanel();
  },
});

const WAVE_BAR_WEIGHTS = [0.46, 0.72, 0.96, 1.0, 0.88, 0.64, 0.42] as const;

const roomsStore = useRoomsStore();
const starterPrompts = computed(() => {
  const room = roomsStore.rooms.find(r => Object.values(devicesStore.byAlias).some(d => d.room === r.id));
  return [
    { icon: mdiHomeOutline, text: room ? room.name + '有哪些设备？' : '家里有哪些设备？' },
    { icon: mdiLightbulbOutline, text: '家里哪些灯还开着？' },
    { icon: mdiViewGridOutline, text: '列出所有场景' },
  ];
});

const canSendText = computed(() => {
  if (!draftText.value.trim() || assistantStore.sending || recording.value) return false;
  if (assistantStore.liveState === 'connecting') return false;
  return true;
});

const liveStatusLabel = computed(() => {
  switch (assistantStore.liveState) {
    case 'connecting':
      return '正在连接实时语音…';
    case 'listening':
      return '聆听中 · 请直接说话';
    case 'speaking':
      return '管家正在说话 · 可随时打断';
    case 'ended':
      return '实时对话已结束';
    default:
      return '';
  }
});

const liveLevel = computed(() =>
  assistantStore.liveState === 'speaking'
    ? assistantStore.liveOutputLevel
    : assistantStore.liveState === 'listening'
      ? assistantStore.liveInputLevel
      : 0,
);

const liveWaveBars = computed(() =>
  WAVE_BAR_WEIGHTS.map((weight) => {
    if (assistantStore.liveState === 'connecting') return 0.24 * weight;
    if (assistantStore.liveState === 'ended' || assistantStore.liveState === 'idle') return 0.16;
    const base = assistantStore.liveState === 'speaking' ? 0.28 : 0.2;
    return Math.min(1, base + liveLevel.value * 0.8 * weight);
  }),
);

function resolveActiveRoom(): string | null {
  if (ui.kioskRoom) return ui.kioskRoom;
  if (typeof window === 'undefined') return null;
  const match = /^\/room\/([^/?#]+)/.exec(window.location.pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

async function scrollToBottom(): Promise<void> {
  await nextTick();
  const el = messagesEl.value;
  if (el) {
    el.scrollTop = el.scrollHeight;
  }
}

watch(
  () => [
    assistantStore.messages.length,
    assistantStore.messages[assistantStore.messages.length - 1]?.text,
    assistantStore.sending,
    assistantStore.openPending.length,
    assistantStore.liveState,
  ],
  () => {
    void scrollToBottom();
  },
  { flush: 'post' },
);

function stopAudioPlayback(): void {
  const el = audioEl.value;
  if (el) {
    el.pause();
    el.removeAttribute('src');
  }
  playingMsgId.value = null;
}

async function playAudioUrl(msgId: string, url: string): Promise<void> {
  const el = audioEl.value;
  if (!el || !url) return;
  audioPlayHint.value = '';
  if (playingMsgId.value === msgId && !el.paused) {
    stopAudioPlayback();
    return;
  }
  playingMsgId.value = msgId;
  el.src = url;
  try {
    await el.play();
  } catch (err) {
    playingMsgId.value = null;
    if (err && typeof err === 'object' && (err as { name?: string }).name === 'NotAllowedError') {
      audioPlayHint.value = '浏览器限制自动播放，请点击上方按钮收听';
    }
  }
}

watch(
  () => assistantStore.messages[assistantStore.messages.length - 1],
  (latest) => {
    if (latest?.role === 'assistant' && latest.audioUrl) {
      void playAudioUrl(latest.id, latest.audioUrl);
    }
  },
);

watch(
  () => assistantStore.liveActive,
  (active) => {
    if (active) {
      stopAudioPlayback();
    }
  },
);

watch(
  () => assistantStore.panelOpen,
  (isOpen) => {
    if (!isOpen) {
      cancelRecording();
      stopAudioPlayback();
      if (assistantStore.liveActive) {
        assistantStore.stopLive();
      }
    } else {
      void scrollToBottom();
    }
  },
);

async function handleSubmitText(): Promise<void> {
  if (!canSendText.value) return;
  const text = draftText.value;
  draftText.value = '';
  voiceError.value = '';
  if (assistantStore.liveActive) {
    const ok = assistantStore.sendLiveText(text);
    if (!ok && !draftText.value) {
      draftText.value = text;
    }
    return;
  }
  const ok = await assistantStore.sendText(text);
  if (!ok && !draftText.value) {
    draftText.value = text;
  }
}

function handleToggleLive(): void {
  if (assistantStore.sending || recording.value) return;
  voiceError.value = '';
  stopAudioPlayback();
  if (assistantStore.liveActive) {
    assistantStore.stopLive();
  } else {
    void assistantStore.startLive({ room: resolveActiveRoom() });
  }
}

function fillStarter(prompt: string): void {
  if (assistantStore.sending || recording.value || assistantStore.liveActive) return;
  voiceError.value = '';
  draftText.value = prompt;
  textInputEl.value?.focus();
}

function attachWindowRelease(): void {
  window.addEventListener('pointerup', onWindowPointerRelease);
  window.addEventListener('pointercancel', onWindowPointerRelease);
}

function detachWindowRelease(): void {
  window.removeEventListener('pointerup', onWindowPointerRelease);
  window.removeEventListener('pointercancel', onWindowPointerRelease);
}

function onWindowPointerRelease(event: PointerEvent): void {
  if (activePointerId !== null && event.pointerId !== activePointerId) return;
  detachWindowRelease();
  activePointerId = null;
  if (recording.value) {
    void finishRecording();
  } else {
    stopRequested = true;
  }
}

async function beginRecording(pointerId?: number): Promise<void> {
  if (assistantStore.sending || assistantStore.recordingActive || assistantStore.liveActive) return;
  assistantStore.recordingActive = true;
  voiceError.value = '';
  assistantStore.chatError = '';
  stopAudioPlayback();
  stopRequested = false;

  if (pointerId !== undefined) {
    activePointerId = pointerId;
    attachWindowRelease();
  }

  try {
    await recorder.start({
      onTick: (ms) => {
        recordElapsedMs.value = ms;
      },
      onAutoStop: (result) => {
        detachWindowRelease();
        activePointerId = null;
        recording.value = false;
        recordElapsedMs.value = 0;
        if (result) {
          void assistantStore.sendVoice(result.blob, result.contentType);
        }
        assistantStore.recordingActive = false;
      },
      onError: (message) => {
        detachWindowRelease();
        activePointerId = null;
        recording.value = false;
        recordElapsedMs.value = 0;
        assistantStore.recordingActive = false;
        voiceError.value = message;
      },
    });
    if (stopRequested) {
      recorder.cancel();
      assistantStore.recordingActive = false;
      stopRequested = false;
      recording.value = false;
      return;
    }
    recording.value = true;
    recordElapsedMs.value = 0;
  } catch (err) {
    detachWindowRelease();
    activePointerId = null;
    recording.value = false;
    recordElapsedMs.value = 0;
    recorder.cancel();
    assistantStore.recordingActive = false;
    voiceError.value = err instanceof Error ? err.message : '无法开启语音录音';
  }
}

async function finishRecording(): Promise<void> {
  if (!recording.value) return;
  recording.value = false;
  detachWindowRelease();
  activePointerId = null;
  const elapsed = recordElapsedMs.value;
  recordElapsedMs.value = 0;
  try {
    const res = await recorder.stop();
    if (!res) return;
    if (res.durationMs < ASSISTANT_VOICE_MIN_MS && elapsed < ASSISTANT_VOICE_MIN_MS) {
      voiceError.value = '按住时间过短，请按住说话超过 0.5 秒';
      return;
    }
    await assistantStore.sendVoice(res.blob, res.contentType);
  } finally {
    assistantStore.recordingActive = false;
  }
}

function cancelRecording(): void {
  stopRequested = true;
  detachWindowRelease();
  activePointerId = null;
  recording.value = false;
  recordElapsedMs.value = 0;
  recorder.cancel();
  assistantStore.recordingActive = false;
}

function handleHoldPointerDown(event: PointerEvent): void {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  void beginRecording(event.pointerId);
}

function handleHoldKeyToggle(): void {
  if (recording.value) {
    void finishRecording();
  } else {
    void beginRecording();
  }
}

function resolveSpeakerName(alias: string): string {
  return devicesStore.byAlias[alias]?.name ?? alias;
}

function focusTextInput(): void {
  void nextTick(() => {
    textInputEl.value?.focus();
  });
}

onUnmounted(() => {
  cancelRecording();
  stopAudioPlayback();
  if (assistantStore.liveActive) {
    assistantStore.stopLive();
  }
});
</script>

<template>
  <Dialog v-model:open="openModel" presentation="auto">
    <DialogBackdrop class="chat-backdrop" />
    <DialogContent class="chat-sheet" aria-labelledby="assistant-dialog-title">
      <header class="chat-header">
        <div class="chat-title-block">
          <span class="chat-badge" aria-hidden="true">
            <MdiIcon :path="mdiCreation" :size="20" />
          </span>
          <div>
            <DialogTitle id="assistant-dialog-title" class="chat-title">
              {{ assistantStore.name }}
            </DialogTitle>
            <DialogDescription class="chat-sub tabular-nums">
              <template v-if="assistantStore.status && assistantStore.status.daily_limit > 0">
                今日额度 {{ assistantStore.status.requests_today }} / {{ assistantStore.status.daily_limit }}
              </template>
              <template v-else>
                智能家居语音与对话管家
              </template>
            </DialogDescription>
          </div>
        </div>

        <div class="chat-head-actions">
          <button
            type="button"
            class="new-chat-btn"
            :disabled="assistantStore.sending || recording"
            @click="assistantStore.startNewConversation()"
          >
            <MdiIcon :path="mdiChatPlusOutline" :size="16" />
            <span>新对话</span>
          </button>
          <DialogClose class="close-btn" aria-label="关闭对话">
            <MdiIcon :path="mdiClose" :size="20" />
          </DialogClose>
        </div>
      </header>

      <div ref="messagesEl" class="chat-messages">
        <div
          v-if="!assistantStore.messages.length && !assistantStore.sending && !assistantStore.liveActive"
          class="empty-stage"
        >
          <span class="assistant-orbit"><MdiIcon :path="mdiCreation" :size="36" /></span>
          <p class="empty-title">想了解家里的什么情况？</p>
          <p class="empty-hint">发送后，灯光和风扇开关可能直接执行。其他设备、场景和定时操作需要确认。</p>
          <div class="starter-row">
            <button
              v-for="prompt in starterPrompts"
              :key="prompt.text"
              type="button"
              class="starter-chip"
              :disabled="recording || (!!draftText.trim() && !starterPrompts.some(item => item.text === draftText))"
              @click="fillStarter(prompt.text)"
            >
              <MdiIcon :path="prompt.icon" :size="20" />
              {{ prompt.text }}
            </button>
          </div>
        </div>

        <div
          v-else-if="!assistantStore.messages.length && assistantStore.liveActive"
          class="empty-stage"
        >
          <p class="empty-title">{{ liveStatusLabel }}</p>
        </div>

        <template v-else>
          <div
            v-for="msg in assistantStore.messages"
            :key="msg.id"
            class="msg-group"
            :data-kind="msg.kind ?? 'message'"
            :data-role="msg.role"
          >
            <div v-if="msg.kind === 'divider'" class="live-divider" role="separator">
              <div class="live-divider-line">
                <span class="live-divider-title">{{ msg.text }}</span>
              </div>
              <p v-if="msg.subtext" class="live-divider-sub">{{ msg.subtext }}</p>
            </div>

            <template v-else>
              <div
                v-if="msg.text"
                class="msg-bubble"
                :data-role="msg.role"
                :data-streaming="msg.streaming || undefined"
              >
                <span v-if="msg.voice && msg.role === 'user'" class="voice-tag" aria-hidden="true">
                  <MdiIcon :path="mdiMicrophoneOutline" :size="14" />
                </span>
                <p class="msg-text">{{ msg.text }}</p>
              </div>

              <div
                v-if="msg.role === 'assistant' && msg.actionsDone?.length"
                class="actions-done-row"
              >
                <span
                  v-for="(act, idx) in msg.actionsDone"
                  :key="`${msg.id}-act-${idx}`"
                  class="action-tag"
                  :data-ok="act.ok"
                >
                  {{ formatActionDoneLabel(act, devicesStore.byAlias) }}
                </span>
              </div>

              <div
                v-if="msg.role === 'assistant' && msg.pendingIds?.length"
                class="inline-pending-list"
              >
                <template v-for="pid in msg.pendingIds" :key="pid">
                  <AssistantPendingCard
                    v-if="assistantStore.pendingById[pid]"
                    :pending="assistantStore.pendingById[pid]!"
                  />
                </template>
              </div>

              <div
                v-if="msg.role === 'assistant' && (msg.audioUrl || msg.playedOn || msg.audioError)"
                class="audio-meta-row"
              >
                <button
                  v-if="msg.audioUrl"
                  type="button"
                  class="audio-btn"
                  @click="playAudioUrl(msg.id, msg.audioUrl)"
                >
                  <MdiIcon :path="mdiVolumeHigh" :size="16" />
                  <span>{{ playingMsgId === msg.id ? '停止播报' : '播放语音' }}</span>
                </button>
                <span v-if="msg.playedOn" class="played-on-note">
                  已在「{{ resolveSpeakerName(msg.playedOn) }}」播报
                </span>
                <span v-if="msg.audioError" class="audio-warn-note">
                  语音播报失败（文字回复不受影响）
                </span>
              </div>

              <p v-if="msg.role === 'assistant' && msg.partialError" class="partial-warn-note">
                {{ msg.partialError.message }}
              </p>
            </template>
          </div>
        </template>

        <div v-if="assistantStore.sending" class="thinking-bubble" role="status" aria-live="polite">
          <span class="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>思考中…</span>
        </div>

        <p v-if="audioPlayHint" class="inline-hint">{{ audioPlayHint }}</p>
      </div>

      <audio
        ref="audioEl"
        class="sr-only"
        preload="none"
        @ended="playingMsgId = null"
        @error="playingMsgId = null"
      />

      <div
        v-if="assistantStore.liveWarning && assistantStore.liveActive"
        class="live-warning-banner"
        role="status"
        aria-live="polite"
      >
        <span>{{ assistantStore.liveWarning }}</span>
      </div>

      <div
        v-if="assistantStore.liveState !== 'idle'"
        class="live-bar"
        :data-state="assistantStore.liveState"
        role="status"
        aria-live="polite"
      >
        <div class="live-status-left">
          <span class="live-dot" aria-hidden="true" />
          <span>{{ assistantStore.liveNotice || liveStatusLabel }}</span>
        </div>
        <div v-if="assistantStore.liveActive" class="live-wave" aria-hidden="true">
          <i
            v-for="(scale, idx) in liveWaveBars"
            :key="idx"
            :style="{ transform: `scaleY(${scale.toFixed(3)})` }"
          />
        </div>
      </div>

      <div
        v-if="assistantStore.liveState === 'ended' && assistantStore.liveEndReason === 'quota'"
        class="live-quota-fallback"
      >
        <button type="button" class="quota-fallback-btn" @click="focusTextInput">
          <span>改用打字</span>
        </button>
        <button
          type="button"
          class="quota-fallback-btn quota-hold-btn"
          :disabled="assistantStore.sending"
          @pointerdown.prevent="handleHoldPointerDown"
          @contextmenu.prevent
          @keydown.enter.prevent="handleHoldKeyToggle"
          @keydown.space.prevent="handleHoldKeyToggle"
        >
          <MdiIcon :path="mdiMicrophoneOutline" :size="16" />
          <span>{{ recording ? '松开发送' : '按住说话' }}</span>
        </button>
      </div>

      <div
        v-if="voiceError || assistantStore.liveError || assistantStore.chatError"
        class="chat-error"
        role="alert"
      >
        <MdiIcon :path="mdiAlertCircleOutline" :size="18" />
        <span>{{ voiceError || assistantStore.liveError || assistantStore.chatError }}</span>
      </div>

      <div v-if="recording" class="recording-bar" role="status" aria-live="polite">
        <span class="rec-indicator">
          <i class="rec-dot" aria-hidden="true" />
          <span>正在录音 · 松开发送</span>
        </span>
        <span class="rec-timer tabular-nums">{{ formatRecordDuration(recordElapsedMs) }} / 01:00</span>
        <button type="button" class="rec-cancel-btn" @click="cancelRecording">取消</button>
      </div>

      <footer class="chat-footer">
        <form class="text-form" @submit.prevent="handleSubmitText">
          <label for="assistant-text-input" class="sr-only">输入给管家的指令</label>
          <input
            id="assistant-text-input"
            ref="textInputEl"
            v-model="draftText"
            type="text"
            class="chat-input"
            :placeholder="assistantStore.liveActive ? '实时对话中，也可输入文字…' : '输入问题或设备指令'"
            maxlength="4000"
            :disabled="assistantStore.sending || recording || assistantStore.liveState === 'connecting'"
          />
          <button
            type="submit"
            class="send-btn"
            :disabled="!canSendText"
            aria-label="发送文字指令"
          >
            <MdiIcon :path="mdiSend" :size="18" />
            <span>发送</span>
          </button>
        </form>

        <div class="voice-controls-row">
          <button
            type="button"
            class="live-voice-btn"
            :data-live-state="assistantStore.liveState"
            :data-active="assistantStore.liveActive || undefined"
            :disabled="assistantStore.sending || recording"
            :aria-label="assistantStore.liveActive ? '结束实时语音对话' : '开始实时语音对话'"
            @click="handleToggleLive"
          >
            <MdiIcon
              :path="assistantStore.liveActive ? mdiStopCircleOutline : mdiWaveform"
              :size="20"
            />
            <span>
              {{
                assistantStore.liveState === 'connecting'
                  ? '连接中…'
                  : assistantStore.liveActive
                    ? '结束对话'
                    : '实时对话'
              }}
            </span>
          </button>

          <button
            type="button"
            class="hold-voice-btn"
            :data-recording="recording || undefined"
            :disabled="assistantStore.sending || assistantStore.liveActive"
            aria-label="按住说话"
            @pointerdown.prevent="handleHoldPointerDown"
            @contextmenu.prevent
            @keydown.enter.prevent="handleHoldKeyToggle"
            @keydown.space.prevent="handleHoldKeyToggle"
          >
            <MdiIcon :path="mdiMicrophoneOutline" :size="20" />
            <span>{{ recording ? '松开发送' : '按住说话' }}</span>
          </button>
        </div>
      </footer>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.chat-backdrop {
  position: fixed;
  inset: 0;
  z-index: 54;
  background: var(--color-overlay);
  overscroll-behavior: contain;
}

.chat-sheet {
  position: fixed;
  z-index: 55;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(560px, calc(100vw - 24px));
  height: min(720px, calc(100dvh - 24px));
  display: flex;
  flex-direction: column;
  padding: var(--space-4);
  gap: var(--space-3);
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
  overscroll-behavior: contain;
}

@media (min-width: 900px) {
  .chat-sheet {
    left: auto;
    right: 0;
    top: 0;
    bottom: 0;
    transform: none;
    width: min(440px, 100vw);
    height: 100dvh;
    border-radius: 0;
    border-top: none;
    border-right: none;
    border-bottom: none;
    padding: var(--space-5);
  }
}

@media (max-width: 639px) {
  .chat-sheet {
    left: 0;
    right: 0;
    top: auto;
    bottom: 0;
    transform: none;
    width: 100%;
    height: min(86dvh, 720px);
    padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  }
}

.chat-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--color-border);
}

.chat-title-block {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.chat-badge {
  display: grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  border-radius: var(--radius-sm);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  flex-shrink: 0;
}

.chat-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.chat-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.chat-head-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}

.new-chat-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.new-chat-btn:hover:not(:disabled) {
  color: var(--color-ink);
  border-color: var(--color-border);
}

.new-chat-btn > span {
  text-box: trim-both cap alphabetic;
}

.new-chat-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.close-btn {
  display: grid;
  place-items: center;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
}

.close-btn:hover {
  color: var(--color-ink);
}

.chat-messages {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-1);
}

.empty-stage {
  margin: auto 0;
  padding: var(--space-5) var(--space-3);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-3);
}

.empty-title {
  font-size: var(--text-base);
  font-weight: 600;
}

.empty-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  max-width: 38ch;
}

.assistant-orbit {
  width: 84px;
  height: 84px;
  display: grid;
  place-items: center;
  color: #ffcf89;
  border-radius: 50%;
  background: radial-gradient(circle at 30% 15%, #53758a, #203448 76%);
  box-shadow: 0 0 0 8px #7798ae14, 0 0 0 17px #7798ae0a;
  margin-bottom: 20px;
}
.starter-row { display: grid; width: min(100%, 300px); gap: 8px; margin-top: 12px; }
.starter-chip {
  display: flex;
  align-items: center;
  gap: 14px;
  text-align: left;
  padding: 12px 18px;
  min-height: 50px;
  border-radius: 15px;
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-size: var(--text-sm);
}
.starter-chip svg { color: var(--color-accent-text); }
.starter-chip:disabled { opacity: .55; cursor: default; }
.starter-chip:hover:enabled {
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
}

.msg-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  align-items: flex-start;
}

.msg-group[data-role='user'] {
  align-items: flex-end;
}

.msg-bubble {
  max-width: 88%;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.msg-bubble[data-role='user'] {
  background: var(--color-accent-soft);
  color: var(--color-ink);
  font-weight: 500;
  border-radius: 18px 18px 4px 18px;
}

.msg-bubble[data-role='assistant'] {
  background: var(--color-surface-active);
  border: 1px solid var(--color-border);
  color: var(--color-ink);
  border-radius: var(--radius-md);
}

.msg-bubble[data-role='assistant'][data-streaming] {
  border-style: dashed;
}

.msg-text {
  white-space: pre-line;
}

.actions-done-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.action-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--color-ok-soft);
  color: var(--color-ok);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.action-tag[data-ok='false'] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.inline-pending-list {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.audio-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.audio-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.audio-btn > span {
  text-box: trim-both cap alphabetic;
}

.played-on-note,
.inline-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.audio-warn-note,
.partial-warn-note {
  font-size: var(--text-xs);
  color: var(--color-warn);
  font-weight: 500;
}

.thinking-bubble {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  font-weight: 600;
}

.thinking-bubble > span:last-child {
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.dots {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.dots i {
  display: block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-accent);
  animation: dot-pulse 1.1s ease-out infinite;
}

.dots i:nth-child(2) {
  animation-delay: 0.16s;
}

.dots i:nth-child(3) {
  animation-delay: 0.32s;
}

@keyframes dot-pulse {
  0%,
  80%,
  100% {
    opacity: 0.3;
  }
  40% {
    opacity: 1;
  }
}

.chat-error {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.recording-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 600;
}

.rec-indicator {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.rec-dot {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-danger);
  animation: rec-pulse 1s ease-in-out infinite;
}

@keyframes rec-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.rec-cancel-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.chat-footer {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
}

.text-form {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.chat-input::placeholder { color: var(--color-ink-muted); }

.chat-input {
  flex: 1 1 auto;
  min-width: 0;
  min-height: var(--touch-min);
  padding: 10px var(--space-3);
  border-radius: 12px;
  border: 1px solid var(--color-border);
  background-color: var(--color-surface-active);
  color: var(--color-ink);
  font-size: var(--text-base);
  line-height: 1.25;
}

.send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border: none;
  border-radius: 12px;
  background: var(--color-ink);
  color: var(--color-surface);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  flex-shrink: 0;
}

.send-btn > span {
  text-box: trim-both cap alphabetic;
}

.send-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.voice-controls-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
}

.live-voice-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  width: 100%;
  min-height: max(48px, var(--touch-min));
  padding: 0 var(--space-4);
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--color-accent) 45%, var(--color-border));
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.live-voice-btn > span {
  text-box: trim-both cap alphabetic;
}

.live-voice-btn[data-active] {
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.live-voice-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.msg-group[data-kind='divider'] {
  align-items: stretch;
}

.live-divider {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: var(--space-2) 0;
}

.live-divider-line {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.live-divider-line::before,
.live-divider-line::after {
  content: '';
  flex: 1 1 auto;
  height: 1px;
  background: var(--color-border);
}

.live-divider-title {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-muted);
  white-space: nowrap;
}

.live-divider-sub {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  opacity: 0.85;
  text-align: center;
}

.live-warning-banner {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-warn);
  background: var(--color-warn-soft);
  color: var(--color-warn);
  font-size: var(--text-xs);
  font-weight: 600;
}

.live-quota-fallback {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.quota-fallback-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  flex: 1 1 0;
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.quota-fallback-btn > span {
  text-box: trim-both cap alphabetic;
}

.quota-hold-btn {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  user-select: none;
  touch-action: none;
}

.live-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
}

.live-bar[data-state='listening'] {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
}

.live-bar[data-state='speaking'] {
  border-color: var(--color-ok);
  background: var(--color-ok-soft);
  color: var(--color-ok);
}

.live-bar[data-state='ended'] {
  border-color: var(--color-warn);
  background: var(--color-warn-soft);
  color: var(--color-warn);
}

.live-status-left {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.live-dot {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

@media (prefers-reduced-motion: no-preference) {
  .live-bar[data-state='connecting'] .live-dot,
  .live-bar[data-state='listening'] .live-dot,
  .live-bar[data-state='speaking'] .live-dot {
    animation: live-pulse 1.2s ease-in-out infinite;
  }
}

@keyframes live-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.live-wave {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  flex-shrink: 0;
}

.live-wave i {
  display: block;
  width: 3px;
  height: 18px;
  border-radius: var(--radius-pill);
  background: currentColor;
  transform-origin: center;
  transition: transform 90ms linear;
}

.hold-voice-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  width: 100%;
  min-height: max(48px, var(--touch-min));
  padding: 0 var(--space-4);
  border-radius: 12px;
  border: 1px solid transparent;
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  user-select: none;
  touch-action: none;
}

.hold-voice-btn > span {
  text-box: trim-both cap alphabetic;
}

.hold-voice-btn[data-recording] {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.hold-voice-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (max-width: 420px) {
  .live-voice-btn,
  .hold-voice-btn {
    padding: 0 var(--space-3);
    white-space: nowrap;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dots i,
  .rec-dot,
  .live-dot {
    animation: none;
  }
  .live-wave i {
    transition: none;
  }
}
</style>
