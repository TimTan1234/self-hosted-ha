import { createAgent } from '@ui-sdk/vue/agent';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, type EffectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToken, HOME_FAVORITES_KEY, setToken } from '@/api/auth';
import type { SwitchDevice } from '@/api/types';
import FavoritesEditorDialog from '@/components/controls/FavoritesEditorDialog.vue';
import { useHomeFavorites } from '@/composables/useHomeFavorites';
import { useDevicesStore } from '@/stores/devices';

function device(alias: string, favorite = true): SwitchDevice {
  return { alias, name: alias, room: 'r', type: 'switch', favorite, icon: null, actions: [], options: {},
    on: false, available: true, last_changed: null, pending: false };
}

describe('local home favorites', () => {
  const agent = createAgent();
  let scope: EffectScope;
  beforeEach(() => {
    Element.prototype.getAnimations ??= () => [];
    setActivePinia(createPinia());
    scope = effectScope();
    setToken('phone1');
    useDevicesStore().applySnapshot({
      a: { ...device('a'), favorite_order: 2 }, b: device('b', false),
      c: { ...device('c'), favorite_order: 1 }, d: { ...device('d'), parent: 'a' },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    scope.stop();
    clearToken();
  });

  it('keeps a local selection in order, including intentionally empty, without touching shared flags', () => {
    const store = useDevicesStore();
    const favorites = scope.run(useHomeFavorites)!;
    const aliases = () => favorites.favoriteDevices.value.map(d => d.alias);
    expect(aliases()).toEqual(['c', 'a']);
    favorites.saveLocalOrder(['b', 'a']);
    expect(aliases()).toEqual(['b', 'a']);
    expect(scope.run(useHomeFavorites)!.localOrder.value).toEqual(['b', 'a']);
    expect(store.byAlias.b.favorite).toBe(false);
    store.applyDeviceUpdate('b', { ...device('b', false), name: '新名字', room: 'other' });
    expect(favorites.favoriteDevices.value[0].name).toBe('新名字');
    store.applyDeviceRemoved('a');
    expect(aliases()).toEqual(['b']);
    favorites.saveLocalOrder([]);
    expect(scope.run(useHomeFavorites)!.favoriteDevices.value).toEqual([]);
    favorites.saveLocalOrder(null);
    expect(aliases()).toEqual(['c', 'd']);
  });

  it('ignores malformed, missing, duplicate and grouped entries and follows changes in another tab', () => {
    localStorage.setItem(HOME_FAVORITES_KEY, '{}');
    const favorites = scope.run(useHomeFavorites)!;
    expect(favorites.localOrder.value).toBeNull();
    localStorage.setItem(HOME_FAVORITES_KEY, '["d","b","b","gone","__proto__"]');
    window.dispatchEvent(new StorageEvent('storage', { key: HOME_FAVORITES_KEY }));
    expect(favorites.favoriteDevices.value.map(d => d.alias)).toEqual(['b']);
  });

  it('clears on logout and on changed pairing, while preserving the same login', () => {
    const favorites = scope.run(useHomeFavorites)!;
    favorites.saveLocalOrder(['b']);
    setToken('phone1');
    expect(localStorage.getItem(HOME_FAVORITES_KEY)).toBe('["b"]');
    setToken('phone2');
    expect(localStorage.getItem(HOME_FAVORITES_KEY)).toBeNull();
    expect(() => favorites.saveLocalOrder(['a'])).toThrow('登录已更换');
    scope.run(useHomeFavorites)!.saveLocalOrder(['b']);
    clearToken();
    expect(localStorage.getItem(HOME_FAVORITES_KEY)).toBeNull();
  });

  it('keeps focus in the source list, then falls back to search', async () => {
    const wrapper = mount(FavoritesEditorDialog, {
      attachTo: document.body,
      props: { open: true, sharedOrder: ['a', 'c'], localOrder: null, saveLocalOrder: vi.fn() },
    });
    try {
      await flushPromises();
      const click = async (label: string) => {
        document.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!.click();
        await flushPromises();
      };
      await click('移出常用 a');
      expect(document.activeElement?.getAttribute('aria-label')).toBe('移出常用 c');
      await click('移出常用 c');
      expect(document.activeElement?.getAttribute('aria-label')).toBe('搜索设备或房间');
      await click('添加 a');
      expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^添加 /);
    } finally { wrapper.unmount(); }
  });

  it('exposes a named scope and keeps the editor open on browser storage failure', async () => {
    const favorites = scope.run(useHomeFavorites)!;
    const wrapper = mount(FavoritesEditorDialog, {
      attachTo: document.body,
      props: { open: true, sharedOrder: favorites.sharedOrder.value, localOrder: ['b'],
        saveLocalOrder: favorites.saveLocalOrder },
    });
    try {
      await flushPromises();
      const labels = agent.snapshot().map(item => item.label);
      expect(labels).toContain('常用设备');
      expect(labels).toContain('常用设备范围');
      vi.stubGlobal('localStorage', {
        getItem: localStorage.getItem.bind(localStorage),
        setItem: () => { throw new Error('quota'); },
      });
      (document.querySelector('.sheet-footer button') as HTMLButtonElement).click();
      await flushPromises();
      expect(document.querySelector('.sheet-footer [role=alert]')?.textContent).toContain('存储权限');
      expect(wrapper.emitted('update:open')).toBeUndefined();
      expect(favorites.localOrder.value).toBeNull();
    } finally { wrapper.unmount(); }
  });
});
