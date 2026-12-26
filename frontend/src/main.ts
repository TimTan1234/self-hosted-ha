import '@/styles/tokens.css';
import '@/styles/base.css';

import { createPinia } from 'pinia';
import { createApp } from 'vue';
import { consumeUrlToken, getToken, onUnauthorized } from '@/api/auth';
import { startSession, stopSession } from '@/api/session';
import { router } from '@/router';
import { useUiStore } from '@/stores/ui';
import App from './App.vue';

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);

const ui = useUiStore(pinia);
ui.initThemeSync();

consumeUrlToken();
const initialToken = getToken();
if (initialToken) {
  startSession(initialToken);
}

onUnauthorized(() => {
  stopSession();
  const current = router.currentRoute.value;
  if (current.name !== 'login') {
    void router.replace({
      name: 'login',
      query: { redirect: current.fullPath },
    });
  }
});

app.use(router);
// Fetch the shell chunk in parallel with the first route chunk; login never needs it.
if (location.pathname !== '/login') void import('@/components/AppShell.vue').catch(() => undefined);
app.mount('#app');

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const retryWhenOnline = () => window.addEventListener('online', registerPwa, { once: true });
  function registerPwa() {
    // The connection can drop during the startup delay or while either script loads.
    if (!navigator.onLine) return retryWhenOnline();
    void import('virtual:pwa-register').then(({ registerSW }) => {
      const updateSW = registerSW({
        immediate: true,
        onRegisterError: retryWhenOnline,
        onNeedRefresh() {
          ui.setPwaUpdate(true, () => updateSW(true));
        },
      });
    }, retryWhenOnline);
  }
  const schedulePwa = () => setTimeout(registerPwa, 2500);
  if (document.readyState === 'complete') {
    schedulePwa();
  } else {
    window.addEventListener('load', schedulePwa, { once: true });
  }
}
