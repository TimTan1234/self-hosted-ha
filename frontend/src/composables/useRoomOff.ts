import { computed, ref } from 'vue';
import type { Device } from '@/api/types';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import { offActionForKioskDevice } from '@/utils/kiosk';

export function useRoomOff(id: () => string, list: () => Device[]) {
  const devicesStore = useDevicesStore();
  const connection = useConnectionStore();
  const ui = useUiStore();
  const hasActiveRoomDevices = computed(() =>
    list().some(device => device.room === id() &&
      !device.protect_power && !devicesStore.isDeviceOffline(device.alias) &&
      !devicesStore.isDevicePending(device.alias) && Boolean(offActionForKioskDevice(device))),
  );

  const batchBusy = ref(false);
  function confirmedOff(device?: Device): boolean {
    if (!device?.available) return false;
    if (device.type === 'cover' && 'moving' in device) return device.moving || device.position === 0 ||
      (device.position == null && device.state === 'closed');
    if (device.type === 'climate' && 'mode' in device) return device.mode === 'off';
    return 'on' in device && device.on === false;
  }

  async function turnOffAllRoomDevices(): Promise<void> {
    if (batchBusy.value || connection.controlsBlocked) return;
    const room = id();
    const skipped: string[] = [];
    const targets = list().flatMap(device => {
      if (device.type === 'ev_charger' || device.type === 'vehicle') return [];
      if (devicesStore.isDeviceOffline(device.alias) || devicesStore.isDevicePending(device.alias) ||
        device.protect_power || device.room !== room) {
        skipped.push(device.name);
        return [];
      }
      const act = offActionForKioskDevice(device);
      return act ? [{ alias: device.alias, name: device.name, ...act }] : [];
    });
    batchBusy.value = true;
    try {
      const results = await Promise.all(targets.map(async t =>
        confirmedOff(await devicesStore.dispatchAndConfirm(t.alias, t.action, t.params))));
      if (room !== id()) return;
      const failed = targets.filter((_, i) => !results[i]).map(t => t.name);
      const summary = ['已确认关闭 ' + (targets.length - failed.length) + ' 台'];
      if (failed.length) summary.push('未确认：' + failed.join('、'));
      if (skipped.length) summary.push('跳过：' + skipped.join('、'));
      if (failed.length || skipped.length) ui.pushToast(summary.join('。'), 'warning');
    } finally {
      batchBusy.value = false;
    }
  }

  return { batchBusy, hasActiveRoomDevices, turnOffAllRoomDevices };
}
