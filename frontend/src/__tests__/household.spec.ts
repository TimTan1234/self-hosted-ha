import { createAgent } from '@ui-sdk/vue/agent';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import SharedControlSwitch from '@/components/controls/SharedControlSwitch.vue';
import { useConnectionStore } from '@/stores/connection';

describe('household controls', () => {
  let approve = false;
  const agent = createAgent({ allow: step => !step.confirm || approve });

  it('requires human approval before an agent can confirm power loss', async () => {
    const title = '关闭“书房插座”？';
    const dialog = mount(ConfirmationDialog, {
      attachTo: document.body, props: { title, description: '这会立即切断电源。', confirmLabel: '确认断电' },
    });
    try {
      await flushPromises();
      const controls = agent.snapshot().filter(item => !item.offPage && item.component !== 'more');
      expect(controls.map(item => item.label)).toContain(title);
      for (const item of controls) expect(item.label).toBeTruthy();
      const action = { steps: [{ ref: title, action: 'press', args: ['确认断电'] }] };
      expect((await agent.act(action)).ok).toBe(false);
      expect(dialog.emitted('answer')).toBeUndefined();
      approve = true;
      const response = await agent.act(action);
      expect(response.ok, response.error?.message).toBe(true);
      expect(dialog.emitted('answer')).toEqual([[true]]);
    } finally {
      approve = false;
      dialog.unmount();
    }
  });

  it('withdraws the shared pause dialog on loss of sync', async () => {
    setActivePinia(createPinia());
    const connection = useConnectionStore();
    connection.setWsStatus('connected');
    connection.markLiveSnapshot();
    const wrapper = mount(SharedControlSwitch, {
      attachTo: document.body, props: { kind: '定时', name: '阅读灯', checked: true, hasEnd: true },
    });
    try {
      await flushPromises();
      expect(agent.snapshot().map(item => item.label)).toContain('定时 阅读灯');
      await wrapper.get('[role="switch"]').trigger('click');
      await flushPromises();
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('全家的手机和墙屏都会停用。已经打开的设备不会自动关。');
      connection.setWsStatus('disconnected');
      await flushPromises();
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      expect(wrapper.get('[role="switch"]').attributes('disabled')).toBeDefined();
      expect(wrapper.emitted('change')).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
  });
});
