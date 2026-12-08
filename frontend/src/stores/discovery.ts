import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  ApiHttpError,
  addDiscoveredDevice,
  getDiscovery,
  ignoreDiscoveryCandidate,
  refreshDiscovery,
  unignoreDiscoveryCandidate,
} from '@/api/http';
import type {
  Device,
  DiscoveryAddPayload,
  DiscoveryCandidate,
  DiscoveryIgnored,
  DiscoveryResponse,
  WsDiscoveryMessage,
} from '@/api/types';
import { countPrimaryCandidates } from '@/utils/discovery';

export const useDiscoveryStore = defineStore('discovery', () => {
  const isAdmin = ref(false);
  const disabled = ref(false);
  const count = ref(0);
  const total = ref(0);
  const candidates = ref<DiscoveryCandidate[]>([]);
  const ignored = ref<DiscoveryIgnored[]>([]);
  const lastScanAt = ref<string | null>(null);
  const scanMode = ref<'event' | 'poll'>('event');
  const scanError = ref<string | null>(null);
  const loading = ref(false);
  const refreshing = ref(false);
  const loaded = ref(false);
  const fetchError = ref('');

  function applyResponse(data: DiscoveryResponse): void {
    isAdmin.value = true;
    disabled.value = false;
    candidates.value = data.candidates;
    count.value = countPrimaryCandidates(data.candidates);
    total.value = data.candidates.length;
    ignored.value = data.ignored;
    lastScanAt.value = data.last_scan_at;
    scanMode.value = data.scan_mode;
    scanError.value = data.scan_error;
    loaded.value = true;
    fetchError.value = '';
  }

  function applyWsSnapshot(
    payload?: { count: number; total?: number; candidates: DiscoveryCandidate[] },
  ): void {
    if (!payload) {
      isAdmin.value = false;
      count.value = 0;
      total.value = 0;
      candidates.value = [];
      return;
    }
    isAdmin.value = true;
    candidates.value = payload.candidates;
    count.value = payload.count;
    total.value = payload.total ?? payload.candidates.length;
  }

  function applyWsUpdate(msg: WsDiscoveryMessage): void {
    isAdmin.value = true;
    candidates.value = msg.candidates;
    count.value = msg.count;
    total.value = msg.total ?? msg.candidates.length;
  }

  function handleAdminOrDisabledError(err: unknown): boolean {
    if (!(err instanceof ApiHttpError)) return false;
    if (err.status === 503 && err.code === 'discovery_disabled') {
      disabled.value = true;
      count.value = 0;
      total.value = 0;
      candidates.value = [];
      ignored.value = [];
      loaded.value = true;
      return true;
    }
    if (err.status === 403) {
      isAdmin.value = false;
      count.value = 0;
      total.value = 0;
      candidates.value = [];
      ignored.value = [];
      loaded.value = true;
      return true;
    }
    return false;
  }

  async function fetchDiscovery(): Promise<DiscoveryResponse | null> {
    loading.value = true;
    fetchError.value = '';
    try {
      const data = await getDiscovery();
      applyResponse(data);
      return data;
    } catch (err) {
      if (handleAdminOrDisabledError(err)) return null;
      fetchError.value = err instanceof Error ? err.message : '加载新设备列表失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function refresh(): Promise<DiscoveryResponse | null> {
    refreshing.value = true;
    fetchError.value = '';
    try {
      const data = await refreshDiscovery();
      applyResponse(data);
      return data;
    } catch (err) {
      if (handleAdminOrDisabledError(err)) return null;
      fetchError.value = err instanceof Error ? err.message : '重新扫描失败';
      throw err;
    } finally {
      refreshing.value = false;
    }
  }

  async function addCandidate(entityId: string, body: DiscoveryAddPayload): Promise<Device> {
    try {
      const created = await addDiscoveredDevice(entityId, body);
      candidates.value = candidates.value.filter((c) => c.entity_id !== entityId);
      count.value = countPrimaryCandidates(candidates.value);
      total.value = candidates.value.length;
      return created;
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 404) {
        void fetchDiscovery().catch(() => {});
      } else {
        handleAdminOrDisabledError(err);
      }
      throw err;
    }
  }

  async function ignoreCandidate(entityId: string): Promise<DiscoveryResponse | null> {
    try {
      const data = await ignoreDiscoveryCandidate(entityId);
      applyResponse(data);
      return data;
    } catch (err) {
      if (handleAdminOrDisabledError(err)) return null;
      throw err;
    }
  }

  async function ignoreMany(entityIds: string[]): Promise<number> {
    let ignoredCount = 0;
    for (const id of entityIds) {
      try {
        const res = await ignoreDiscoveryCandidate(id);
        applyResponse(res);
        ignoredCount += 1;
      } catch (err) {
        if (handleAdminOrDisabledError(err)) return ignoredCount;
        throw err;
      }
    }
    return ignoredCount;
  }

  async function unignoreCandidate(entityId: string): Promise<DiscoveryResponse | null> {
    try {
      const data = await unignoreDiscoveryCandidate(entityId);
      applyResponse(data);
      return data;
    } catch (err) {
      if (handleAdminOrDisabledError(err)) return null;
      throw err;
    }
  }

  function reset(): void {
    isAdmin.value = false;
    disabled.value = false;
    count.value = 0;
    total.value = 0;
    candidates.value = [];
    ignored.value = [];
    lastScanAt.value = null;
    scanMode.value = 'event';
    scanError.value = null;
    loading.value = false;
    refreshing.value = false;
    loaded.value = false;
    fetchError.value = '';
  }

  return {
    isAdmin,
    disabled,
    count,
    total,
    candidates,
    ignored,
    lastScanAt,
    scanMode,
    scanError,
    loading,
    refreshing,
    loaded,
    fetchError,
    applyWsSnapshot,
    applyWsUpdate,
    fetchDiscovery,
    refresh,
    addCandidate,
    ignoreCandidate,
    ignoreMany,
    unignoreCandidate,
    reset,
  };
});
