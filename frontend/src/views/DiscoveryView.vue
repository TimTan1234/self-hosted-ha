<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import {
  mdiArrowLeft,
  mdiCheckCircleOutline,
  mdiEyeOffOutline,
  mdiPlus,
  mdiRefresh,
  mdiRestore,
} from '@mdi/js';
import { ApiHttpError, getRooms } from '@/api/http';
import type { DiscoveryCandidate } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useMinBusy } from '@/composables/useMinBusy';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { formatDisplayAs } from '@/utils/deviceMeta';
import {
  ALIAS_PATTERN,
  DISCOVERY_TYPE_OPTIONS,
  formatDiscoveryState,
  groupCandidatesByDevice,
  isPrimaryCandidateType,
  resolveCandidateIcon,
  type DiscoveryDeviceGroup,
} from '@/utils/discovery';

interface AddDraftItem {
  entityId: string;
  candidate: DiscoveryCandidate;
  name: string;
  room: string;
  type: string;
  alias: string;
  error: string;
  added: boolean;
}

const router = useRouter();
const discoveryStore = useDiscoveryStore();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const ui = useUiStore();

const refreshBusy = useMinBusy(() => discoveryStore.refreshing || discoveryStore.loading);
const selectedIds = ref<Set<string>>(new Set());
const seenIds = new Set<string>();
const ignoringId = ref<string | null>(null);
const unignoringId = ref<string | null>(null);

const addDialogOpen = ref(false);
const addGroupTitle = ref('');
const addDrafts = ref<AddDraftItem[]>([]);
const addSubmitting = ref(false);

const groups = computed(() => groupCandidatesByDevice(discoveryStore.candidates));

const lastScanLabel = computed(() => {
  if (!discoveryStore.lastScanAt) return '尚未扫描';
  return formatRelativeTime(discoveryStore.lastScanAt) || '刚刚';
});

watch(
  () => discoveryStore.candidates,
  (list) => {
    const next = new Set(selectedIds.value);
    const activeIds = new Set<string>();
    for (const cand of list) {
      activeIds.add(cand.entity_id);
      if (!seenIds.has(cand.entity_id)) {
        seenIds.add(cand.entity_id);
        if (isPrimaryCandidateType(cand.type)) {
          next.add(cand.entity_id);
        }
      }
    }
    for (const id of Array.from(next)) {
      if (!activeIds.has(id)) next.delete(id);
    }
    selectedIds.value = next;
  },
  { immediate: true },
);

function toggleSelection(entityId: string): void {
  const next = new Set(selectedIds.value);
  if (next.has(entityId)) {
    next.delete(entityId);
  } else {
    next.add(entityId);
  }
  selectedIds.value = next;
}

function selectedInGroup(group: DiscoveryDeviceGroup): DiscoveryCandidate[] {
  return group.candidates.filter((c) => selectedIds.value.has(c.entity_id));
}

function roomLabel(roomId: string | null): string {
  if (!roomId) return '';
  return roomsStore.roomById(roomId)?.name ?? roomId;
}

function typeOptionsFor(currentType: string): ReadonlyArray<{ id: string; label: string }> {
  if (DISCOVERY_TYPE_OPTIONS.some((opt) => opt.id === currentType)) {
    return DISCOVERY_TYPE_OPTIONS;
  }
  return [{ id: currentType, label: formatDisplayAs(currentType) }, ...DISCOVERY_TYPE_OPTIONS];
}

function openAddDialog(group: DiscoveryDeviceGroup): void {
  const chosen = selectedInGroup(group);
  if (chosen.length === 0) return;
  addGroupTitle.value = group.title;
  addDrafts.value = chosen.map((c) => ({
    entityId: c.entity_id,
    candidate: c,
    name: c.name,
    room: c.room ?? '',
    type: c.type,
    alias: c.alias,
    error: '',
    added: false,
  }));
  addDialogOpen.value = true;
}

function formatAddError(err: unknown): string {
  if (err instanceof ApiHttpError) {
    if (err.status === 404) return '该实体已不是候选设备，已刷新列表';
    if (err.status === 409) return '别名已被占用，请在“高级”中更换别名';
    if (err.status === 422) return err.message || '字段格式无效，请检查名称、房间或别名';
    return err.message || `添加失败 (${err.status})`;
  }
  return err instanceof Error ? err.message : '添加失败';
}

async function confirmAddBatch(): Promise<void> {
  if (addSubmitting.value) return;
  const pending = addDrafts.value.filter((d) => !d.added);
  if (pending.length === 0) {
    addDialogOpen.value = false;
    return;
  }

  addSubmitting.value = true;
  let addedCount = 0;
  let failedCount = 0;

  try {
    for (const draft of pending) {
      draft.error = '';
      const trimmedName = draft.name.trim();
      if (!trimmedName || trimmedName.length > 64) {
        draft.error = '设备名称长度需为 1–64 个字符';
        failedCount += 1;
        continue;
      }
      const trimmedAlias = draft.alias.trim();
      if (!ALIAS_PATTERN.test(trimmedAlias)) {
        draft.error = '别名格式须为 room.name（仅小写字母、数字和下划线）';
        failedCount += 1;
        continue;
      }

      try {
        const created = await discoveryStore.addCandidate(draft.entityId, {
          name: trimmedName,
          room: draft.room ? draft.room : null,
          type: draft.type,
          alias: trimmedAlias,
        });
        devicesStore.applyDeviceAdded(created.alias, created);
        draft.added = true;
        addedCount += 1;
      } catch (err) {
        draft.error = formatAddError(err);
        failedCount += 1;
      }
    }

    if (failedCount === 0 && addedCount > 0) {
      addDialogOpen.value = false;
      ui.pushToast(
        addedCount === 1 ? '已添加新设备' : `已添加 ${addedCount} 台新设备`,
        'success',
      );
    } else if (addedCount > 0 && failedCount > 0) {
      ui.pushToast(`已添加 ${addedCount} 台，${failedCount} 台失败，请查看原因`, 'warning');
    }
  } finally {
    addSubmitting.value = false;
  }
}

async function ignoreOne(entityId: string): Promise<void> {
  if (ignoringId.value) return;
  ignoringId.value = entityId;
  try {
    await discoveryStore.ignoreCandidate(entityId);
    ui.pushToast('已忽略该候选设备', 'info');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '忽略失败', 'error');
  } finally {
    ignoringId.value = null;
  }
}

async function unignoreOne(entityId: string): Promise<void> {
  if (unignoringId.value) return;
  unignoringId.value = entityId;
  try {
    await discoveryStore.unignoreCandidate(entityId);
    ui.pushToast('已取消忽略', 'success');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '取消忽略失败', 'error');
  } finally {
    unignoringId.value = null;
  }
}

async function handleRefresh(): Promise<void> {
  try {
    await discoveryStore.refresh();
  } catch {
    // Error stored in discoveryStore.fetchError
  }
}

function goBack(): void {
  if (window.history.length > 1) {
    router.back();
  } else {
    void router.push('/settings');
  }
}

onMounted(() => {
  void discoveryStore.fetchDiscovery().catch(() => {});
  if (roomsStore.rooms.length === 0) {
    void getRooms()
      .then((list) => roomsStore.setRooms(list))
      .catch(() => {});
  }
});
</script>

<template>
  <section class="discovery-page">
    <header class="discovery-bar">
      <button type="button" class="back-btn" @click="goBack">
        <MdiIcon :path="mdiArrowLeft" :size="20" />
        <span>返回</span>
      </button>

      <div class="bar-titles">
        <h1>新设备发现</h1>
        <p class="bar-sub tabular-nums">
          <span>上次扫描：{{ lastScanLabel }}</span>
          <span v-if="discoveryStore.scanMode === 'poll'"> · 定时轮询</span>
        </p>
      </div>

      <button
        v-if="!discoveryStore.disabled && discoveryStore.isAdmin"
        type="button"
        class="refresh-btn"
        :disabled="refreshBusy"
        :aria-busy="refreshBusy"
        @click="handleRefresh"
      >
        <span class="refresh-icon" :data-busy="refreshBusy">
          <MdiIcon :path="mdiRefresh" :size="18" />
        </span>
        <span>刷新</span>
      </button>
    </header>

    <div v-if="discoveryStore.disabled" class="empty-card">
      <p>新设备自动发现功能未开启。</p>
      <button type="button" class="ghost-btn" @click="goBack">返回</button>
    </div>

    <div v-else-if="discoveryStore.loaded && !discoveryStore.isAdmin" class="empty-card">
      <p>仅管理员可查看和添加新发现设备。</p>
      <button type="button" class="ghost-btn" @click="goBack">返回</button>
    </div>

    <template v-else>
      <div v-if="discoveryStore.scanError" class="error-banner" role="alert">
        <div>
          <p class="banner-title">无法读取 HA 设备列表</p>
          <p class="banner-sub">{{ discoveryStore.scanError }}</p>
        </div>
        <button type="button" class="ghost-btn" :disabled="refreshBusy" @click="handleRefresh">
          重试
        </button>
      </div>

      <div v-else-if="discoveryStore.fetchError" class="error-banner" role="alert">
        <span>{{ discoveryStore.fetchError }}</span>
        <button type="button" class="ghost-btn" :disabled="refreshBusy" @click="handleRefresh">
          重试
        </button>
      </div>

      <p v-if="discoveryStore.loading && !discoveryStore.loaded" class="empty-note">
        正在扫描 HA 新设备…
      </p>

      <div v-else-if="groups.length === 0" class="empty-card">
        <p>暂未发现未纳管的 HA 新设备。</p>
        <p class="hint">在 Home Assistant 配对新设备后会自动出现，也可点击右上角刷新立即扫描。</p>
      </div>

      <div v-else class="group-list">
        <article v-for="group in groups" :key="group.key" class="device-card">
          <header class="card-head">
            <div class="card-titles">
              <h2>{{ group.title }}</h2>
              <p v-if="group.subtitle" class="card-sub">{{ group.subtitle }}</p>
            </div>
            <button
              type="button"
              class="primary-btn"
              :disabled="selectedInGroup(group).length === 0"
              @click="openAddDialog(group)"
            >
              <MdiIcon :path="mdiPlus" :size="18" />
              <span>
                {{
                  group.candidates.length === 1
                    ? '添加设备'
                    : `添加选中 (${selectedInGroup(group).length})`
                }}
              </span>
            </button>
          </header>

          <ul class="entity-list">
            <li v-for="cand in group.candidates" :key="cand.entity_id" class="entity-row">
              <label class="entity-check">
                <input
                  type="checkbox"
                  :checked="selectedIds.has(cand.entity_id)"
                  :aria-label="`选择 ${cand.name}`"
                  @change="toggleSelection(cand.entity_id)"
                />
              </label>

              <span class="entity-icon" aria-hidden="true">
                <MdiIcon :path="resolveCandidateIcon(cand.type)" :size="20" />
              </span>

              <div class="entity-info">
                <p class="entity-name">{{ cand.name }}</p>
                <p class="entity-meta">
                  <span class="type-tag">{{ formatDisplayAs(cand.type) }}</span>
                  <span>{{ formatDiscoveryState(cand.state) }}</span>
                  <span v-if="cand.room">· 建议房间：{{ roomLabel(cand.room) }}</span>
                </p>
              </div>

              <button
                type="button"
                class="ignore-btn"
                :disabled="ignoringId === cand.entity_id"
                @click="ignoreOne(cand.entity_id)"
              >
                <MdiIcon :path="mdiEyeOffOutline" :size="16" />
                <span>忽略</span>
              </button>
            </li>
          </ul>
        </article>
      </div>

      <details v-if="discoveryStore.ignored.length" class="ignored-section">
        <summary class="ignored-summary">
          已忽略 ({{ discoveryStore.ignored.length }})
        </summary>
        <ul class="ignored-list">
          <li v-for="item in discoveryStore.ignored" :key="item.entity_id" class="ignored-row">
            <div class="ignored-info">
              <p class="ignored-name">{{ item.name || item.entity_id }}</p>
              <p class="ignored-id">{{ item.entity_id }}</p>
            </div>
            <button
              type="button"
              class="ghost-btn"
              :disabled="unignoringId === item.entity_id"
              @click="unignoreOne(item.entity_id)"
            >
              <MdiIcon :path="mdiRestore" :size="16" />
              <span>取消忽略</span>
            </button>
          </li>
        </ul>
      </details>
    </template>

    <Dialog v-if="addDialogOpen" v-model:open="addDialogOpen" presentation="auto">
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="add-dialog">
        <DialogTitle class="dialog-title">确认添加设备</DialogTitle>
        <DialogDescription class="dialog-desc">
          {{ addGroupTitle }} · 共 {{ addDrafts.length }} 个实体，确认后立即生效。
        </DialogDescription>

        <form class="draft-form" @submit.prevent="confirmAddBatch">
          <div class="draft-list">
            <div
              v-for="draft in addDrafts"
              :key="draft.entityId"
              class="draft-item"
              :data-added="draft.added || undefined"
            >
              <div class="draft-item-head">
                <span class="draft-entity-badge">
                  <MdiIcon :path="resolveCandidateIcon(draft.type)" :size="16" />
                  <span>{{ draft.entityId }}</span>
                </span>
                <span v-if="draft.added" class="added-pill">
                  <MdiIcon :path="mdiCheckCircleOutline" :size="14" />
                  <span>已添加</span>
                </span>
              </div>

              <div class="draft-fields">
                <label class="field">
                  <span class="field-label">名称</span>
                  <input
                    v-model="draft.name"
                    type="text"
                    maxlength="64"
                    required
                    :disabled="draft.added || addSubmitting"
                    class="text-input"
                  />
                </label>

                <label class="field">
                  <span class="field-label">房间</span>
                  <select
                    v-model="draft.room"
                    :disabled="draft.added || addSubmitting"
                    class="select-input"
                  >
                    <option value="">不分房间</option>
                    <option v-for="room in roomsStore.rooms" :key="room.id" :value="room.id">
                      {{ room.name }}
                    </option>
                  </select>
                </label>
              </div>

              <details class="advanced-details">
                <summary class="advanced-summary">高级设置（类型与固定别名）</summary>
                <div class="draft-fields advanced-fields">
                  <label class="field">
                    <span class="field-label">设备类型</span>
                    <select
                      v-model="draft.type"
                      :disabled="draft.added || addSubmitting"
                      class="select-input"
                    >
                      <option
                        v-for="opt in typeOptionsFor(draft.type)"
                        :key="opt.id"
                        :value="opt.id"
                      >
                        {{ opt.label }}
                      </option>
                    </select>
                  </label>

                  <label class="field">
                    <span class="field-label">固定别名</span>
                    <input
                      v-model="draft.alias"
                      type="text"
                      :disabled="draft.added || addSubmitting"
                      class="text-input mono-input"
                    />
                    <span class="field-hint">自动化脚本用的固定名称，添加后不能改</span>
                  </label>
                </div>
              </details>

              <p v-if="draft.error" class="item-error" role="alert">{{ draft.error }}</p>
            </div>
          </div>

          <div class="dialog-actions">
            <button
              type="button"
              class="ghost-btn"
              :disabled="addSubmitting"
              @click="addDialogOpen = false"
            >
              取消
            </button>
            <button type="submit" class="primary-btn" :disabled="addSubmitting">
              <span>{{ addSubmitting ? '添加中…' : '确认添加' }}</span>
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.discovery-page {
  width: 100%;
  max-width: 780px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.discovery-bar {
  position: sticky;
  top: 0;
  z-index: 15;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  background: var(--color-bg);
  border-bottom: 1px solid var(--color-border);
}

.bar-titles {
  flex: 1;
  min-width: 0;
}

.bar-titles h1 {
  font-size: var(--text-lg);
  font-weight: 600;
}

.bar-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.back-btn,
.refresh-btn,
.ghost-btn,
.primary-btn,
.ignore-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}

.back-btn > span,
.refresh-btn > span:not(.refresh-icon),
.ghost-btn > span,
.primary-btn > span,
.ignore-btn > span {
  text-box: trim-both cap alphabetic;
}

.back-btn,
.refresh-btn,
.ghost-btn {
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
}

.primary-btn {
  border: 1px solid var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
  padding: 0 var(--space-4);
}

.primary-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.ignore-btn {
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  padding: 0 12px;
}

.back-btn:disabled,
.refresh-btn:disabled,
.ghost-btn:disabled,
.primary-btn:disabled,
.ignore-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.error-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-sm);
}

.banner-title {
  font-weight: 600;
}

.banner-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  opacity: 0.9;
}

.empty-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-5);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: var(--text-sm);
}

.empty-note,
.hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.group-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.device-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.card-titles {
  min-width: 0;
  flex: 1;
}

.card-titles h2 {
  font-size: var(--text-base);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.card-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.entity-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.entity-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
}

.entity-check {
  display: inline-grid;
  place-items: center;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  margin: -6px -8px;
  cursor: pointer;
}

.entity-check input {
  width: 18px;
  height: 18px;
  accent-color: var(--color-accent);
  cursor: pointer;
}

.entity-icon {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  flex-shrink: 0;
}

.entity-info {
  flex: 1;
  min-width: 0;
}

.entity-name {
  font-size: var(--text-sm);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.entity-meta {
  margin-top: 3px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.type-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  font-weight: 500;
}

.ignored-section {
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  padding: var(--space-3) var(--space-4);
}

.ignored-summary {
  display: flex;
  align-items: center;
  min-height: var(--touch-min);
  cursor: pointer;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-ink-muted);
}

.ignored-list {
  margin-top: var(--space-2);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.ignored-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
}

.ignored-info {
  min-width: 0;
  flex: 1;
}

.ignored-name {
  font-size: var(--text-sm);
  font-weight: 500;
  overflow-wrap: anywhere;
}

.ignored-id {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  background: var(--color-overlay);
}

.add-dialog {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(520px, calc(100vw - 24px));
  max-height: calc(100dvh - 32px);
  display: flex;
  flex-direction: column;
  padding: 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
  overflow: hidden;
}

.dialog-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.dialog-desc {
  margin-top: var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.draft-form {
  margin-top: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-height: 0;
  flex: 1;
}

.draft-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  overflow-y: auto;
  padding-right: 2px;
}

.draft-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.draft-item[data-added] {
  opacity: 0.72;
  border-color: var(--color-ok);
}

.draft-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.draft-entity-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.added-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-ok-soft);
  color: var(--color-ok);
  font-size: var(--text-xs);
  font-weight: 600;
  flex-shrink: 0;
}

.draft-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--space-3);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.field-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-muted);
}

.text-input,
.select-input {
  width: 100%;
  min-width: 0;
  min-height: var(--touch-min);
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  line-height: 1.25;
}

.select-input {
  padding-right: 36px;
}

.mono-input {
  font-family: var(--font-mono);
}

.field-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}

.advanced-details {
  border-top: 1px solid var(--color-border);
  padding-top: var(--space-2);
}

.advanced-summary {
  display: flex;
  align-items: center;
  min-height: 36px;
  cursor: pointer;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--color-ink-muted);
}

.advanced-fields {
  margin-top: var(--space-2);
}

.item-error {
  font-size: var(--text-xs);
  color: var(--color-danger);
  font-weight: 500;
}

.dialog-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>
