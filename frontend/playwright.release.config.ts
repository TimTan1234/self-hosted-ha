import { defineConfig } from '@playwright/test';
import preview from './playwright.soak.config';

export default defineConfig({
  ...preview,
  testDir: './audit',
  use: { ...preview.use, serviceWorkers: 'block', reducedMotion: 'reduce' },
});
