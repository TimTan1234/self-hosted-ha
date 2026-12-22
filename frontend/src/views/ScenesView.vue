<script setup lang="ts">
import LoadingRows from '@/components/LoadingRows.vue';
import { useConnectionStore } from '@/stores/connection';
import SceneScope from '@/components/SceneScope.vue';
import { defineAsyncComponent, nextTick, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  mdiChevronDown,
  mdiDeleteOutline,
  mdiDragVertical,
  mdiPencilOutline,
  mdiPlus,
} from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { ApiHttpError } from '@/api/http';
import type { ActionResult, Scene } from '@/api/types';
import ConnectionPill from '@/components/ConnectionPill.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { resolveSceneIcon } from '@/utils/deviceMeta';
import { formatSceneAutoSummary } from '@/utils/sceneAuto';
import { failureDetail, failureLabel } from '@/utils/actionResult';

const SceneEditorSheet = defineAsyncComponent(
  () => import('@/components/controls/SceneEditorSheet.vue'),
);

const route = useRoute();
const router = useRouter();
const connection = useConnectionStore();
const scenesStore = useScenesStore();
const schedulesStore = useSchedulesStore();
const devicesStore = useDevicesStore();

const editorOpen = ref(false);
const editingScene = ref<Scene | null>(null);
const expandedFailures = ref<Record<string, boolean>>({});

watch(
  [() => route.query.edit, () => scenesStore.scenes],
  async ([rawEdit, scenes]) => {
    const editId = Array.isArray(rawEdit) ? rawEdit[0] : rawEdit;
    if (typeof editId !== 'string' || !editId) return;
    let found = scenes.find((s) => s.id === editId);
    if (!found && !scenesStore.loaded && !scenesStore.loading) {
      try {
        const fetched = await scenesStore.fetchScenes();
        found = fetched.find((s) => s.id === editId);
      } catch {
        return;
      }
    }
    if (found) {
      editingScene.value = found;
      editorOpen.value = true;
      void router.replace({ name: 'scenes', query: {} });
    }
  },
  { immediate: true },
);

const deletingScene = ref<Scene | null>(null);
const deletingBusy = ref(false);
const deleteError = ref('');
const conflictScheduleIds = ref<string[]>([]);

// Reorder state (pointer drag + keyboard grab-move-drop)
const listRef = ref<HTMLDivElement | null>(null);
const itemEls = new Map<string, HTMLElement>();
const handleEls = new Map<string, HTMLButtonElement>();
const grabbedSceneId = ref<string | null>(null);
const grabbedInitialIds = ref<string[]>([]);
const reorderAnnouncement = ref('');

interface PointerDragState {
  pointerId: number;
  sceneId: string;
  startY: number;
  currentY: number;
  translateY: number;
  dropIndex: number | null;
  handle: HTMLButtonElement;
}

const pointerDrag = ref<PointerDragState | null>(null);
const dropMarkerStyle = ref<{ x: number; y: number; w: number } | null>(null);

function setItemRef(sceneId: string, el: unknown): void {
  if (el instanceof HTMLElement) {
    itemEls.set(sceneId, el);
  } else {
    itemEls.delete(sceneId);
  }
}

function setHandleRef(sceneId: string, el: unknown): void {
  if (el instanceof HTMLButtonElement) {
    handleEls.set(sceneId, el);
  } else {
    handleEls.delete(sceneId);
  }
}

function openCreateEditor(): void {
  editingScene.value = null;
  editorOpen.value = true;
}

function openEditEditor(scene: Scene): void {
  editingScene.value = scene;
  editorOpen.value = true;
}

function openDeleteConfirm(scene: Scene): void {
  deletingScene.value = scene;
  deleteError.value = '';
  conflictScheduleIds.value = [];
}

function closeDeleteConfirm(): void {
  if (deletingBusy.value) return;
  deletingScene.value = null;
  deleteError.value = '';
  conflictScheduleIds.value = [];
}

async function confirmDelete(): Promise<void> {
  const target = deletingScene.value;
  if (!target || deletingBusy.value) return;
  deletingBusy.value = true;
  deleteError.value = '';
  conflictScheduleIds.value = [];
  try {
    await scenesStore.deleteScene(target.id, target.version);
    deletingScene.value = null;
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 409) {
      const detail = err.detail as { message?: string; schedules?: unknown } | undefined;
      const ids = Array.isArray(detail?.schedules)
        ? detail.schedules.filter((x): x is string => typeof x === 'string')
        : [];
      conflictScheduleIds.value = ids;
      deleteError.value = '该场景正在被以下每周定时引用，请先删除或修改这些定时后再删除场景。';
      if (ids.length > 0 && !schedulesStore.loaded) {
        void schedulesStore.fetchSchedules().catch(() => {});
      }
    } else {
      deleteError.value = err instanceof Error ? err.message : '删除场景失败';
    }
  } finally {
    deletingBusy.value = false;
  }
}

function sceneTone(scene: Scene): string {
  if (scene.actions.length && scene.actions.every(a => a.action === 'turn_off')) return 'rest';
  if (scene.actions.some(a => a.action === 'turn_on')) return 'light';
  return 'mixed';
}

function formatAutoFiredTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const clock = d.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const rel = formatRelativeTime(iso);
  return rel ? `${clock} · ${rel}` : clock;
}

function failedResults(scene: Scene): Array<Pick<ActionResult, 'alias' | 'action' | 'error'> & { message?: string | null }> {
  const res = scenesStore.lastResults[scene.id];
  return res ? res.results.filter(r => !r.ok || r.superseded) : scene.last_run?.failures ?? [];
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

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function announceOrder(sceneName: string, index: number, total: number): void {
  reorderAnnouncement.value = '';
  setTimeout(() => {
    reorderAnnouncement.value = `已将「${sceneName}」移动到第 ${index + 1} 位，共 ${total} 项`;
  }, 60);
}

async function commitReorderWithFlip(nextIds: string[], movedName: string, toIndex: number): Promise<void> {
  const firstRects = new Map<string, DOMRect>();
  for (const id of nextIds) {
    const el = itemEls.get(id);
    if (el) {
      el.getAnimations?.().forEach((anim) => anim.finish());
      firstRects.set(id, el.getBoundingClientRect());
    }
  }

  try {
    await scenesStore.reorderScenes(nextIds);
  } catch {
    return;
  }

  await nextTick();
  announceOrder(movedName, toIndex, nextIds.length);

  if (prefersReducedMotion()) return;
  for (const id of nextIds) {
    const el = itemEls.get(id);
    const prevRect = firstRects.get(id);
    if (!el || !prevRect || typeof el.animate !== 'function') continue;
    const nextRect = el.getBoundingClientRect();
    const dx = prevRect.left - nextRect.left;
    const dy = prevRect.top - nextRect.top;
    if (dx === 0 && dy === 0) continue;
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px)` },
        { transform: 'translate(0, 0)' },
      ],
      { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
  }
}

function computeDropSpot(clientY: number): number | null {
  const current = pointerDrag.value;
  if (!current || !listRef.value) return null;
  const ordered = scenesStore.scenes;
  const fromIdx = ordered.findIndex((s) => s.id === current.sceneId);
  if (fromIdx === -1) return null;

  const listRect = listRef.value.getBoundingClientRect();
  let insertIdx = ordered.length;
  for (let i = 0; i < ordered.length; i += 1) {
    const sc = ordered[i]!;
    const el = itemEls.get(sc.id);
    if (!el) continue;
    const midY = el.offsetTop + el.offsetHeight / 2 + listRect.top - listRef.value.scrollTop;
    if (clientY < midY) {
      insertIdx = i;
      break;
    }
  }

  if (insertIdx === fromIdx || insertIdx === fromIdx + 1) {
    dropMarkerStyle.value = null;
    return null;
  }

  let markerY = listRect.top;
  if (insertIdx === 0) {
    const firstEl = itemEls.get(ordered[0]!.id);
    markerY = firstEl ? firstEl.getBoundingClientRect().top - 6 : listRect.top;
  } else if (insertIdx >= ordered.length) {
    const lastEl = itemEls.get(ordered[ordered.length - 1]!.id);
    markerY = lastEl ? lastEl.getBoundingClientRect().bottom + 6 : listRect.bottom;
  } else {
    const prevEl = itemEls.get(ordered[insertIdx - 1]!.id);
    const nextEl = itemEls.get(ordered[insertIdx]!.id);
    if (prevEl && nextEl) {
      markerY = (prevEl.getBoundingClientRect().bottom + nextEl.getBoundingClientRect().top) / 2;
    }
  }
  dropMarkerStyle.value = {
    x: listRect.left,
    y: markerY,
    w: listRect.width,
  };
  return insertIdx;
}

function cleanupPointerListeners(): void {
  window.removeEventListener('keydown', handlePointerEscape);
}

function handlePointerEscape(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !pointerDrag.value) return;
  e.preventDefault();
  cancelPointerDrag();
}

function cancelPointerDrag(): void {
  const current = pointerDrag.value;
  if (current && current.handle.hasPointerCapture?.(current.pointerId)) {
    current.handle.releasePointerCapture(current.pointerId);
  }
  pointerDrag.value = null;
  dropMarkerStyle.value = null;
  cleanupPointerListeners();
  reorderAnnouncement.value = '已取消调整场景顺序';
}

function handleDragStart(scene: Scene, e: PointerEvent): void {
  if (e.button !== 0 || scenesStore.scenes.length < 2) return;
  const handle = e.currentTarget as HTMLButtonElement;
  handle.setPointerCapture?.(e.pointerId);
  grabbedSceneId.value = null;
  pointerDrag.value = {
    pointerId: e.pointerId,
    sceneId: scene.id,
    startY: e.clientY,
    currentY: e.clientY,
    translateY: 0,
    dropIndex: null,
    handle,
  };
  dropMarkerStyle.value = null;
  window.addEventListener('keydown', handlePointerEscape);
}

function handleDragMove(e: PointerEvent): void {
  const current = pointerDrag.value;
  if (!current || e.pointerId !== current.pointerId) return;
  current.currentY = e.clientY;
  current.translateY = e.clientY - current.startY;
  current.dropIndex = computeDropSpot(e.clientY);
}

async function handleDragEnd(e: PointerEvent): Promise<void> {
  const current = pointerDrag.value;
  if (!current || e.pointerId !== current.pointerId) return;
  const dropIdx = current.dropIndex;
  const sceneId = current.sceneId;
  pointerDrag.value = null;
  dropMarkerStyle.value = null;
  cleanupPointerListeners();

  if (dropIdx === null) return;
  const orderedIds = scenesStore.scenes.map((s) => s.id);
  const fromIdx = orderedIds.indexOf(sceneId);
  if (fromIdx === -1) return;

  const targetIdx = dropIdx > fromIdx ? dropIdx - 1 : dropIdx;
  if (targetIdx === fromIdx) return;

  const nextIds = [...orderedIds];
  const [moved] = nextIds.splice(fromIdx, 1);
  nextIds.splice(targetIdx, 0, moved!);
  const sceneName = scenesStore.sceneById(sceneId)?.name ?? sceneId;
  await commitReorderWithFlip(nextIds, sceneName, targetIdx);
}

function handleLostPointerCapture(): void {
  if (pointerDrag.value) {
    cancelPointerDrag();
  }
}

async function handleHandleKeydown(scene: Scene, e: KeyboardEvent): Promise<void> {
  if (scenesStore.scenes.length < 2) return;
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    if (grabbedSceneId.value === scene.id) {
      grabbedSceneId.value = null;
      grabbedInitialIds.value = [];
      reorderAnnouncement.value = `已固定「${scene.name}」的顺序`;
    } else {
      grabbedSceneId.value = scene.id;
      grabbedInitialIds.value = scenesStore.scenes.map((s) => s.id);
      reorderAnnouncement.value = `已抓取「${scene.name}」，使用上下方向键调整顺序，按空格确认，Esc 取消`;
    }
    return;
  }

  if (grabbedSceneId.value !== scene.id) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    const initial = grabbedInitialIds.value;
    grabbedSceneId.value = null;
    grabbedInitialIds.value = [];
    if (initial.length === scenesStore.scenes.length) {
      await scenesStore.reorderScenes(initial).catch(() => {});
    }
    reorderAnnouncement.value = '已取消调整场景顺序';
    return;
  }

  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const ids = scenesStore.scenes.map((s) => s.id);
    const idx = ids.indexOf(scene.id);
    const targetIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
    if (idx === -1 || targetIdx < 0 || targetIdx >= ids.length) return;
    const nextIds = [...ids];
    const [moved] = nextIds.splice(idx, 1);
    nextIds.splice(targetIdx, 0, moved!);
    await commitReorderWithFlip(nextIds, scene.name, targetIdx);
    handleEls.get(scene.id)?.focus({ preventScroll: true });
  }
}

function handleHandleBlur(sceneId: string): void {
  if (grabbedSceneId.value === sceneId) {
    grabbedSceneId.value = null;
    grabbedInitialIds.value = [];
  }
}

onUnmounted(() => {
  cleanupPointerListeners();
});
</script>

<template>
  <section class="scenes-page">
    <header class="page-head">
      <h1>场景模式</h1>
      <div class="head-right">
        <ConnectionPill />
        <button type="button" class="add-scene-btn" @click="openCreateEditor">
          <MdiIcon :path="mdiPlus" :size="18" />
          <span>新建场景</span>
        </button>
      </div>
    </header>

    <div class="sr-only" role="status" aria-live="polite">{{ reorderAnnouncement }}</div>

    <LoadingRows v-if="scenesStore.loading && !scenesStore.scenes.length" label="正在加载场景…" />

    <div
      v-else-if="scenesStore.error && !scenesStore.scenes.length"
      class="state-box state-error"
      role="alert"
    >
      <span>{{ scenesStore.error }}</span>
      <button type="button" class="retry-btn" @click="retryFetch">重试</button>
    </div>

    <p v-else-if="!scenesStore.scenes.length" class="empty-note">暂无场景</p>

    <div
      v-else
      ref="listRef"
      class="scene-list"
      :data-drop="dropMarkerStyle ? 'true' : undefined"
      :data-dragging="pointerDrag ? 'true' : undefined"
      :style="
        dropMarkerStyle
          ? {
              '--drop-x': `${dropMarkerStyle.x}px`,
              '--drop-y': `${dropMarkerStyle.y}px`,
              '--drop-w': `${dropMarkerStyle.w}px`,
            }
          : undefined
      "
    >
      <div v-if="scenesStore.error" class="state-box state-error" role="alert">
        <span>{{ scenesStore.error }}</span>
        <button type="button" class="retry-btn" @click="retryFetch">重试</button>
      </div>

      <article
        v-for="scene in scenesStore.scenes"
        :key="scene.id"
        :id="'scene-' + scene.id"
        :ref="(el) => setItemRef(scene.id, el)"
        class="scene-card"
        :data-tone="sceneTone(scene)"
        :data-dragging="pointerDrag?.sceneId === scene.id || undefined"
        :data-grabbed="grabbedSceneId === scene.id || undefined"
        :style="
          pointerDrag?.sceneId === scene.id
            ? { transform: `translate3d(0, ${pointerDrag.translateY}px, 0) scale(1.015)` }
            : undefined
        "
      >
        <div class="scene-top-row">
          <div class="scene-lead">
            <button
              v-if="scenesStore.scenes.length > 1"
              :ref="(el) => setHandleRef(scene.id, el)"
              type="button"
              class="drag-handle"
              :aria-pressed="grabbedSceneId === scene.id ? 'true' : 'false'"
              :aria-label="`调整场景 ${scene.name} 顺序`"
              title="拖动或按空格键排序"
              @pointerdown="handleDragStart(scene, $event)"
              @pointermove="handleDragMove"
              @pointerup="handleDragEnd"
              @pointercancel="cancelPointerDrag"
              @lostpointercapture="handleLostPointerCapture"
              @keydown="handleHandleKeydown(scene, $event)"
              @blur="handleHandleBlur(scene.id)"
            >
              <MdiIcon :path="mdiDragVertical" :size="20" />
            </button>

            <span class="scene-badge-icon" aria-hidden="true">
              <MdiIcon :path="resolveSceneIcon(scene.icon)" :size="30" />
            </span>

            <div class="scene-info">
              <div class="scene-title-line">
                <h2>{{ scene.name }}</h2>
                <span v-if="scene.auto?.enabled" class="scene-auto-badge">自动</span>
                <span v-else-if="scene.auto" class="scene-auto-badge" data-paused="true">
                  自动已暂停
                </span>
              </div>
              <SceneScope :scene="scene" />
              <p class="scene-feedback" role="status" :data-ok="scenesStore.feedback[scene.id]?.ok">
                <template v-if="scenesStore.isRunning(scene.id)">正在执行，请稍候…</template>
                <template v-else-if="scenesStore.feedback[scene.id]">
                  {{ scenesStore.feedback[scene.id]?.at }}　{{ scenesStore.feedback[scene.id]?.text }}
                </template>
                <template v-else-if="scene.last_run">
                  {{ formatAutoFiredTime(scene.last_run.at) }} · {{ scene.last_run.ok ? '上次执行成功' : '上次有动作未完成' }}
                </template>
              </p>
              <p v-if="scene.auto" class="scene-auto-summary">
                {{ formatSceneAutoSummary(scene.auto, devicesStore.byAlias) }}
              </p>
              <p
                v-if="scene.auto_status?.last_fired"
                class="scene-auto-status tabular-nums"
                :data-error="scene.auto_status.last_result === 'error' || undefined"
              >
                上次自动触发：{{ formatAutoFiredTime(scene.auto_status.last_fired) }}
                ·
                {{
                  scene.auto_status.last_result === 'error'
                    ? failureLabel(scene.auto_status.last_error) + ' · ' + failureDetail(scene.auto_status.last_error, devicesStore.byAlias)
                    : '成功'
                }}
              </p>
            </div>
          </div>

          <div class="scene-controls">
            <button
              type="button"
              class="icon-action-btn"
              :aria-label="`编辑场景 ${scene.name}`"
              title="编辑场景"
              @click="openEditEditor(scene)"
            >
              <MdiIcon :path="mdiPencilOutline" :size="18" />
            </button>
            <button
              type="button"
              class="icon-action-btn danger"
              :aria-label="`删除场景 ${scene.name}`"
              title="删除场景"
              @click="openDeleteConfirm(scene)"
            >
              <MdiIcon :path="mdiDeleteOutline" :size="18" />
            </button>
            <button
              type="button"
              class="run-scene-btn"
              :disabled="connection.controlsBlocked || scenesStore.isRunning(scene.id)"
              :aria-label="`执行场景 ${scene.name}`"
              @click="scenesStore.executeScene(scene.id)"
            >
              {{ scenesStore.isRunning(scene.id) ? '执行中…' : '执行' }}
            </button>
          </div>
        </div>

        <p v-if="grabbedSceneId === scene.id" class="grab-hint" aria-hidden="true">
          方向键移动 · 空格确认 · Esc 取消
        </p>

        <div v-if="failedResults(scene).length" class="scene-failure-box">
          <button
            type="button"
            class="failure-toggle"
            :aria-expanded="Boolean(expandedFailures[scene.id])"
            @click="toggleFailureExpand(scene.id)"
          >
            <span>查看 {{ failedResults(scene).length }} 项未完成的动作</span>
            <MdiIcon :path="mdiChevronDown" :size="18" />
          </button>
          <ul v-if="expandedFailures[scene.id]" class="failure-list">
            <li v-for="(item, idx) in failedResults(scene)" :key="`${scene.id}-err-${idx}`">
              <RouterLink v-if="item.alias && devicesStore.byAlias[item.alias]"
                :to="{ name: 'device', params: { alias: item.alias } }">
                {{ devicesStore.byAlias[item.alias].name }} · 核对设备
              </RouterLink>
              <span v-else>设备已移除</span>
              <span>{{ failureLabel(item.error, item.message) }} · {{ failureDetail(item.error, devicesStore.byAlias, item.error ? null : item.message) }}</span>
            </li>
          </ul>
        </div>
      </article>
    </div>

    <SceneEditorSheet v-if="editorOpen" v-model:open="editorOpen" :scene="editingScene" />

    <Dialog
      v-if="deletingScene"
      :open="Boolean(deletingScene)"
      presentation="auto"
      @update:open="(v) => !v && closeDeleteConfirm()"
    >
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="confirm-dialog" aria-labelledby="delete-scene-title">
        <DialogTitle id="delete-scene-title" class="confirm-title">
          确认删除场景「{{ deletingScene.name }}」？
        </DialogTitle>
        <DialogDescription class="confirm-desc">
          删除后无法撤销。如果该场景正被每周定时引用，需先修改或删除对应定时。
        </DialogDescription>

        <div v-if="deleteError" class="conflict-box" role="alert">
          <p class="conflict-msg">{{ deleteError }}</p>
          <ul v-if="conflictScheduleIds.length" class="conflict-list">
            <li v-for="sid in conflictScheduleIds" :key="sid">
              {{ schedulesStore.displayName(sid) }}
              <span v-if="schedulesStore.displayName(sid) !== sid" class="conflict-id">
                ({{ sid }})
              </span>
            </li>
          </ul>
          <RouterLink
            v-if="conflictScheduleIds.length"
            to="/automations"
            class="conflict-link"
            @click="closeDeleteConfirm"
          >
            前往自动化页管理定时 →
          </RouterLink>
        </div>

        <div class="confirm-actions">
          <button
            type="button"
            class="ghost-btn"
            autofocus
            :disabled="deletingBusy"
            @click="closeDeleteConfirm"
          >
            取消
          </button>
          <button
            type="button"
            class="danger-confirm-btn"
            :disabled="deletingBusy"
            @click="confirmDelete"
          >
            {{ deletingBusy ? '删除中…' : '确认删除' }}
          </button>
        </div>
      </DialogContent>
    </Dialog>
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
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.page-head h1 {
  font-size: var(--text-page-title);
  font-weight: 600;
}

.head-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.head-right :deep(.conn-pill) {
  min-height: var(--touch-min);
}

.add-scene-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.add-scene-btn > span {
  text-box: trim-both cap alphabetic;
}

.add-scene-btn:hover {
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}

.scene-list {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.scene-list[data-dragging='true'],
.scene-list[data-dragging='true'] * {
  cursor: grabbing;
}

.scene-list[data-drop='true']::after {
  content: '';
  position: fixed;
  left: var(--drop-x, 0px);
  top: var(--drop-y, 0px);
  width: var(--drop-w, 0px);
  height: 3px;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  pointer-events: none;
  z-index: 30;
}

.scene-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  transition: box-shadow var(--duration-fast) var(--ease-out);
}

.scene-card[data-dragging='true'],
.scene-card[data-grabbed='true'] {
  position: relative;
  z-index: 10;
  border-color: var(--color-accent);
  box-shadow: var(--shadow-sheet);
}

.scene-card:has(.drag-handle:focus-visible) {
  box-shadow: var(--ring-focus);
}

.scene-top-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.scene-lead {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: 1 1 220px;
  min-width: 0;
}

.drag-handle {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  margin-left: -8px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-ink-subtle);
  cursor: grab;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}

.drag-handle:hover,
.drag-handle:focus-visible,
.drag-handle[aria-pressed='true'] {
  background: var(--color-bg-subtle);
  color: var(--color-ink);
}

.scene-badge-icon {
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  color: var(--color-accent-text);
}

.scene-info {
  flex: 1 1 160px;
  min-width: 0;
}

.scene-info h2 {
  font-size: var(--text-base);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.scene-title-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.scene-auto-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.scene-auto-badge[data-paused='true'] {
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
}

.scene-auto-summary {
  margin-top: 4px;
  font-size: var(--text-xs);
  color: var(--color-accent-text);
  overflow-wrap: anywhere;
}

.scene-auto-status {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.scene-auto-status[data-error] {
  color: var(--color-danger);
}

.scene-feedback {
  font-size: 14px; color: var(--color-danger); overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.scene-feedback:not([data-ok]) { color: var(--color-ink-muted); }
.scene-feedback[data-ok='true'] { color: var(--color-ok); }
@media (min-width: 960px) {
  .scene-card { padding: 20px; border-radius: 19px; }
  .scene-lead { gap: 16px; align-items: start; }
  .drag-handle { margin-top: 12px; }
  .scene-info h2 { font-size: 21px; }
  .scene-badge-icon {
    width: 88px; height: 72px; border-radius: 15px;
    background: linear-gradient(140deg,#416a79,#233846); color: #c6f7ef;
  }
  [data-tone='rest'] .scene-badge-icon {
    background: linear-gradient(145deg,#515c82,#262d45); color: #d8dfff;
  }
  [data-tone='light'] .scene-badge-icon {
    background: radial-gradient(ellipse at 50% 0%,#a16b43,#49372e 92%); color: #ffe0a0;
  }
  .scene-top-row { align-items: start; }
  .scene-controls { padding-top: 12px; }
}
.scene-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.icon-action-btn {
  display: inline-grid;
  place-items: center;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
}

.icon-action-btn:hover {
  border-color: var(--color-border-control);
  color: var(--color-ink);
}

.icon-action-btn.danger:hover {
  border-color: var(--color-danger);
  color: var(--color-danger);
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
  line-height: 1.2;
  white-space: nowrap;
  flex-shrink: 0;
  text-box: trim-both cap alphabetic;
}

.run-scene-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.run-scene-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.grab-hint {
  font-size: var(--text-xs);
  color: var(--color-accent-text);
  font-weight: 500;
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

.retry-btn,
.ghost-btn,
.danger-confirm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.danger-confirm-btn {
  border-color: var(--color-danger);
  background: var(--color-danger);
  color: var(--color-accent-ink);
}

.empty-note {
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.scene-failure-box {
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
}

.failure-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border: none;
  border-radius: var(--radius-sm);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.failure-toggle > span {
  text-box: trim-both cap alphabetic;
}

.failure-list {
  margin-top: var(--space-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.failure-list a { display: inline-flex; align-items: center; min-height: var(--touch-min); color: var(--color-accent-text); text-decoration: underline; }
.failure-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  overflow-wrap: anywhere;
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--color-overlay);
}

.confirm-dialog {
  position: fixed;
  z-index: 51;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(440px, calc(100vw - 24px));
  padding: 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.confirm-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.confirm-desc {
  margin-top: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  line-height: 1.5;
}

.conflict-box {
  margin-top: var(--space-3);
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.conflict-msg {
  font-weight: 600;
}

.conflict-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-left: 14px;
  list-style: disc;
  color: var(--color-ink);
}

.conflict-id {
  font-family: var(--font-mono);
  color: var(--color-ink-muted);
}

.conflict-link {
  align-self: flex-start;
  font-weight: 600;
  color: var(--color-accent-text);
  text-decoration: underline;
}

.confirm-actions {
  margin-top: var(--space-5);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

@media (prefers-reduced-motion: reduce) {
  .scene-card {
    transition: none;
  }
}
</style>
