import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  apiFetch,
  createSchedule as apiCreateSchedule,
  deleteSchedule as apiDeleteSchedule,
  runSchedule as apiRunSchedule,
  updateSchedule as apiUpdateSchedule,
  getSchedules,
} from '@/api/http';
import type {
  Countdown,
  ScheduleRunResponse,
  ScheduleRunScope,
  ScheduleTarget,
  ScheduleUpsertPayload,
  WeeklySchedule,
} from '@/api/types';
import { useConnectionStore } from './connection';
import { useDevicesStore } from './devices';
import { failureDetail, failureLabel } from '@/utils/actionResult';
import { useScenesStore } from './scenes';
import { useUiStore } from './ui';

export const useSchedulesStore = defineStore('schedules', () => {
  const schedules = ref<WeeklySchedule[]>([]);
  const countdowns = ref<Countdown[]>([]);
  const supportsCountdowns = ref(false);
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

  function targetsDevice(target: ScheduleTarget | undefined, alias: string): boolean {
    if (!target) return false;
    if ('device' in target) return target.device === alias;
    return !!useScenesStore().sceneById(target.scene)?.actions.some(action => action.device === alias);
  }

  function schedulesForDevice(alias: string): WeeklySchedule[] {
    return schedules.value.filter(s => targetsDevice(s.then, alias) || targetsDevice(s.until?.then, alias));
  }

  function nextForDevice(schedule: WeeklySchedule, alias?: string): string | null {
    if (!alias || !schedule.until || !schedule.next_phases) return schedule.next_run;
    if (!targetsDevice(schedule.then, alias)) return schedule.next_phases.until ?? null;
    if (!targetsDevice(schedule.until.then, alias)) return schedule.next_phases.at ?? null;
    return schedule.next_run;
  }

  function applyCountdowns(list?: Countdown[]): void {
    supportsCountdowns.value = Array.isArray(list);
    countdowns.value = list ?? [];
  }

  function countdownFor(alias: string) {
    return countdowns.value.find(item => item.device === alias);
  }

  async function setCountdown(alias: string, minutes: number, previous?: Countdown, extend = false): Promise<void> {
    const before = countdowns.value;
    const updated = await apiFetch<Countdown>('/api/countdowns/' + encodeURIComponent(alias), {
      method: 'PUT', body: { minutes, expected: previous?.id ?? null, extend },
    });
    // A live snapshot may already have advanced past this HTTP reply.
    if (countdowns.value === before) {
      countdowns.value = [...before.filter(c => c.device !== alias), updated];
    }
  }

  async function removeCountdown(item: Countdown): Promise<void> {
    await apiFetch('/api/countdowns/' + encodeURIComponent(item.device), {
      method: 'DELETE', version: item.id,
    });
    countdowns.value = countdowns.value.filter(c => c.id !== item.id);
  }

  async function changeSkip(schedule: WeeklySchedule, due: string): Promise<void> {
    const updated = await apiFetch<WeeklySchedule>('/api/schedules/' + encodeURIComponent(schedule.id) + '/skip', {
      method: 'PUT', body: { version: schedule.version, skip: !schedule.skip, due },
    });
    if (scheduleById(schedule.id) === schedule) upsertSchedule(updated);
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
    const before = schedules.value;
    try {
      const list = await getSchedules();
      if (schedules.value === before) applySchedules(list);
      return schedules.value;
    } catch (err) {
      if (schedules.value !== before && loaded.value) return schedules.value;
      error.value = err instanceof Error ? err.message : '加载每周定时失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function createSchedule(body: ScheduleUpsertPayload): Promise<WeeklySchedule> {
    const before = schedules.value;
    const created = await apiCreateSchedule(body);
    if (schedules.value === before) upsertSchedule(created);
    useUiStore().pushToast('定时已创建', 'success');
    return created;
  }

  async function updateSchedule(
    id: string,
    body: ScheduleUpsertPayload,
    version?: string,
  ): Promise<WeeklySchedule> {
    const previous = scheduleById(id);
    const updated = await apiUpdateSchedule(id, body, version);
    if (scheduleById(id) === previous) upsertSchedule(updated);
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
      const updated = await apiFetch<WeeklySchedule>(`/api/schedules/${encodeURIComponent(schedule.id)}/enabled`, {
        method: 'PUT', body: { enabled },
      });
      if (scheduleById(schedule.id) === schedule) upsertSchedule(updated);
      ui.pushToast(`${updated.name} 已${enabled ? '启用' : '暂停'}`, 'success');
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

  async function deleteSchedule(id: string, version?: string): Promise<void> {
    const previous = scheduleById(id);
    await apiDeleteSchedule(id, version);
    if (scheduleById(id) === previous) schedules.value = schedules.value.filter((s) => s.id !== id);
    useUiStore().pushToast('定时已删除', 'success');
  }

  async function runNow(id: string, version?: string, scope?: ScheduleRunScope): Promise<ScheduleRunResponse | null> {
    const ui = useUiStore();
    if (useConnectionStore().controlsBlocked || running.value[id]) return null;
    running.value = { ...running.value, [id]: true };
    const name = displayName(id);
    try {
      const res = await apiRunSchedule(id, version, scope);
      if (res.ok) {
        ui.pushToast(`已执行定时：${name}`, 'success');
      } else {
        const label = failureLabel(res.error);
        ui.pushToast(
          name + ' ' + label + ' · ' + failureDetail(res.error, useDevicesStore().byAlias),
          label === '失败' ? 'error' : 'warning',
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

  async function acknowledge(id: string, phase: string, due: string): Promise<void> {
    await apiFetch(`/api/schedules/${encodeURIComponent(id)}/acknowledge`, {
      method: 'POST', body: { phase, due },
    });
    const schedule = scheduleById(id);
    if (schedule?.missed && (phase === 'at' || phase === 'until') && schedule.missed[phase] === due) {
      delete schedule.missed[phase];
      if (schedule.missed_targets) delete schedule.missed_targets[phase];
    }
  }

  function reset(): void {
    schedules.value = [];
    applyCountdowns();
    loaded.value = false;
    loading.value = false;
    error.value = null;
    toggling.value = {};
    running.value = {};
  }

  return {
    acknowledge,
    applyCountdowns, countdowns, supportsCountdowns, countdownFor, setCountdown, removeCountdown,
    changeSkip, targetsDevice,
    schedules,
    loaded,
    loading,
    error,
    toggling,
    running,
    scheduleById,
    displayName,
    schedulesForDevice,
    nextForDevice,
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
