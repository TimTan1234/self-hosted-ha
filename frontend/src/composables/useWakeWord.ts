import { computed, onScopeDispose, ref, watch } from 'vue';
import { getToken, TOKEN_STORAGE_KEY, WAKE_WORD_KEY } from '@/api/auth';
import { WakeWordClient, type WakeConnection } from '@/api/wakeWord';
import { useConnectionStore } from '@/stores/connection';

interface WakeOptions {
  configured: () => boolean;
  quotaAvailable: () => boolean;
  terminal: () => string;
  room: () => string | null;
  live: () => boolean;
  busy: () => boolean;
  acquire: () => Promise<unknown>;
  release: () => void;
  wake: () => void;
  stopLive: () => void;
  refresh: () => Promise<unknown>;
  onAuthFailed?: () => void;
}

function savedOptIn(): boolean {
  try { return localStorage.getItem(WAKE_WORD_KEY) === '1'; } catch { return false; }
}

/** The hub socket owns authorization. A cached snapshot alone never enables capture. */
export function useWakeWord(options: WakeOptions) {
  const connection = useConnectionStore();
  const selected = ref(false);
  const visible = ref(false);
  const session = ref(false);
  const state = ref<WakeConnection>('connecting');
  const error = ref('');
  const capturing = ref(false);
  let client: WakeWordClient | null = null;
  let inputGeneration = 0;
  let sessionToken = '';

  const configured = computed(() => options.configured() && state.value !== 'disabled');
  const online = computed(() => connection.wsStatus === 'connected' && !connection.awaitingSnapshot);
  const eligible = computed(() => session.value && selected.value && configured.value
    && online.value && options.quotaAvailable());
  const paused = computed(() => !visible.value || options.live() || options.busy());
  const keepInput = computed(() => eligible.value && visible.value && !options.busy() && state.value === 'ready');
  const listening = computed(() => keepInput.value && !paused.value && capturing.value);

  const label = computed(() => {
    if (error.value) return error.value;
    if (!configured.value) return '后端未启用唤醒词';
    if (!selected.value) return '已关闭';
    if (!options.quotaAvailable()) return '实时语音额度已用完，唤醒已暂停';
    if (!online.value) return '等待中控连接，唤醒已暂停';
    if (paused.value) return '唤醒已暂停';
    if (state.value === 'full') return '同时开启唤醒词的设备太多';
    if (state.value === 'unavailable') return '唤醒词服务暂不可用';
    if (listening.value) return '正在聆听唤醒词';
    return state.value === 'ready' ? '正在开启麦克风' : '正在连接唤醒服务';
  });

  function setEnabled(value: boolean) {
    if (value && (!session.value || !configured.value)) return;
    error.value = '';
    const wasSelected = selected.value;
    selected.value = value;
    try {
      if (value) localStorage.setItem(WAKE_WORD_KEY, '1');
      else localStorage.removeItem(WAKE_WORD_KEY);
    } catch { /* usable for this page even when storage is unavailable */ }
    if (wasSelected && !value && options.live()) options.stopLive();
  }

  function inputFailed(message: string) {
    if (!selected.value) return;
    setEnabled(false);
    error.value = message;
  }

  watch([eligible, options.terminal, options.room], ([allow, terminal, room]) => {
    client?.stop();
    client = null;
    if (state.value === 'disabled') return;
    state.value = 'connecting';
    if (!allow || !sessionToken || getToken() !== sessionToken) return;
    const stream = new WakeWordClient({
      token: sessionToken, terminal, room,
      status: (value) => {
        if (client === stream) state.value = value;
      },
      wake: () => {
        if (client === stream && listening.value && document.visibilityState === 'visible') options.wake();
      },
      onAuthFailed: options.onAuthFailed,
    });
    client = stream;
    if (paused.value) stream.pause(true);
    else stream.connect();
  }, { flush: 'sync' });

  watch(paused, (value) => client?.pause(value), { flush: 'sync' });

  // Live takes ownership of the same capture. In all other paused states release the track.
  watch([keepInput, options.live], async ([want, live]) => {
    const generation = ++inputGeneration;
    capturing.value = false;
    if (live) return;
    if (!want) {
      options.release();
      return;
    }
    try {
      await options.acquire();
      if (generation === inputGeneration) capturing.value = true;
    } catch (err) {
      if (generation === inputGeneration) {
        inputFailed(err instanceof Error ? err.message : '无法启动麦克风，请重新开启唤醒词');
      }
    }
  }, { flush: 'sync' });

  watch(() => selected.value && visible.value && online.value && !options.quotaAvailable(),
    (exhausted, _, cleanup) => {
      if (!exhausted) return;
      const timer = setInterval(() => { void options.refresh().catch(() => {}); }, 300_000);
      cleanup(() => clearInterval(timer));
    });

  function handleStorage(event: StorageEvent) {
    if (event.key === TOKEN_STORAGE_KEY || event.key === null) {
      if (getToken() !== sessionToken) reset();
    } else if (event.key === WAKE_WORD_KEY && !savedOptIn()) {
      setEnabled(false);
    }
  }

  function visibility() {
    if (getToken() !== sessionToken) {
      reset();
      return;
    }
    visible.value = document.visibilityState === 'visible';
  }

  function hide() {
    visible.value = false;
  }

  function begin(token: string) {
    sessionToken = token;
    session.value = true;
    visibility();
    if (!session.value) return;
    selected.value = savedOptIn();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', visibility);
    window.addEventListener('storage', handleStorage);
  }

  function reset() {
    if (!session.value) return;
    session.value = false;
    sessionToken = '';
    visible.value = false;
    selected.value = false;
    error.value = '';
    state.value = 'connecting';
    if (options.live()) options.stopLive();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', visibility);
    window.removeEventListener('storage', handleStorage);
  }

  onScopeDispose(() => {
    // At disposal the watchers above have already stopped, so reset alone cannot close the transport.
    reset();
    inputGeneration++;
    client?.stop();
    client = null;
    capturing.value = false;
    options.release();
  });

  function sendAudio(data: ArrayBuffer) {
    if (listening.value) client?.sendAudio(data);
  }

  return { configured, selected, listening, label, error, keepInput, setEnabled, begin, reset, sendAudio, inputFailed };
}
