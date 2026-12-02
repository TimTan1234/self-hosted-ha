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
app.mount('#app');

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const schedulePwa = () => {
    setTimeout(() => {
      void import('virtual:pwa-register').then(({ registerSW }) => {
        const updateSW = registerSW({
          immediate: true,
          onNeedRefresh() {
            ui.setPwaUpdate(true, () => updateSW(true));
          },
        });
      });
    }, 2500);
  };
  if (document.readyState === 'complete') {
    schedulePwa();
  } else {
    window.addEventListener('load', schedulePwa, { once: true });
  }
}
