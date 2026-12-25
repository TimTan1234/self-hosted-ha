<script setup lang="ts">
import LoadingRows from '@/components/LoadingRows.vue';
import { useConnectionStore } from '@/stores/connection';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiPlus, mdiDragHorizontal, mdiFlashAuto, mdiSortVariant } from '@mdi/js';
import { useGridDrag } from '@/composables/useGridDrag';
import type { Scene } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import SceneDetailDialog from '@/components/tiles/SceneDetailDialog.vue';
import SceneEditorSheet from '@/components/controls/SceneEditorSheet.vue';
import { useScenesStore } from '@/stores/scenes';
import { resolveSceneIcon } from '@/utils/deviceMeta';
import { failureDetail } from '@/utils/actionResult';
import { useDevicesStore } from '@/stores/devices';
const route = useRoute();
const router = useRouter();
const connection = useConnectionStore();
const scenesStore = useScenesStore();
const devicesStore = useDevicesStore();

const editorOpen = ref(false);
const editorMounted = ref(false);
watch(editorOpen, value => { if (value) editorMounted.value = true; });
const editingScene = ref<Scene | null>(null);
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

function openCreateEditor(): void {
  editingScene.value = null;
  editorOpen.value = true;
}

async function retryFetch(): Promise<void> {
  try {
    await scenesStore.fetchScenes();
  } catch {
    // Error message is stored in scenesStore.error
  }
}

const detailId = ref('');
const detail = computed(() => scenesStore.scenes.find(s => s.id === detailId.value));
const open = ref(false);
const editing = ref(false);
const saving = ref(false);
const grabbed = ref('');
const announcement = ref('');
const preview = ref<Scene[]>();
const items = computed(() => preview.value ?? scenesStore.scenes);
const disabled = (scene: Scene) => connection.controlsBlocked || scenesStore.isRunning(scene.id);
function failed(scene: Scene) {
  const live = scenesStore.lastResults[scene.id];
  if (live) return live.results.filter(r => !r.ok || r.superseded).length;
  const last = scene.last_run;
  return last?.failures.filter(r => !last.reviewed?.includes(r.alias ?? '')).length ?? 0;
}
function release() {
  grabbed.value = '';
  preview.value = undefined;
}
function cancel() {
  release();
  announcement.value = '已取消调整场景顺序';
}
watch(() => scenesStore.scenes, list => {
  if (grabbed.value) cancel();
  cleanupTileDrag();
  if (list.length < 2) editing.value = false;
});
watch([() => route.hash, () => scenesStore.loaded], async ([hash]) => {
  if (!hash?.startsWith('#scene-')) return;
  await nextTick();
  const tile = document.getElementById(hash.slice(1));
  tile?.scrollIntoView?.({ block: 'center' });
  tile?.querySelector('button')?.focus({ preventScroll: true });
}, { immediate: true });
function moved(from: number, to: number) {
  const list = items.value.slice();
  list.splice(to, 0, ...list.splice(from, 1));
  return list;
}
async function save(list: Scene[], index: number) {
  const ids = list.map(s => s.id);
  release();
  saving.value = true;
  try {
    await scenesStore.reorderScenes(ids);
    announcement.value = `已将“${list[index]!.name}”移动到第 ${index + 1} 位，共 ${ids.length} 项`;
  } catch { announcement.value = '调整场景顺序失败'; }
  finally { saving.value = false; }
}
const { dragState, setTileSlotRef, onEditTilePointerDown, cleanupTileDrag, tileDragStyle, flipTiles } = useGridDrag(
  () => editing.value && !saving.value && !grabbed.value,
  (from, to) => save(moved(from, to), to), cancel,
);
function blur(event: FocusEvent, id: string) {
  const button = event.currentTarget;
  setTimeout(() => {
    if (grabbed.value === id && document.activeElement !== button) cancel();
  }, 0);
}
function key(event: KeyboardEvent, scene: Scene, index: number) {
  if (!editing.value || saving.value) return;
  if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault();
    if (event.repeat) return;
    if (grabbed.value === scene.id) void save(items.value, index);
    else {
      grabbed.value = scene.id;
      announcement.value = `已抓取“${scene.name}”，使用方向键调整顺序，按空格确认，Esc 取消`;
    }
    return;
  }
  if (grabbed.value !== scene.id) return;
  if (event.key === 'Escape') return cancel();
  const columns = window.innerWidth >= 960 ? 4 : 2;
  const step = new Map([['ArrowUp', -columns], ['ArrowDown', columns], ['ArrowLeft', -1], ['ArrowRight', 1]]).get(event.key);
  if (!step) return;
  event.preventDefault();
  const to = index + step;
  if (!items.value[to]) return;
  flipTiles(() => { preview.value = moved(index, to); });
  announcement.value = `已将“${scene.name}”移动到第 ${to + 1} 位，共 ${items.value.length} 项`;
  const button = event.currentTarget as HTMLElement;
  void nextTick(() => button.focus());
}
let timer: ReturnType<typeof setTimeout>;
let held = false;
let origin: PointerEvent | undefined;
function stop() { clearTimeout(timer); origin = undefined; }
onBeforeUnmount(stop);
function press(e: PointerEvent, index: number) {
  stop();
  held = false;
  if (editing.value) return onEditTilePointerDown(index, e);
  if (e.button || e.isPrimary === false || items.value.length < 2) return;
  origin = e;
  timer = setTimeout(() => { held = editing.value = true; }, 500);
}
function move(e: PointerEvent) {
  if (origin && Math.max(Math.abs(origin.clientX - e.clientX), Math.abs(origin.clientY - e.clientY)) > 8) stop();
}
</script>

<template>
  <section class="scenes-page control-page">
    <header class="control-header">
      <h1>场景</h1>
      <button v-if="editing" class="page-action" @click="cleanupTileDrag(); release(); editing = false">完成</button>
      <template v-else>
        <button v-if="items.length > 1" class="detail-round" aria-label="调整顺序" @click="editing = true"><MdiIcon :path="mdiSortVariant" /></button>
        <button v-if="items.length" class="detail-round" aria-label="新建场景" @click="openCreateEditor"><MdiIcon :path="mdiPlus" /></button>
      </template>
    </header>
    <div class="sr-only" role="status" aria-live="polite">{{ announcement }}</div>
    <div v-if="scenesStore.error" role="alert" class="page-error">{{ scenesStore.error }}<button @click="retryFetch">重试</button></div>
    <LoadingRows v-if="scenesStore.loading && !items.length" label="正在加载场景…" />
    <div v-else-if="!items.length && !scenesStore.error" class="page-empty">还没有场景<button class="page-action" @click="openCreateEditor">新建场景</button></div>
    <div v-else class="tile-grid" :class="{ editing }">
      <article v-for="(scene, i) in items" :id="'scene-' + scene.id" :key="scene.id" :ref="el => setTileSlotRef(i, el)"
        class="tile" :data-dragging="editing || undefined" :data-reordering="dragState?.active || undefined" :data-pending="scenesStore.isRunning(scene.id) || undefined"
        :style="tileDragStyle(i)"
        :class="{ lifted: grabbed === scene.id || (dragState?.active && dragState.fromIndex === i), over: dragState?.active && dragState.overIndex === i }"
        @pointerdown="press($event, i)" @pointermove="move" @pointerup="stop" @pointercancel="stop" @pointerleave="stop"
        @touchend="held && $event.cancelable && $event.preventDefault()" @contextmenu.prevent>
        <button class="tile-open-btn" :aria-label="editing ? '调整顺序 ' + scene.name : scene.name + '，打开详情'"
          :aria-pressed="editing ? grabbed === scene.id : undefined" @keydown="key($event, scene, i)"
          @blur="blur($event, scene.id)" @click="!editing && (detailId = scene.id, open = true)" />
        <div class="tile-text">
          <div class="status">
            <MdiIcon v-if="editing" :path="mdiDragHorizontal" />
            <span v-else-if="failed(scene)" class="list-error"><span>{{ failed(scene) }} 项</span><wbr><span>未完成</span></span>
            <span v-else-if="scene.auto_status?.last_result === 'error'" class="list-error">自动执行失败</span>
            <span v-else-if="scene.auto" role="img" :aria-label="scene.auto.enabled ? '自动执行' : '自动执行已暂停'" :class="{ paused: !scene.auto.enabled }">
              <MdiIcon :path="mdiFlashAuto" :size="20" />
            </span>
          </div>
          <span class="tile-name">{{ scene.name }}</span>
          <span v-if="scene.auto_status?.last_result === 'error'" class="sr-only">{{ failureDetail(scene.auto_status.last_error, devicesStore.byAlias) }}</span>
        </div>
        <span v-if="editing" class="tile-icon"><MdiIcon :path="resolveSceneIcon(scene.icon)" /></span>
        <button v-else class="tile-icon" :aria-label="'执行 ' + scene.name" :aria-disabled="disabled(scene)"
          @click="!editing && !disabled(scene) && scenesStore.executeScene(scene.id)"><MdiIcon :path="resolveSceneIcon(scene.icon)" /></button>
      </article>
    </div>
    <SceneDetailDialog v-if="detail" v-model:open="open" :scene="detail" :disabled="disabled(detail)" :running="scenesStore.isRunning(detail.id)"
      @run="scenesStore.executeScene(detail.id); open = false" @closed="detailId = ''" />
    <SceneEditorSheet v-if="editorMounted" @closed="editorMounted = false" v-model:open="editorOpen" :scene="editingScene" />
  </section>
</template>

<style scoped src="../components/tiles/tile.css"></style>
<style scoped>
.tile-icon { background: var(--glass-chip); color: inherit; box-shadow: none; }
.tile-icon[aria-disabled=true]:not([data-pending] *) { opacity: .45; }
.status .list-error > span { white-space: nowrap; }
.status { max-width: calc(100% - var(--tile-icon) - 8px); text-align: right; line-height: 1.2; justify-self: end; align-self: center; color: var(--color-ink-muted); font-size: 15px; }
.paused { opacity: .45; }
.editing .tile, .editing .tile-open-btn { touch-action: none; cursor: grab; }
.editing .tile-icon { pointer-events: none; }
.editing .tile:not(.lifted) {
  transition: transform 240ms var(--ease-spring), background-color var(--duration-base) var(--ease-out);
}
.tile.lifted { background: var(--color-surface-active); box-shadow: var(--shadow-sheet); z-index: 1; transition: box-shadow var(--duration-fast) var(--ease-out); }
.tile.lifted:not([data-reordering]) { scale: 1.04; }
@media (prefers-reduced-motion: reduce) {
  .editing .tile:not(.lifted) { transition: background-color 120ms ease-out; }
  .tile.over { outline: 2px solid currentColor; }
}
</style>
