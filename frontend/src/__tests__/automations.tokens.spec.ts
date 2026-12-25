import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { clearToken, setToken } from '@/api/auth';
import type { ActivityItem, AutomationRule, DeviceTokenInfo } from '@/api/types';
import DevicePairingSection from '@/components/settings/DevicePairingSection.vue';
import { useActivitySource } from '@/composables/useActivitySource';
import { useConnectionStore } from '@/stores/connection';
import { useActivityStore } from '@/stores/activity';
import { useAutomationsStore } from '@/stores/automations';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import ActivityView from '@/views/ActivityView.vue';
import AutomationsView from '@/views/AutomationsView.vue';
import SettingsView from '@/views/SettingsView.vue';

function makeRule(overrides: Partial<AutomationRule> = {}): AutomationRule {
  return {
    name: 'ev_start_offpeak',
    description: '谷电自动开始充电',
    module: 'ev_charger.py',
    triggers: ['每天 22:00'],
    enabled: true,
    last_run: '2026-12-02T01:00:00Z',
    last_result: 'ok',
    last_error: null,
    last_duration_ms: 42,
    run_count: 3,
    error_count: 0,
    skipped_count: 0,
    load_error: null,
    ...overrides,
  };
}

describe('automations, activity rule copy, and admin token pairing', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    clearToken();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearToken();
  });

  it('automationsStore applies WS automation event and AutomationsView enforces load_error & run confirm', async () => {
    setToken('dev-token');
    const store = useAutomationsStore();
    useConnectionStore().setWsStatus('connected');
    useConnectionStore().setHaConnected(true);
    const okRule = makeRule();
    const brokenRule = makeRule({
      name: 'broken_rule',
      description: '故障测试规则',
      enabled: false,
      load_error: 'SyntaxError at line 10',
    });

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/me') return new Response(JSON.stringify({ admin: true }));
      if (url === '/api/automations' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([okRule, brokenRule]), { status: 200 });
      }
      if (url === '/api/automations/ev_start_offpeak/run' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: false,
            rule: 'ev_start_offpeak',
            trigger: 'manual',
            error: 'charger offline',
            duration_ms: 15,
          }),
          { status: 500 },
        );
      }
      return new Response('[]', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/automations', component: AutomationsView },
        { path: '/scenes', name: 'scenes', component: { template: '<div />' } },
      ],
    });
    await router.push('/automations');
    const wrapper = mount(AutomationsView, {
      global: { plugins: [router], stubs: { Dialog: false } },
    });
    await flushPromises();

    expect(wrapper.text()).toContain('谷电自动开始充电');
    expect(wrapper.text()).toContain('无法使用');
    expect(wrapper.text()).not.toContain('SyntaxError at line 10');
    const rows = wrapper.findAll('.rule-name');
    await rows[0].trigger('click');
    await flushPromises();
    expect(document.body.textContent).toContain('SyntaxError at line 10');
    expect(document.querySelector('.sheet .list-error')?.textContent).toBe('规则文件有错，没有载入SyntaxError at line 10');
    const run = () => document.querySelector<HTMLButtonElement>('.sheet-footer button')!;
    expect(run().disabled).toBe(true);
    await rows[1].trigger('click');
    await flushPromises();
    run().click();
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/automations/ev_start_offpeak/run',
      expect.anything(),
    );

    const confirmBtn = document.body.querySelector('button[data-agent-confirm]') as HTMLButtonElement | null;
    expect(confirmBtn).toBeTruthy();
    confirmBtn!.click();
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/automations/ev_start_offpeak/run',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(useUiStore().toasts[0]?.variant).toBe('error');

    // WS event updates run_count & error state
    store.applyWsEvent({
      type: 'automation',
      change: 'run',
      rule: 'ev_start_offpeak',
      ok: true,
      error: null,
      duration_ms: 19,
      run_count: 4,
      last_run: '2026-12-02T02:00:00Z',
      enabled: true,
      next_run: '2026-12-03T02:00:00Z',
    });
    expect(store.ruleByName('ev_start_offpeak')?.run_count).toBe(4);
    expect(store.ruleByName('ev_start_offpeak')?.last_error).toBeNull();
    expect(store.ruleByName('ev_start_offpeak')?.next_run).toBe('2026-12-03T02:00:00Z');

    // Pausing clears the next check without clobbering last_run/run_count.
    store.applyWsEvent({
      type: 'automation',
      change: 'enabled',
      rule: 'ev_start_offpeak',
      enabled: false,
      last_run: '1999-01-01T00:00:00Z',
      run_count: 99,
    });
    expect(store.ruleByName('ev_start_offpeak')?.enabled).toBe(false);
    expect(store.ruleByName('ev_start_offpeak')?.next_run).toBeNull();
    expect(store.ruleByName('ev_start_offpeak')?.run_count).toBe(4);
    expect(store.ruleByName('ev_start_offpeak')?.last_run).toBe('2026-12-02T02:00:00Z');

    store.applyWsEvent({
      type: 'automation', rule: 'ev_start_offpeak', change: 'enabled',
      enabled: true, next_run: '2026-12-04T02:00:00Z',
    });
    expect(store.ruleByName('ev_start_offpeak')?.next_run).toBe('2026-12-04T02:00:00Z');

    // Legacy WS event without change still applies run stats
    store.applyWsEvent({
      type: 'automation',
      rule: 'ev_start_offpeak',
      ok: false,
      error: 'retry needed',
      run_count: 5,
    });
    expect(store.ruleByName('ev_start_offpeak')?.run_count).toBe(5);
    expect(store.ruleByName('ev_start_offpeak')?.last_result).toBe('error');
    expect(store.ruleByName('ev_start_offpeak')?.last_error).toBe('retry needed');
    wrapper.unmount();
  });

  it('ActivityView displays "自动化：<description>" instead of "规则：..."', async () => {
    setToken('dev-token');
    const activityStore = useActivityStore();
    const automationsStore = useAutomationsStore();
    automationsStore.rules = [makeRule({ name: 'ev_start_offpeak', description: '谷电自动开始充电' })];
    automationsStore.loaded = true;

    const item: ActivityItem = {
      id: 99,
      ts: '2026-12-02T01:05:00Z',
      kind: 'action',
      source: 'rule:ev_start_offpeak',
      alias: 'garage.charger',
      action: 'start',
      params: {},
      ok: true,
      error: null,
      message: null,
      context_id: null,
      latency_ms: 21,
    };
    activityStore.loaded = true;
    activityStore.items = [item];

    const wrapper = mount(ActivityView);
    await flushPromises();
    expect(wrapper.text()).toContain('自动化：谷电自动开始充电');
    expect(wrapper.text()).not.toContain('规则：ev_start_offpeak');
  });

  it('uses the origin saved with each action, without inferring who used a physical switch', () => {
    const label = useActivitySource();
    expect(label('ai:小明')).toBe('AI（小明）');
    expect(label('ai:墙板')).toBe('AI（墙板）');
    expect(label('user:手机:2')).toBe('手动操作 · 手机:2');
    expect(label('countdown:卧室平板')).toBe('倒计时 · 卧室平板');
    expect(label('ha:unknown')).toBe('设备状态变化 · 来源未知');
    expect(label('unknown:internal')).toBe('其他来源');
  });

  it.each([
    [false, 'unknown'], [true, 'unknown'], [true, 'passed'], [true, 'failed'],
  ] as const)('shows HA recovery guidance for admin=%s and backup=%s', async (admin, status) => {
    const stamp = '2026-12-02T01:00:00Z';
    setToken('test-token');
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings', component: SettingsView },
        { path: '/', component: { template: '<div />' } },
        { path: '/discovery', component: { template: '<div />' } },
      ],
    });
    await router.push('/settings');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/health') return Response.json({
        status: 'degraded', ha_connected: false, ha_auth_failed: true, ha_last_error: 'HA auth failed',
        calls_total: 0, uptime_s: 1,
      });
      if (url === '/api/me') return Response.json({ admin, name: '终端', person: null });
      if (url === '/api/diagnostics') return Response.json({ backup: { status, last_success_at: status === 'unknown' ? null : stamp } });
      if (url === '/api/tokens' && !admin) return Response.json({}, { status: 403 });
      if (url === '/api/metrics') return Response.json({ call_failure_rate: 0 });
      return Response.json([]);
    }));
    const wrapper = mount(SettingsView, { global: { plugins: [router] } });
    try {
      await flushPromises();
      await wrapper.findAll('button').find(b=>b.text()==='诊断')!.trigger('click');
      await flushPromises();
      const text = document.body.textContent!;
      const backup = Array.from(document.querySelectorAll('.checks .list-row')).find(row => row.textContent?.startsWith('最近备份'))?.querySelector('.list-end');
      if (admin) {
        const time = new Date(stamp).toLocaleString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
        expect(backup?.textContent).toBe(status === 'unknown' ? '没有记录' : status === 'passed' ? time : '失败 ' + time);
        expect(backup?.classList.contains('list-error')).toBe(status === 'failed');
      } else expect(backup).toBeUndefined();
      expect(text.includes('HA_TOKEN')).toBe(admin);
      expect(text).not.toContain('HA auth failed');
      expect(text).toContain('Home Assistant令牌失效');
      expect(text.includes('Home Assistant 重连')).toBe(admin);
      expect(text.includes('本机重连')).toBe(admin);
      expect(text).toContain(admin ? '重新创建后端容器' : '请先用实体开关');
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('诊断中的 3D 流畅度入口保留普通模式或墙屏模式', async () => {
    setToken('test-token');
    const router = createRouter({
      history: createMemoryHistory(),
      routes: ['/settings', '/', '/discovery'].map(path => ({ path, component: SettingsView })),
    });
    await router.push('/settings');
    useRoomsStore().setRooms([{ id: 'living_room', name: '客厅', icon: null }]);
    const alias = 'living_room.decor_lights';
    useDevicesStore().applySnapshot({
      [alias]: { alias, room: 'living_room', name: '装饰灯', type: 'switch', on: true, favorite: false,
        icon: null, options: {}, actions: ['toggle'], available: true, last_changed: null, pending: false },
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      Response.json(url === '/api/me' ? { admin: true } : url === '/health' ? { uptime_s: 1, calls_total: 0 } : [])));
    const wrapper = mount(SettingsView, { global: { plugins: [router] } });
    try {
      await flushPromises();
      await wrapper.findAll('button').find(b => b.text() === '诊断')!.trigger('click');
      await flushPromises();
      const link = () => document.querySelector('.checks details a')?.getAttribute('href');
      expect(link()).toBe('/room/living_room?perf=1');
      useUiStore().setKiosk(true, 'living_room');
      await flushPromises();
      expect(link()).toBe('/?kiosk=1&room=living_room&perf=1');
    } finally {
      wrapper.unmount();
      useUiStore().setKiosk(false);
      vi.unstubAllGlobals();
    }
  });

  it('SettingsView checks the terminal profile and avoids any private requests from a paired phone', async () => {
    setToken('device-only-token');
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div>home</div>' } },
        { path: '/login', component: { template: '<div>login</div>' } },
        { path: '/settings', component: SettingsView },
      ],
    });
    await router.push('/settings');
    await router.isReady();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (url === '/health') {
          return new Response(
            JSON.stringify({
              status: 'ok',
              ha_connected: true,
              ha_auth_failed: false,
              ha_version: '2026.1',
              last_ha_event: null,
              ha_reconnects: 0,
              ha_disconnects: 0,
              ha_last_error: null,
              calls_total: 1,
              calls_failed: 0,
              devices: 5,
              uptime_s: 60,
            }),
            { status: 200 },
          );
        }
        if (url === '/api/me') return Response.json({ admin: false, name: '手机', person: '家人' });
        return new Response('[]', { status: 200 });
      }),
    );

    const wrapper = mount(SettingsView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    expect(wrapper.text()).toContain('设置');
    expect(wrapper.text()).toContain('夜间调暗');
    expect(wrapper.text()).not.toContain('后端待扩');
    expect(wrapper.text()).not.toContain('本地预览');
    expect(wrapper.text()).not.toContain('已配对的设备');
    expect(wrapper.text()).toContain('手机 · 家人');
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/\/api\/(tokens|metrics|discovery|power-conflicts)/)]),
    );
    expect(router.currentRoute.value.path).toBe('/settings');
  });

  it('DevicePairingSection issues one-time token + QR SVG, clears secret on close, and requires revoke confirm copy', async () => {
    setToken('dev-token');
    const initial: DeviceTokenInfo[] = [
      {
        id: 1,
        name: '已有平板',
        created_at: '2026-12-01T10:00:00Z',
        last_used_at: null,
        revoked: false,
      },
    ];

    initial.push({ ...initial[0], id: 3, person: '小明', last_used_at: '2026-12-23T21:04:00' });
    let listCallCount = 0;
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/tokens' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 2,
            name: '新手机',
            created_at: '2026-12-02T03:00:00Z',
            last_used_at: null,
            revoked: false,
            token: 'secret-one-time-tok-999',
          }),
          { status: 201 },
        );
      }
      if (url === '/api/tokens/1' && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (url === '/api/tokens') {
        listCallCount += 1;
        return new Response(JSON.stringify(initial), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(DevicePairingSection, {
      props: { open:true, error:false, initialTokens: initial },
    });

    await flushPromises();
    const click = async (selector: string) => { document.querySelector<HTMLButtonElement>(selector)!.click(); await flushPromises(); };
    await click('[aria-label=新建配对]');
    await click('.sheet [aria-label=返回]');
    expect(document.activeElement).toBe(document.querySelector('[aria-label=新建配对]'));
    await click('[aria-label=新建配对]');
    const input = document.querySelector<HTMLInputElement>('#pairing-device-name')!;
    input.value = '新手机';
    input.dispatchEvent(new Event('input'));
    await click('[form=issue]');
    await vi.waitFor(() => {
      const oneTimeEl = document.body.querySelector('[data-testid="one-time-token"]');
      expect(oneTimeEl?.textContent).toBe('secret-one-time-tok-999');
    });
    expect(document.body.querySelector('svg.qr-frame path')?.getAttribute('d')).toBeTruthy();

    expect(document.querySelector('.sheet [aria-label=返回], .sheet [aria-label=关闭]')).toBeNull();
    expect(document.querySelector('.sheet-footer button')?.textContent).toBe('完成');
    // Closing clears secret from DOM
    const closeBtn = document.body.querySelector('.sheet-footer button') as HTMLButtonElement | null;
    closeBtn!.click();
    await flushPromises();
    expect(document.body.querySelector('[data-testid="one-time-token"]')).toBeNull();
    expect(listCallCount).toBeGreaterThanOrEqual(1);

    await click('#edit-person-3');
    await click('#person button');
    expect(document.querySelector('.review-dialog p')?.textContent).toBe('#3 小明，最近使用 12/23 21:04。停用后立即断开，不能恢复。');
    await click('.review-dialog button');
    await click('.sheet [aria-label=返回]');

    // Revoke two-step confirm contains explicit warning copy
    await click('#edit-person-1');
    await click('.sheet [aria-label=返回]');
    expect(document.activeElement).toBe(document.querySelector('#edit-person-1'));
    await click('#edit-person-1');
    await click('#person button');
    await flushPromises();
    expect(document.body.textContent).toContain('#1 家庭共用，尚未使用。停用后立即断开，不能恢复。');

    const confirmRevoke = document.body.querySelector(
      'button[data-agent-confirm]',
    ) as HTMLButtonElement | null;
    confirmRevoke!.click();
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tokens/1',
      expect.objectContaining({ method: 'DELETE' }),
    );
    wrapper.unmount();
  });
});
