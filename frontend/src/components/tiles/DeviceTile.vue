<script setup lang="ts">
import { computed, provide } from 'vue';
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  Device,
  EVChargerDevice,
  EventDevice,
  FanDevice,
  LightDevice,
  MediaPlayerDevice,
  SensorDevice,
  SwitchDevice,
  VehicleDevice,
} from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { formatChildSummaryBadges, TILE_CHILD_SUMMARY_KEY } from '@/utils/deviceGroups';
import BinarySensorTile from './BinarySensorTile.vue';
import ClimateTile from './ClimateTile.vue';
import CoverTile from './CoverTile.vue';
import EVChargerTile from './EVChargerTile.vue';
import EventTile from './EventTile.vue';
import FanTile from './FanTile.vue';
import GenericDeviceTile from './GenericDeviceTile.vue';
import LightTile from './LightTile.vue';
import MediaPlayerTile from './MediaPlayerTile.vue';
import SensorTile from './SensorTile.vue';
import SwitchTile from './SwitchTile.vue';
import VehicleTile from './VehicleTile.vue';

const props = withDefaults(
  defineProps<{
    device: Device;
    context?: 'home' | 'room';
    forcePending?: boolean;
    forceOffline?: boolean;
    forceError?: boolean;
  }>(),
  {
    context: 'room',
    forcePending: undefined,
    forceOffline: undefined,
    forceError: undefined,
  },
);

const emit = defineEmits<{ open: [alias: string] }>();
const devicesStore = useDevicesStore();

const childSummary = computed(() =>
  formatChildSummaryBadges(props.device.alias, devicesStore.byAlias),
);
provide(TILE_CHILD_SUMMARY_KEY, childSummary);
</script>

<template>
  <LightTile
    v-if="device.type === 'light'"
    :device="device as LightDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <SwitchTile
    v-else-if="device.type === 'switch'"
    :device="device as SwitchDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <ClimateTile
    v-else-if="device.type === 'climate'"
    :device="device as ClimateDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <CoverTile
    v-else-if="device.type === 'cover'"
    :device="device as CoverDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <FanTile
    v-else-if="device.type === 'fan'"
    :device="device as FanDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <EVChargerTile
    v-else-if="device.type === 'ev_charger'"
    :device="device as EVChargerDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <VehicleTile
    v-else-if="device.type === 'vehicle'"
    :device="device as VehicleDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <MediaPlayerTile
    v-else-if="device.type === 'media_player'"
    :device="device as MediaPlayerDevice"
    :context="context"
    :force-pending="forcePending"
    :force-offline="forceOffline"
    :force-error="forceError"
    @open="emit('open', $event)"
  />
  <SensorTile
    v-else-if="device.type === 'sensor'"
    :device="device as SensorDevice"
    :context="context"
    :force-offline="forceOffline"
    @open="emit('open', $event)"
  />
  <BinarySensorTile
    v-else-if="device.type === 'binary_sensor'"
    :device="device as BinarySensorDevice"
    :context="context"
    :force-offline="forceOffline"
    @open="emit('open', $event)"
  />
  <EventTile
    v-else-if="device.type === 'event'"
    :device="device as EventDevice"
    :context="context"
    :force-offline="forceOffline"
    @open="emit('open', $event)"
  />
  <GenericDeviceTile
    v-else
    :device="device"
    :context="context"
    :force-offline="forceOffline"
    @open="emit('open', $event)"
  />
</template>
