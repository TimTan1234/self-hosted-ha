<script setup lang="ts">
import { computed, defineAsyncComponent, provide, ref, watch, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter, type RouteLocationNormalizedLoaded, type RouteLocationNormalized } from 'vue-router';
import {
  mdiChartAreaspline,
  mdiCogOutline,
  mdiCogSyncOutline,
  mdiMicrophone, mdiStarOutline, mdiPlus, mdiCarOutline,
  mdiSofaOutline,
  mdiHistory,
  mdiHomeOutline,
  mdiLightningBoltOutline,
  mdiDotsHorizontal,
  mdiRefresh,
} from '@mdi/js';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useDiscoveryStore } from '@/stores/discovery';
import { useHomeFavorites } from '@/composables/useHomeFavorites';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useUiStore } from '@/stores/ui';
import MdiIcon from './MdiIcon.vue';
import RecoveryNotice from './RecoveryNotice.vue';
import WakeIndicator from './assistant/WakeIndicator.vue';

import { flight, usePageMotion } from '@/utils/flight';

const props = defineProps<{ background?: RouteLocationNormalizedLoaded }>();
const currentRoute = useRoute();
const router = useRouter();
const route = computed(() => props.background ?? currentRoute);
const assistantStore = useAssistantStore();
const connection = useConnectionStore();
const ui = useUiStore();

const hideChrome = computed(() => Boolean(route.value.meta.hideChrome));

const devices = useDevicesStore();
const rooms = useRoomsStore();
const motion = usePageMotion(() => rooms.rooms[0]?.id ?? '', () => ui.spatial, () => garage.value);
const discovery = useDiscoveryStore();
const favorites = useHomeFavorites();
const FavoritesEditorDialog = defineAsyncComponent(() => import('./controls/FavoritesEditorDialog.vue'));
const favoritesMounted = ref(false);
const favoritesTrigger = ref<HTMLElement>();
watch(() => ui.favoritesOpen, open => {
  if (open) {
    favoritesTrigger.value = document.activeElement as HTMLElement;
    favoritesMounted.value = true;
  }
}, { immediate: true });
provide('favorites', favorites);
provide('editFavorites', () => { ui.favoritesOpen = true; });
const discoverable = computed(() => discovery.isAdmin && !discovery.disabled);
const garage = computed(() => {
  const list = Object.values(devices.byAlias);
  const device = list.find(d => d.type === 'ev_charger') ?? list.find(d => d.type === 'vehicle');
  return device && (device.room || '__unassigned__');
});
const primary = computed(() => [
  { key: 'home', label: '首页', to: '/', icon: mdiHomeOutline },
  { key: 'room', label: '房间', to: '/room', icon: mdiSofaOutline },
  ...(garage.value ? [{ key: 'garage', label: '车库', to: '/room/' + encodeURIComponent(garage.value), icon: mdiCarOutline }] : []),
]);
const active = computed(() => {
  const r = route.value;
  if (r.name === 'home') return 'home';
  if (r.name === 'device') {
    const type = devices.byAlias[String(r.params.alias)]?.type;
    return type === 'ev_charger' || type === 'vehicle' ? 'garage' : 'room';
  }
  if (r.name !== 'room') return 'more';
  return garage.value && (r.params.id || rooms.rooms[0]?.id) === garage.value ? 'garage' : 'room';
});
// The garage is a page of its own, so it fades like one. Rooms share a page and slide.
const place = computed(() => !ui.kioskMode && route.value.name === 'room' && active.value === 'garage' ? 'garage' : undefined);
const moreLinks = [
  { label: '场景', to: '/scenes', icon: mdiLightningBoltOutline },
  { label: '自动化', to: '/automations', icon: mdiCogSyncOutline },
  { label: '环境与能源', to: '/insights', icon: mdiChartAreaspline },
  { label: '家庭动态', to: '/activity', icon: mdiHistory },
];
const isKioskRoomView = computed(() => ui.kioskMode && route.value.name === 'room');

watch(() => route.value, (to) => {
  assistantStore.pageRoom = to.name === 'room' && typeof to.params.id === 'string' ? to.params.id || null : null;
}, { immediate: true });

const main = ref<HTMLElement>();
const mobileMore = ref<HTMLDetailsElement>();
const menuOpen = ref(false);
const mobileMoreSummary = ref<HTMLElement>();

function toggleMore(event: Event) {
  event.preventDefault();
  if (menuOpen.value) closeMobileMore(true);
  else {
    if (mobileMore.value) mobileMore.value.open = true;
    menuOpen.value = true;
  }
}
function closeMobileMore(restoreFocus = false) {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  if (restoreFocus) mobileMoreSummary.value?.focus({ preventScroll: true });
}
function onMenuAfterLeave() {
  if (!menuOpen.value && mobileMore.value) mobileMore.value.open = false;
}
function dismissMobileMoreOutside(event: Event) {
  if (menuOpen.value && event.target instanceof Node && !mobileMore.value?.contains(event.target)) closeMobileMore();
}
onMounted(() => {
  document.addEventListener('pointerdown', dismissMobileMoreOutside);
  document.addEventListener('focusin', dismissMobileMoreOutside);
});
onUnmounted(() => {
  document.removeEventListener('pointerdown', dismissMobileMoreOutside);
  document.removeEventListener('focusin', dismissMobileMoreOutside);
});
const navigating = ref(false);
let pending: RouteLocationNormalized | undefined;
let delay: ReturnType<typeof setTimeout>;
let entrance: Animation | undefined;
function finish(to: RouteLocationNormalized) {
  if (pending !== to) return;
  clearTimeout(delay);
  pending = undefined;
  navigating.value = false;
}
const offStart = router.beforeEach(to => {
  clearTimeout(delay);
  pending = to;
  delay = setTimeout(() => { navigating.value = true; }, 180);
});
const offEnd = router.afterEach(finish);
const offError = router.onError((_error, to) => {
  if (pending !== to) return;
  finish(to);
  ui.pushToast('页面加载失败，请检查连接后重试', 'error');
});
onUnmounted(() => {
  clearTimeout(delay);
  entrance?.cancel();
  offStart();
  offEnd();
  offError();
});

// Drawers handle their own focus. Choosing another reading updates the current chart in place.
watch(() => route.value.name === 'insights' ? route.value.path : route.value.fullPath, () => {
  closeMobileMore();
  entrance?.cancel();
  const el = main.value;
  if (!el || hideChrome.value || ui.kioskMode) return;
  if (document.activeElement?.matches('.tab-link:focus-visible, .mobile-more summary:focus-visible')) {
    el.focus({ preventScroll: true });
  }
  if (flight.from === 'room' && flight.to === 'room' && el.querySelector('.room-stage')) return;
  if (!flight.pair && !flight.instant && window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    entrance = el.animate?.([{ opacity: .65 }, { opacity: 1 }], { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  }
}, { flush: 'post' });

const statusAnnouncement = ref('');
let hasSeenInitialStatus = false;

watch(
  () => connection.status,
  (next, prev) => {
    if (!hasSeenInitialStatus) {
      hasSeenInitialStatus = true;
      return;
    }
    if (next === prev) return;
    if (next === 'connected') statusAnnouncement.value = '家居中枢已重新连接';
    else if (next === 'ha_offline') statusAnnouncement.value = '智能家居中枢未连接';
    else statusAnnouncement.value = '设备状态同步中';
  },
);
</script>

<template>
  <div
    class="app-shell" :data-conn="connection.status"
    :class="{
      'has-tabbar': !hideChrome && !ui.kioskMode,
      'hide-mobile-tabbar': route.meta.hideTabbar,
      'is-kiosk-room': isKioskRoomView,
    }"
  >
    <a class="skip-link" href="#main-content">跳到主内容</a>
    <span class="sr-only" role="status" aria-live="polite">{{ statusAnnouncement }}</span>

    <div v-if="navigating" class="route-progress" role="status"><span class="sr-only">正在打开页面</span></div>
    <div class="main-column">
      <WakeIndicator v-if="!hideChrome && !ui.kioskMode && !['home', 'room'].includes(String(route.name))" />
      <div v-if="!hideChrome && ui.pwaNeedRefresh" class="pwa-banner glass-float" role="status">
        有新版本
        <button @click="ui.triggerPwaUpdate()"><MdiIcon :path="mdiRefresh" />更新</button>
      </div>
      <RecoveryNotice v-if="!hideChrome && !isKioskRoomView && connection.status !== 'connected'" />
      <main ref="main" :aria-busy="navigating || undefined" id="main-content" class="main-content" tabindex="-1">
        <slot :motion="motion" :place="place" />
      </main>
    </div>
    <nav v-if="!hideChrome && !ui.kioskMode" class="bottom-tabbar" aria-label="主导航">
      <RouterLink v-for="item in primary" :key="item.key" :to="item.to" custom v-slot="{ href, navigate }">
        <a :href="href" class="tab-link" :aria-label="item.label" :aria-current="active === item.key ? 'page' : undefined"
          :data-active="!menuOpen && active === item.key || undefined" @click="navigate"><MdiIcon :path="item.icon" :size="26" /></a>
      </RouterLink>
      <details ref="mobileMore" class="mobile-more" :data-active="active === 'more' || undefined"
        @keydown.esc.prevent.stop="closeMobileMore(true)">
        <summary ref="mobileMoreSummary" :aria-label="discoverable && discovery.count ? '更多，发现 ' + discovery.count + ' 个新设备' : '更多'"
          :aria-current="active === 'more' ? 'page' : undefined" @click="toggleMore">
          <MdiIcon :path="mdiDotsHorizontal" :size="26" />
          <span v-if="discoverable && discovery.count" class="dot" />
        </summary>
        <Transition name="more-menu" @after-leave="onMenuAfterLeave">
          <div v-if="menuOpen" class="mobile-more-menu glass-float">
            <button v-if="assistantStore.enabled" aria-haspopup="dialog" @click="closeMobileMore(true); assistantStore.openPanel()">
              <MdiIcon :path="mdiMicrophone" />{{ assistantStore.name }}
            </button>
            <RouterLink v-for="item in moreLinks" :key="item.to" :to="item.to" @click="closeMobileMore(true)">
              <MdiIcon :path="item.icon" />{{ item.label }}
            </RouterLink>
            <button aria-haspopup="dialog" @click="closeMobileMore(true); ui.favoritesOpen = true"><MdiIcon :path="mdiStarOutline" />常用设备</button>
            <RouterLink v-if="discoverable" to="/discovery" @click="closeMobileMore(true)">
              <MdiIcon :path="mdiPlus" />添加设备<span>{{ discovery.count }}</span>
            </RouterLink>
            <RouterLink to="/settings" @click="closeMobileMore(true)"><MdiIcon :path="mdiCogOutline" />设置</RouterLink>
          </div>
        </Transition>
      </details>
    </nav>
    <FavoritesEditorDialog v-if="favoritesMounted" :trigger="favoritesTrigger" @closed="favoritesMounted = false" v-model:open="ui.favoritesOpen"
      :local-order="favorites.localOrder.value" :shared-order="favorites.sharedOrder.value" :save-local-order="favorites.saveLocalOrder" />
  </div>
</template>

<style scoped>
.skip-link {
  position: fixed;
  top: -120px;
  left: var(--space-4);
  z-index: 100;
  display: inline-flex;
  align-items: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
}

.skip-link:focus {
  top: max(12px, env(safe-area-inset-top, 12px));
}
.app-shell {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  padding-top: env(safe-area-inset-top, 0px);
}

.main-column {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.main-content {
  flex: 1;
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: var(--space-4);
  padding-inline: max(var(--space-4), env(safe-area-inset-left, 0px))
    max(var(--space-4), env(safe-area-inset-right, 0px));
  padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
}


.app-shell.is-kiosk-room .main-content {
  max-width: none;
  padding: 0;
  margin: 0;
}

.route-progress {
  position: fixed;
  inset: 0 0 auto;
  height: 3px;
  z-index: 1600;
  pointer-events: none;
  background: var(--color-accent);
}
@media (prefers-reduced-motion: no-preference) {
  .route-progress { animation: loading-route 1.2s infinite ease-in-out; }
  @keyframes loading-route {
    from { transform: translateX(-100%) scaleX(.45); }
    to { transform: translateX(100%) scaleX(.45); }
  }
}

@media (width < 960px) {
  :global(html:has(.has-tabbar:not(.hide-mobile-tabbar))) {
    scroll-padding-bottom: calc(82px + max(20px, env(safe-area-inset-bottom)));
  }
  .has-tabbar:not(.hide-mobile-tabbar)::after {
    content: ''; position: fixed; inset: auto 0 0; height: calc(82px + max(20px, env(safe-area-inset-bottom)));
    pointer-events: none; z-index: 29;
    background: linear-gradient(transparent, var(--color-bg) 49px);
  }
  .hide-mobile-tabbar .bottom-tabbar { display: none; }
  .has-tabbar:not(.hide-mobile-tabbar) .main-content { padding-bottom: calc(94px + max(20px, env(safe-area-inset-bottom))); }
}
.pwa-banner { display: flex; align-items: center; gap: 8px; border-radius: var(--radius-pill); padding: 4px 16px; }
.pwa-banner button {
  display: flex; align-items: center; gap: 8px; border: 0; border-radius: var(--radius-pill); padding: 4px 16px;
}
.pwa-banner { margin: 8px auto; }
.pwa-banner button { background: var(--lens-sheen), var(--lens-bg); box-shadow: var(--lens-shadow); }
.is-kiosk-room .pwa-banner { position: fixed; top: 0; left: 40%; z-index: 20; }
.bottom-tabbar {
  position: fixed; inset: auto 14px max(20px, env(safe-area-inset-bottom)); height: 66px;
  padding-inline: 6px;
  display: flex; justify-content: space-around; align-items: center;
  border-radius: var(--radius-pill); color: var(--color-ink-muted); z-index: 30;
}
.bottom-tabbar::before {
  content: ''; position: absolute; inset: 0; z-index: -1; border-radius: inherit;
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  background-color: var(--glass-underlay);
  box-shadow: var(--liquid-shadow);
  -webkit-backdrop-filter: blur(32px) saturate(2.1) brightness(var(--liquid-bright));
  backdrop-filter: blur(32px) saturate(2.1) brightness(var(--liquid-bright));
}
@media (prefers-reduced-transparency: reduce) {
  .bottom-tabbar::before {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
}
.tab-link, summary {
  display: grid; place-items: center; cursor: pointer; list-style: none;
  width: 64px; height: 50px; border-radius: var(--radius-pill); position: relative;
  transition: background-color var(--duration-base) var(--ease-out), box-shadow var(--duration-base) var(--ease-out), color var(--duration-fast) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (prefers-reduced-motion: no-preference) {
  :is(.tab-link, summary):active {
    scale: .9;
    transition-duration: var(--duration-base), var(--duration-base), var(--duration-fast), var(--duration-press);
    transition-timing-function: var(--ease-out);
  }
}
.tab-link[data-active], details[data-active] summary, details[open] summary {
  background-color: var(--lens-bg);
  background-image: var(--lens-sheen);
  box-shadow: var(--lens-shadow);
  color: var(--color-ink);
}
.dot { position: absolute; right: 13px; top: 12px; background: var(--color-danger); border-radius: 50%; width: 6px; height: 6px; }
.mobile-more-menu {
  position: absolute; inset: auto 0 calc(100% + 12px); display: grid; padding: 8px;
  border-radius: var(--radius-xl); color: var(--color-ink); max-height: calc(100dvh - 136px); overflow: auto;
  transform-origin: bottom right;
}
.more-menu-enter-active {
  transition: opacity 200ms var(--ease-out), scale 240ms var(--ease-spring-snappy), translate 240ms var(--ease-spring-snappy);
}
.more-menu-leave-active {
  pointer-events: none;
  transition: opacity 160ms var(--ease-in), scale 160ms var(--ease-in), translate 160ms var(--ease-in);
}
.more-menu-enter-from, .more-menu-leave-to { opacity: 0; scale: .92; translate: 0 8px; }
.mobile-more-menu a, .mobile-more-menu button {
  display: flex; align-items: center; gap: 14px; padding: 0 16px; min-height: 52px;
  border: 0; background: none; border-radius: var(--radius-md);
  transition: background-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (prefers-reduced-motion: no-preference) {
  .mobile-more-menu :is(a, button):active {
    scale: .97;
    transition-duration: var(--duration-fast), var(--duration-fast), var(--duration-press);
    transition-timing-function: var(--ease-out);
  }
}
.mobile-more-menu span { margin-left: auto; }
.mobile-more-menu a[aria-current], .mobile-more-menu :is(a,button):hover {
  background-color: var(--lens-bg);
  background-image: var(--lens-sheen);
}
@media (min-width: 960px) {
  .has-tabbar { padding-left: 88px; }
  .has-tabbar .main-content { padding: 24px; }
  .bottom-tabbar {
    inset: 50% auto auto 12px; transform: translateY(-50%); width: 64px; height: auto;
    flex-direction: column; gap: 6px; padding: 6px; border-radius: var(--radius-pill);
  }
  .tab-link, summary { width: 52px; height: 52px; }
  .mobile-more-menu { inset: 50% auto auto calc(100% + 12px); transform: translateY(-50%); width: 260px; transform-origin: left center; }
  .more-menu-enter-from, .more-menu-leave-to { translate: -8px 0; }
}
@media (prefers-reduced-motion: reduce) {
  .more-menu-enter-active, .more-menu-leave-active { transition: opacity 120ms ease-out; }
  .more-menu-enter-from, .more-menu-leave-to { scale: none; translate: none; }
}
</style>
