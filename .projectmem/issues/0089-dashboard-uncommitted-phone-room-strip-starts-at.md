# #0089 Dashboard (uncommitted): phone room strip starts at x=0 instead of 16 (no scroll-padding), pills are 36 px high (rule 44), tiles fade twice at the view switch

- 2026-12-26T04:30:35Z `issue`: Dashboard (uncommitted): phone room strip starts at x=0 instead of 16 (no scroll-padding), pills are 36 px high (rule 44), tiles fade twice at the view switch [frontend/src/components/dashboard/RoomsMatrixCard.vue, frontend/src/views/HomeView.vue]
- 2026-12-26T05:50:35Z `fix`: Room strip starts at 16 px, pills are 44 px high, only the outer part fades at the view switch; measured on a phone size [frontend/src/components/dashboard/RoomsMatrixCard.vue]
