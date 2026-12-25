import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, expect, it, vi } from 'vitest';
import * as http from '@/api/http';
import LoginView from '@/views/LoginView.vue';
import AssistantChatDialog from '@/components/assistant/AssistantChatDialog.vue';
import { useAssistantStore } from '@/stores/assistant';
import { VoiceRecorderController } from '@/utils/voiceRecorder';

beforeEach(() => {
  setActivePinia(createPinia());
  Element.prototype.getAnimations ??= () => [];
});

it('keeps the login label during verification and prevents a second submission', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: LoginView }] });
  await router.push('/');
  let reject!: (error: Error) => void;
  const verify = vi.spyOn(http, 'verifyToken').mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
  const page = mount(LoginView, { global: { plugins: [router] } });
  try {
    await page.get('input').setValue('test');
    await page.get('form').trigger('submit');
    await page.get('form').trigger('submit');
    expect(verify).toHaveBeenCalledTimes(1);
    const submit = page.get('.submit-btn');
    expect(submit.text()).toBe('连接');
    expect(submit.attributes('disabled')).toBeDefined();
    expect(submit.find('.spinning').exists()).toBe(true);
    reject(new http.ApiHttpError(401, 'invalid'));
    await flushPromises();
    expect(page.get('[role=alert]').text()).toContain('令牌无效');
    expect(submit.attributes('disabled')).toBeUndefined();
  } finally {
    page.unmount();
  }
});

it('switches between empty, text, recording and live controls without microphone access', async () => {
  const assistant = useAssistantStore();
  assistant.panelOpen = true;
  vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(() => {});
  vi.spyOn(VoiceRecorderController.prototype,'start').mockImplementation(async () => {});
  const view = mount(AssistantChatDialog);
  try {
    await flushPromises();
    const footer = document.querySelector<HTMLElement>('.chat-footer')!;
    const input = footer.querySelector('input')!;
    expect(footer.dataset.mode).toBe('idle');
    input.value = '开灯';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(footer.querySelector('.send-btn')).toBeTruthy();
    expect(footer.querySelector('.hold-voice-btn')).toBeNull();
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    footer.querySelector('.hold-voice-btn')!.dispatchEvent(new KeyboardEvent('keydown',{ key:'Enter', bubbles:true }));
    await flushPromises();
    expect(footer.textContent).toContain('松开发送');
    footer.querySelector<HTMLButtonElement>('.recording-bar button')!.click();
    await flushPromises();
    expect(footer.dataset.mode).toBe('idle');
    assistant.liveState = 'listening';
    await flushPromises();
    expect(footer.querySelector('input')?.placeholder).toBe('也可以打字');
    expect(footer.querySelector('.live-voice-btn')?.getAttribute('aria-label')).toBe('结束实时语音对话');
    assistant.liveState = 'idle';
  } finally {
    view.unmount();
  }
});

it.each([true, false])('discards a recording only while above the cancel threshold (return=%s)', async moveBack => {
  const assistant = useAssistantStore();
  assistant.panelOpen = true;
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(VoiceRecorderController.prototype, 'start').mockResolvedValue();
  const audio = { durationMs: 1200, blob: new Blob(['audio']), contentType: 'audio/webm' };
  const stop = vi.spyOn(VoiceRecorderController.prototype, 'stop').mockResolvedValue(audio);
  const cancel = vi.spyOn(VoiceRecorderController.prototype, 'cancel');
  const send = vi.spyOn(assistant, 'sendVoice').mockResolvedValue(true);
  const view = mount(AssistantChatDialog);
  try {
    await flushPromises();
    const hold = document.querySelector('.hold-voice-btn')!;
    const pointer = async (type: string, clientY: number) => {
      const event = new MouseEvent(type, { clientY, bubbles: true });
      Object.assign(event, { pointerId: 1, pointerType: moveBack ? 'mouse' : 'touch' });
      (type === 'pointerdown' ? hold : window).dispatchEvent(event);
      await flushPromises();
    };
    await pointer('pointerdown', 200);
    await pointer('pointermove', 119);
    expect(document.querySelector('.recording-bar .list-error')?.textContent).toBe('松开取消');
    if (moveBack) {
      await pointer('pointermove', 120);
      expect(document.querySelector('.recording-bar')?.textContent).toContain('松开发送');
    }
    await pointer('pointerup', moveBack ? 120 : 119);
    expect(document.querySelector('.recording-bar')).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(moveBack ? 0 : 1);
    expect(stop).toHaveBeenCalledTimes(moveBack ? 1 : 0);
    expect(send).toHaveBeenCalledTimes(moveBack ? 1 : 0);
    if (moveBack) expect(send).toHaveBeenCalledWith(audio.blob, audio.contentType);
  } finally {
    view.unmount();
    vi.restoreAllMocks();
  }
});
