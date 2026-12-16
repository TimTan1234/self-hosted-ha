<script setup lang="ts">
import { opensDeviceDrawer } from '@/router/deviceDrawer';
import { useScenesStore } from '@/stores/scenes';
import { defineAsyncComponent, onUnmounted, shallowRef, watch } from 'vue';
import { RouterView, useRouter, type RouteLocationNormalizedLoaded } from 'vue-router';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/vue/dialog';
import AppShell from '@/components/AppShell.vue';
import ToastHost from '@/components/ToastHost.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useUiStore } from '@/stores/ui';

const router = useRouter();
const background = shallowRef<RouteLocationNormalizedLoaded>();
// Keep the originating view mounted. Deep links and narrow displays stay standalone.
const removeHook = router.afterEach((to, from, failure) => {
  if (failure) return;
  if (to.name !== 'device') background.value = undefined;
  else if (opensDeviceDrawer(to, from)) {
    background.value = from;
  }
});
onUnmounted(removeHook);
const scenes = useScenesStore();
const SceneReview = defineAsyncComponent(() => import('@/components/SceneReview.vue'));
const ui = useUiStore();
watch(() => ui.screensaverActive, active => { if (active) scenes.review = null; });
const assistantStore = useAssistantStore();
const KioskOverlay = defineAsyncComponent(() => import('@/components/KioskOverlay.vue'));
const AssistantChatDialog = defineAsyncComponent(
  () => import('@/components/assistant/AssistantChatDialog.vue'),
);
</script>

<template>
  <AppShell :background="background">
    <RouterView :route="background" />
  </AppShell>
  <Dialog v-if="background" :open="true" @update:open="open => { if (!open) router.back() }">
    <DialogBackdrop class="device-veil" />
    <DialogContent class="device-drawer">
      <DialogTitle class="sr-only">设备控制</DialogTitle>
      <RouterView v-slot="{ Component, route }">
        <component :is="Component" :key="route.path" drawer />
      </RouterView>
    </DialogContent>
  </Dialog>
  <SceneReview v-if="scenes.review" />
  <ToastHost />
  <KioskOverlay v-if="ui.kioskMode" />
  <AssistantChatDialog v-if="assistantStore.enabled && assistantStore.panelOpen" />
</template>

<style scoped>
.device-veil {
  position: fixed; inset: 0; z-index: 40;
  background: rgb(8 18 27 / 48%); backdrop-filter: blur(3px);
}
.device-drawer {
  position: fixed; inset: 0 0 0 auto; z-index: 41;
  width: min(620px, 100vw); overflow-y: auto; overscroll-behavior: contain;
  border-left: 1px solid var(--color-border); background: var(--color-bg);
  color: var(--color-ink); box-shadow: -16px 0 64px #0003;
}
.device-drawer :deep(.detail-page) {
  padding: 0 24px 36px; border: 0; background: transparent;
}
.device-drawer :deep(.detail-bar) {
  position: sticky; top: 0; padding: 14px 0;
  background: var(--color-bg);
}
.device-drawer :deep(.climate-split) { grid-template-columns: 1fr; }
@media (prefers-reduced-motion: no-preference) {
  .device-drawer { animation: reveal-drawer 210ms cubic-bezier(.22,.75,.26,1); }
  @keyframes reveal-drawer { from { transform: translateX(100%); } }
}
</style>
