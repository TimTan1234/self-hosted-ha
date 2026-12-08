<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import {
  mdiCogOutline,
  mdiCogSyncOutline,
  mdiCreation,
  mdiFloorPlan,
  mdiHistory,
  mdiHomeOutline,
  mdiLightningBoltOutline,
  mdiRefresh,
  mdiWeatherNight,
  mdiWhiteBalanceSunny,
  mdiWifi,
  mdiWifiAlert,
  mdiWifiOff,
} from '@mdi/js';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useUiStore } from '@/stores/ui';
import MdiIcon from './MdiIcon.vue';

const route = useRoute();
const assistantStore = useAssistantStore();
const connection = useConnectionStore();
const ui = useUiStore();

const hideChrome = computed(() => Boolean(route.meta.hideChrome));
const hideTabbar = computed(
  () => Boolean(route.meta.hideChrome || route.meta.hideTabbar || ui.kioskMode),
);
const showRail = computed(() => !hideChrome.value && !ui.kioskMode);
const isKioskRoomView = computed(() => ui.kioskMode && route.name === 'room');

const navItems = [
  { key: 'home', label: '首页', to: '/', icon: mdiHomeOutline },
  { key: 'room', label: '房间', to: '/room', icon: mdiFloorPlan },
  { key: 'scenes', label: '场景', to: '/scenes', icon: mdiLightningBoltOutline },
  { key: 'automations', label: '自动化', to: '/automations', icon: mdiCogSyncOutline },
  { key: 'activity', label: '动态', to: '/activity', icon: mdiHistory },
  { key: 'settings', label: '设置', to: '/settings', icon: mdiCogOutline },
] as const;

const connectionMeta = computed(() => {
  switch (connection.status) {
    case 'connected':
      return {
        label: '已连接',
        icon: mdiWifi,
        tone: 'ok',
        banner: null,
      };
    case 'ha_offline':
      return {
        label: '中枢离线',
        icon: mdiWifiAlert,
        tone: 'warn',
        banner: '中枢离线：后端暂未连接到 Home Assistant，所有设备控制已暂停',
      };
    default:
      return {
        label: '离线 · 数据可能已过期',
        icon: mdiWifiOff,
        tone: 'danger',
        banner:
          connection.wsStatus === 'disconnected'
            ? connection.usingCachedSnapshot
              ? '离线 · 数据可能已过期（当前显示上次保存的快照）'
              : '离线 · 数据可能已过期，正在尝试重新连接后端'
            : null,
      };
  }
});
const isDarkActive = computed(() => {
  if (ui.theme === 'dark') return true;
  if (ui.theme === 'light') return false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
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
    else statusAnnouncement.value = '网络连接已断开，当前显示离线快照';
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
    }"
  >
    <a class="skip-link" href="#main-content">跳到主内容</a>
    <span class="sr-only" role="status" aria-live="polite">{{ statusAnnouncement }}</span>

    <aside v-if="showRail" class="side-rail">
      <div class="rail-brand">
        <span class="brand-mark" aria-hidden="true">
          <MdiIcon :path="mdiHomeOutline" :size="18" />
        </span>
        <div>
          <p class="brand-title">家</p>
          <p class="brand-sub">智能家居</p>
        </div>
      </div>

      <nav class="rail-nav" aria-label="主导航">
        <RouterLink
          v-for="item in navItems"
          :key="item.key"
          :to="item.to"
          class="rail-link"
          :aria-current="route.meta.nav === item.key ? 'page' : undefined"
          :data-active="route.meta.nav === item.key || undefined"
        >
          <MdiIcon :path="item.icon" :size="20" />
          <span>{{ item.label }}</span>
        </RouterLink>
      </nav>

      <div class="rail-footer">
        <div class="rail-theme-seg" role="group" aria-label="外观主题">
          <button
            type="button"
            class="rail-theme-btn"
            :aria-pressed="!isDarkActive"
            @click="ui.setTheme('light')"
          >
            <MdiIcon :path="mdiWhiteBalanceSunny" :size="15" />
            <span>浅色</span>
          </button>
          <button
            type="button"
            class="rail-theme-btn"
            :aria-pressed="isDarkActive"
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

      <div
        v-if="!hideChrome && !isKioskRoomView && connectionMeta.banner"
        class="system-banner"
        :data-tone="connectionMeta.tone"
        role="status"
      >
        <MdiIcon :path="connectionMeta.icon" :size="18" />
        <span>{{ connectionMeta.banner }}</span>
      </div>

      <main id="main-content" class="main-content" tabindex="-1">
        <slot />
      </main>
    </div>

    <nav v-if="!hideTabbar" class="bottom-tabbar" aria-label="底部导航">
      <RouterLink
        v-for="item in navItems"
        :key="item.key"
        :to="item.to"
        class="tab-link"
        :aria-current="route.meta.nav === item.key ? 'page' : undefined"
        :data-active="route.meta.nav === item.key || undefined"
      >
        <MdiIcon :path="item.icon" :size="22" />
        <span>{{ item.label }}</span>
      </RouterLink>
    </nav>

    <button
      v-if="!hideChrome && !ui.kioskMode && assistantStore.enabled && !assistantStore.panelOpen"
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

.system-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4);
  font-size: var(--text-sm);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}

.system-banner[data-tone='warn'] {
  background: var(--color-warn-soft);
  color: var(--color-warn);
}

.system-banner[data-tone='danger'] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.pwa-banner {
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
  grid-template-columns: repeat(6, 1fr);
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

.tab-link[data-active] {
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
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: var(--color-ink);
    color: var(--color-surface);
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

  .rail-link {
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
    min-height: 36px;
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
  }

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
</style>
