import { computed, onScopeDispose, ref } from 'vue';
import { getToken, HOME_FAVORITES_KEY, TOKEN_STORAGE_KEY } from '@/api/auth';
import { useDevicesStore } from '@/stores/devices';
import { filterVisibleGridDevices } from '@/utils/deviceGroups';

// null follows the household. An empty list is an intentional local choice.
function readOrder(): string[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HOME_FAVORITES_KEY) ?? 'null');
    if (Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim())) {
      return [...new Set<string>(value)];
    }
  } catch { /* Storage can be blocked by the browser. */ }
  return null;
}

export function useHomeFavorites() {
  const devices = useDevicesStore();
  const login = getToken();
  const localOrder = ref(readOrder());
  const candidates = computed(() =>
    filterVisibleGridDevices(Object.values(devices.byAlias), devices.byAlias));
  const sharedOrder = computed(() => candidates.value.filter(d => d.favorite)
    .sort((a, b) => (a.favorite_order ?? Infinity) - (b.favorite_order ?? Infinity))
    .map(d => d.alias));
  const favoriteDevices = computed(() => {
    const visible = new Map(candidates.value.map(d => [d.alias, d]));
    return (localOrder.value ?? sharedOrder.value).flatMap(alias => visible.get(alias) ?? []);
  });

  function onStorage(event: StorageEvent) {
    if (event.key === HOME_FAVORITES_KEY || event.key === TOKEN_STORAGE_KEY || event.key === null) {
      localOrder.value = login === getToken() ? readOrder() : null;
    }
  }
  window.addEventListener('storage', onStorage);
  onScopeDispose(() => window.removeEventListener('storage', onStorage));

  function saveLocalOrder(order: string[] | null) {
    if (login !== getToken()) throw new Error('登录已更换，请刷新页面。');
    try {
      if (order === null) localStorage.removeItem(HOME_FAVORITES_KEY);
      else localStorage.setItem(HOME_FAVORITES_KEY, JSON.stringify(order));
    } catch {
      throw new Error('浏览器无法保存本机设置，请检查存储权限或可用空间。');
    }
    localOrder.value = order;
  }

  return { favoriteDevices, localOrder, sharedOrder, saveLocalOrder };
}
