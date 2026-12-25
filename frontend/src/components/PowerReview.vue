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
    :title="`关闭“${devices.powerReview?.name}”？`"
    description="插座会立即断电。请确认连接的设备已关机，家人也已停止使用。"
    confirm-label="确认断电"
    @answer="devices.answerPowerReview"
  />
</template>
