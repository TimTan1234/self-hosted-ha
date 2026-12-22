<script setup lang="ts">
import { onUnmounted } from 'vue';
import { useDevicesStore } from '@/stores/devices';
import ConfirmationDialog from './ConfirmationDialog.vue';

const devices = useDevicesStore();
const expiry = setTimeout(() => devices.answerPowerReview(), 30_000);
onUnmounted(() => clearTimeout(expiry));
</script>

<template>
  <ConfirmationDialog
    :title="`关闭「${devices.powerReview?.name}」？`"
    description="这会立即切断电源。请先确认连接的设备已经关机，其他家人也没有在使用。"
    confirm-label="确认断电"
    @answer="devices.answerPowerReview"
  />
</template>
