# #0099 mobile.spec.ts "phone layout and touch controls" fails: the status pills moved into .home-header and reach 16 px beyond it on phones

- 2026-12-26T11:01:04Z `issue`: mobile.spec.ts "phone layout and touch controls" fails: the status pills moved into .home-header and reach 16 px beyond it on phones [frontend/src/views/HomeView.vue]
- 2026-12-26T11:30:04Z `fix`: Phone header takes the 16 px page margin as its own padding, so the pills scroll inside it; mobile.spec.ts passes light and dark without a test change [frontend/src/views/HomeView.vue]
