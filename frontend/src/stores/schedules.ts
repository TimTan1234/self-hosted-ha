import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  createSchedule as apiCreateSchedule,
  deleteSchedule as apiDeleteSchedule,
  runSchedule as apiRunSchedule,
  updateSchedule as apiUpdateSchedule,
  getSchedules,
} from '@/api/http';
import type {
  ScheduleRunResponse,
  ScheduleUpsertPayload,
  WeeklySchedule,
} from '@/api/types';
import { useConnectionStore } from './connection';
import { useUiStore } from './ui';

export const useSchedulesStore = defineStore('schedules', () => {
  const schedules = ref<WeeklySchedule[]>([]);
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const toggling = ref<Record<string, boolean>>({});
  const running = ref<Record<string, boolean>>({});

  function scheduleById(id: string): WeeklySchedule | undefined {
    return schedules.value.find((s) => s.id === id);
  }

  function displayName(id: string): string {
    return scheduleById(id)?.name ?? id;
  }

  function schedulesForDevice(alias: string): WeeklySchedule[] {
    return schedules.value.filter((s) => {
      const atMatches = 'device' in s.then && s.then.device === alias;
      const untilMatches =
        s.until !== null && 'device' in s.until.then && s.until.then.device === alias;
      return atMatches || untilMatches;
    });
  }

  function applySchedules(list: WeeklySchedule[]): void {
    schedules.value = Array.isArray(list) ? list : [];
    loaded.value = true;
    error.value = null;
  }

  function upsertSchedule(updated: WeeklySchedule): void {
    const idx = schedules.value.findIndex((s) => s.id === updated.id);
    if (idx === -1) {
      schedules.value = [...schedules.value, updated];
    } else {
      const next = [...schedules.value];
      next[idx] = updated;
      schedules.value = next;
    }
    loaded.value = true;
  }

  async function fetchSchedules(): Promise<WeeklySchedule[]> {
    loading.value = true;
    error.value = null;
    try {
      const list = await getSchedules();
      applySchedules(list);
      return schedules.value;
    } catch (err) {
      error.value = err instanceof Error ? err.message : '加载每周定时失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function createSchedule(body: ScheduleUpsertPayload): Promise<WeeklySchedule> {
    const created = await apiCreateSchedule(body);
    upsertSchedule(created);
    useUiStore().pushToast('定时已创建', 'success');
    return created;
  }

  async function updateSchedule(
    id: string,
    body: ScheduleUpsertPayload,
  ): Promise<WeeklySchedule> {
    const updated = await apiUpdateSchedule(id, body);
    upsertSchedule(updated);
    useUiStore().pushToast('定时已保存', 'success');
    return updated;
  }

  async function toggleEnabled(
    schedule: WeeklySchedule,
    enabled: boolean,
  ): Promise<boolean> {
    const ui = useUiStore();
    if (toggling.value[schedule.id]) return false;
    toggling.value = { ...toggling.value, [schedule.id]: true };
    try {
      const updated = await apiUpdateSchedule(schedule.id, {
        name: schedule.name,
        enabled,
        days: [...schedule.days],
        at: schedule.at,
        then: schedule.then,
        until: schedule.until,
      });
      upsertSchedule(updated);
      ui.pushToast(`${schedule.name} 已${enabled ? '启用' : '禁用'}`, 'success');
      return true;
    } catch (err) {
      ui.pushToast(err instanceof Error ? err.message : '更新定时状态失败', 'error');
      return false;
    } finally {
      const next = { ...toggling.value };
      delete next[schedule.id];
      toggling.value = next;
    }
  }

  async function deleteSchedule(id: string): Promise<void> {
    await apiDeleteSchedule(id);
    schedules.value = schedules.value.filter((s) => s.id !== id);
    useUiStore().pushToast('定时已删除', 'success');
  }

  async function runNow(id: string): Promise<ScheduleRunResponse | null> {
    const ui = useUiStore();
    if (useConnectionStore().controlsBlocked || running.value[id]) return null;
    running.value = { ...running.value, [id]: true };
    const name = displayName(id);
    try {
      const res = await apiRunSchedule(id);
      if (res.ok) {
        ui.pushToast(`已执行定时：${name}`, 'success');
      } else {
        ui.pushToast(
          `执行失败：${name}${res.error ? `（${res.error}）` : ''}`,
          'error',
        );
      }
      return res;
    } catch (err) {
      ui.pushToast(err instanceof Error ? err.message : '执行定时失败', 'error');
      return null;
    } finally {
      const next = { ...running.value };
      delete next[id];
      running.value = next;
    }
  }

  function reset(): void {
    schedules.value = [];
    loaded.value = false;
    loading.value = false;
    error.value = null;
    toggling.value = {};
    running.value = {};
  }

  return {
    schedules,
    loaded,
    loading,
    error,
    toggling,
    running,
    scheduleById,
    displayName,
    schedulesForDevice,
    applySchedules,
    fetchSchedules,
    createSchedule,
    updateSchedule,
    toggleEnabled,
    deleteSchedule,
    runNow,
    reset,
  };
});
