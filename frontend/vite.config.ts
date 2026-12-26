import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig, loadEnv } from 'vite';

const spatialChunks = ['PerfTest', 'actors', 'pan', 'spatial', 'roomWorker', 'HomeRooms', 'RoomStage', 'GarageCanvas', 'useSpatialCanvas', 'useRoomLighting', 'room3d', 'glow'];
const srcDir = decodeURIComponent(new URL('./src', import.meta.url).pathname);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const apiTarget = env.VITE_API_PROXY || 'http://127.0.0.1:8000';
  const wsTarget = env.VITE_WS_PROXY || 'ws://127.0.0.1:8000';
  const proxy = {
    '/api': {
      target: apiTarget,
      changeOrigin: true,
    },
    '/health': {
      target: apiTarget,
      changeOrigin: true,
    },
    '/ws': {
      target: wsTarget,
      ws: true,
    },
  };

  return {
    plugins: [
      vue(),
      VitePWA({
        registerType: 'prompt',
        manifest: {
          id: '/',
          name: '家 · 智能家居',
          short_name: '家',
          description: '本地优先智能家居控制面板',
          lang: 'zh-CN',
          display: 'standalone',
          orientation: 'any',
          theme_color: '#0A0B0D',
          background_color: '#EEF0F3',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/icons/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/icons/icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globIgnores: spatialChunks.map(name => '**/' + name + '-*'),
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/ws/, /^\/health/],
          runtimeCaching: [
            {
              urlPattern: new RegExp('/assets/(?:(?:' + spatialChunks.join('|') + ')-[\\w-]+\\.(?:js|css)|[\\w-]+\\.bin)$'),
              handler: 'CacheFirst',
              options: { cacheName: 'spatial', expiration: { maxEntries: 24 } },
            },
            {
              urlPattern: ({ url }) =>
                url.pathname.startsWith('/api/') ||
                url.pathname.startsWith('/ws') ||
                url.pathname === '/health',
              handler: 'NetworkOnly',
            },
          ],
        },
      }),
    ],
    resolve: {
      alias: {
        '@': srcDir,
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.endsWith('/src/utils/glow.ts')) return 'glow';
            // The actor registry and room pan controller also use Vue, router and store helpers. Let Rollup
            // keep them out of the Three.js chunk so a card-only page never imports `spatial`.
            if (id.endsWith('/src/spatial/actors.ts') || id.endsWith('/src/spatial/pan.ts')) return;
            if (id.includes('/node_modules/three/') || id.includes('/src/spatial/')) return 'spatial';
            if (
              id.includes('/node_modules/vue/') ||
              id.includes('/node_modules/@vue/') ||
              id.includes('/node_modules/vue-router/') ||
              id.includes('/node_modules/pinia/')
            ) {
              return 'vendor-vue';
            }
          },
        },
      },
    },
    server: {
      host: true,
      port: 5173,
      proxy,
    },
    preview: {
      host: true,
      port: 4173,
      proxy,
    },
  };
});
