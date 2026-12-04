<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import { RouterView } from 'vue-router';
import AppShell from '@/components/AppShell.vue';
import ToastHost from '@/components/ToastHost.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useUiStore } from '@/stores/ui';

const ui = useUiStore();
const assistantStore = useAssistantStore();
const KioskOverlay = defineAsyncComponent(() => import('@/components/KioskOverlay.vue'));
const AssistantChatDialog = defineAsyncComponent(
  () => import('@/components/assistant/AssistantChatDialog.vue'),
);
</script>

<template>
  <AppShell>
    <RouterView />
  </AppShell>
  <ToastHost />
  <KioskOverlay v-if="ui.kioskMode" />
  <AssistantChatDialog v-if="assistantStore.enabled && assistantStore.panelOpen" />
</template>
