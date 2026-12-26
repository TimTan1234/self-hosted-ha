<script setup lang="ts">
import { mdiCubeOutline, mdiHomeOutline } from '@mdi/js';
import type { RoomPortal } from '@/composables/useDashboardTelemetry';
import MdiIcon from '@/components/MdiIcon.vue';

defineProps<{ rooms: RoomPortal[]; switchable?: boolean }>();
const emit = defineEmits<{ enter3d: [] }>();
</script>

<template>
  <section class="bento-rooms" aria-label="空间总览">
    <div class="rooms-head">
      <h2>空间总览</h2>
      <button v-if="switchable" type="button" class="portal-3d-btn" @click="emit('enter3d')">
        <MdiIcon :path="mdiCubeOutline" :size="18" />3D 全景
      </button>
    </div>
    <div class="rooms-strip">
      <RouterLink
        v-for="room in rooms"
        :key="room.id"
        :to="'/room/' + encodeURIComponent(room.id)"
        class="room-portal"
        :class="{ lit: room.activeCount > 0 }"
        :style="room.tint ? { '--room-glow': room.tint } : undefined"
      >
        <div class="portal-top">
          <span class="portal-icon">
            <MdiIcon :path="room.icon || mdiHomeOutline" :size="20" />
          </span>
          <span v-if="room.has3d" class="portal-cube" aria-hidden="true">
            <MdiIcon :path="mdiCubeOutline" :size="16" />
          </span>
        </div>
        <div class="portal-bottom">
          <strong class="portal-name">{{ room.name }}</strong>
          <span v-if="room.activeCount > 0 || room.temp || room.pm25 != null" class="portal-meta tabular-nums">
            <template v-if="room.activeCount > 0">
              <span class="portal-live-dot" aria-hidden="true" />{{ room.activeCount }} 开启
            </template>
            <template v-if="room.temp">{{ room.activeCount > 0 ? ' · ' : '' }}{{ room.temp }}</template>
            <template v-else-if="room.pm25 != null">{{ room.activeCount > 0 ? ' · ' : '' }}PM2.5 {{ room.pm25 }}</template>
          </span>
        </div>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.bento-rooms {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.rooms-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.rooms-head h2 {
  font-size: var(--text-base);
  font-weight: 600;
  letter-spacing: -0.015em;
}

.portal-3d-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: inset 0 1px 0 var(--glass-hi), var(--shadow-tile);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 500;
  transition: scale var(--duration-spring) var(--ease-spring-snappy), filter var(--duration-fast) var(--ease-out);
}
@media (prefers-reduced-motion: no-preference) {
  .portal-3d-btn:enabled:active { scale: 0.94; transition-duration: var(--duration-press); }
}

.rooms-strip {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scrollbar-width: none;
  scroll-snap-type: x proximity;
  scroll-padding-inline: 16px;
  margin-inline: -16px;
  padding-inline: 16px;
  padding-bottom: 4px;
}
.rooms-strip::-webkit-scrollbar { display: none; }

@media (min-width: 768px) {
  .rooms-strip {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(184px, 1fr));
    gap: 12px;
    overflow: visible;
    scroll-padding-inline: 0;
    margin-inline: 0;
    padding-inline: 0;
    padding-bottom: 0;
  }
}

.room-portal {
  flex: 0 0 188px;
  scroll-snap-align: start;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 18px;
  min-width: 0;
  min-height: 112px;
  padding: 14px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  color: var(--color-ink);
  background:
    radial-gradient(120% 100% at 14% 12%, var(--room-glow, transparent), transparent 68%) padding-box,
    var(--bento-sheen) padding-box,
    linear-gradient(var(--bento-bg), var(--bento-bg)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: var(--shadow-tile);
  transition: box-shadow var(--duration-base) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy), filter var(--duration-fast) var(--ease-out);
}
.room-portal.lit {
  box-shadow: inset 0 1px 0 var(--glass-hi), var(--shadow-tile-on);
}
@media (hover: hover) and (pointer: fine) {
  .room-portal:hover {
    filter: brightness(1.06);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .room-portal:active { scale: 0.96; transition-duration: var(--duration-press); }
}
@media (prefers-reduced-transparency: reduce) {
  .room-portal, .portal-3d-btn {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
  }
}

.portal-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.portal-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: var(--glass-chip);
  color: var(--color-ink-muted);
  box-shadow: inset 0 1px 0 var(--glass-hi);
}
.room-portal.lit .portal-icon {
  background: color-mix(in oklab, var(--room-glow, var(--color-ok)) 42%, var(--color-surface-active));
  color: var(--color-ink);
}

.portal-cube {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  color: var(--color-ink-muted);
  background: var(--color-bg-subtle);
}

.portal-bottom {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.portal-name {
  font-size: var(--text-base);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.portal-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.portal-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-ok);
  flex: none;
}
</style>
