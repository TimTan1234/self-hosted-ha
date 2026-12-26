# #0079 Garage: first visit shows a blank page for about 70 ms, the car follows about 280 ms after the numbers, no entrance motion

- 2026-12-25T08:10:37Z `issue`: Garage: first visit shows a blank page for about 70 ms, the car follows about 280 ms after the numbers, no entrance motion [frontend/src/components/details/GarageCanvas.vue:12]
- 2026-12-25T13:28:39Z `fix`: Garage: numbers and controls paint first, canvas is parked between visits, car preloaded when idle, entrance of 1.25 s. First visit 70 ms numbers, second visit the car after 25 ms [frontend/src/components/details/GarageCanvas.vue]
