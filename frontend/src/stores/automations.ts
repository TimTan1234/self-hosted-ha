import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  disableAutomation,
  enableAutomation,
  getAutomations,
  runAutomation,
} from '@/api/http';
import type { AutomationRule, AutomationRunResponse, WsAutomationMessage } from '@/api/types';
import { useConnectionStore } from './connection';
import { useUiStore } from './ui';

export const useAutomationsStore = defineStore('automations', () => {
  const rules = ref<AutomationRule[]>([]);
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const toggling = ref<Record<string, boolean>>({});
  const running = ref<Record<string, boolean>>({});

  function ruleByName(name: string): AutomationRule | undefined {
    return rules.value.find((r) => r.name === name);
  }

  function displayName(name: string): string {
    const found = ruleByName(name);
    const desc = found?.description?.trim();
    return desc || name;
  }

  function upsertRule(updated: AutomationRule): void {
    const idx = rules.value.findIndex((r) => r.name === updated.name);
    if (idx === -1) {
      rules.value = [...rules.value, updated];
    } else {
      const next = [...rules.value];
      next[idx] = updated;
      rules.value = next;
    }
  }

  async function fetchAutomations(): Promise<AutomationRule[]> {
    loading.value = true;
    error.value = null;
    try {
      const list = await getAutomations();
      rules.value = list;
      loaded.value = true;
      return list;
    } catch (err) {
      error.value = err instanceof Error ? err.message : '加载自动化规则失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function setEnabled(name: string, enabled: boolean): Promise<boolean> {
    const ui = useUiStore();
    if (toggling.value[name]) return false;
    toggling.value = { ...toggling.value, [name]: true };
    try {
      const updated = enabled ? await enableAutomation(name) : await disableAutomation(name);
      upsertRule(updated);
      ui.pushToast(
        `${displayName(name)} 已${enabled ? '启用' : '禁用'}`,
        'success',
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新自动化状态失败';
      ui.pushToast(msg, 'error');
      return false;
    } finally {
      const next = { ...toggling.value };
      delete next[name];
      toggling.value = next;
    }
  }

  async function runNow(name: string): Promise<AutomationRunResponse | null> {
    const ui = useUiStore();
    if (useConnectionStore().controlsBlocked || running.value[name]) return null;
    running.value = { ...running.value, [name]: true };
    try {
      const res = await runAutomation(name);
      if (res.ok) {
        ui.pushToast(`已运行：${displayName(name)}`, 'success');
      } else {
        ui.pushToast(
          `运行失败：${displayName(name)}${res.error ? `（${res.error}）` : ''}`,
          'error',
        );
      }
      void fetchAutomations().catch(() => {});
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '手动运行失败';
      ui.pushToast(msg, 'error');
      void fetchAutomations().catch(() => {});
      return null;
    } finally {
      const next = { ...running.value };
      delete next[name];
      running.value = next;
    }
  }

  function applyWsEvent(msg: WsAutomationMessage): void {
    const ruleName = typeof msg.rule === 'string' ? msg.rule : '';
    if (!ruleName) return;
    const existing = ruleByName(ruleName);
    if (!existing) {
      if (loaded.value) {
        void fetchAutomations().catch(() => {});
      }
      return;
    }
    const enabled = typeof msg.enabled === 'boolean' ? msg.enabled : existing.enabled;
    const nextRun = !enabled ? null : msg.next_run === undefined ? existing.next_run : msg.next_run;
    if (msg.change === 'enabled') {
      upsertRule({
        ...existing,
        enabled,
        next_run: nextRun,
      });
      return;
    }
    const updated: AutomationRule = {
      ...existing,
      last_run:
        typeof msg.last_run === 'string'
          ? msg.last_run
          : existing.last_run,
      last_result:
        typeof msg.ok === 'boolean'
          ? msg.ok
            ? 'ok'
            : 'error'
          : existing.last_result,
      last_error:
        msg.ok === true
          ? null
          : typeof msg.error === 'string'
            ? msg.error
            : existing.last_error,
      last_duration_ms:
        typeof msg.duration_ms === 'number'
          ? msg.duration_ms
          : existing.last_duration_ms,
      run_count:
        typeof msg.run_count === 'number' ? msg.run_count : existing.run_count,
      enabled,
      next_run: nextRun,
    };
    upsertRule(updated);
  }

  function reset(): void {
    rules.value = [];
    loaded.value = false;
    loading.value = false;
    error.value = null;
    toggling.value = {};
    running.value = {};
  }

  return {
    rules,
    loaded,
    loading,
    error,
    toggling,
    running,
    ruleByName,
    displayName,
    fetchAutomations,
    setEnabled,
    runNow,
    applyWsEvent,
    reset,
  };
});
