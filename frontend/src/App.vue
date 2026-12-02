<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import { RouterView } from 'vue-router';
import AppShell from '@/components/AppShell.vue';
import ToastHost from '@/components/ToastHost.vue';
import { useUiStore } from '@/stores/ui';

const ui = useUiStore();
const KioskOverlay = defineAsyncComponent(() => import('@/components/KioskOverlay.vue'));
</script>

<template>
  <AppShell>
    <RouterView />
  </AppShell>
  <ToastHost />
  <KioskOverlay v-if="ui.kioskMode" />
</template>
