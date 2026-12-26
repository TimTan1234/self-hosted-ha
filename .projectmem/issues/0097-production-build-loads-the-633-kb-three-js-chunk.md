# #0097 Production build loads the 633 kB Three.js chunk on every page since 812d15a: pan.ts pulls shared app code into the spatial chunk

- 2026-12-26T10:11:59Z `issue`: Production build loads the 633 kB Three.js chunk on every page since 812d15a: pan.ts pulls shared app code into the spatial chunk [frontend/vite.config.ts]
- 2026-12-26T11:30:02Z `fix`: vite.config.ts keeps pan.ts out of the spatial chunk; first download of the production build 285 kB before, 123 kB after (compressed), no Three.js. Guarded by audit/spatial-lazy.spec.ts [frontend/vite.config.ts]
