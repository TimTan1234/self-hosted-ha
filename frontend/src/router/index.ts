import { createRouter, createWebHistory, type LocationQueryRaw, type RouteRecordRaw } from 'vue-router';
import './swipe';
import { opensDeviceDrawer } from './deviceDrawer';
import { getToken, setToken } from '@/api/auth';
import { startSession } from '@/api/session';
import { useAssistantStore } from '@/stores/assistant';
import { useUiStore } from '@/stores/ui';

export function isSafeRedirect(target: unknown): target is string {
  return (
    typeof target === 'string' &&
    target.startsWith('/') &&
    !target.startsWith('//') &&
    !target.startsWith('/login')
  );
}

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/LoginView.vue'),
    meta: { public: true, hideChrome: true, title: '登录 · 家' },
  },
  {
    path: '/',
    name: 'home',
    component: () => import('@/views/HomeView.vue'),
    meta: { nav: 'home', title: '首页 · 家' },
  },
  {
    path: '/room/:id?',
    name: 'room',
    component: () => import('@/views/RoomView.vue'),
    meta: { nav: 'room', title: '房间 · 家' },
  },
  {
    path: '/insights',
    name: 'insights',
    props: route => ({
      sensor: typeof route.query.sensor === 'string' ? route.query.sensor : undefined,
      hours: route.query.hours === '1' || route.query.hours === '6' ? Number(route.query.hours) : 24,
    }),
    component: () => import('@/views/InsightsView.vue'),
    meta: { nav: 'insights', title: '环境与能源 · 家' },
  },
  {
    path: '/device/:alias',
    name: 'device',
    component: () => import('@/views/DeviceDetailView.vue'),
    meta: { nav: 'room', hideTabbar: true, title: '设备控制 · 家' },
  },
  {
    path: '/scenes',
    name: 'scenes',
    component: () => import('@/views/ScenesView.vue'),
    meta: { nav: 'scenes', title: '场景 · 家' },
  },
  {
    path: '/automations',
    name: 'automations',
    component: () => import('@/views/AutomationsView.vue'),
    meta: { nav: 'automations', title: '自动化 · 家' },
  },
  {
    path: '/activity',
    name: 'activity',
    component: () => import('@/views/ActivityView.vue'),
    meta: { nav: 'activity', title: '动态 · 家' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { nav: 'settings', title: '设置 · 家' },
  },
  {
    path: '/discovery',
    name: 'discovery',
    component: () => import('@/views/DiscoveryView.vue'),
    meta: { nav: 'settings', hideTabbar: true, title: '添加设备 · 家' },
  },
];


routes.push({
  path: '/:pathMatch(.*)*',
  redirect: '/',
});

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, from, savedPosition) {
    if (opensDeviceDrawer(to, from)) return false;
    if (savedPosition) {
      return savedPosition;
    }
    if (to.name === 'insights' && from.name === 'insights' && !to.hash) return false;
    if (to.hash) {
      return { el: to.hash };
    }
    return { left: 0, top: 0 };
  },
});

router.beforeEach((to) => {
  const ui = useUiStore();

  if (to.query.kiosk === '1') {
    const roomParam =
      typeof to.query.room === 'string' && to.query.room
        ? to.query.room
        : to.name === 'room' && typeof to.params.id === 'string' && to.params.id
          ? to.params.id
          : null;
    ui.setKiosk(true, roomParam);
  } else if (to.query.kiosk === '0') {
    ui.setKiosk(false, null);
  }

  const rawUrlToken = to.query.token;
  if (rawUrlToken !== undefined) {
    const candidate = Array.isArray(rawUrlToken) ? rawUrlToken[0] : rawUrlToken;
    if (typeof candidate === 'string' && candidate.trim()) {
      setToken(candidate.trim());
    }
    const nextQuery: LocationQueryRaw = { ...to.query };
    delete nextQuery.token;
    return {
      path: to.path,
      query: nextQuery,
      hash: to.hash,
      replace: true,
    };
  }

  const isPublic = Boolean(to.meta.public);
  if (isPublic && to.name !== 'login') {
    return true;
  }

  const token = getToken();
  if (!token && !isPublic) {
    return {
      name: 'login',
      query: isSafeRedirect(to.fullPath) ? { redirect: to.fullPath } : undefined,
      replace: true,
    };
  }

  if (token) {
    startSession(token);
    if (to.name === 'login') {
      const target = isSafeRedirect(to.query.redirect) ? to.query.redirect : '/';
      return { path: target, replace: true };
    }
    if (ui.kioskMode && ui.kioskRoom && to.name === 'home') {
      return { name: 'room', params: { id: ui.kioskRoom }, query: to.query, replace: true };
    }
  }

  return true;
});

router.afterEach((to, from, failure) => {
  if (failure) return;
  if (typeof document !== 'undefined' && typeof to.meta.title === 'string') {
    document.title = to.meta.title;
  }
  if (to.path !== from.path) {
    const assistant = useAssistantStore();
    if (assistant.liveActive) {
      assistant.stopLive();
    }
  }
});
