import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { getScenes, runScene } from '@/api/http';
import type { Scene, SceneRunResponse } from '@/api/types';
import { useUiStore } from './ui';

export const useScenesStore = defineStore('scenes', () => {
  const scenes = ref<Scene[]>([]);
  const loading = ref(false);
  const error = ref('');
  const runningIds = ref<Record<string, boolean>>({});
  const runningId = computed(() => Object.keys(runningIds.value)[0] ?? null);
  const lastResults = ref<Record<string, SceneRunResponse>>({});

  function isRunning(sceneId: string): boolean {
    return Boolean(runningIds.value[sceneId]);
  }

  async function fetchScenes(): Promise<Scene[]> {
    loading.value = true;
    error.value = '';
    try {
      const list = await getScenes();
      scenes.value = Array.isArray(list) ? list : [];
      return scenes.value;
    } catch (err) {
      error.value = err instanceof Error ? err.message : '加载场景失败';
      throw err;
    } finally {
      loading.value = false;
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
    loading.value = false;
    error.value = '';
    runningIds.value = {};
    lastResults.value = {};
  }

  return {
    scenes,
    loading,
    error,
    runningId,
    runningIds,
    isRunning,
    lastResults,
    fetchScenes,
    executeScene,
    reset,
  };
});
