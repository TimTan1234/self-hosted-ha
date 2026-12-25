<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { mdiChevronDoubleRight, mdiCheck } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';

const props = withDefaults(
  defineProps<{
    label: string;
    confirmedLabel?: string;
    tone?: 'accent' | 'ok' | 'danger';
    disabled?: boolean;
    pending?: boolean;
    ariaLabel?: string;
  }>(),
  {
    confirmedLabel: '已发送',
    tone: 'accent',
    disabled: false,
    pending: false,
    ariaLabel: undefined,
  },
);

const emit = defineEmits<{
  confirm: [];
}>();

const THUMB_SIZE = 56;
const TRACK_PAD = 4;
const CONFIRM_THRESHOLD = 0.85;

const trackEl = ref<HTMLElement | null>(null);
const thumbEl = ref<HTMLElement>();
const dragging = ref(false);
const progress = ref(0);
const justConfirmed = ref(false);
const lockedEnd = ref(false);
const incompleteHint = ref(false);
let activePointerId: number | null = null;
let startX = 0;
let maxTravel = 200;
let feedbackTimer: ReturnType<typeof setTimeout> | null = null;
const travelPx = ref(200);
let trackObserver: ResizeObserver | undefined;

const isBlocked = computed(() => props.disabled || props.pending);
watch([() => props.label, isBlocked], () => {
  activePointerId = null;
  dragging.value = false;
  progress.value = 0;
  incompleteHint.value = false;
  if (!justConfirmed.value) lockedEnd.value = false;
});

function clearFeedbackTimer(): void {
  if (feedbackTimer !== null) {
    clearTimeout(feedbackTimer);
    feedbackTimer = null;
  }
}

function measureMaxTravel(): number {
  const width = trackEl.value?.clientWidth ?? 260;
  return Math.max(40, width - (thumbEl.value?.offsetWidth || THUMB_SIZE) - TRACK_PAD * 2);
}

function syncTravel(): void {
  maxTravel = measureMaxTravel();
  travelPx.value = maxTravel;
}

const pct = computed(() => Math.round(progress.value * 100));
const visualProgress = computed(() => (lockedEnd.value ? 1 : progress.value));
const thumbOffsetPx = computed(() => Math.round(visualProgress.value * travelPx.value));

const fillScale = computed(() => Number(visualProgress.value.toFixed(3)));
const showFill = computed(() => visualProgress.value > 0.01);
const labelOpacity = computed(() => (dragging.value ? Number(Math.max(0, 1 - progress.value * 1.45).toFixed(3)) : 1));

function triggerConfirm(): void {
  justConfirmed.value = true;
  lockedEnd.value = true;
  incompleteHint.value = false;
  progress.value = 0;
  emit('confirm');
  clearFeedbackTimer();
  feedbackTimer = setTimeout(() => {
    justConfirmed.value = false;
    lockedEnd.value = false;
  }, 1200);
}

function showIncompleteHint(): void {
  incompleteHint.value = true;
  clearFeedbackTimer();
  feedbackTimer = setTimeout(() => {
    incompleteHint.value = false;
  }, 1600);
}

function onPointerDown(event: PointerEvent): void {
  if (isBlocked.value || (event.button !== undefined && event.button !== 0)) return;
  if (lockedEnd.value) {
    lockedEnd.value = false;
    justConfirmed.value = false;
    clearFeedbackTimer();
  }
  syncTravel();
  activePointerId = event.pointerId;
  startX = event.clientX - progress.value * maxTravel;
  dragging.value = true;
  incompleteHint.value = false;
  const target = event.currentTarget as HTMLElement | null;
  try {
    target?.setPointerCapture(event.pointerId);
  } catch {
    // Ignore pointer capture errors in headless environments
  }
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value || event.pointerId !== activePointerId) return;
  const delta = event.clientX - startX;
  const next = Math.max(0, Math.min(1, delta / maxTravel));
  progress.value = next;
}

function finishPointerDrag(event: PointerEvent, cancelled = false): void {
  if (!dragging.value || event.pointerId !== activePointerId) return;
  dragging.value = false;
  activePointerId = null;
  const target = event.currentTarget as HTMLElement | null;
  try {
    if (target?.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
  } catch {
    // Ignore
  }

  if (!cancelled && progress.value >= CONFIRM_THRESHOLD && !isBlocked.value) {
    triggerConfirm();
    return;
  }
  const hadSmallMove = progress.value > 0.02 || !cancelled;
  progress.value = 0;
  if (!cancelled && hadSmallMove) {
    showIncompleteHint();
  }
}

function onTrackClick(): void {
  if (isBlocked.value || dragging.value || justConfirmed.value) return;
  showIncompleteHint();
}

function onThumbKeydown(event: KeyboardEvent): void {
  if (isBlocked.value) return;
  if (lockedEnd.value) {
    lockedEnd.value = false;
    justConfirmed.value = false;
    clearFeedbackTimer();
  }
  if (event.key === 'ArrowRight' || event.key === 'PageUp') {
    event.preventDefault();
    const next = Math.min(1, progress.value + 0.25);
    progress.value = next;
    if (next >= CONFIRM_THRESHOLD) {
      triggerConfirm();
    }
  } else if (event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'Escape') {
    event.preventDefault();
    progress.value = 0;
  } else if (event.key === 'End') {
    event.preventDefault();
    progress.value = 1;
    triggerConfirm();
  }
}

onMounted(() => {
  syncTravel();
  if (typeof ResizeObserver !== 'undefined' && trackEl.value) {
    trackObserver = new ResizeObserver(syncTravel);
    trackObserver.observe(trackEl.value);
  }
});

onUnmounted(() => {
  trackObserver?.disconnect();
  clearFeedbackTimer();
});
</script>

<template>
  <div class="swipe-wrap" data-drawer-no-drag :data-tone="tone" :data-disabled="isBlocked || undefined">
    <div
      ref="trackEl"
      class="swipe-track"
      :data-dragging="dragging || undefined"
      :data-confirmed="lockedEnd || undefined"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="finishPointerDrag($event, false)"
      @pointercancel="finishPointerDrag($event, true)"
      @click="onTrackClick"
    >
      <div
        class="swipe-fill"
        aria-hidden="true"
        :style="{ transform: `scaleX(${fillScale})`, opacity: showFill ? 1 : 0 }"
      />
      <span class="swipe-label" :style="{ opacity: labelOpacity }">
        {{
          justConfirmed
            ? confirmedLabel
            : pending
              ? '正在发送…'
              : incompleteHint
                ? '滑到底'
                : label
        }}
      </span>

      <div
        ref="thumbEl" role="slider"
        tabindex="0"
        class="swipe-thumb"
        :aria-label="ariaLabel || `${label}（向右滑到底或按方向键确认）`"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="pct"
        :aria-disabled="isBlocked || undefined"
        :style="{ transform: `translateX(${thumbOffsetPx}px)` }"
        @keydown="onThumbKeydown"
      >
        <MdiIcon :path="justConfirmed ? mdiCheck : mdiChevronDoubleRight" :size="22" />
      </div>
    </div>
    <p class="sr-only">防误触滑动确认 · 键盘可用右方向键分步确认</p>
  </div>
</template>

<style scoped>
.swipe-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.swipe-wrap[data-disabled] {
  opacity: 0.55;
}

.swipe-track {
  position: relative;
  display: flex;
  align-items: center;
  height: var(--slide-height, 64px);
  padding: 4px;
  border-radius: var(--radius-pill);
  background: var(--groove-bg);
  box-shadow: var(--groove-shadow);
  user-select: none;
  touch-action: pan-y;
  overflow: hidden;
  cursor: grab;
}

.swipe-track[data-dragging] {
  cursor: grabbing;
}

.swipe-wrap[data-disabled] .swipe-track {
  cursor: not-allowed;
}

.swipe-fill {
  position: absolute;
  inset: 0;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  transform-origin: left center;
  pointer-events: none;
}

.swipe-wrap[data-tone='ok'] .swipe-fill {
  background: var(--color-ok-soft);
}

.swipe-wrap[data-tone='danger'] .swipe-fill {
  background: var(--color-danger-soft);
}

.swipe-label {
  position: relative;
  z-index: 1;
  width: 100%;
  text-align: center;
  padding-inline: 60px;
  font-size: var(--slide-font, var(--text-base));
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
  color: var(--color-ink);
  pointer-events: none;
}
.swipe-track:not([data-dragging]) .swipe-label {
  transition: opacity var(--duration-fast) var(--ease-out);
}

.swipe-thumb {
  position: absolute;
  left: 4px;
  top: 0;
  bottom: 0;
  margin-block: auto;
  z-index: 2;
  display: grid;
  place-items: center;
  width: calc(var(--slide-height, 64px) - 8px);
  height: calc(var(--slide-height, 64px) - 8px);
  border-radius: 50%;
  background: var(--color-ink);
  color: var(--color-accent-ink);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 45%), 0 4px 14px rgb(0 0 0 / 28%);
}

.swipe-thumb:focus-visible {
  box-shadow: var(--ring-focus);
}

@media (prefers-reduced-motion: no-preference) {
  .swipe-track:not([data-dragging]) .swipe-thumb {
    transition: transform var(--duration-spring) var(--ease-spring-snappy);
  }
  .swipe-track:not([data-dragging]) .swipe-fill {
    transition:
      transform var(--duration-spring) var(--ease-spring-snappy),
      opacity var(--duration-fast) var(--ease-out);
  }
  .swipe-track[data-confirmed] .swipe-thumb svg {
    animation: swipe-check-pop 280ms var(--ease-spring-snappy) both;
  }
}
@keyframes swipe-check-pop {
  from { opacity: 0; scale: .6; }
}

</style>
