import { clearToken, notifyUnauthorized } from './auth';
import type { WsServerMessage } from './types';
import { HomeWsClient } from './ws';
import { useActivityStore } from '@/stores/activity';
import { useAssistantStore } from '@/stores/assistant';
import { useAutomationsStore } from '@/stores/automations';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useKioskStore } from '@/stores/kiosk';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';

let wsClient: HomeWsClient | null = null;
let sessionStartedToken: string | null = null;
let cacheSaveTimer: ReturnType<typeof setTimeout> | null = null;
let deferredFetchTimer: ReturnType<typeof setTimeout> | null = null;
let activityFetchTimer: ReturnType<typeof setTimeout> | null = null;

function clearDeferredFetchTimer(): void {
  if (deferredFetchTimer !== null) {
    clearTimeout(deferredFetchTimer);
    deferredFetchTimer = null;
  }
}

function clearActivityFetchTimer(): void {
  if (activityFetchTimer !== null) {
    clearTimeout(activityFetchTimer);
    activityFetchTimer = null;
  }
}

function clearCacheSaveTimer(): void {
  if (cacheSaveTimer !== null) {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = null;
  }
}

function scheduleSnapshotCacheSave(): void {
  const connection = useConnectionStore();
  if (connection.awaitingSnapshot || connection.usingCachedSnapshot) return;
  connection.lastSnapshotAt = new Date().toISOString();
  if (cacheSaveTimer !== null) return;
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    const rooms = useRoomsStore();
    const devices = useDevicesStore();
    if (!connection.awaitingSnapshot && !connection.usingCachedSnapshot) {
      connection.saveSnapshotCache(devices.confirmedSnapshot(), rooms.rooms, connection.haConnected);
    }
  }, 250);
}

export function handleWsMessage(message: WsServerMessage): void {
  const connection = useConnectionStore();
  const rooms = useRoomsStore();
  const devices = useDevicesStore();
  const discovery = useDiscoveryStore();
  const scenes = useScenesStore();
  const schedules = useSchedulesStore();
  const activity = useActivityStore();
  const assistant = useAssistantStore();
  const automations = useAutomationsStore();
  const kiosk = useKioskStore();

  switch (message.type) {
    case 'snapshot': {
      clearCacheSaveTimer();
      connection.setHaConnected(message.ha_connected);
      rooms.setRooms(message.rooms);
      devices.applySnapshot(message.devices);
      connection.markLiveSnapshot();
      discovery.applyWsSnapshot(message.discovery);
      scheduleSnapshotCacheSave();
      if (message.kiosk_layouts && typeof message.kiosk_layouts === 'object') {
        kiosk.applySnapshotLayouts(message.kiosk_layouts);
      }
      if (Array.isArray(message.scenes)) {
        scenes.applyScenes(message.scenes);
      } else if (!scenes.loading && scenes.scenes.length === 0) {
        void scenes.fetchScenes().catch(() => {});
      }
      schedules.applyCountdowns(message.countdowns);
      if (Array.isArray(message.schedules)) {
        schedules.applySchedules(message.schedules);
      }
      if (automations.loaded && !automations.loading) {
        void automations.fetchAutomations().catch(() => {});
      }
      if (!assistant.statusLoading && (!assistant.statusLoaded || connection.wsReconnects > 0)) {
        void assistant.fetchStatus().catch(() => {});
      } else if (assistant.enabled) {
        void assistant.fetchPending().catch(() => {});
      }
      break;
    }
    case 'device_update': {
      if (!(message.alias in devices.byAlias)) {
        break;
      }
      const prevRoom = devices.byAlias[message.alias]?.room;
      devices.applyDeviceUpdate(message.alias, message.state);
      scheduleSnapshotCacheSave();
      if (prevRoom !== undefined && prevRoom !== message.state.room) {
        kiosk.handleDeviceRoomChanged(prevRoom, message.state.room);
      }
      break;
    }
    case 'device_added': {
      devices.applyDeviceAdded(message.alias, message.state);
      scheduleSnapshotCacheSave();
      break;
    }
    case 'device_removed': {
      devices.applyDeviceRemoved(message.alias);
      scheduleSnapshotCacheSave();
      break;
    }
    case 'discovery': {
      discovery.applyWsUpdate(message);
      break;
    }
    case 'connection': {
      connection.setHaConnected(message.ha_connected);
      devices.handleConnectionChange(message.ha_connected);
      break;
    }
    case 'activity': {
      activity.prependItem(message.item);
      break;
    }
    case 'kiosk': {
      kiosk.applyWsLayout(message.room, message.layout);
      break;
    }
    case 'scenes': {
      scenes.applyScenes(message.scenes);
      break;
    }
    case 'countdowns': {
      schedules.applyCountdowns(message.countdowns);
      break;
    }
    case 'schedules': {
      schedules.applySchedules(message.schedules);
      break;
    }
    case 'automation': {
      automations.applyWsEvent(message);
      break;
    }
    case 'assistant_pending': {
      assistant.applyPendingWsEvent(message);
      break;
    }
    case 'assistant_suggestions': {
      assistant.applySuggestionsWsEvent();
      break;
    }
    case 'assistant.wake': {
      void assistant.handleWakeEvent(message);
      break;
    }
    case 'action_result': {
      devices.handleActionResult(message);
      break;
    }
    default:
      break;
  }
}

export function hydrateOfflineSnapshot(): boolean {
  const connection = useConnectionStore();
  const rooms = useRoomsStore();
  const devices = useDevicesStore();

  if (Object.keys(devices.byAlias).length > 0) return true;

  const cached = connection.loadSnapshotCache();
  if (!cached) return false;
  rooms.setRooms(cached.rooms);
  devices.applySnapshot(cached.devices);
  return true;
}

export function reconnectSession(): void {
  wsClient?.reconnect();
}

export function startSession(token: string): void {
  const trimmed = token.trim();
  if (!trimmed) return;
  if (sessionStartedToken === trimmed && wsClient) return;

  stopSession({ keepSnapshotCache: true });
  sessionStartedToken = trimmed;

  const connection = useConnectionStore();
  const devices = useDevicesStore();
  const scenes = useScenesStore();
  const activity = useActivityStore();
  const assistant = useAssistantStore();
  const ui = useUiStore();

  assistant.beginWakeSession(trimmed);
  hydrateOfflineSnapshot();

  wsClient = new HomeWsClient({
    snapshotTimeoutMs: 12_000,
    onStatus: (status) => {
      connection.setWsStatus(status);
      if (status === 'disconnected') devices.handleConnectionChange(false, true);
    },
    onMessage: handleWsMessage,
    onAuthFailed: () => {
      clearToken();
      stopSession();
      ui.pushToast('访问令牌无效或已过期，请重新登录', 'error');
      notifyUnauthorized();
    },
  });

  devices.setActionSender((alias, action, params) =>
    wsClient ? wsClient.sendAction(alias, action, params) : null,
  );

  wsClient.connect(trimmed);
  clearDeferredFetchTimer();
  clearActivityFetchTimer();
  deferredFetchTimer = setTimeout(() => {
    deferredFetchTimer = null;
    if (!sessionStartedToken) return;
    if (!scenes.loaded && !scenes.loading && scenes.scenes.length === 0) {
      void scenes.fetchScenes().catch(() => {});
    }
    if (!assistant.statusLoaded && !assistant.statusLoading) {
      void assistant.fetchStatus().catch(() => {});
    }
  }, 50);
  activityFetchTimer = setTimeout(() => {
    activityFetchTimer = null;
    if (!sessionStartedToken) return;
    if (!activity.loading && !activity.loaded && !activity.error) {
      void activity.fetchActivity(50).catch(() => {});
    }
  }, 1000);
}

export function stopSession(options: { keepSnapshotCache?: boolean } = {}): void {
  sessionStartedToken = null;
  clearCacheSaveTimer();
  clearDeferredFetchTimer();
  clearActivityFetchTimer();
  if (wsClient) {
    wsClient.disconnect();
    wsClient = null;
  }

  const connection = useConnectionStore();
  const rooms = useRoomsStore();
  const devices = useDevicesStore();
  const discovery = useDiscoveryStore();
  const scenes = useScenesStore();
  const schedules = useSchedulesStore();
  const activity = useActivityStore();
  const assistant = useAssistantStore();
  const automations = useAutomationsStore();
  const kiosk = useKioskStore();

  devices.setActionSender(null);
  devices.reset();
  discovery.reset();
  rooms.clear();
  scenes.reset();
  schedules.reset();
  activity.reset();
  assistant.reset();
  automations.reset();
  kiosk.reset();
  connection.reset();

  if (!options.keepSnapshotCache) {
    connection.clearSnapshotCache();
  }
}
