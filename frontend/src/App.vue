<script setup lang="ts">
import { opensDeviceDrawer } from '@/router/deviceDrawer';
import { useScenesStore } from '@/stores/scenes';
import { useDevicesStore } from '@/stores/devices';
import { computed, defineAsyncComponent, defineComponent, h, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { RouterView, useRoute, useRouter, type RouteLocationNormalizedLoaded } from 'vue-router';
import BareShell from '@/components/BareShell.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useUiStore } from '@/stores/ui';

const router = useRouter();
const route = useRoute();
const bare = computed(() => Boolean(route.meta.hideChrome) && !background.value);
// Render no shell until the first navigation settles, so login never loads AppShell.
const settled = ref(route.matched.length > 0);
const offFirstError = router.onError(() => {
  if (!settled.value) ui.pushToast('页面加载失败，请检查连接后重试', 'error');
});
void router.isReady().catch(() => undefined).finally(() => {
  settled.value = true;
  offFirstError();
});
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
const ShellError = () => h('div', { role: 'alert', style: 'padding:24px;text-align:center' }, [
  h('button', { type: 'button', class: 'banner-btn', onClick: () => location.reload() }, '加载失败，点此刷新'),
]);
const AppShell = defineAsyncComponent({
  loader: () => import('@/components/AppShell.vue'),
  errorComponent: ShellError,
  onError(_error, retry, fail, attempts) {
    if (attempts <= 2) setTimeout(retry, 500 * attempts);
    else fail();
  },
});
// The veil blocks the pointer; `inert` on the shell blocks keyboard and screen readers
// until the Dialog mounts and takes focus.
const drawerLoading = ref(false);
// `inert` blurs the opener, so the Dialog cannot capture it; restore focus here on close.
let veilOpener: HTMLElement | null = null;
const DrawerVeil = defineComponent({
  setup() {
    veilOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onMounted(() => { drawerLoading.value = true; });
    onUnmounted(() => { drawerLoading.value = false; });
    return () => h('div', { style: 'position:fixed;inset:0;z-index:40;background:var(--color-overlay)' });
  },
});
watch(background, (now, prev) => {
  if (now) veilOpener = null;
  if (now || !prev || !veilOpener) return;
  const target = veilOpener;
  veilOpener = null;
  void nextTick(() => {
    if (target.isConnected && (!document.activeElement || document.activeElement === document.body)) target.focus();
  });
});
const loadDrawer = () => import('@/components/DeviceDrawer.vue');
const DeviceDrawer = defineAsyncComponent({ loader: loadDrawer, loadingComponent: DrawerVeil, delay: 0 });
onMounted(() => {
  setTimeout(() => { void loadDrawer().catch(() => undefined); }, 8000);
});
const scenes = useScenesStore();
const devices = useDevicesStore();
const ToastHost = defineAsyncComponent(() => import('@/components/ToastHost.vue'));
const SceneReview = defineAsyncComponent(() => import('@/components/SceneReview.vue'));
const PowerReview = defineAsyncComponent(() => import('@/components/PowerReview.vue'));
const ui = useUiStore();
watch(() => ui.screensaverActive, active => {
  if (active) {
    scenes.review = null;
    devices.answerPowerReview();
    assistantStore.closePanel();
    ui.favoritesOpen = false;
    if (background.value && router.currentRoute.value.name === 'device') {
      void router.replace(background.value.fullPath).catch(() => {});
    }
  }
});
watch(() => router.currentRoute.value.fullPath, () => devices.answerPowerReview());
const assistantStore = useAssistantStore();
const chatMounted = ref(false);
watch(() => assistantStore.panelOpen, open => { if (open) chatMounted.value = true; }, { immediate: true });
const PerfTest = new URLSearchParams(location.search).get('perf') === '1' && defineAsyncComponent(() => import('@/components/PerfTest.vue'));
const KioskOverlay = defineAsyncComponent(() => import('@/components/KioskOverlay.vue'));
const AssistantChatDialog = defineAsyncComponent(
  () => import('@/components/assistant/AssistantChatDialog.vue'),
);
</script>

<template>
  <BareShell v-if="settled && bare"><RouterView /></BareShell>
  <AppShell v-else-if="settled" v-slot="{ motion, place }" :background="background" :inert="drawerLoading || !!PerfTest">
    <RouterView v-slot="{ Component }" :route="background">
      <Transition :css="false" v-bind="motion">
        <KeepAlive include="HomeView"><component :is="Component" :key="place" /></KeepAlive>
      </Transition>
    </RouterView>
  </AppShell>
  <DeviceDrawer v-if="background" />
  <SceneReview v-if="scenes.review" />
  <PowerReview v-if="devices.powerReview" />
  <ToastHost />
  <PerfTest v-if="PerfTest && !bare && settled" />
  <KioskOverlay v-else-if="ui.kioskMode" />
  <AssistantChatDialog v-if="chatMounted" @closed="chatMounted = assistantStore.panelOpen" />
</template>
