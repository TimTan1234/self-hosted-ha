<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { mdiDotsHorizontal } from '@mdi/js';
import type { Scene } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useConnectionStore } from '@/stores/connection';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import { resolveSceneIcon } from '@/utils/deviceMeta';

const props = withDefaults(
  defineProps<{
    scene: Scene;
    showDetailsTrigger?: boolean;
  }>(),
  {
    showDetailsTrigger: true,
  },
);

const SceneDetailDialog = defineAsyncComponent(() => import('./SceneDetailDialog.vue'));

const scenesStore = useScenesStore();
const connection = useConnectionStore();
const ui = useUiStore();
const dialogOpen = ref(false);

const devices = useDevicesStore();
const multipleRooms = computed(() => new Set(
  props.scene.actions.map(a => devices.byAlias[a.device]?.room).filter(Boolean),
).size > 1);
const running = computed(() => scenesStore.isRunning(props.scene.id));
const disabled = computed(() => running.value || connection.controlsBlocked);

watch(
  () => ui.screensaverActive,
  (active) => {
    if (active) {
      dialogOpen.value = false;
    }
  },
);

async function runAndClose(): Promise<void> {
  await scenesStore.executeScene(props.scene.id);
  dialogOpen.value = false;
}
</script>

<template>
  <div class="scene-chip-group" :data-loading="running || undefined">
    <button
      type="button"
      class="scene-chip-run"
      :class="{ 'no-details': !showDetailsTrigger }"
      :disabled="disabled"
      @click="scenesStore.executeScene(scene.id)"
    >
      <MdiIcon :path="resolveSceneIcon(scene.icon)" :size="18" />
      <span>{{ running ? '执行中…' : scene.name }}</span>
      <span v-if="multipleRooms && !running" class="scope">跨房间</span>
      <span v-if="scene.auto?.enabled && !running" class="scene-chip-auto">自动</span>
    </button>

    <button
      v-if="showDetailsTrigger"
      type="button"
      class="scene-chip-info"
      :aria-label="`查看${scene.name}包含的动作`"
      @click="dialogOpen = true"
    >
      <MdiIcon :path="mdiDotsHorizontal" :size="18" />
    </button>

    <SceneDetailDialog
      v-if="showDetailsTrigger && dialogOpen"
      v-model:open="dialogOpen"
      :scene="scene"
      :running="running"
      :disabled="disabled"
      @run="runAndClose"
    />
  </div>
</template>

<style scoped>
.scope { font-size: 13px; color: var(--color-ink-muted); }
.scene-chip-group {
  display: inline-flex;
  align-items: stretch;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  flex-shrink: 0;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.scene-chip-group:hover {
  background: var(--color-surface-active);
  border-color: var(--color-border-control);
}

.scene-chip-group[data-loading] {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
}

.scene-chip-run {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-pill) 0 0 var(--radius-pill);
  background: transparent;
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}

.scene-chip-run > span:not(.scene-chip-auto) {
  text-box: trim-both cap alphabetic;
}

.scene-chip-run.no-details {
  border-radius: var(--radius-pill);
}

.scene-chip-run:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.scene-chip-info {
  display: inline-grid;
  place-items: center;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  padding: 0;
  border: none;
  border-left: 1px solid var(--color-border);
  border-radius: 0 var(--radius-pill) var(--radius-pill) 0;
  background: transparent;
  color: var(--color-ink-muted);
}

.scene-chip-info:hover {
  color: var(--color-ink);
  background: var(--color-bg-subtle);
}

.scene-chip-auto {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}
</style>
