<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { mdiChatPlusOutline, mdiMicrophoneOutline, mdiArrowUp, mdiStop, mdiPlay, mdiWaveform, mdiCheckCircleOutline, mdiAlertCircleOutline } from "@mdi/js";
import Sheet from "../Sheet.vue";
import { lowQuota } from "@/utils/preferences";
import MdiIcon from '@/components/MdiIcon.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { ASSISTANT_VOICE_MIN_MS, formatActionDoneLabel, inputMode } from '@/utils/assistant';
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
const cancelOnRelease = ref(false);
let startY = 0;
let activePointerId: number | null = null;
let stopRequested = false;

const openModel = computed({
  get: () => assistantStore.panelOpen,
  set: (val: boolean) => {
    if (val) assistantStore.openPanel();
    else assistantStore.closePanel();
  },
});

const WAVE_BAR_WEIGHTS = [.2, .46, .72, .96, .5, .88, .64, .42, 1, .72, .46, .22] as const;

const roomsStore = useRoomsStore();
const starterPrompts = computed(() => {
  const room = roomsStore.rooms.find(r => Object.values(devicesStore.byAlias).some(d => d.room === r.id));
  return [(room?.name ?? "家里")+"有哪些设备？", "家里哪些灯还开着？", "列出所有场景"];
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
    return Math.min(1, (base + liveLevel.value * .8) * weight);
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

const following = ref(true);
function trackScroll() {
  const el = messagesEl.value;
  if (el) following.value = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
}
async function scrollToBottom(): Promise<void> {
  await nextTick();
  const el = messagesEl.value;
  if (el && following.value) {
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

function trackPointer(event: PointerEvent) {
  if (event.pointerId === activePointerId) cancelOnRelease.value = startY - event.clientY > 80;
}

function attachWindowRelease(): void {
  window.addEventListener('pointermove', trackPointer);
  window.addEventListener('pointerup', onWindowPointerRelease);
  window.addEventListener('pointercancel', onWindowPointerRelease);
}

function detachWindowRelease(): void {
  window.removeEventListener('pointermove', trackPointer);
  window.removeEventListener('pointerup', onWindowPointerRelease);
  window.removeEventListener('pointercancel', onWindowPointerRelease);
}

function onWindowPointerRelease(event: PointerEvent): void {
  if (activePointerId !== null && event.pointerId !== activePointerId) return;
  detachWindowRelease();
  activePointerId = null;
  if (recording.value) {
    if (cancelOnRelease.value || event.type === 'pointercancel') cancelRecording();
    else void finishRecording();
  } else {
    stopRequested = true;
  }
}

async function beginRecording(pointerId?: number, clientY = 0): Promise<void> {
  if (assistantStore.sending || assistantStore.recordingActive || assistantStore.liveActive) return;
  startY = clientY;
  cancelOnRelease.value = false;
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
  void beginRecording(event.pointerId, event.clientY);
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
defineEmits(['closed']);
const mode = computed(() => inputMode(draftText.value, recording.value, assistantStore.liveActive));
const quotaEnded = computed(() => assistantStore.liveState === 'ended' && assistantStore.liveEndReason === 'quota');
const issue = computed(() => voiceError.value || assistantStore.liveError || assistantStore.chatError);
watch(messagesEl, scrollToBottom);
</script>

<template>
  <Sheet v-model:open="openModel" chat :recording="recording" @cancel-recording="cancelRecording" :title="assistantStore.name" @closed="$emit('closed')">
    <template #action>
      <button v-if="assistantStore.messages.length" class="detail-round new-chat-btn" :disabled="assistantStore.sending || recording" aria-label="新对话" @click="assistantStore.startNewConversation()"><MdiIcon :path="mdiChatPlusOutline"/></button>
    </template>
    <div ref="messagesEl" data-drawer-no-drag class="chat-messages" @scroll="trackScroll">
      <div v-if="!assistantStore.messages.length && !assistantStore.liveActive" class="empty-stage">
        <button v-for="prompt in starterPrompts" :key="prompt" class="starter-chip" :disabled="assistantStore.sending || recording || !!draftText.trim()" @click="fillStarter(prompt)">{{ prompt }}</button>
        <p>灯和风扇会直接执行，其他操作会先问你。</p>
      </div>
      <div v-for="msg in assistantStore.messages" :key="msg.id" class="msg-group">
        <div v-if="msg.kind === 'divider'" class="live-divider" role="separator">
          {{ msg.text }}，{{ msg.subtext }}
        </div>
        <template v-else>
          <p v-if="msg.text" class="msg-bubble" :data-role="msg.role">{{ msg.text }}</p>
          <div v-for="(act,i) in msg.actionsDone" :key="i" class="action-tag" :data-ok="act.ok">
            <MdiIcon :path="act.ok ? mdiCheckCircleOutline : mdiAlertCircleOutline" :label="act.ok ? '成功' : '失败'"/>
            {{ formatActionDoneLabel(act, devicesStore.byAlias) }}
          </div>
          <div v-if="msg.pendingIds?.length" class="inline-pending-list">
            <template v-for="pid in msg.pendingIds" :key="pid">
              <AssistantPendingCard v-if="assistantStore.pendingById[pid]" :pending="assistantStore.pendingById[pid]!"/>
            </template>
          </div>
          <button v-if="msg.audioUrl" class="detail-round audio-btn" :aria-label="playingMsgId === msg.id ? '停止播报' : '播放语音'" @click="playAudioUrl(msg.id,msg.audioUrl)">
            <MdiIcon :path="playingMsgId === msg.id ? mdiStop : mdiPlay"/>
          </button>
          <p v-if="msg.playedOn">已在 {{ resolveSpeakerName(msg.playedOn) }} 播放</p>
          <p v-if="msg.audioError || msg.partialError" class="list-error">{{ msg.audioError?.message || msg.partialError?.message }}</p>
        </template>
      </div>
      <p v-if="assistantStore.sending" role="status" aria-label="正在回复">···</p>
      <p v-if="audioPlayHint">{{ audioPlayHint }}</p>
      <audio ref="audioEl" preload="none" @ended="playingMsgId = null" @error="playingMsgId = null"/>
    </div>
    <template #footer>
      <p v-if="lowQuota(assistantStore.status)" class="hint">{{ lowQuota(assistantStore.status) }}</p>
      <div v-if="assistantStore.liveState !== 'idle'" class="live-bar" :data-state="assistantStore.liveState">
        <p role="status" :class="{ 'sr-only': !!issue || (assistantStore.liveActive && !assistantStore.liveWarning && !assistantStore.liveNotice) }">{{ assistantStore.liveWarning || assistantStore.liveNotice || liveStatusLabel }}</p>
        <button v-if="quotaEnded" class="starter-chip" @click="focusTextInput">改用打字</button>
        <div v-if="assistantStore.liveActive" class="live-wave" aria-hidden="true">
          <i v-for="(level,i) in liveWaveBars" :key="i" :style="{ transform: 'scaleY(' + Math.max(0.12, level) + ')' }"/>
        </div>
      </div>
      <div v-if="issue" class="chat-error list-error" role="alert">{{ issue }}
        <button v-if="draftText.trim() && assistantStore.chatError && !assistantStore.sending" class="starter-chip" @click="handleSubmitText">重试</button>
        <button v-else-if="assistantStore.liveError && !assistantStore.liveActive && !quotaEnded" class="starter-chip" @click="handleToggleLive">重试</button>
      </div>
      <form class="chat-footer" :data-mode="mode" data-drawer-no-drag @submit.prevent="handleSubmitText">
        <div v-if="recording" class="recording-bar">
          <i/><span :class="{'list-error': recordElapsedMs >= 50000}">{{ formatRecordDuration(recordElapsedMs) }}</span><span :class="{ 'list-error': cancelOnRelease }">{{ cancelOnRelease ? '松开取消' : '松开发送' }}</span>
          <button class="sr-only" type="button" @click="cancelRecording">取消</button>
        </div>
        <input v-else id="assistant-text-input" class="field chat-input" ref="textInputEl" v-model="draftText" maxlength="4000" aria-label="输入给管家的指令" :placeholder="assistantStore.liveActive ? '也可以打字' : '说点什么'" :disabled="assistantStore.sending || assistantStore.liveState === 'connecting'"/>
        <button v-if="mode === 'text'" class="send-btn" :disabled="!canSendText" aria-label="发送文字指令"><MdiIcon :path="mdiArrowUp" :size="24"/></button>
        <button v-if="mode === 'idle' || recording" type="button" class="hold-voice-btn" aria-label="按住说话" :disabled="assistantStore.sending"
          @pointerdown.prevent="handleHoldPointerDown" @contextmenu.prevent @keydown.enter.prevent="handleHoldKeyToggle" @keydown.space.prevent="handleHoldKeyToggle"><MdiIcon :path="mdiMicrophoneOutline" :size="24"/></button>
        <button v-if="(mode === 'idle' && !quotaEnded) || mode === 'live'" type="button" class="live-voice-btn" :aria-label="assistantStore.liveActive ? '结束实时语音对话' : '开始实时语音对话'" :disabled="assistantStore.sending" @click="handleToggleLive">
          <MdiIcon :path="assistantStore.liveActive ? mdiStop : mdiWaveform" :size="24"/>
        </button>
      </form>
    </template>
  </Sheet>
</template>
<style scoped>
:global(.chat-sheet .sheet-body) { flex: 1 1 auto; min-height: 0; overflow: hidden; }
.chat-messages { flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 14px; overflow-wrap: anywhere; padding-top: 56px; }
.chat-messages > * { flex: none; }
.chat-messages > :first-child { margin-top: auto; }
.empty-stage,.msg-group,.inline-pending-list { display: grid; gap: 12px; }
.starter-chip { justify-self: start; border: none; background: var(--glass-chip); border-radius: 24px; min-height: max(46px,var(--touch-min)); padding: 8px 18px; }
.empty-stage p,.hint,.live-divider,.action-tag { font-size: var(--text-sm); color: var(--ink-muted-float); }
.msg-bubble { max-width: 88%; line-height: 1.55; white-space: pre-wrap; }
.msg-bubble[data-role=user] { justify-self: end; max-width: 82%; padding: 12px 18px; border-radius: 24px 24px 8px 24px; background: var(--color-surface-active); line-height: 1.45; }
.action-tag { display: flex; align-items: center; gap: 10px; }
.action-tag svg { flex: none; }
.action-tag[data-ok=true] svg { color: var(--color-ok); }
.action-tag[data-ok=false] { color: var(--color-danger); }
.chat-footer,.recording-bar,.live-wave { display: flex; align-items: center; gap: 8px; }
.chat-footer > button { width: 52px; height: 52px; border: none; border-radius: 50%; flex: none; display: grid; place-items: center; background: var(--color-ink); color: var(--color-accent-ink); }
.chat-footer .field,.recording-bar { flex: 1; border-radius: 26px; height: 52px; font-size: var(--text-base); }
.chat-footer .hold-voice-btn {
  touch-action: none; user-select: none; -webkit-user-select: none;
  transition: scale var(--duration-spring) var(--ease-spring-snappy), background-color var(--duration-base) var(--ease-out);
}
[data-mode=idle] .hold-voice-btn,.recording-bar { background: var(--glass-chip); color: inherit; }
[data-mode=recording] .hold-voice-btn { scale: 1.1; }
.recording-bar { padding: 0 12px; font-size: var(--text-sm); }
.recording-bar i { background: var(--color-danger); width: 10px; height: 10px; border-radius: 50%; }
.recording-bar span:first-of-type { margin-right: auto; }
.live-bar,.chat-error,.hint { margin-bottom: 12px; font-size: var(--text-sm); }
.chat-error { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.chat-error button { color: var(--color-ink); }
.live-bar p:not(.sr-only) + .live-wave { margin-top: 10px; }
.live-wave { justify-content: center; height: 44px; }
.live-wave i { width: 5px; height: 44px; border-radius: 4px; background: currentColor; transform-origin: center; transition: transform 80ms linear; }
[data-state=connecting] i { display: none; }
[data-state=connecting] .live-wave::before { content: ''; width: 130px; height: 3px; background: currentColor; animation: pulse 1s infinite alternate; }
@keyframes pulse { to { opacity: .3; } }
@media (prefers-reduced-motion: reduce) {
  .live-wave i { transition: none; }
  [data-state=connecting] .live-wave::before { animation: none; opacity: .6; }
}
</style>
