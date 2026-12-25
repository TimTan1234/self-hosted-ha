import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { mergeAdjustments } from '@/utils/activity';
import { getActivity } from '@/api/http';
import type { ActivityItem } from '@/api/types';
import { useUiStore } from './ui';

export const MAX_ACTIVITY_ITEMS = 200;
export const HISTORY_LIMIT = 1000;

export interface ActivityGroup {
  dateKey: string;
  label: string;
  items: ActivityItem[];
}

function toLocalDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDayLabel(ts: string, now: Date = new Date()): string {
  const parsed = new Date(ts);
  if (Number.isNaN(parsed.getTime())) return '未知日期';
  const todayKey = toLocalDayKey(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = toLocalDayKey(yesterday);
  const itemKey = toLocalDayKey(parsed);
  if (itemKey === todayKey) return '今天';
  if (itemKey === yesterdayKey) return '昨天';
  return `${parsed.getMonth() + 1}月${parsed.getDate()}日 周${"日一二三四五六"[parsed.getDay()]}`;
}

export const useActivityStore = defineStore('activity', () => {
  const items = ref<ActivityItem[]>([]);
  const loading = ref(false);
  const error = ref('');
  const loaded = ref(false);
  let request = 0;
  const historyRequested = ref(false);

  const groupedByDate = computed<ActivityGroup[]>(() => {
    const groups: ActivityGroup[] = [];
    const byKey = new Map<string, ActivityGroup>();
    const now = new Date();

    for (const entry of mergeAdjustments(items.value)) {
      const parsed = new Date(entry.ts);
      const dateKey = Number.isNaN(parsed.getTime()) ? 'unknown' : toLocalDayKey(parsed);
      let group = byKey.get(dateKey);
      if (!group) {
        group = {
          dateKey,
          label: formatDayLabel(entry.ts, now),
          items: [],
        };
        byKey.set(dateKey, group);
        groups.push(group);
      }
      group.items.push(entry);
    }

    return groups;
  });

  function syncTokenFromItems(list: ActivityItem[]): void {
    const ui = useUiStore();
    if (ui.tokenName) return;
    for (const item of list) {
      if (item.source.startsWith('user:')) {
        ui.extractTokenNameFromSource(item.source);
        if (ui.tokenName) break;
      }
    }
  }

  async function fetchActivity(limit = 50): Promise<ActivityItem[]> {
    historyRequested.value = limit === HISTORY_LIMIT;
    const token = ++request;
    const before = new Set(items.value.map(item => item.id));
    loading.value = true;
    error.value = '';
    try {
      const data = await getActivity(limit);
      if (token !== request) return items.value;
      // A snapshot can be older than the live events received while it was loading.
      const live = items.value.filter(item => !before.has(item.id));
      const seen = new Set(live.map(item => item.id));
      for (const item of Array.isArray(data) ? data : []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        live.push(item);
      }
      items.value = live.slice(0, HISTORY_LIMIT);
      loaded.value = true;
      syncTokenFromItems(items.value);
      return items.value;
    } catch (err) {
      if (token !== request) return items.value;
      error.value = err instanceof Error ? err.message : '加载动态失败';
      throw err;
    } finally {
      if (token === request) loading.value = false;
    }
  }

  function prependItem(item: ActivityItem): void {
    useUiStore().extractTokenNameFromSource(item.source);
    // Keep a loaded history page intact while bounding a push-only session.
    items.value = [item, ...items.value.filter((x) => x.id !== item.id)].slice(
      0,
      Math.max(MAX_ACTIVITY_ITEMS, items.value.length),
    );
  }

  function reset(): void {
    request++;
    historyRequested.value = false;
    loaded.value = false;
    items.value = [];
    loading.value = false;
    error.value = '';
  }

  return {
    items,
    loading,
    error,
    groupedByDate,
    historyRequested,
    loaded,
    fetchActivity,
    prependItem,
    reset,
  };
});
