<script setup lang="ts">
import { ref } from 'vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';

interface ScheduleRow {
  day: string;
  range: string;
  enabled: boolean;
}

const rows = ref<ScheduleRow[]>([
  { day: '周日', range: '08:00 – 22:00', enabled: true },
  { day: '周一', range: '07:00 – 22:00', enabled: false },
  { day: '周二', range: '07:00 – 22:00', enabled: true },
]);
</script>

<template>
  <section class="schedule-box">
    <header class="schedule-head">
      <h2>每周定时</h2>
      <span class="mock-tag">模拟数据 · 后端待扩</span>
    </header>
    <div v-for="row in rows" :key="row.day" class="schedule-row">
      <label class="schedule-label">
        <span>{{ row.day }} · <span class="tabular-nums">{{ row.range }}</span></span>
        <Switch v-model:checked="row.enabled" class="sdk-switch">
          <SwitchThumb class="sdk-switch-thumb" />
        </Switch>
      </label>
    </div>
  </section>
</template>

<style scoped>
.schedule-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.schedule-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: var(--space-1);
}

.schedule-head h2 {
  font-size: var(--text-sm);
  font-weight: 600;
}

.mock-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  color: var(--color-ink-subtle);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.schedule-row {
  border-top: 1px solid var(--color-border);
  padding-top: var(--space-2);
}

.schedule-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--touch-min);
  font-size: var(--text-sm);
  cursor: pointer;
}

.schedule-label :deep([data-slot='switch']) {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 48px;
  height: 28px;
  padding: 3px;
  flex-shrink: 0;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.schedule-label :deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.schedule-label :deep([data-slot='switch-thumb']) {
  display: block;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-ink);
  transition:
    transform var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.schedule-label :deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(20px);
  background: var(--color-accent-ink);
}

@media (prefers-reduced-motion: reduce) {
  .schedule-label :deep([data-slot='switch-thumb']) {
    transition: background-color var(--duration-fast) var(--ease-out);
  }
}
</style>
