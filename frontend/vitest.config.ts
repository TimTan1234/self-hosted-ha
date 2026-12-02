import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

const srcDir = decodeURIComponent(new URL('./src', import.meta.url).pathname);

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': srcDir,
    },
  },
  test: {
    environment: 'happy-dom',
    globals: false,
    clearMocks: true,
    restoreMocks: true,
    include: ['src/__tests__/**/*.spec.ts'],
  },
});
