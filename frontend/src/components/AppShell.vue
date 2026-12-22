<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter, type RouteLocationNormalizedLoaded, type RouteLocationNormalized } from 'vue-router';
import {
  mdiChartAreaspline,
  mdiCogOutline,
  mdiCogSyncOutline,
  mdiCreation,
  mdiFloorPlan,
  mdiHistory,
  mdiHomeOutline,
  mdiLightningBoltOutline,
  mdiDotsHorizontal,
  mdiRefresh,
  mdiWeatherNight,
  mdiWhiteBalanceSunny,
} from '@mdi/js';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useUiStore } from '@/stores/ui';
import MdiIcon from './MdiIcon.vue';
import RecoveryNotice from './RecoveryNotice.vue';
import WakeIndicator from './assistant/WakeIndicator.vue';

const props = defineProps<{ background?: RouteLocationNormalizedLoaded }>();
const currentRoute = useRoute();
const route = computed(() => props.background ?? currentRoute);
const assistantStore = useAssistantStore();
const connection = useConnectionStore();
const ui = useUiStore();

const hideChrome = computed(() => Boolean(route.value.meta.hideChrome));
const hideTabbar = computed(
  () => Boolean(route.value.meta.hideChrome || route.value.meta.hideTabbar || ui.kioskMode),
);
const showRail = computed(() => !hideChrome.value && !ui.kioskMode);
const isKioskRoomView = computed(() => ui.kioskMode && route.value.name === 'room');

watch(() => route.value, (to) => {
  assistantStore.pageRoom = to.name === 'room' && typeof to.params.id === 'string' ? to.params.id || null : null;
}, { immediate: true });

const main = ref<HTMLElement>();
const mobileMore = ref<HTMLDetailsElement>();
const mobileMoreSummary = ref<HTMLElement>();
const isMoreActive = computed(() => !mobileNavItems.some(item => route.value.meta.nav === item.key));
function closeMobileMore(restoreFocus = false) {
  if (!mobileMore.value?.open) return;
  mobileMore.value.open = false;
  if (restoreFocus) mobileMoreSummary.value?.focus();
}
function dismissMobileMoreOutside(event: PointerEvent) {
  if (event.target instanceof Node && !mobileMore.value?.contains(event.target)) closeMobileMore();
}
onMounted(() => document.addEventListener('pointerdown', dismissMobileMoreOutside));
onUnmounted(() => document.removeEventListener('pointerdown', dismissMobileMoreOutside));
const router = useRouter();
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

// Observe the visible page, so opening a drawer leaves focus and scroll restoration to Dialog.
watch(() => route.value.fullPath, () => {
  closeMobileMore();
  entrance?.cancel();
  const el = main.value;
  if (!el || hideChrome.value || ui.kioskMode) return;
  if (document.activeElement?.matches('.rail-link:focus-visible, .tab-link:focus-visible')) {
    el.focus({ preventScroll: true });
  }
  if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    entrance = el.animate?.([{ opacity: .65 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
  }
}, { flush: 'post' });

const navItems = [
  { key: 'home', label: '首页', to: '/', icon: mdiHomeOutline },
  { key: 'room', label: '房间', to: '/room', icon: mdiFloorPlan },
  { key: 'insights', label: '环境与能源', to: '/insights', icon: mdiChartAreaspline },
  { key: 'scenes', label: '场景', to: '/scenes', icon: mdiLightningBoltOutline },
  { key: 'automations', label: '自动化', to: '/automations', icon: mdiCogSyncOutline },
  { key: 'activity', label: '动态', to: '/activity', icon: mdiHistory },
  { key: 'settings', label: '设置', to: '/settings', icon: mdiCogOutline },
] as const;
const mobileNavItems = navItems.filter(item =>
  ['home', 'room', 'scenes', 'automations'].includes(item.key),
);

const connectionMeta = computed(() => {
  if (connection.status === 'connected') return { label: '已连接', tone: 'ok' };
  if (connection.status === 'ha_offline') return { label: '中枢离线', tone: 'warn' };
  if (connection.wsStatus === 'connected') return { label: '同步中', tone: 'warn' };
  return { label: '正在连接', tone: 'danger' };
});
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
    class="app-shell"
    :class="{
      'has-rail': showRail,
      'has-tabbar': !hideTabbar,
      'has-fab': !hideChrome && !ui.kioskMode && assistantStore.enabled,
      'is-kiosk-room': isKioskRoomView,
      'is-insights': route.name === 'insights',
    }"
  >
    <a class="skip-link" href="#main-content">跳到主内容</a>
    <span class="sr-only" role="status" aria-live="polite">{{ statusAnnouncement }}</span>

    <div v-if="navigating" class="route-progress" role="status"><span class="sr-only">正在打开页面</span></div>
    <aside v-if="showRail" class="side-rail">
      <div class="rail-brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
            <path d="M7 19 20 8l13 11M10 17v13h20V17" stroke="currentColor" fill="none"
              stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
            <path d="M17 22h6v8h-6z" fill="#ffca82"/>
          </svg>
        </span>
        <div>
          <p class="brand-title">我的家</p>
          <p class="brand-sub">智能家居</p>
        </div>
      </div>

      <nav class="rail-nav" aria-label="主导航">
        <template v-for="item in navItems" :key="item.key">
          <p v-if="item.key === 'home'" class="rail-section">家庭</p>
          <p v-if="item.key === 'scenes'" class="rail-section">管理</p>
          <RouterLink
            :to="item.to"
            class="rail-link"
            :aria-current="route.meta.nav === item.key ? 'page' : undefined"
            :data-active="route.meta.nav === item.key || undefined"
          >
            <MdiIcon :path="item.icon" :size="20" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="rail-footer">
        <div class="rail-theme-seg" role="group" aria-label="外观主题">
          <button
            type="button"
            class="rail-theme-btn"
            :aria-pressed="!ui.isDarkActive"
            @click="ui.setTheme('light')"
          >
            <MdiIcon :path="mdiWhiteBalanceSunny" :size="15" />
            <span>浅色</span>
          </button>
          <button
            type="button"
            class="rail-theme-btn"
            :aria-pressed="ui.isDarkActive"
            @click="ui.setTheme('dark')"
          >
            <MdiIcon :path="mdiWeatherNight" :size="15" />
            <span>深色</span>
          </button>
        </div>

        <div class="rail-status" :data-tone="connectionMeta.tone">
          <span class="status-dot" aria-hidden="true" />
          <span>{{ connectionMeta.label }}</span>
        </div>
      </div>
    </aside>

    <div class="main-column">
      <WakeIndicator v-if="!hideChrome && !isKioskRoomView && !ui.screensaverActive" class="mic-banner" />
      <div
        v-if="!hideChrome && ui.pwaNeedRefresh"
        class="system-banner pwa-banner"
        role="status"
      >
        <span>发现新版本可用</span>
        <button type="button" class="banner-btn" @click="ui.triggerPwaUpdate()">
          <MdiIcon :path="mdiRefresh" :size="16" />
          <span>刷新以更新</span>
        </button>
      </div>

      <RecoveryNotice
        v-if="!hideChrome && !isKioskRoomView && connection.status !== 'connected'"
        class="system-banner"
      />

      <main ref="main" :aria-busy="navigating || undefined" id="main-content" class="main-content" tabindex="-1">
        <slot />
      </main>
    </div>

    <nav v-if="!hideTabbar" class="bottom-tabbar" aria-label="底部导航">
      <RouterLink
        v-for="item in mobileNavItems"
        :key="item.key"
        :to="item.to"
        class="tab-link"
        :aria-current="route.meta.nav === item.key ? 'page' : undefined"
        :data-active="route.meta.nav === item.key || undefined"
      >
        <MdiIcon :path="item.icon" :size="22" />
        <span>{{ item.key === "insights" ? "环境" : item.label }}</span>
      </RouterLink>
      <details ref="mobileMore" class="mobile-more" :data-active="isMoreActive || undefined" @keydown.esc.prevent.stop="closeMobileMore(true)">
        <summary ref="mobileMoreSummary">
          <MdiIcon :path="mdiDotsHorizontal" :size="22" />
          <span>更多</span>
          <span v-if="isMoreActive" class="sr-only">当前页面</span>
        </summary>
        <div class="mobile-more-menu" aria-label="更多页面">
          <RouterLink v-for="item in navItems.filter(item => !mobileNavItems.some(mobile => mobile.key === item.key))" :key="item.key" :to="item.to" :aria-current="route.meta.nav === item.key ? 'page' : undefined">
            <MdiIcon :path="item.icon" :size="20" />{{ item.label }}
          </RouterLink>
        </div>
      </details>
    </nav>

    <button
      v-if="!background && !hideChrome && !ui.kioskMode && assistantStore.enabled && !assistantStore.panelOpen"
      type="button"
      class="assistant-fab"
      :aria-label="`打开${assistantStore.name}`"
      @click="assistantStore.openPanel()"
    >
      <MdiIcon :path="mdiCreation" :size="20" />
      <span>{{ assistantStore.name }}</span>
      <span v-if="assistantStore.openPending.length" class="fab-badge tabular-nums">
        {{ assistantStore.openPending.length }}
      </span>
    </button>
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

.side-rail {
  display: none;
}

.mic-banner {
  position: sticky;
  top: env(safe-area-inset-top, 0px);
  z-index: 12;
  background: color-mix(in srgb, var(--color-accent) 10%, var(--color-bg));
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
}

.app-shell:not(.has-tabbar) .main-content {
  padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
}

.app-shell.is-insights .main-content { max-width: 1440px; }

.app-shell.is-kiosk-room .main-content {
  max-width: none;
  padding: 0;
  margin: 0;
}

.app-shell.has-tabbar .main-content {
  padding-bottom: calc(var(--tabbar-height) + var(--space-6) + env(safe-area-inset-bottom, 0px));
}

.app-shell.has-tabbar.has-fab:not(.is-kiosk-room) .main-content {
  padding-bottom: calc(var(--tabbar-height) + 84px + env(safe-area-inset-bottom, 0px));
}

.app-shell.has-fab:not(.has-tabbar):not(.is-kiosk-room) .main-content {
  padding-bottom: calc(84px + env(safe-area-inset-bottom, 0px));
}

.pwa-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4);
  font-size: var(--text-sm);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-accent-soft);
  color: var(--color-ink);
}

.banner-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface-elevated);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.banner-btn > span {
  text-box: trim-both cap alphabetic;
}

.bottom-tabbar {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 40;
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  min-height: calc(var(--tabbar-height) + env(safe-area-inset-bottom, 0px));
  padding-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
}

.tab-link {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: var(--touch-min);
  font-size: var(--text-xs);
  line-height: 1.2;
  white-space: nowrap;
  color: var(--color-ink-muted);
}

.tab-link span {
  text-box: trim-both cap alphabetic;
}

.tab-link[data-active],
.mobile-more[data-active] > summary {
  color: var(--color-accent-text);
  font-weight: 600;
}

@media (min-width: 900px) {
  .app-shell.has-rail {
    flex-direction: row;
  }

  .side-rail {
    position: sticky;
    top: 0;
    height: 100dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    width: var(--rail-width);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    padding: var(--space-5) var(--space-3);
    padding-left: calc(var(--space-3) + env(safe-area-inset-left, 0px));
    background: var(--color-surface);
    border-right: 1px solid var(--color-border);
  }

  .rail-brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 2px var(--space-2);
  }

  .brand-mark {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 13px;
    background: linear-gradient(145deg, #44657b, #152638);
    box-shadow: inset 0 0 0 1px #ffffff26, 0 4px 10px #07142419;
    color: #fff;
    flex-shrink: 0;
  }

  .brand-title {
    font-size: var(--text-lg);
    font-weight: 700;
    line-height: 1.15;
  }

  .brand-sub {
    font-size: var(--text-xs);
    color: var(--color-ink-subtle);
  }

  .rail-nav {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
  }

  .rail-section {
    padding: 8px 14px 5px;
    font-size: 12px;
    color: var(--color-ink-subtle);
    letter-spacing: .14em;
  }
  .rail-section:not(:first-child) { margin-top: 12px; }

  .rail-link {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-height: var(--touch-min);
    padding: 0 var(--space-3);
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    color: var(--color-ink-muted);
    font-size: var(--text-sm);
    font-weight: 500;
    line-height: 1.2;
    transition:
      background-color var(--duration-fast) var(--ease-out),
      color var(--duration-fast) var(--ease-out);
  }

  .rail-link span,
  .rail-status span,
  .rail-theme-btn span {
    text-box: trim-both cap alphabetic;
  }

  .rail-link:hover {
    background: var(--color-bg-subtle);
    color: var(--color-ink);
  }

  .rail-link[data-active] {
    background: var(--color-accent-soft);
    color: var(--color-accent-text);
    font-weight: 600;
  }

  .rail-link[data-active]::before {
    content: '';
    position: absolute;
    inset: 12px auto 12px 0;
    width: 3px;
    border-radius: var(--radius-pill);
    background: currentColor;
  }
  .rail-footer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: var(--space-4);
    border-top: 1px solid var(--color-border);
  }

  .rail-theme-seg {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px;
    padding: 3px;
    border-radius: var(--radius-pill);
    background: var(--color-bg-subtle);
  }

  .rail-theme-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: var(--touch-min);
    padding: 0 8px;
    border: none;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--color-ink-muted);
    font-size: var(--text-xs);
    font-weight: 500;
    line-height: 1.2;
    transition:
      background-color var(--duration-fast) var(--ease-out),
      color var(--duration-fast) var(--ease-out),
      box-shadow var(--duration-fast) var(--ease-out);
  }

  .rail-theme-btn[aria-pressed='true'] {
    background: var(--color-surface-active);
    color: var(--color-ink);
    font-weight: 600;
    box-shadow: var(--shadow-control);
  }

  .rail-status {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 2px var(--space-2);
    font-size: var(--text-xs);
    line-height: 1.2;
    color: var(--color-ink-subtle);
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-pill);
    background: var(--color-ok);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-ok) 12%, transparent);
  }

  .rail-status:not([data-tone='ok']) .status-dot { box-shadow: none; }

  .rail-status[data-tone='warn'] .status-dot {
    background: var(--color-warn);
  }

  .rail-status[data-tone='danger'] .status-dot {
    background: var(--color-danger);
  }

  .bottom-tabbar {
    display: none;
  }

  .app-shell.has-tabbar .main-content {
    padding: var(--space-6);
  }

  .app-shell.has-fab:not(.is-kiosk-room) .main-content {
    padding-bottom: calc(84px + env(safe-area-inset-bottom, 0px));
  }
}

.assistant-fab {
  position: fixed;
  right: max(var(--space-4), env(safe-area-inset-right, 0px));
  bottom: calc(var(--tabbar-height) + var(--space-4) + env(safe-area-inset-bottom, 0px));
  z-index: 42;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: max(48px, var(--touch-min));
  padding: 0 var(--space-4);
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  box-shadow: var(--shadow-sheet);
}

.assistant-fab > span {
  text-box: trim-both cap alphabetic;
}

.assistant-fab:hover {
  background: var(--color-accent-hover);
}

.fab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  padding: 2px 6px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 700;
  line-height: 1.1;
}

@media (min-width: 900px) {
  .assistant-fab {
    right: var(--space-6);
    bottom: max(var(--space-6), env(safe-area-inset-bottom, 0px));
  }
}

.app-shell:not(.has-tabbar) .assistant-fab {
  bottom: max(var(--space-4), env(safe-area-inset-bottom, 0px));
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

@media (max-width: 899px) {
  .bottom-tabbar { grid-template-columns: repeat(5,minmax(0,1fr)); }
  .tab-link { min-width: 0; font-size: clamp(11px, 3.2vw, 13px); gap: 5px; }
  .tab-link[data-active], .mobile-more[data-active] > summary {
    background: linear-gradient(var(--color-accent-soft), transparent);
  }
  .tab-link[data-active]::before, .mobile-more[data-active] > summary::before {
    content: ''; position: absolute; top: 0; width: 28px; height: 3px;
    border-radius: 0 0 3px 3px; background: currentColor;
  }
  .assistant-fab { width: 48px; padding: 0; justify-content: center; }
  .assistant-fab > span:not(.fab-badge) { display: none; }
  .fab-badge { position: absolute; right: -6px; top: -6px; }
}

.mobile-more { position: relative; min-width: 0; }
.mobile-more > summary {
  position: relative; display: flex; min-height: var(--tabbar-height); flex-direction: column; align-items: center; justify-content: center;
  gap: 5px; list-style: none; cursor: pointer; font-size: clamp(11px, 3.2vw, 13px);
}
.mobile-more > summary::-webkit-details-marker { display: none; }
.mobile-more-menu {
  position: absolute; right: 4px; bottom: calc(100% + 8px); display: grid; min-width: 176px; gap: 4px;
  padding: 8px; border: 1px solid var(--color-border); border-radius: var(--radius-md);
  background: var(--color-surface-elevated); box-shadow: var(--shadow-sheet);
}
.mobile-more-menu a { display: flex; align-items: center; gap: 10px; padding: 0 12px; border-radius: var(--radius-sm); }
.mobile-more-menu a[aria-current='page'] { color: var(--color-accent-text); background: var(--color-accent-soft); }
</style>
