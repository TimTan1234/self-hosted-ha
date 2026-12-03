import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  createScene as apiCreateScene,
  deleteScene as apiDeleteScene,
  reorderScenes as apiReorderScenes,
  updateScene as apiUpdateScene,
  getScenes,
  runScene,
} from '@/api/http';
import type { Scene, SceneRunResponse, SceneUpsertPayload } from '@/api/types';
import { useUiStore } from './ui';

function sortScenes(list: Scene[]): Scene[] {
  return list
    .map((scene, index) => ({ scene, index }))
    .sort((a, b) => (a.scene.order ?? a.index) - (b.scene.order ?? b.index) || a.index - b.index)
    .map((entry) => entry.scene);
}

export const useScenesStore = defineStore('scenes', () => {
  const scenes = ref<Scene[]>([]);
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref('');
  const runningIds = ref<Record<string, boolean>>({});
  const runningId = computed(() => Object.keys(runningIds.value)[0] ?? null);
  const lastResults = ref<Record<string, SceneRunResponse>>({});

  function isRunning(sceneId: string): boolean {
    return Boolean(runningIds.value[sceneId]);
  }

  function sceneById(sceneId: string): Scene | undefined {
    return scenes.value.find((s) => s.id === sceneId);
  }

  function applyScenes(list: Scene[]): void {
    scenes.value = sortScenes(Array.isArray(list) ? list : []);
    loaded.value = true;
    error.value = '';
  }

  function upsertScene(scene: Scene): void {
    const idx = scenes.value.findIndex((s) => s.id === scene.id);
    if (idx === -1) {
      scenes.value = sortScenes([...scenes.value, scene]);
    } else {
      const next = [...scenes.value];
      next[idx] = scene;
      scenes.value = sortScenes(next);
    }
    loaded.value = true;
  }

  async function fetchScenes(): Promise<Scene[]> {
    loading.value = true;
    error.value = '';
    try {
      const list = await getScenes();
      applyScenes(list);
      return scenes.value;
    } catch (err) {
      error.value = err instanceof Error ? err.message : '加载场景失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function createScene(body: SceneUpsertPayload): Promise<Scene> {
    const created = await apiCreateScene(body);
    upsertScene(created);
    useUiStore().pushToast('场景已创建', 'success');
    return created;
  }

  async function updateScene(sceneId: string, body: SceneUpsertPayload): Promise<Scene> {
    const updated = await apiUpdateScene(sceneId, body);
    upsertScene(updated);
    useUiStore().pushToast('场景已保存', 'success');
    return updated;
  }

  async function deleteScene(sceneId: string): Promise<void> {
    await apiDeleteScene(sceneId);
    scenes.value = scenes.value.filter((s) => s.id !== sceneId);
    useUiStore().pushToast('场景已删除', 'success');
  }

  async function reorderScenes(ids: string[]): Promise<Scene[]> {
    const prev = [...scenes.value];
    const byId = new Map(prev.map((s) => [s.id, s]));
    const optimistic: Scene[] = [];
    for (let order = 0; order < ids.length; order += 1) {
      const sc = byId.get(ids[order]!);
      if (sc) optimistic.push({ ...sc, order });
    }
    if (optimistic.length === prev.length) {
      scenes.value = optimistic;
    }
    try {
      const updated = await apiReorderScenes(ids);
      applyScenes(updated);
      return scenes.value;
    } catch (err) {
      scenes.value = prev;
      useUiStore().pushToast(
        err instanceof Error ? err.message : '调整场景顺序失败',
        'error',
      );
      throw err;
    }
  }

  async function executeScene(sceneId: string): Promise<SceneRunResponse | null> {
    if (isRunning(sceneId)) return null;
    runningIds.value = { ...runningIds.value, [sceneId]: true };
    const ui = useUiStore();
    const sceneName = scenes.value.find((s) => s.id === sceneId)?.name ?? sceneId;

    try {
      const res = await runScene(sceneId);
      if (!res || typeof res !== 'object' || !Array.isArray(res.results)) {
        const raw = res as unknown as Record<string, unknown> | null;
        const detail =
          typeof raw?.message === 'string'
            ? raw.message
            : typeof raw?.detail === 'string'
              ? raw.detail
              : '服务响应异常';
        ui.pushToast(`${sceneName} 执行失败：${detail}`, 'error');
        return null;
      }
      lastResults.value[sceneId] = res;
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length > 0 || !res.ok) {
        ui.pushToast(`${sceneName}：${failed.length} 项失败`, 'warning', {
          items: failed,
        });
      } else {
        ui.pushToast(`${sceneName} 已执行`, 'success');
      }
      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : '场景执行失败';
      ui.pushToast(`${sceneName} 执行失败：${message}`, 'error');
      return null;
    } finally {
      const next = { ...runningIds.value };
      delete next[sceneId];
      runningIds.value = next;
    }
  }

  function reset(): void {
    scenes.value = [];
    loaded.value = false;
    loading.value = false;
    error.value = '';
    runningIds.value = {};
    lastResults.value = {};
  }

  return {
    scenes,
    loaded,
    loading,
    error,
    runningId,
    runningIds,
    isRunning,
    lastResults,
    sceneById,
    applyScenes,
    fetchScenes,
    createScene,
    updateScene,
    deleteScene,
    reorderScenes,
    executeScene,
    reset,
  };
});
