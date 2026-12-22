import { ref, shallowRef, watch, type Ref } from 'vue';
import { ApiHttpError } from '@/api/http';

// Keep the definition the editor opened on. WebSocket replacements must never
// silently change the save precondition or reset typed text.
export function useVersionedDraft<T extends { id: string; version?: string }>(
  open: Ref<boolean>, source: () => T | null | undefined, fetchAll: () => Promise<T[]>,
  hydrate: (value: T | null) => void,
) {
  const base = shallowRef<T | null>(null);
  const conflict = ref('');
  const reloading = ref(false);
  let session = 0;
  function load(value: T | null) {
    base.value = value;
    conflict.value = '';
    hydrate(value);
  }
  watch([open, () => source()?.id], ([shown]) => {
    session++;
    reloading.value = false;
    if (shown) load(source() ?? null);
  }, { immediate: true });
  function handleConflict(error: unknown) {
    if (!(error instanceof ApiHttpError) || (error.status !== 412 && error.status !== 404)) return false;
    conflict.value = error.status === 404 ? '这项设置已被删除。草稿仍在本页。'
      : '家人已修改这项设置。草稿已保留在本页，重新载入会放弃当前草稿。';
    return true;
  }
  async function reload() {
    if (reloading.value || !base.value) return;
    const current = session;
    const id = base.value.id;
    reloading.value = true;
    try {
      const latest = (await fetchAll()).find(item => item.id === id);
      if (current !== session) return;
      if (latest) load(latest);
      else conflict.value = '这项设置已被删除。草稿仍在本页。';
    } catch {
      if (current === session) conflict.value = '重新载入失败。草稿已保留，请检查连接后重试。';
    } finally {
      if (current === session) reloading.value = false;
    }
  }
  return { base, conflict, reloading, reload, handleConflict };
}
