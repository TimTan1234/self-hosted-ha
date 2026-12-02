<script setup lang="ts">
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  Device,
  EVChargerDevice,
  FanDevice,
  LightDevice,
  SensorDevice,
  SwitchDevice,
  VehicleDevice,
} from '@/api/types';
import BinarySensorTile from './BinarySensorTile.vue';
import ClimateTile from './ClimateTile.vue';
import CoverTile from './CoverTile.vue';
import EVChargerTile from './EVChargerTile.vue';
import FanTile from './FanTile.vue';
import GenericDeviceTile from './GenericDeviceTile.vue';
import LightTile from './LightTile.vue';
import SensorTile from './SensorTile.vue';
import SwitchTile from './SwitchTile.vue';
import VehicleTile from './VehicleTile.vue';

withDefaults(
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
  <GenericDeviceTile
    v-else
    :device="device"
    :context="context"
    :force-offline="forceOffline"
    @open="emit('open', $event)"
  />
</template>
