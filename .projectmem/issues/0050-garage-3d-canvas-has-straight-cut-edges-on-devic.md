# #0050 Garage 3D canvas has straight cut edges on device detail pages (phone padding, 480px tablet column) and a 15px scrollbar strip on desktop

- 2026-12-24T02:00:33Z `issue`: Garage 3D canvas has straight cut edges on device detail pages (phone padding, 480px tablet column) and a 15px scrollbar strip on desktop [frontend/src/components/details/GarageStage.vue]
- 2026-12-24T02:23:29Z `fix`: Canvas fills the viewport on detail pages and the whole drawer; no scrollbar gutter on 3D pages. Checked by rendering phone, tablet and drawer in the light theme: no straight edges. [frontend/src/components/details/GarageStage.vue]
