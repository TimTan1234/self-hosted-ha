import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { clearToken, setToken } from '@/api/auth';
import { ApiHttpError } from '@/api/http';
import type { AssistantPendingItem, LightDevice, Scene } from '@/api/types';
import AssistantPendingCard from '@/components/assistant/AssistantPendingCard.vue';
import AssistantSuggestionsSection from '@/components/assistant/AssistantSuggestionsSection.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useDevicesStore } from '@/stores/devices';
import {
  formatActionDoneLabel,
  formatAssistantError,
  formatRemainingTtl,
  getPendingRemainingMs,
} from '@/utils/assistant';
import {
  checkVoiceSupport,
  classifyMicError,
  formatRecordDuration,
  normalizeUploadContentType,
  pickSupportedAudioMime,
} from '@/utils/voiceRecorder';

function makeLight(overrides: Partial<LightDevice> = {}): LightDevice {
  return {
    alias: 'bedroom.bed_light',
    name: '床头灯',
    room: 'bedroom',
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle'],
    available: true,
    last_changed: null,
    pending: false,
    on: false,
    brightness: null,
    color_temp_k: null,
    rgb: null,
    min_color_temp_k: null,
    max_color_temp_k: null,
    color_modes: [],
    ...overrides,
  };
}

function makePending(overrides: Partial<AssistantPendingItem> = {}): AssistantPendingItem {
  const now = Date.now();
  return {
    id: 'p-1',
    kind: 'control',
    summary: '控制「装饰灯」：turn_off',
    status: 'pending',
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + 120_000).toISOString(),
    ...overrides,
  };
}

describe('§13.13 AI assistant utilities, voice MIME selection & store state machine', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    window.localStorage.clear();
    clearToken();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    clearToken();
  });

  it('selects preferred audio MIME in opus ogg -> webm -> mp4 -> wav order and normalizes Content-Type', () => {
    expect(
      pickSupportedAudioMime((m) => m === 'audio/webm;codecs=opus' || m === 'audio/ogg;codecs=opus'),
    ).toBe('audio/ogg;codecs=opus');
    expect(pickSupportedAudioMime((m) => m === 'audio/webm;codecs=opus')).toBe(
      'audio/webm;codecs=opus',
    );
    expect(pickSupportedAudioMime((m) => m === 'audio/mp4')).toBe('audio/mp4');
    expect(pickSupportedAudioMime(() => false)).toBeNull();

    expect(normalizeUploadContentType('audio/ogg;codecs=opus')).toBe('audio/ogg;codecs=opus');
    expect(normalizeUploadContentType('audio/x-wav')).toBe('audio/wav');
    expect(normalizeUploadContentType('audio/unknown')).toBe('audio/webm');
    expect(formatRecordDuration(65_000)).toBe('01:05');
  });

  it('validates HTTPS voice environment and classifies microphone errors', () => {
    expect(
      checkVoiceSupport({
        isSecureContext: false,
        hostname: '192.168.1.10',
        hasMediaDevices: true,
        hasMediaRecorder: true,
      }),
    ).toEqual({
      ok: false,
      reason: '语音输入需要 HTTPS 安全连接（或本地 localhost 访问）',
    });

    expect(
      checkVoiceSupport({
        isSecureContext: false,
        hostname: 'localhost',
        hasMediaDevices: true,
        hasMediaRecorder: true,
      }),
    ).toEqual({ ok: true });

    expect(
      checkVoiceSupport({
        isSecureContext: true,
        hostname: 'home.example.com',
        hasMediaDevices: true,
        hasMediaRecorder: false,
      }),
    ).toEqual({
      ok: false,
      reason: '这个浏览器不能录音，请打字。',
    });

    expect(classifyMicError({ name: 'NotAllowedError' })).toContain('没有麦克风权限，请在浏览器设置里允许。');
    expect(classifyMicError({ name: 'NotFoundError' })).toContain('没有找到麦克风。');
    expect(classifyMicError({ name: 'NotReadableError' })).toContain('占用');
  });

  it('maps backend error codes and formats actions_done pills', () => {
    expect(formatAssistantError(new ApiHttpError(409, 'busy', 'assistant_busy'))).toContain(
      '处理中',
    );
    expect(formatAssistantError(new ApiHttpError(429, 'quota', 'assistant_quota'))).toBe(
      '今日 AI 次数已用完',
    );
    expect(formatAssistantError(new ApiHttpError(502, 'bad gw', 'assistant_upstream'))).toBe(
      'AI 服务暂时不可用，请稍后再试',
    );
    expect(formatAssistantError(new ApiHttpError(504, 'timeout', 'assistant_timeout'))).toBe(
      'AI 服务暂时不可用，请稍后再试',
    );
    expect(formatAssistantError(new ApiHttpError(410, 'expired', 'assistant_pending_expired'))).toContain(
      '已过期',
    );
    expect(formatAssistantError(new ApiHttpError(409, 'stale', 'assistant_stale'))).toContain(
      '已被修改',
    );
    expect(formatAssistantError(new ApiHttpError(413, 'large', 'assistant_audio_too_large'))).toContain(
      '5 MB',
    );

    const devices = {
      'bedroom.bed_light': makeLight(),
    };
    expect(
      formatActionDoneLabel(
        { alias: 'bedroom.bed_light', action: 'turn_on', params: {}, ok: true },
        devices,
      ),
    ).toBe('床头灯 开启');
    const alias = 'bedroom.bed_light';
    expect(formatActionDoneLabel({ alias, action: 'turn_off', ok: true }, devices)).toBe('床头灯 关闭');
    expect(formatActionDoneLabel({ alias, action: 'set_brightness', params: { brightness: 60 }, ok: true }, devices)).toBe('床头灯 亮度 60%');
    expect(formatActionDoneLabel({ alias, ok: false, message: 'timeout' }, devices)).toBe('床头灯，等待响应超时，请核对设备状态');
    expect(
      formatActionDoneLabel({ scene: 'home', name: '回家', ok: true }, devices),
    ).toBe('场景 回家');
  });

  it('keeps AssistantPendingCard greyed out when expired locally or via 410, and syncs via WS', async () => {
    vi.useFakeTimers();
    const t0 = new Date(2026, 11, 3, 12, 0, 0).getTime();
    vi.setSystemTime(t0);

    setToken('dev-token');
    const store = useAssistantStore();
    store.status = {
      enabled: true,
      name: '管家',
      requests_today: 1,
      daily_limit: 500,
      speaker_playback: false,
    };
    store.statusLoaded = true;

    const item = makePending({
      id: 'p-exp',
      expires_at: new Date(t0 + 20_000).toISOString(),
    });
    store.applyPendingWsEvent({ type: 'assistant_pending', event: 'created', pending: item });

    const w = mount(AssistantPendingCard, {
      props: { pending: item },
    });

    expect(w.text()).toContain('还有 20 秒');
    expect(w.find('button.confirm-btn').exists()).toBe(true);

    // Advance past expiry -> TTL countdown hits 0 and transitions to greyed expired state
    vi.setSystemTime(t0 + 25_000);
    await vi.advanceTimersByTimeAsync(25_000);
    await flushPromises();

    expect(w.attributes('data-status')).toBe('expired');
    expect(w.text()).toContain('已过期');
    expect(w.find('button.confirm-btn').exists()).toBe(false);

    // Also test 410 confirm response updates status to expired
    const item2 = makePending({
      id: 'p-410',
      expires_at: new Date(t0 + 180_000).toISOString(),
    });
    store.applyPendingWsEvent({ type: 'assistant_pending', event: 'created', pending: item2 });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ code: 'assistant_pending_expired', message: 'expired' }),
          { status: 410, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    const ok = await store.confirmPending('p-410');
    expect(ok).toBe(false);
    expect(store.pendingById['p-410']?.status).toBe('expired');
    expect(store.pendingErrors['p-410']).toContain('已过期');

    expect(getPendingRemainingMs(new Date(t0 + 10_000).toISOString(), t0)).toBe(10_000);
    expect(formatRemainingTtl(65_000)).toBe('还有 1 分钟');

    store.reset();
    w.unmount();
  });

  it('does not call /pending or /suggestions when disabled, preserves voice fallback & audio_url', async () => {
    setToken('dev-token');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/assistant/status') {
        return new Response(
          JSON.stringify({
            enabled: false,
            name: '管家',
            requests_today: 0,
            daily_limit: 500,
            speaker_playback: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/assistant/voice')) {
        return new Response(
          JSON.stringify({
            conversation_id: 'cid-1',
            transcript: null,
            reply_text: '请先确认一下',
            actions_done: [],
            pending: [],
            audio_url: '/api/assistant/audio/abc123?exp=999999&sig=deadbeef',
            audio_error: { code: 'assistant_speaker_failed', message: 'speaker down' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = useAssistantStore();
    await store.fetchStatus();
    expect(store.enabled).toBe(false);
    await store.fetchPending();
    await store.fetchSuggestions();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Enable and verify voice response with transcript: null & audio_url verbatim (no ?token=)
    store.status = {
      enabled: true,
      name: '管家',
      requests_today: 0,
      daily_limit: 500,
      speaker_playback: false,
    };
    const devStore = useDevicesStore();
    devStore.applySnapshot({ 'bedroom.bed_light': makeLight() });

    const sent = await store.sendVoice(new Blob(['abc'], { type: 'audio/webm' }), 'audio/webm');
    expect(sent).toBe(true);
    expect(store.messages[0]?.text).toBe('（语音）');
    expect(store.messages[1]?.text).toBe('请先确认一下');
    expect(store.messages[1]?.audioUrl).toBe('/api/assistant/audio/abc123?exp=999999&sig=deadbeef');
    expect(store.messages[1]?.audioUrl).not.toContain('token=');
    expect(store.messages[1]?.audioError?.code).toBe('assistant_speaker_failed');

    const createdScene: Scene = {
      id: 'night_off',
      name: '睡前关灯',
      icon: 'mdi:sleep',
      actions: [{ device: 'bedroom.bed_light', action: 'turn_off', params: {} }],
    };
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, kind: 'scene', created: createdScene }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    store.suggestions = [
      {
        id: 'sug-1',
        kind: 'scene',
        title: '睡前关灯',
        reason: '每晚重复动作',
        payload: { name: '睡前关灯', actions: createdScene.actions },
        created_at: new Date().toISOString(),
      },
    ];
    const accepted = await store.acceptSuggestion('sug-1');
    expect(accepted?.kind).toBe('scene');
    expect(store.suggestions).toHaveLength(0);
    store.reset();
  });

  it('§13.20 distinguishes empty suggestion states and shows collapsible dropped reasons', async () => {
    setToken('dev-token');
    const store = useAssistantStore();
    store.status = {
      enabled: true,
      name: '管家',
      requests_today: 1,
      daily_limit: 500,
      speaker_playback: false,
      suggestions_last_refresh: null,
    };
    store.statusLoaded = true;
    store.suggestionsLoaded = true;
    store.suggestions = [];

    const w = mount(AssistantSuggestionsSection);
    expect(w.text()).toBe('');
    vi.spyOn(store, 'refreshSuggestions').mockResolvedValue([]);
    w.vm.analyze();
    expect(store.refreshSuggestions).toHaveBeenCalledTimes(1);

    // 1) not_enough_data
    store.status = {
      ...store.status,
      suggestions_last_refresh: {
        at: new Date().toISOString(),
        returned: 0,
        valid: 0,
        dropped: 0,
        repaired: 0,
        reasons: ['not_enough_data'],
      },
    };
    await flushPromises();
    expect(w.text()).toContain('操作记录还不够多，多用几天后再试');
    expect(w.find('[aria-label=关闭分析结果]').exists()).toBe(true);

    // 2) returned > 0 && valid === 0
    store.status = {
      ...store.status,
      suggestions_last_refresh: {
        at: new Date().toISOString(),
        returned: 2,
        valid: 0,
        dropped: 2,
        repaired: 1,
        reasons: ['unknown device foo.bar', 'invalid trigger'],
      },
    };
    await flushPromises();
    expect(w.text()).toContain('AI 给出了 2 条建议，但都无法使用');
    expect(w.find('details.dropped-reasons').exists()).toBe(true);
    expect(w.text()).toContain('unknown device foo.bar');

    // 3) returned === 0
    store.status = {
      ...store.status,
      suggestions_last_refresh: {
        at: new Date().toISOString(),
        returned: 0,
        valid: 0,
        dropped: 0,
        repaired: 0,
        reasons: [],
      },
    };
    await flushPromises();
    expect(w.text()).toContain('分析完成，暂未发现可自动化的规律');

    w.unmount();
    store.reset();
  });
});
