<script setup lang="ts">
import { mdiChevronRight, mdiClockOutline, mdiHistory } from '@mdi/js';
import type { PulseTelemetry } from '@/composables/useDashboardTelemetry';
import MdiIcon from '@/components/MdiIcon.vue';

defineProps<{ pulse: PulseTelemetry }>();
</script>

<template>
  <section class="bento-card bento-pulse" aria-label="实时动态与定时">
    <div class="bento-head">
      <MdiIcon class="head-icon" :path="mdiHistory" :size="20" />
      <h2>实时动态</h2>
      <RouterLink to="/activity" class="pulse-more">
        全部<MdiIcon :path="mdiChevronRight" :size="18" />
      </RouterLink>
    </div>

    <RouterLink v-if="pulse.nextEvent" to="/automations" class="pulse-next">
      <MdiIcon :path="mdiClockOutline" :size="18" />
      <span class="pulse-next-name">{{ pulse.nextEvent.name }} · {{ pulse.nextEvent.phase }}</span>
      <span class="pulse-next-time tabular-nums">{{ pulse.nextEvent.dueText }}</span>
    </RouterLink>

    <ul v-if="pulse.recentItems.length" class="pulse-list">
      <li v-for="item in pulse.recentItems" :key="item.id" class="pulse-item">
        <span class="pulse-dot" :data-ok="item.ok || undefined" aria-hidden="true" />
        <div class="pulse-text">
          <strong>{{ item.title }}</strong>
          <span>{{ item.detail }}</span>
        </div>
        <time v-if="item.time" class="pulse-time tabular-nums">{{ item.time }}</time>
      </li>
    </ul>
  </section>
</template>

<style scoped src="./bento.css"></style>
<style scoped>
.head-icon { color: var(--color-ink-muted); flex: none; }

.pulse-more {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 44px;
  margin-block: -10px;
  padding-inline: 6px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  white-space: nowrap;
}

.pulse-next {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-input);
  background: var(--glass-chip);
  color: var(--color-ink);
  font-size: var(--text-sm);
  box-shadow: inset 0 1px 0 var(--glass-hi);
}
.pulse-next-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pulse-next-time {
  flex: none;
  color: var(--color-cool);
  font-weight: 500;
  white-space: nowrap;
}

.pulse-list {
  display: grid;
  gap: 10px;
}
.pulse-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-danger);
  flex: none;
}
.pulse-dot[data-ok] {
  background: var(--color-ok);
}
.pulse-text {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  overflow: hidden;
}
.pulse-text strong {
  font-size: var(--text-sm);
  font-weight: 600;
  white-space: nowrap;
  flex: none;
}
.pulse-text span {
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pulse-time {
  flex: none;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  white-space: nowrap;
}
</style>
