import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  moveDeviceRoom as apiMoveDeviceRoom,
  removeDevice as apiRemoveDevice,
  renameDevice as apiRenameDevice,
  saveSharedFavorites as apiSaveSharedFavorites,
  preparePowerOff,
  runDeviceAction,
  setDeviceDisplay as apiSetDeviceDisplay,
  setDeviceFavorite as apiSetDeviceFavorite,
  setFilterReminder as apiSetFilterReminder,
} from '@/api/http';
import {
  formatErrorMessage,
  type ActionResult,
  type ClimateDevice,
  type CoverDevice,
  type Device,
  type DisplayAs,
  type EVChargerDevice,
  type FanDevice,
  type LightDevice,
  type MediaPlayerDevice,
  type SwitchDevice,
  type VehicleDevice,
  type WsActionResultMessage,
} from '@/api/types';
import { useConnectionStore } from './connection';
import { useUiStore, type ToastVariant } from './ui';

export const ACTION_TIMEOUT_MS = 5000;
export const SETTLE_TIMEOUT_MS = 2000;
export const ERROR_FLASH_MS = 1800;

export type ActionSender = (
  alias: string,
  action: string,
  params: Record<string, unknown>,
) => string | null;

export type RestActionExecutor = (
  alias: string,
  action: string,
  params: Record<string, unknown>,
  powerTicket?: string,
) => Promise<ActionResult>;

export interface DeviceRuntime {
  pending: boolean;
  errorFlash: boolean;
  requestId: string | null;
  snapshotBefore: Device | null;
  actionOkReceived: boolean;
  deviceUpdateReceived: boolean;
  /** The device cannot report the result, so a successful receipt ends the action. */
  sendOnly?: boolean;
}

interface DeviceTimers {
  timeoutTimer?: ReturnType<typeof setTimeout>;
  settleTimer?: ReturnType<typeof setTimeout>;
  flashTimer?: ReturnType<typeof setTimeout>;
}

interface DragState {
  active: boolean;
  bufferedUpdate: Device | null;
}

let restSeq = 0;

function cloneDevice<T extends Device>(device: T): T {
  return JSON.parse(JSON.stringify(device)) as T;
}

export function applyOptimisticPatch(
  device: Device,
  action: string,
  params: Record<string, unknown> = {},
): Device {
  const next = cloneDevice(device);

  switch (next.type) {
    case 'switch': {
      const s = next as SwitchDevice;
      if (action === 'turn_on') s.on = true;
      else if (action === 'turn_off') s.on = false;
      else if (action === 'toggle') s.on = !s.on;
      return s;
    }
    case 'light': {
      const l = next as LightDevice;
      if (action === 'turn_on') {
        l.on = true;
        if (typeof params.brightness === 'number') l.brightness = params.brightness;
        if (typeof params.color_temp_k === 'number') l.color_temp_k = params.color_temp_k;
        if (Array.isArray(params.rgb) && params.rgb.length === 3) {
          l.rgb = [Number(params.rgb[0]), Number(params.rgb[1]), Number(params.rgb[2])];
        }
      } else if (action === 'turn_off') {
        l.on = false;
        l.brightness = null;
      } else if (action === 'toggle') {
        if (l.on) {
          l.on = false;
          l.brightness = null;
        } else {
          l.on = true;
        }
      } else if (action === 'set_brightness' && typeof params.brightness === 'number') {
        if (params.brightness <= 0) {
          l.on = false;
          l.brightness = null;
        } else {
          l.on = true;
          l.brightness = params.brightness;
        }
      } else if (action === 'set_color_temp' && typeof params.color_temp_k === 'number') {
        l.on = true;
        l.color_temp_k = params.color_temp_k;
        l.rgb = null;
      }
      return l;
    }
    case 'climate': {
      const c = next as ClimateDevice;
      if (action === 'set_mode' && typeof params.mode === 'string') {
        c.mode = params.mode;
        if (params.mode === 'off') {
          c.hvac_action = 'off';
        }
      } else if (action === 'set_target_temp' && typeof params.temperature === 'number') {
        c.target_temp = params.temperature;
      } else if (action === 'set_target_temp_range') {
        if (typeof params.target_temp_low === 'number') c.target_temp_low = params.target_temp_low;
        if (typeof params.target_temp_high === 'number') {
          c.target_temp_high = params.target_temp_high;
        }
      } else if (action === 'set_fan_mode' && typeof params.fan_mode === 'string') {
        c.fan_mode = params.fan_mode;
      }
      return c;
    }
    case 'cover': {
      const cov = next as CoverDevice;
      if (action === 'open') {
        cov.moving = true;
        cov.state = 'opening';
      } else if (action === 'close') {
        cov.moving = true;
        cov.state = 'closing';
      } else if (action === 'stop') {
        cov.moving = false;
      } else if (action === 'set_position' && typeof params.position === 'number') {
        cov.position = params.position;
      }
      return cov;
    }
    case 'fan': {
      const f = next as FanDevice;
      if (action === 'turn_on') {
        f.on = true;
        if (typeof params.percentage === 'number') f.percentage = params.percentage;
        if (typeof params.preset_mode === 'string') f.preset_mode = params.preset_mode;
      } else if (action === 'turn_off') {
        f.on = false;
      } else if (action === 'toggle') {
        f.on = !f.on;
      } else if (action === 'set_percentage' && typeof params.percentage === 'number') {
        f.on = params.percentage > 0;
        f.percentage = params.percentage;
      } else if (action === 'set_preset_mode' && typeof params.preset_mode === 'string') {
        f.on = true;
        f.preset_mode = params.preset_mode;
      } else if (action === 'oscillate' && typeof params.oscillating === 'boolean') {
        f.oscillating = params.oscillating;
      } else if (
        action === 'set_direction' &&
        (params.direction === 'forward' || params.direction === 'reverse')
      ) {
        f.direction = params.direction;
      }
      return f;
    }
    case 'media_player': {
      const player = next as MediaPlayerDevice;
      if (action === 'set_volume' && typeof params.volume === 'number' && player.volume != null) {
        player.volume = params.volume;
      }
      return player;
    }
    case 'ev_charger': {
      const ev = next as EVChargerDevice;
      if (action === 'set_duration_limit' && typeof params.hours === 'number') {
        ev.duration_limit_hours = params.hours === 0 ? null : params.hours;
      } else if (action === 'cancel_schedule') {
        ev.schedule = { active: false, start_at: null, source: null };
      }
      return ev;
    }
    case 'vehicle': {
      const v = next as VehicleDevice;
      if (action === 'set_target_soc' && 'target_soc' in params) {
        v.target_soc =
          params.target_soc === null ? null : Number(params.target_soc);
      }
      return v;
    }
    default:
      return next;
  }
}

export const useDevicesStore = defineStore('devices', () => {
  const byAlias = ref<Record<string, Device>>({});
  const powerReview = ref<{ alias: string; name: string } | null>(null);
  let resolvePower: ((approved: boolean) => void) | undefined;
  let powerAttempt: { alias: string } | undefined;

  function answerPowerReview(approved = false): void {
    if (!approved) powerAttempt = undefined;
    powerReview.value = null;
    resolvePower?.(approved);
    resolvePower = undefined;
  }

  async function askPowerOff(device: Device): Promise<string | undefined> {
    if (powerAttempt || isDevicePending(device.alias)) return;
    const attempt = { alias: device.alias };
    powerAttempt = attempt;
    powerReview.value = { alias: device.alias, name: device.name };
    const valid = () => powerAttempt === attempt && byAlias.value[device.alias] === device && !isDeviceOffline(device.alias);
    try {
      const approved = await new Promise<boolean>((resolve) => { resolvePower = resolve; });
      if (!approved || !valid()) return;
      const result = await preparePowerOff(device.alias);
      if (valid()) return result.ticket;
    } catch {
      if (valid()) useUiStore().pushToast('未能取得断电确认，请检查连接并更新页面', 'warning');
    } finally {
      if (powerAttempt === attempt) powerAttempt = undefined;
    }
  }
  const runtime = ref<Record<string, DeviceRuntime>>({});
  const lastClimateMode = ref<Record<string, string>>({});
  const lastRemovedEvent = ref<{ alias: string; local: boolean; seq: number } | null>(null);
  let removeSeq = 0;

  const timersByAlias = new Map<string, DeviceTimers>();
  // Keep server readings separate from slider previews and optimistic patches.
  const confirmed = new Map<string, Device>();
  function confirmedSnapshot(): Record<string, Device> {
    return Object.fromEntries(confirmed);
  }

  const dragsByAlias = new Map<string, DragState>();
  const requestIndex = new Map<string, string>();

  let wsActionSender: ActionSender | null = null;
  let restExecutor: RestActionExecutor = runDeviceAction;

  function setActionSender(sender: ActionSender | null): void {
    wsActionSender = sender;
  }

  function setRestActionExecutor(executor: RestActionExecutor): void {
    restExecutor = executor;
  }

  function ensureRuntime(alias: string): DeviceRuntime {
    let rt = runtime.value[alias];
    if (!rt) {
      rt = {
        pending: false,
        errorFlash: false,
        requestId: null,
        snapshotBefore: null,
        actionOkReceived: false,
        deviceUpdateReceived: false,
      };
      runtime.value[alias] = rt;
    }
    return rt;
  }

  function ensureTimers(alias: string): DeviceTimers {
    let t = timersByAlias.get(alias);
    if (!t) {
      t = {};
      timersByAlias.set(alias, t);
    }
    return t;
  }

  function clearActionTimers(alias: string): void {
    const t = timersByAlias.get(alias);
    if (!t) return;
    if (t.timeoutTimer !== undefined) {
      clearTimeout(t.timeoutTimer);
      t.timeoutTimer = undefined;
    }
    if (t.settleTimer !== undefined) {
      clearTimeout(t.settleTimer);
      t.settleTimer = undefined;
    }
  }

  function clearAllTimers(): void {
    for (const alias of timersByAlias.keys()) {
      clearActionTimers(alias);
      const t = timersByAlias.get(alias);
      if (t?.flashTimer !== undefined) {
        clearTimeout(t.flashTimer);
        t.flashTimer = undefined;
      }
    }
    timersByAlias.clear();
  }

  // Only a matching receipt AND a device update can confirm a batch item.
  const confirmations = new Map<string, (device?: Device) => void>();

  function finishConfirmation(id: string, device?: Device): void {
    confirmations.get(id)?.(device);
    confirmations.delete(id);
  }

  function deleteRequestMappingForAlias(alias: string): void {
    const rt = runtime.value[alias];
    if (rt?.requestId) {
      finishConfirmation(rt.requestId);
      requestIndex.delete(rt.requestId);
    }
  }

  function recordClimateMemory(device: Device): void {
    if (device.type !== 'climate') return;
    const climate = device as ClimateDevice;
    if (climate.mode && climate.mode !== 'off') {
      lastClimateMode.value[device.alias] = climate.mode;
    }
  }

  function settleToIdle(alias: string): void {
    const rt = runtime.value[alias];
    if (rt?.requestId && rt.deviceUpdateReceived && rt.actionOkReceived) {
      finishConfirmation(rt.requestId, byAlias.value[alias]);
    }
    clearActionTimers(alias);
    deleteRequestMappingForAlias(alias);
    if (!rt) return;
    rt.pending = false;
    rt.requestId = null;
    rt.snapshotBefore = null;
    rt.actionOkReceived = false;
    rt.deviceUpdateReceived = false;
  }

  function triggerErrorFlash(alias: string): void {
    const rt = ensureRuntime(alias);
    const t = ensureTimers(alias);
    if (t.flashTimer !== undefined) {
      clearTimeout(t.flashTimer);
    }
    rt.errorFlash = true;
    t.flashTimer = setTimeout(() => {
      const current = runtime.value[alias];
      if (current) current.errorFlash = false;
      const timerEntry = timersByAlias.get(alias);
      if (timerEntry) timerEntry.flashTimer = undefined;
    }, ERROR_FLASH_MS);
  }

  function rollbackWithError(
    alias: string,
    message: string,
    options: { variant?: ToastVariant; flash?: boolean } = {},
  ): void {
    const rt = runtime.value[alias];
    const hadUpdate = rt?.deviceUpdateReceived;
    const snapshot = confirmed.get(alias) ?? rt?.snapshotBefore;
    settleToIdle(alias);
    if (snapshot && !hadUpdate) {
      byAlias.value[alias] = cloneDevice(snapshot);
    }
    if (options.flash !== false) {
      triggerErrorFlash(alias);
    }
    useUiStore().pushToast((byAlias.value[alias]?.name ?? '设备') + '：' + message, options.variant ?? 'error');
  }

  function isExternalDriverDevice(device: Device): boolean {
    return device.type === 'ev_charger' || device.type === 'vehicle';
  }

  function isDeviceOffline(alias: string): boolean {
    const device = byAlias.value[alias];
    const connection = useConnectionStore();
    if (!device) return true;
    if (isExternalDriverDevice(device)) {
      return !device.available || connection.awaitingSnapshot || connection.usingCachedSnapshot;
    }
    return !device.available || connection.controlsBlocked;
  }

  function isDevicePending(alias: string): boolean {
    return runtime.value[alias]?.pending ?? false;
  }

  function hasDeviceErrorFlash(alias: string): boolean {
    return runtime.value[alias]?.errorFlash ?? false;
  }

  function getDisplayDevice(alias: string): Device | undefined {
    const device = byAlias.value[alias];
    if (!device) return undefined;
    const pending = runtime.value[alias]?.pending ?? false;
    if (device.pending === pending) return device;
    return { ...device, pending };
  }

  function applySnapshot(devices: Record<string, Device>): void {
    answerPowerReview();
    clearAllTimers();
    for (const id of confirmations.keys()) finishConfirmation(id);
    requestIndex.clear();
    dragsByAlias.clear();
    confirmed.clear();
    runtime.value = {};

    const nextMap: Record<string, Device> = {};
    for (const [alias, dev] of Object.entries(devices)) {
      const cloned = cloneDevice(dev);
      nextMap[alias] = cloned;
      confirmed.set(alias, cloned);
      recordClimateMemory(cloned);
    }
    byAlias.value = nextMap;
  }

  function applyDeviceUpdate(alias: string, incoming: Device): void {
    if (powerAttempt?.alias === alias) answerPowerReview();
    const cloned = cloneDevice(incoming);
    confirmed.set(alias, cloned);
    recordClimateMemory(cloned);

    const drag = dragsByAlias.get(alias);
    if (drag?.active && cloned.available) {
      drag.bufferedUpdate = cloned;
      return;
    }

    if (!cloned.available) dragsByAlias.delete(alias);
    byAlias.value[alias] = cloned;
    const rt = runtime.value[alias];
    if (!rt?.pending) return;

    if (!cloned.available) {
      settleToIdle(alias);
      return;
    }

    rt.deviceUpdateReceived = true;
    if (rt.actionOkReceived) {
      settleToIdle(alias);
    }
  }

  function applyDeviceAdded(
    alias: string,
    incoming: Device,
    options: { ifAbsent?: boolean } = {},
  ): void {
    if (options.ifAbsent && alias in byAlias.value) {
      return;
    }
    const cloned = cloneDevice(incoming);
    confirmed.set(alias, cloned);
    recordClimateMemory(cloned);
    byAlias.value[alias] = cloned;
  }

  function applyDeviceRemoved(alias: string, options: { local?: boolean } = {}): void {
    if (powerAttempt?.alias === alias) answerPowerReview();
    clearActionTimers(alias);
    const t = timersByAlias.get(alias);
    if (t?.flashTimer !== undefined) {
      clearTimeout(t.flashTimer);
    }
    timersByAlias.delete(alias);
    deleteRequestMappingForAlias(alias);
    dragsByAlias.delete(alias);
    confirmed.delete(alias);
    delete runtime.value[alias];
    delete lastClimateMode.value[alias];
    const existed = alias in byAlias.value;
    if (existed) {
      delete byAlias.value[alias];
    }
    if (existed || !options.local) {
      lastRemovedEvent.value = { alias, local: Boolean(options.local), seq: ++removeSeq };
    }
  }

  function cancelPending(alias: string): void {
    const rt = runtime.value[alias];
    if (!rt?.pending) return;
    if (!rt.deviceUpdateReceived && rt.snapshotBefore) byAlias.value[alias] = confirmed.get(alias) ?? rt.snapshotBefore;
    settleToIdle(alias);
  }

  function handleConnectionChange(haConnected: boolean, transportLost = false): void {
    if (haConnected) return;
    answerPowerReview();
    for (const alias of new Set([...Object.keys(runtime.value), ...dragsByAlias.keys()])) {
      const dev = byAlias.value[alias];
      if (!transportLost && dev && isExternalDriverDevice(dev)) continue;
      const reading = confirmed.get(alias);
      if (dragsByAlias.delete(alias) && reading) byAlias.value[alias] = reading;
      cancelPending(alias);
    }
  }

  function beginDrag(alias: string): void {
    const current = dragsByAlias.get(alias);
    dragsByAlias.set(alias, {
      active: true,
      bufferedUpdate: current?.bufferedUpdate ?? null,
    });
  }

  function previewDragState(alias: string, patch: Partial<Device>): void {
    const existing = byAlias.value[alias];
    if (!existing || isDeviceOffline(alias)) return;
    byAlias.value[alias] = {
      ...existing,
      ...patch,
    } as Device;
  }

  function endDrag(alias: string): void {
    const drag = dragsByAlias.get(alias);
    if (!drag) return;
    drag.active = false;
    const buffered = drag.bufferedUpdate;
    drag.bufferedUpdate = null;
    dragsByAlias.delete(alias);

    if (buffered) applyDeviceUpdate(alias, buffered);
    else if (!isDevicePending(alias)) {
      const reading = confirmed.get(alias);
      if (reading) byAlias.value[alias] = reading;
    }
  }

  function handleActionResult(msg: WsActionResultMessage): void {
    if (!msg.request_id) return;
    const alias = requestIndex.get(msg.request_id);
    if (!alias) return;

    const rt = runtime.value[alias];
    if (!rt || !rt.pending || rt.requestId !== msg.request_id) {
      requestIndex.delete(msg.request_id);
      return;
    }

    clearActionTimers(alias);
    requestIndex.delete(msg.request_id);

    if (msg.superseded) {
      cancelPending(alias);
      return;
    }
    if (msg.ok) {
      rt.actionOkReceived = true;
      if (rt.sendOnly) {
        settleToIdle(alias);
        useUiStore().pushToast('已发送', 'info');
        return;
      }
      if (rt.deviceUpdateReceived) {
        settleToIdle(alias);
        return;
      }
      const t = ensureTimers(alias);
      t.settleTimer = setTimeout(() => {
        if (runtime.value[alias]?.requestId === msg.request_id) {
          cancelPending(alias);
          useUiStore().pushToast('未收到设备状态，已恢复上次读数', 'warning');
        }
      }, SETTLE_TIMEOUT_MS);
      return;
    }

    if (import.meta.env.DEV && (msg.error === 'unknown_action' || msg.error === 'invalid_params')) {
      console.error('[ha-frontend] invalid action sent for device', alias, msg);
    }

    const friendly = formatErrorMessage(msg.error, msg.message);
    if (msg.error === 'rate_limited') {
      rollbackWithError(alias, friendly, { variant: 'warning', flash: false });
      return;
    }
    rollbackWithError(alias, friendly);
  }

  function dispatchAndConfirm(alias: string, action: string, params: Record<string, unknown>): Promise<Device | undefined> {
    return new Promise((resolve) => {
      void dispatchAction(alias, action, params, resolve).catch(() => resolve(undefined));
    });
  }

  async function dispatchAction(
    alias: string,
    action: string,
    params: Record<string, unknown> = {},
    confirm?: (device?: Device) => void,
  ): Promise<{ accepted: boolean; requestId: string | null }> {
    const current = byAlias.value[alias];
    if (!current || isDeviceOffline(alias)) {
      confirm?.();
      return { accepted: false, requestId: null };
    }
    let ticket: string | undefined;
    if (action === 'toggle') {
      const next = 'on' in current && !current.on ? 'turn_on' : 'turn_off';
      if (current.protect_power || ('on' in current && current.actions.includes(next))) action = next;
    }
    if (current.protect_power) {
      if (action === 'turn_off') {
        ticket = await askPowerOff(current);
        if (!ticket || byAlias.value[alias] !== current || isDeviceOffline(alias)) {
          confirm?.();
          return { accepted: false, requestId: null };
        }
      }
    }

    const rt = ensureRuntime(alias);
    const snapshotToKeep = confirmed.get(alias) ?? cloneDevice(current);
    // A reading buffered before this command cannot confirm it.
    const drag = dragsByAlias.get(alias);
    if (drag) drag.bufferedUpdate = null;

    clearActionTimers(alias);
    deleteRequestMappingForAlias(alias);

    const candidateId = wsActionSender && !ticket ? wsActionSender(alias, action, params) : null;
    // send() may have synchronously invalidated the transport. Never replay
    // an uncertain command via HTTP, even while the close event is queued.
    if (!candidateId && isDeviceOffline(alias)) {
      byAlias.value[alias] = snapshotToKeep;
      confirm?.();
      return { accepted: false, requestId: null };
    }
    byAlias.value[alias] = applyOptimisticPatch(current, action, params);
    const viaWs = candidateId !== null;
    const requestId = candidateId ?? `rest-${++restSeq}`;

    rt.pending = true;
    rt.requestId = requestId;
    rt.snapshotBefore = snapshotToKeep;
    rt.actionOkReceived = false;
    rt.deviceUpdateReceived = false;
    rt.sendOnly = action === 'set_volume' && snapshotToKeep.type === 'media_player' && (snapshotToKeep as MediaPlayerDevice).volume == null;
    requestIndex.set(requestId, alias);
    if (confirm) confirmations.set(requestId, confirm);

    const t = ensureTimers(alias);
    t.timeoutTimer = setTimeout(() => {
      if (runtime.value[alias]?.requestId === requestId) {
        rollbackWithError(alias, formatErrorMessage('timeout'));
      }
    }, ACTION_TIMEOUT_MS);

    if (!viaWs) {
      try {
        const result = ticket ? await restExecutor(alias, action, params, ticket) : await restExecutor(alias, action, params);
        if (result && typeof result === 'object' && 'ok' in result) {
          handleActionResult({
            type: 'action_result',
            request_id: requestId,
            ok: result.ok,
            error: result.error,
            message: result.message,
            superseded: result.superseded,
          });
        } else {
          handleActionResult({
            type: 'action_result',
            request_id: requestId,
            ok: false,
            error: 'ha_error',
            message: '服务响应格式异常',
            superseded: false,
          });
        }
      } catch (err) {
        handleActionResult({
          type: 'action_result',
          request_id: requestId,
          ok: false,
          error: 'ha_error',
          message: err instanceof Error ? err.message : null,
          superseded: false,
        });
      }
    }

    return { accepted: true, requestId };
  }

  function toggleDevicePower(alias: string) {
    const device = byAlias.value[alias];
    if (!device || isDeviceOffline(alias)) return Promise.resolve({ accepted: false, requestId: null });

    if (device.type === 'switch' || device.type === 'light' || device.type === 'fan') {
      if (device.actions.includes('toggle')) {
        return dispatchAction(alias, 'toggle');
      }
      const nextAction = (device as SwitchDevice).on ? 'turn_off' : 'turn_on';
      return dispatchAction(alias, nextAction);
    }

    if (device.type === 'climate') {
      const climate = device as ClimateDevice;
      if (!device.actions.includes('set_mode')) {
        return Promise.resolve({ accepted: false, requestId: null });
      }
      if (climate.mode && climate.mode !== 'off') {
        lastClimateMode.value[alias] = climate.mode;
        return dispatchAction(alias, 'set_mode', { mode: 'off' });
      }
      const remembered = lastClimateMode.value[alias];
      const targetMode =
        remembered && remembered !== 'off' && climate.modes.includes(remembered)
          ? remembered
          : (climate.modes.find((m) => m !== 'off') ?? 'auto');
      return dispatchAction(alias, 'set_mode', { mode: targetMode });
    }

    if (device.type === 'cover') {
      const cov = device as CoverDevice;
      if (cov.moving && device.actions.includes('stop')) {
        return dispatchAction(alias, 'stop');
      }
      const isOpen = (cov.position ?? 0) > 0 || cov.state === 'open';
      return dispatchAction(alias, isOpen ? 'close' : 'open');
    }

    return Promise.resolve({ accepted: false, requestId: null });
  }

  // REST metadata replies can arrive after another panel changed the device.
  // Never replace live readings or resurrect a removed device with that reply.
  function mergeMetadata(updated: Device, keys: (keyof Device)[]): void {
    const alias = updated.alias;
    const current = byAlias.value[alias];
    if (!current) return;
    const patch = Object.fromEntries(keys.map(key => [key, updated[key]]));
    byAlias.value[alias] = { ...current, ...patch };
    const reading = confirmed.get(alias);
    if (reading) confirmed.set(alias, { ...reading, ...patch });
    const drag = dragsByAlias.get(alias);
    if (drag?.bufferedUpdate) drag.bufferedUpdate = { ...drag.bufferedUpdate, ...patch };
  }

  async function renameDevice(alias: string, name: string | null): Promise<Device> {
    const updated = await apiRenameDevice(alias, name);
    mergeMetadata(updated, ['name', 'name_overridden']);
    return updated;
  }

  async function moveDeviceRoom(alias: string, room: string | null): Promise<Device> {
    const updated = await apiMoveDeviceRoom(alias, room);
    mergeMetadata(updated, ['room', 'room_overridden']);
    return updated;
  }

  async function setDeviceDisplay(alias: string, displayAs: DisplayAs | null): Promise<Device> {
    const updated = await apiSetDeviceDisplay(alias, displayAs);
    mergeMetadata(updated, ['display_as', 'display_overridden']);
    return updated;
  }

  async function setDeviceFavorite(alias: string, favorite: boolean | null): Promise<Device> {
    const updated = await apiSetDeviceFavorite(alias, favorite);
    mergeMetadata(updated, ['favorite', 'favorite_order']);
    return updated;
  }

  async function setFilterReminder(alias: string, threshold: number | null, previous: number | null) {
    const before = byAlias.value[alias];
    const updated = await apiSetFilterReminder(alias, threshold, previous);
    if (before?.type === 'sensor' && 'filter_threshold' in before && byAlias.value[alias] === before) {
      // A newer WebSocket reading (including a second phone's edit) always wins.
      applyDeviceUpdate(alias, { ...before, filter_threshold: updated.filter_threshold });
    }
  }

  async function saveSharedFavorites(aliases: string[], previous: string[]): Promise<void> {
    const before = { ...byAlias.value };
    const updatedList = await apiSaveSharedFavorites(aliases, previous);
    for (const dev of updatedList) {
      if (byAlias.value[dev.alias] === before[dev.alias]) {
        mergeMetadata(dev, ['favorite', 'favorite_order']);
      }
    }
  }

  async function removeDevice(alias: string): Promise<void> {
    await apiRemoveDevice(alias);
    applyDeviceRemoved(alias, { local: true });
  }

  function reset(): void {
    answerPowerReview();
    clearAllTimers();
    for (const id of confirmations.keys()) finishConfirmation(id);
    requestIndex.clear();
    dragsByAlias.clear();
    confirmed.clear();
    byAlias.value = {};
    runtime.value = {};
    lastClimateMode.value = {};
    lastRemovedEvent.value = null;
  }

  return {
    byAlias,
    powerReview,
    answerPowerReview,
    runtime,
    lastClimateMode,
    lastRemovedEvent,
    setActionSender,
    setRestActionExecutor,
    isDeviceOffline,
    isDevicePending,
    hasDeviceErrorFlash,
    getDisplayDevice,
    confirmedSnapshot,
    applySnapshot,
    applyDeviceUpdate,
    applyDeviceAdded,
    applyDeviceRemoved,
    handleConnectionChange,
    beginDrag,
    previewDragState,
    endDrag,
    dispatchAndConfirm,
    dispatchAction,
    handleActionResult,
    toggleDevicePower,
    renameDevice,
    moveDeviceRoom,
    setDeviceDisplay,
    setDeviceFavorite,
    setFilterReminder,
    saveSharedFavorites,
    removeDevice,
    reset,
  };
});
