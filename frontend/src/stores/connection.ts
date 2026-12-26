import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { Device, Room } from '@/api/types';
import type { WsConnectionStatus } from '@/api/ws';

export type ConnectionDisplayStatus = 'connected' | 'ha_offline' | 'offline';

export const SNAPSHOT_CACHE_KEY = 'ha_last_snapshot_v1';

export interface CachedSnapshot {
  savedAt: string;
  haConnected: boolean;
  rooms: Room[];
  devices: Record<string, Device>;
}

export const useConnectionStore = defineStore('connection', () => {
  const wsStatus = ref<WsConnectionStatus>('idle');
  const haConnected = ref(true);
  const lastSnapshotAt = ref<string | null>(null);
  const hasLiveSnapshot = ref(false);
  const usingCachedSnapshot = ref(false);
  const awaitingSnapshot = ref(false);
  const controlsBlocked = computed(() => awaitingSnapshot.value || usingCachedSnapshot.value || !haConnected.value);
  const wsReconnects = ref(0);

  const status = computed<ConnectionDisplayStatus>(() => {
    if (wsStatus.value !== 'connected' || awaitingSnapshot.value) return 'offline';
    if (!haConnected.value) return 'ha_offline';
    return 'connected';
  });

  function setWsStatus(next: WsConnectionStatus): void {
    if (next === 'connected' && awaitingSnapshot.value && lastSnapshotAt.value && !usingCachedSnapshot.value) {
      wsReconnects.value += 1;
    }
    if (next !== 'connected') awaitingSnapshot.value = true;
    wsStatus.value = next;
  }

  function setHaConnected(connected: boolean): void {
    haConnected.value = connected;
  }

  function markLiveSnapshot(): void {
    awaitingSnapshot.value = false;
    lastSnapshotAt.value = new Date().toISOString();
    hasLiveSnapshot.value = true;
    usingCachedSnapshot.value = false;
  }

  function saveSnapshotCache(
    devices: Record<string, Device>,
    rooms: Room[],
    connected: boolean,
  ): void {
    try {
      const payload: CachedSnapshot = {
        savedAt: lastSnapshotAt.value ?? new Date().toISOString(),
        haConnected: connected,
        rooms,
        devices,
      };
      window.localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota / storage errors
    }
  }

  function loadSnapshotCache(): CachedSnapshot | null {
    try {
      const raw = window.localStorage.getItem(SNAPSHOT_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CachedSnapshot>;
      if (!parsed || typeof parsed !== 'object' || !parsed.devices || !Array.isArray(parsed.rooms)) {
        return null;
      }
      lastSnapshotAt.value = typeof parsed.savedAt === 'string' ? parsed.savedAt : null;
      haConnected.value = typeof parsed.haConnected === 'boolean' ? parsed.haConnected : true;
      usingCachedSnapshot.value = true;
      return {
        savedAt: lastSnapshotAt.value ?? new Date().toISOString(),
        haConnected: haConnected.value,
        rooms: parsed.rooms,
        devices: parsed.devices,
      };
    } catch {
      return null;
    }
  }

  function clearSnapshotCache(): void {
    try {
      window.localStorage.removeItem(SNAPSHOT_CACHE_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  function reset(): void {
    awaitingSnapshot.value = false;
    wsStatus.value = 'idle';
    haConnected.value = true;
    lastSnapshotAt.value = null;
    hasLiveSnapshot.value = false;
    usingCachedSnapshot.value = false;
    wsReconnects.value = 0;
  }

  return {
    controlsBlocked,
    awaitingSnapshot,
    wsStatus,
    haConnected,
    lastSnapshotAt,
    hasLiveSnapshot,
    usingCachedSnapshot,
    wsReconnects,
    status,
    setWsStatus,
    setHaConnected,
    markLiveSnapshot,
    saveSnapshotCache,
    loadSnapshotCache,
    clearSnapshotCache,
    reset,
  };
});
