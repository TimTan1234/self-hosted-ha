<script setup lang="ts">
import { computed, inject } from 'vue';
import { useConnectionStore } from '@/stores/connection';
import MdiIcon from '@/components/MdiIcon.vue';
import { TILE_CHILD_SUMMARY_KEY } from '@/utils/deviceGroups';

const props = withDefaults(
  defineProps<{
    name: string;
    statusText: string;
    iconPath: string;
    deviceType: string;
    active?: boolean;
    pending?: boolean;
    offline?: boolean;
    errorFlash?: boolean;
    moving?: boolean;
    wide?: boolean;
    modeAttr?: string | null;
    readOnly?: boolean;
    tileStyle?: Record<string, string>;
  }>(),
  {
    active: false,
    pending: false,
    offline: false,
    errorFlash: false,
    moving: false,
    wide: false,
    modeAttr: null,
    readOnly: false,
    tileStyle: undefined,
  },
);

const emit = defineEmits<{
  open: [];
}>();

const connection = useConnectionStore();
const uncertain = computed(() => connection.controlsBlocked &&
  (props.offline || !['ev_charger', 'vehicle'].includes(props.deviceType) || connection.awaitingSnapshot || connection.usingCachedSnapshot));
const childSummary = inject(TILE_CHILD_SUMMARY_KEY, null);

const fullStatusText = computed(() => {
  if (uncertain.value) return '等待状态同步';
  const badges = childSummary?.value ?? [];
  if (!badges.length || props.offline || props.pending || props.errorFlash) {
    return props.statusText;
  }
  return `${props.statusText} · ${badges.join(' · ')}`;
});
</script>

<template>
  <article
    class="tile"
    :class="{ 'tile-wide': wide }"
    :data-type="deviceType"
    :data-on="!uncertain && active ? 'true' : 'false'"
    :data-moving="moving ? 'true' : 'false'"
    :data-mode="modeAttr || undefined"
    :data-pending="pending ? 'true' : 'false'"
    :data-disabled="uncertain || offline ? 'true' : 'false'"
    :data-error="errorFlash ? 'true' : 'false'"
    :style="tileStyle"
  >
    <div class="tile-top">
      <span class="tile-icon">
        <slot name="icon">
          <MdiIcon :path="iconPath" :size="20" />
        </slot>
      </span>
      <div class="tile-corner">
        <span v-if="uncertain" class="state-badge" data-kind="pending">待确认</span>
        <span v-else-if="pending" class="state-badge" data-kind="pending">同步中</span>
        <span v-else-if="errorFlash" class="state-badge" data-kind="error">失败</span>
        <span v-else-if="offline" class="state-badge" data-kind="offline">离线</span>
        <span v-else-if="readOnly" class="state-badge" data-kind="readonly">只读</span>
        <slot name="corner" />
      </div>
    </div>

    <div class="tile-body">
      <button
        type="button"
        class="tile-open-btn"
        @click="emit('open')"
      >
        <span class="tile-name">{{ name }}<span class="sr-only">，</span></span>
        <span class="tile-status tabular-nums">{{ fullStatusText }}</span>
        <span class="sr-only">进入控制详情</span>
      </button>
      <slot name="below-status" />
    </div>

    <div v-if="$slots.extra" class="tile-extra">
      <slot name="extra" />
    </div>
  </article>
</template>

<style scoped>
.tile {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 10px;
  min-height: calc(var(--tile-min) + 24px);
  min-width: var(--tile-min);
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  overflow: hidden;
  transition:
    background-color var(--duration-base) var(--ease-out),
    border-color var(--duration-base) var(--ease-out);
}

.tile-wide {
  grid-column: span 2;
}

.tile[data-on='true'] {
  background: color-mix(in srgb, var(--color-accent) 12%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-accent) 34%, var(--color-border));
  box-shadow: var(--shadow-tile-active);
}

.tile[data-type='binary_sensor'][data-on='true'] {
  background: var(--color-surface);
  border-color: color-mix(in srgb, var(--color-ok) 32%, var(--color-border));
  box-shadow: none;
}

.tile[data-type='light']::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 54%;
  background: radial-gradient(
    ellipse at 32% 0%,
    rgba(var(--tile-lamp-rgb, 232, 93, 42), 0.16) 0%,
    transparent 72%
  );
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
  pointer-events: none;
}

.tile[data-type='light'][data-on='true']::before {
  opacity: 1;
}

.tile[data-type='climate'][data-mode='cool'] {
  background: color-mix(in srgb, var(--color-cool) 14%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-cool) 34%, var(--color-border));
}

.tile[data-type='climate'][data-mode='heat'] {
  background: color-mix(in srgb, var(--color-warm) 14%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-warm) 34%, var(--color-border));
}

.tile[data-pending='true'] {
  border-color: var(--color-accent);
}

.tile[data-error='true'] {
  border-color: var(--color-danger);
  box-shadow: 0 0 0 2px var(--color-danger-soft);
}

.tile[data-disabled='true'] {
  background: var(--color-bg-subtle);
  border-style: dashed;
}

.tile[data-disabled='true'] .tile-icon {
  opacity: 0.55;
}

.tile-top {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tile-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  flex-shrink: 0;
}

.tile[data-on='true'] .tile-icon {
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.tile[data-type='binary_sensor'][data-on='true'] .tile-icon {
  background: var(--color-ok-soft);
  color: var(--color-ok);
}

.tile[data-type='climate'][data-mode='cool'] .tile-icon {
  background: var(--color-cool);
  color: var(--color-accent-ink);
}

.tile[data-type='climate'][data-mode='heat'] .tile-icon {
  background: var(--color-warm);
  color: var(--color-accent-ink);
}

.tile-corner {
  position: relative;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--touch-min);
  flex-shrink: 0;
}

.state-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  text-box: trim-both cap alphabetic;
}

.state-badge[data-kind='pending'] {
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
}

.state-badge[data-kind='offline'] {
  background: var(--color-warn-soft);
  color: var(--color-warn);
}

.state-badge[data-kind='error'] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.state-badge[data-kind='readonly'] {
  background: var(--color-bg-subtle);
  color: var(--color-ink-subtle);
}

.tile-body {
  position: static;
  min-width: 0;
}

.tile-open-btn {
  position: static;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  width: 100%;
  min-width: 0;
  min-height: var(--touch-min);
  padding: 0;
  border: none;
  background: transparent;
}

.tile-open-btn::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: inherit;
}

.tile-name {
  position: relative;
  width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: var(--text-base);
  font-weight: 600;
  line-height: 1.3;
  color: var(--color-ink);
}

.tile-status {
  position: relative;
  width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  margin-top: 3px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.tile[data-on='true'] .tile-status {
  color: var(--color-accent-text);
  font-weight: 500;
}

.tile[data-type='binary_sensor'][data-on='true'] .tile-status {
  color: var(--color-ok);
  font-weight: 500;
}

.tile[data-type='climate'][data-mode='cool'] .tile-status {
  color: var(--color-cool);
  font-weight: 500;
}

.tile[data-type='climate'][data-mode='heat'] .tile-status {
  color: var(--color-warm);
  font-weight: 500;
}

.tile-extra {
  position: relative;
  z-index: 2;
  margin-top: auto;
}

:deep(.tile-power-btn) {
  position: relative;
  display: grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  padding: 0;
  border-radius: 50%;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-control);
  color: var(--color-ink-muted);
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

:deep(.tile-power-btn)::after {
  content: '';
  position: absolute;
  inset: -4px;
  border-radius: inherit;
  border: 2px solid var(--color-accent);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}

:deep(.tile-power-btn:hover:not(:disabled)) {
  border-color: var(--color-ink-subtle);
  color: var(--color-ink);
}

:deep(.tile-power-btn[data-active='true']) {
  background: var(--color-surface-active);
  border-color: color-mix(in srgb, var(--color-accent) 26%, transparent);
  color: var(--color-accent-text);
  box-shadow: var(--shadow-control);
}

.tile[data-type='climate'] :deep(.tile-power-btn[data-active='true'][data-mode='cool']) {
  background: var(--color-surface-active);
  border-color: color-mix(in srgb, var(--color-cool) 28%, transparent);
  color: var(--color-cool);
  box-shadow: var(--shadow-control);
}

.tile[data-type='climate'] :deep(.tile-power-btn[data-active='true'][data-mode='heat']) {
  background: var(--color-surface-active);
  border-color: color-mix(in srgb, var(--color-warm) 28%, transparent);
  color: var(--color-warm);
  box-shadow: var(--shadow-control);
}

:deep(.tile-power-btn[data-pending='true'])::after {
  opacity: 0.72;
}

@media (prefers-reduced-motion: no-preference) {
  :deep(.tile-power-btn[data-pending='true'])::after {
    animation: power-pulse 720ms ease-in-out infinite alternate;
  }
}

@keyframes power-pulse {
  from {
    opacity: 0.45;
    transform: scale(0.98);
  }
  to {
    opacity: 0.9;
    transform: scale(1.06);
  }
}

:deep(.tile-power-btn[data-error='true']) {
  border-color: var(--color-danger);
  box-shadow: 0 0 0 3px var(--color-danger-soft);
}

:deep(.tile-power-btn[data-error='true']:not([data-active='true'])) {
  color: var(--color-danger);
}

:deep(.tile-power-btn:disabled) {
  opacity: 0.55;
  cursor: not-allowed;
}

@media (max-width: 639px) {
  .tile { padding: 12px; }
  .tile-status { font-size: 13px; line-height: 1.45; text-wrap: balance; }
}

</style>
