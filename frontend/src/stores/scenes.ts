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
import { useConnectionStore } from './connection';
import { useDevicesStore } from './devices';
import { useRoomsStore } from './rooms';
import { formatActionChinese } from '@/utils/deviceMeta';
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

  const feedback = ref<Record<string, { at: string; text: string; ok: boolean }>>({});
  const toastByScene = new Map<string, string>();

  function clearRun(id: string): void {
    const toast = toastByScene.get(id);
    if (toast) useUiStore().dismissToast(toast);
    toastByScene.delete(id);
    delete feedback.value[id];
    delete lastResults.value[id];
  }

  function report(id: string, text: string, ok = false): void {
    const at = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    feedback.value[id] = { at, text, ok };
  }

  function isRunning(sceneId: string): boolean {
    return Boolean(runningIds.value[sceneId]);
  }

  function sceneById(sceneId: string): Scene | undefined {
    return scenes.value.find((s) => s.id === sceneId);
  }

  function applyScenes(list: Scene[]): void {
    const incoming = new Map((Array.isArray(list) ? list : []).map(scene => [scene.id, scene]));
    for (const scene of scenes.value) {
      const next = incoming.get(scene.id);
      if (!next || JSON.stringify(next.actions) !== JSON.stringify(scene.actions)) {
        clearRun(scene.id);
      }
    }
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
    clearRun(sceneId);
    upsertScene(updated);
    useUiStore().pushToast('场景已保存', 'success');
    return updated;
  }

  async function deleteScene(sceneId: string): Promise<void> {
    await apiDeleteScene(sceneId);
    clearRun(sceneId);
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

  const review = ref<{ id: string; name: string; fingerprint: string; lines: string[] } | null>(null);

  function localTo(scene: Scene, room: string): boolean {
    const devices = useDevicesStore();
    return !!room && !!scene.actions.length &&
      scene.actions.every(a => devices.byAlias[a.device]?.room === room);
  }

  function executeScene(sceneId: string, room?: string) {
    return requestRun(sceneId, room);
  }

  function confirmReview() {
    const current = review.value;
    review.value = null;
    if (current) return requestRun(current.id, undefined, current.fingerprint);
  }

  async function requestRun(sceneId: string, room?: string, approved?: string): Promise<SceneRunResponse | null> {
    const scene = sceneById(sceneId);
    if (!scene || useConnectionStore().controlsBlocked) return null;
    const devices = useDevicesStore();
    const rooms = useRoomsStore();
    const targets = scene.actions.map(a => devices.byAlias[a.device]);
    const scope = room ?? targets[0]?.room;
    const fingerprint = JSON.stringify([scene, targets.map(d => [d?.room, d?.name])]);
    const requiresReview = scene.actions.length && (!scope || !localTo(scene, scope)
      || scene.actions.some(a => a.device === 'gaming_room.pc_socket' && a.action !== 'turn_on'));
    if (approved !== fingerprint && (approved !== undefined || requiresReview)) {
      review.value = {
        id: sceneId, name: scene.name, fingerprint,
        lines: scene.actions.map((a, i) => {
          const d = targets[i];
          const label = d?.room ? rooms.roomById(d.room)?.name ?? d.room : '位置未知';
          return label + ' · ' + (d?.name ?? a.device) + '　' + formatActionChinese(a.action, a.params, d?.type);
        }),
      };
      return null;
    }
    if (isRunning(sceneId)) return null;
    runningIds.value = { ...runningIds.value, [sceneId]: true };
    clearRun(sceneId);
    const ui = useUiStore();
    const sceneName = scene.name;
    const actions = JSON.stringify(scene.actions);
    const current = () => JSON.stringify(sceneById(sceneId)?.actions) === actions;
    function notify(...args: Parameters<typeof ui.pushToast>) {
      toastByScene.set(sceneId, ui.pushToast(...args));
    }

    try {
      const res = await runScene(sceneId);
      if (!current()) return null;
      if (!res || typeof res !== 'object' || !Array.isArray(res.results)) {
        const raw = res as unknown as Record<string, unknown> | null;
        const detail =
          typeof raw?.message === 'string'
            ? raw.message
            : typeof raw?.detail === 'string'
              ? raw.detail
              : '服务响应异常';
        report(sceneId, detail);
        notify(`${sceneName} 执行失败：${detail}`, 'error');
        return null;
      }
      lastResults.value[sceneId] = res;
      const failed = res.results.filter((r) => !r.ok || r.superseded);
      if (!failed.length && (!res.ok || res.results.length !== scene.actions.length)) {
        report(sceneId, '执行结果不完整，请核对设备状态');
        notify(sceneName + ' 执行结果不完整，请核对设备状态', 'warning');
      } else if (failed.length) {
        report(sceneId, failed.length + ' 项未完成');
        notify(`${sceneName}：${failed.length} 项失败`, 'warning', {
          items: failed,
        });
      } else {
        report(sceneId, res.results.length + ' 项指令已执行', true);
        notify(`${sceneName} 已执行`, 'success');
      }
      return res;
    } catch (err) {
      if (!current()) return null;
      const message = err instanceof Error ? err.message : '场景执行失败';
      report(sceneId, message);
      notify(`${sceneName} 执行失败：${message}`, 'error');
      return null;
    } finally {
      const next = { ...runningIds.value };
      delete next[sceneId];
      runningIds.value = next;
    }
  }

  function reset(): void {
    review.value = null;
    scenes.value = [];
    loaded.value = false;
    loading.value = false;
    error.value = '';
    runningIds.value = {};
    lastResults.value = {};
    feedback.value = {};
    toastByScene.clear();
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
    feedback,
    sceneById,
    applyScenes,
    fetchScenes,
    createScene,
    updateScene,
    deleteScene,
    reorderScenes,
    localTo, review, confirmReview,
    executeScene,
    reset,
  };
});
