<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue';
import { mdiChevronDown, mdiPlus } from '@mdi/js';
import type { ActionResult } from '@/api/types';
import ConnectionPill from '@/components/ConnectionPill.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { formatActionChinese } from '@/utils/deviceMeta';

const SceneEditorSheet = defineAsyncComponent(
  () => import('@/components/controls/SceneEditorSheet.vue'),
);

const scenesStore = useScenesStore();
const devicesStore = useDevicesStore();
const editorOpen = ref(false);
const expandedFailures = ref<Record<string, boolean>>({});

function formatActionLabel(
  alias: string,
  action: string,
  params: Record<string, unknown> = {},
): string {
  const dev = devicesStore.byAlias[alias];
  const name = dev?.name ?? alias;
  return `${name} → ${formatActionChinese(action, params, dev?.type)}`;
}

function failedResults(sceneId: string): ActionResult[] {
  const res = scenesStore.lastResults[sceneId];
  return res ? res.results.filter((r) => !r.ok) : [];
}

function toggleFailureExpand(sceneId: string): void {
  expandedFailures.value[sceneId] = !expandedFailures.value[sceneId];
}

async function retryFetch(): Promise<void> {
  try {
    await scenesStore.fetchScenes();
  } catch {
    // Error message is stored in scenesStore.error
  }
}
</script>

<template>
  <section class="scenes-page">
    <header class="page-head">
      <div>
        <h1>场景模式</h1>
        <p class="page-sub">一键联动多台设备协同工作</p>
      </div>
      <div class="head-right">
        <ConnectionPill />
        <button type="button" class="add-scene-btn" @click="editorOpen = true">
          <MdiIcon :path="mdiPlus" :size="18" />
          <span>新建场景</span>
          <span class="mock-tag">模拟</span>
        </button>
      </div>
    </header>

    <div v-if="scenesStore.loading && !scenesStore.scenes.length" class="state-box">
      正在加载场景…
    </div>

    <div v-else-if="scenesStore.error && !scenesStore.scenes.length" class="state-box state-error" role="alert">
      <span>{{ scenesStore.error }}</span>
      <button type="button" class="retry-btn" @click="retryFetch">重试</button>
    </div>

    <p v-else-if="!scenesStore.scenes.length" class="empty-note">暂无可用场景</p>

    <div v-else class="scene-list">
      <div v-if="scenesStore.error" class="state-box state-error" role="alert">
        <span>{{ scenesStore.error }}</span>
        <button type="button" class="retry-btn" @click="retryFetch">重试</button>
      </div>
      <article v-for="scene in scenesStore.scenes" :key="scene.id" class="scene-card">
        <div class="scene-top-row">
          <div class="scene-info">
            <h2>{{ scene.name }}</h2>
            <p class="scene-actions">
              {{
                scene.actions
                  .map((a) => formatActionLabel(a.device, a.action, a.params))
                  .join(' · ') || '无动作'
              }}
            </p>
          </div>
          <button
            type="button"
            class="run-scene-btn"
            :disabled="scenesStore.isRunning(scene.id)"
            :aria-label="`执行场景 ${scene.name}`"
            @click="scenesStore.executeScene(scene.id)"
          >
            {{ scenesStore.isRunning(scene.id) ? '执行中…' : '执行' }}
          </button>
        </div>

        <div v-if="failedResults(scene.id).length" class="scene-failure-box">
          <button
            type="button"
            class="failure-toggle"
            :aria-expanded="Boolean(expandedFailures[scene.id])"
            @click="toggleFailureExpand(scene.id)"
          >
            <span>上次执行：{{ failedResults(scene.id).length }} 项失败</span>
            <MdiIcon :path="mdiChevronDown" :size="18" />
          </button>
          <ul v-if="expandedFailures[scene.id]" class="failure-list">
            <li v-for="(item, idx) in failedResults(scene.id)" :key="`${scene.id}-err-${idx}`">
              <span>{{ devicesStore.byAlias[item.alias || '']?.name ?? item.alias ?? '未知设备' }}</span>
              <span>{{ item.message || item.error || '执行失败' }}</span>
            </li>
          </ul>
        </div>
      </article>
    </div>

    <SceneEditorSheet v-if="editorOpen" v-model:open="editorOpen" />
  </section>
</template>

<style scoped>
.scenes-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.page-head h1 {
  font-size: var(--text-xl);
  font-weight: 600;
}

.page-sub {
  margin-top: var(--space-1);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.head-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.add-scene-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-sm);
  font-weight: 500;
}

.mock-tag {
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  font-size: 11px;
  color: var(--color-ink-subtle);
}

.scene-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.scene-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.scene-top-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.scene-info {
  flex: 1 1 200px;
  min-width: 0;
}

.scene-info h2 {
  font-size: var(--text-base);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.scene-actions {
  margin-top: var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.run-scene-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 18px;
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.run-scene-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.run-scene-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.state-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.state-error {
  border-color: var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.retry-btn {
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 600;
}

.scene-failure-box {
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
}

.failure-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border: none;
  border-radius: var(--radius-sm);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
}

.failure-list {
  margin-top: var(--space-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.failure-list li {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--space-3);
  overflow-wrap: anywhere;
}
</style>
