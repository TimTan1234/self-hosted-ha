import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Keep long runs out of the normal test suite and serve the built PWA.
if (!Array.isArray(base.webServer)) throw new Error('Expected the isolated test stack');
export default defineConfig({
  ...base,
  testDir: './soak',
  webServer: base.webServer.map(server => ({
    ...server,
    command: server.command.replace('vite/bin/vite.js --host', 'vite/bin/vite.js preview --host'),
  })),
});
