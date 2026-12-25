<script setup lang="ts">
import { computed } from 'vue';
import type { SwitchDevice } from '@/api/types';
import DetailValue from './DetailValue.vue';
import PowerSwitch from './PowerSwitch.vue';
import PurifierReadings from './PurifierReadings.vue';
import { useDevicesStore } from '@/stores/devices';
import { isAirPurifierDevice } from '@/utils/deviceMeta';

const props = defineProps<{
  device: SwitchDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
const isPurifier = computed(() => isAirPurifierDevice(props.device));
</script>

<template>
  <div class="detail-controls" :data-offline="offline || undefined" :data-pending="!offline && devicesStore.isDevicePending(device.alias) || undefined">
    <DetailValue :offline="offline" :value="device.on ? '开' : '关'" word :muted="!device.on">
      <PurifierReadings v-if="isPurifier" :room="device.room" />
    </DetailValue>
    <div class="detail-main"><PowerSwitch :device="device" :disabled="offline" /></div>
  </div>
</template>
