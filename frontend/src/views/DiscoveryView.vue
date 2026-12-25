<script setup lang="ts">
import { tileIcon } from '@/components/tiles/tileState';
import LoadingRows from '@/components/LoadingRows.vue';
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import Sheet from '@/components/Sheet.vue';
import SelectRow from '@/components/controls/SelectRow.vue';
import { commonPrefix, readingName } from '@/utils/deviceGroups';
import {
  mdiChevronRight,
  mdiArrowLeft,
  mdiCheckCircleOutline,
  mdiEyeOffOutline,
  mdiPlus,
  mdiRefresh,
  mdiRestore,
} from '@mdi/js';
import { ApiHttpError, getRooms, getMe } from '@/api/http';
import type { DiscoveryCandidate } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useMinBusy } from '@/composables/useMinBusy';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { formatDisplayAs } from '@/utils/deviceMeta';
import {
  ALIAS_PATTERN,
  defaultSelectedEntityIds,
  DISCOVERY_TYPE_OPTIONS,
  formatDiscoveryState,
  groupCandidatesByDevice,
  groupCandidatesByParent,
  resolveCandidateIcon,
  type DiscoveryParentGroup,
} from '@/utils/discovery';

interface AddDraftItem {
  entityId: string;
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
const ignoringParent = ref<string | null>(null);
const unignoringId = ref<string | null>(null);

const addDialogOpen = ref(false);
const addGroupTitle = ref('');
const addSubmitting = ref(false);

const groups = computed(() => groupCandidatesByDevice(discoveryStore.candidates));
const parentGroups = computed(() => groupCandidatesByParent(discoveryStore.candidates));
const admin = ref<boolean>();
const expanded = ref(new Set<string>());
const parentsOpen = ref(false);
const visibleGroups = computed(() => [
  ...groups.value.map(g => ({ ...g, parent: null, primary: g.primaryCandidates[0] ?? g.candidates[0]! })),
  ...(parentsOpen.value ? parentGroups.value.map(g => ({
    key: g.parentAlias, parent: g, title: parentDeviceName(g.parentAlias), candidates: g.candidates, primary: g.candidates[0]!,
  })) : []),
].map(g => ({ ...g, prefix: commonPrefix(g.candidates.map(c => c.name)) })));
const selectedGroups = computed(() => groups.value.filter(g => selectedInList(g.candidates).length));
const sections = ref<{title:string; drafts:AddDraftItem[]}[]>([]);

watch(
  () => discoveryStore.candidates,
  (list) => {
    const next = new Set(selectedIds.value);
    const activeIds = new Set<string>();
    const defaultSet = new Set(defaultSelectedEntityIds(list));
    for (const cand of list) {
      activeIds.add(cand.entity_id);
      if (!seenIds.has(cand.entity_id)) {
        seenIds.add(cand.entity_id);
        if (defaultSet.has(cand.entity_id)) {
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

function selectedInList(candidates: DiscoveryCandidate[]): DiscoveryCandidate[] {
  return candidates.filter((c) => selectedIds.value.has(c.entity_id));
}

function groupIcon(group: typeof visibleGroups.value[number]) {
  const device = group.parent && devicesStore.byAlias[group.parent.parentAlias];
  return device ? tileIcon(device) : resolveCandidateIcon(group.primary.type);
}

function parentDeviceName(parentAlias: string): string {
  return devicesStore.byAlias[parentAlias]?.name ?? parentAlias;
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

function openAddDialog(chosen: {title:string; candidates:DiscoveryCandidate[]}[]) {
  if (addSubmitting.value) return;
  sections.value = chosen.map(group => {
    const candidates = selectedInList(group.candidates);
    const room = candidates.find(c => c.primary)?.room ?? candidates[0]?.room ?? '';
    return { title: group.title, drafts: candidates.map(c => ({
      entityId: c.entity_id, name: c.name, room, type: c.type, alias: c.alias, error: '', added: false,
    })) };
  });
  addGroupTitle.value = chosen.length === 1 ? chosen[0]!.title : '添加设备';
  addDialogOpen.value = true;
}

function formatAddError(err: unknown): string {
  if (err instanceof ApiHttpError) {
    if (err.status === 404) return '该实体已不在列表中，已刷新';
    if (err.status === 409) return '别名已被占用，请在“固定别名”中更换别名';
    if (err.status === 422) return err.message || '字段格式无效，请检查名称、房间或别名';
    return err.message || `添加失败 (${err.status})`;
  }
  return err instanceof Error ? err.message : '添加失败';
}

async function confirmAddBatch(): Promise<void> {
  if (addSubmitting.value) return;
  const pending = sections.value.flatMap(s => s.drafts).filter((d) => !d.added);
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
        devicesStore.applyDeviceAdded(created.alias, created, { ifAbsent: true });
        draft.added = true;
        addedCount += 1;
      } catch (err) {
        draft.error = formatAddError(err);
        failedCount += 1;
      }
    }

    if (failedCount === 0 && addedCount > 0) {
      addDialogOpen.value = false;
    } else if (addedCount > 0 && failedCount > 0) {
      ui.pushToast(`已添加 ${addedCount} 项，${failedCount} 项未完成`, 'warning');
    }
  } finally {
    addSubmitting.value = false;
  }
}

async function ignoreOne(entityId: string): Promise<void> {
  if (ignoringId.value || ignoringParent.value) return;
  ignoringId.value = entityId;
  try {
    await discoveryStore.ignoreCandidate(entityId);
    ui.pushToast('已忽略该设备', 'info');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '忽略失败', 'error');
  } finally {
    ignoringId.value = null;
  }
}

async function ignoreParentGroup(group: DiscoveryParentGroup): Promise<void> {
  if (ignoringId.value || ignoringParent.value) return;
  ignoringParent.value = group.parentAlias;
  try {
    const ids = group.candidates.map((c) => c.entity_id);
    const done = await discoveryStore.ignoreMany(ids);
    ui.pushToast(`已忽略 ${done} 项`, 'info');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '批量忽略失败', 'error');
  } finally {
    ignoringParent.value = null;
  }
}

async function unignoreOne(entityId: string): Promise<void> {
  if (unignoringId.value) return;
  unignoringId.value = entityId;
  try {
    await discoveryStore.unignoreCandidate(entityId);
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
  if (typeof window !== 'undefined' && window.history.state?.back) {
    router.back();
  } else {
    void router.push('/settings');
  }
}

onMounted(async () => {
  const profile = await getMe().catch(() => null);
  admin.value = profile?.admin === true;
  if (!admin.value) return;
  void discoveryStore.fetchDiscovery().catch(() => {});
  if (roomsStore.rooms.length === 0) {
    void getRooms()
      .then((list) => roomsStore.setRooms(list))
      .catch(() => {});
  }
});
</script>

<template>
  <section class="discovery-page control-page">
    <header>
      <button class="detail-round" aria-label="返回" @click="goBack"><MdiIcon :path="mdiArrowLeft"/></button>
      <h1>添加设备</h1>
      <button v-if="admin && !discoveryStore.disabled" class="detail-round" aria-label="重新查找" :disabled="refreshBusy" @click="handleRefresh"><MdiIcon :path="mdiRefresh" :class="{ spinning: refreshBusy }"/></button>
    </header>
    <LoadingRows v-if="admin == null || (discoveryStore.loading && !discoveryStore.loaded)" label="正在查找设备"/>
    <div v-else-if="!admin || discoveryStore.disabled || (discoveryStore.loaded && !discoveryStore.isAdmin)" class="page-empty">
      {{ discoveryStore.disabled ? '没有开启设备发现' : '只有管理员可以添加设备' }}<button class="page-action" @click="goBack">返回</button>
    </div>
    <template v-else>
      <p v-if="discoveryStore.fetchError || discoveryStore.scanError" class="page-error" role="alert">{{ discoveryStore.fetchError || discoveryStore.scanError }}<button @click="handleRefresh">重试</button></p>
      <div v-else-if="!groups.length" class="page-empty" :class="{ compact: parentGroups.length }">没有新设备<span>先在 Home Assistant 里配对</span></div>
      <div v-if="groups.length || parentGroups.length" class="page-group">
        <template v-for="(g,i) in visibleGroups" :key="g.key">
          <button v-if="i === groups.length" class="list-row" :aria-expanded="parentsOpen" @click="parentsOpen = false">已添加的设备<span class="list-end">{{ parentGroups.length }}<MdiIcon :path="mdiChevronRight"/></span></button>
          <div class="list-row physical">
            <button class="toggle" :aria-expanded="expanded.has(g.key)" @click="expanded.has(g.key) ? expanded.delete(g.key) : expanded.add(g.key)">
              <MdiIcon :path="groupIcon(g)" :size="24"/>
              <span>{{ g.title }}<span class="list-sub">{{ roomLabel(g.primary.room) || g.primary.area }}</span></span>
            </button>
            <button v-if="!g.parent" class="detail-round add" :aria-label="'添加 '+g.title" :disabled="!selectedInList(g.candidates).length" @click="openAddDialog([g])"><MdiIcon :path="mdiPlus"/></button>
          </div>
          <div v-if="expanded.has(g.key)">
            <div v-for="c in g.candidates" :key="c.entity_id" class="entity-row">
              <label><input type="checkbox" :checked="selectedIds.has(c.entity_id)" @change="toggleSelection(c.entity_id)"/>
                <span>{{ readingName(c.name, null, g.prefix, g.title).replace(/^\*\s*/, '') || formatDisplayAs(c.type) }}</span>
                <small :class="{ 'sr-only': ['未知','不可用'].includes(formatDiscoveryState(c.state)) }">{{ formatDiscoveryState(c.state) }}</small>
              </label>
              <button :aria-label="'忽略 '+c.name" :disabled="!!ignoringId" @click="ignoreOne(c.entity_id)"><MdiIcon :path="mdiEyeOffOutline"/></button>
            </div>
            <details><summary class="list-row">详情<span class="list-end"><MdiIcon :path="mdiChevronRight"/></span></summary><p v-for="c in g.candidates" :key="c.entity_id">{{ c.name }}　{{ c.entity_id }}</p></details>
            <div v-if="g.parent" class="parent-actions">
              <button :disabled="!selectedInList(g.candidates).length" @click="openAddDialog([g])">添加选中</button>
              <button :disabled="!!ignoringParent" @click="ignoreParentGroup(g.parent)">全部忽略</button>
            </div>
          </div>
        </template>
        <button v-if="parentGroups.length && !parentsOpen" class="list-row" :aria-expanded="false" @click="parentsOpen = true">已添加的设备<span class="list-end">{{ parentGroups.length }}<MdiIcon :path="mdiChevronRight"/></span></button>
      </div>
      <details v-if="discoveryStore.ignored.length" class="page-group">
        <summary class="list-row">已忽略<span class="list-end">{{ discoveryStore.ignored.length }}<MdiIcon :path="mdiChevronRight"/></span></summary>
        <button v-for="item in discoveryStore.ignored" :key="item.entity_id" class="list-row" :disabled="!!unignoringId" @click="unignoreOne(item.entity_id)">
          {{ item.name || '未命名' }}<MdiIcon class="list-end" label="恢复" :path="mdiRestore"/>
        </button>
      </details>
      <button v-if="groups.length > 1" class="page-action batch" :disabled="!selectedGroups.length" @click="openAddDialog(selectedGroups)">全部添加 {{ selectedGroups.length }} 台</button>
    </template>
    <Sheet v-model:open="addDialogOpen" :title="addGroupTitle">
      <section v-for="(part,index) in sections" :key="index">
        <h2 v-if="sections.length > 1" class="page-label">{{ part.title }}</h2>
        <SelectRow label="房间" :value="part.drafts[0]?.room" :disabled="addSubmitting || part.drafts.some(d=>d.added)" @change="part.drafts.forEach(d => d.room = ($event.target as HTMLSelectElement).value)">
          <option value="">未分配</option><option v-for="room in roomsStore.rooms" :key="room.id" :value="room.id">{{ room.name }}</option>
        </SelectRow>
        <div v-for="d in part.drafts" :key="d.entityId" class="draft">
          <p v-if="d.added" class="list-row">{{ d.name }}<MdiIcon class="list-end" label="已添加" :path="mdiCheckCircleOutline"/></p>
          <div v-else class="draft-row">
            <input class="field" v-model="d.name" :disabled="addSubmitting" maxlength="64" aria-label="名称"/>
            <select v-model="d.type" :disabled="addSubmitting" aria-label="类型">
              <option v-for="t in typeOptionsFor(d.type)" :key="t.id" :value="t.id">{{ t.label }}</option>
            </select>
          </div>
          <p v-if="d.error" class="list-error" role="alert">{{ d.error }}</p>
        </div>
        <details><summary class="list-row">固定别名<span class="list-end"><MdiIcon :path="mdiChevronRight"/></span></summary>
          <input v-for="d in part.drafts" :key="d.entityId" class="field" v-model="d.alias" :aria-label="d.name+' 固定别名'" :disabled="addSubmitting || d.added"/>
          <p>自动化用的名称，添加后不能改。</p>
        </details>
      </section>
      <template #footer><button :disabled="addSubmitting" @click="confirmAddBatch">添加</button></template>
    </Sheet>
  </section>
</template>
<style scoped>
.discovery-page { max-width: 680px; margin: auto; padding-bottom: max(24px,env(safe-area-inset-bottom)); }
header { display: grid; grid-template-columns: 44px 1fr 44px; align-items: center; }
h1 { text-align: center; font-size: 18px; }
.page-empty.compact { min-height: auto; gap: 6px; }
.physical { min-height: 64px; }
.toggle,.entity-row button,.parent-actions button { border: none; background: none; min-height: 48px; min-width: 44px; color: inherit; }
.toggle,.entity-row label,.entity-row,.parent-actions,.draft-row { display: flex; align-items: center; gap: 12px; }
.toggle,.entity-row label { flex: 1; text-align: left; padding: 0; min-width: 0; min-height: 48px; overflow-wrap: anywhere; }
.toggle svg { flex: none; }
.entity-row label span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.entity-row small { font-size: 15px; max-width: 40%; flex: none; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; margin-left: auto; }
.entity-row small,details p,.draft .list-row { color: var(--ink-muted-float); }
input[type=checkbox] { width: 44px; height: 44px; flex: none; padding: 0; -webkit-appearance: none; appearance: none; background: var(--glass-chip); border-radius: var(--radius-input); border: 10px solid transparent; background-clip: content-box; margin: 0 -10px; }
input:checked { background-color: var(--color-ink); color: var(--color-accent-ink); }
input:checked::before { content: "✓"; display: grid; place-items: center; font-size: 18px; }
.physical, .entity-row { padding-block: 10px; }
details p { overflow-wrap: anywhere; font-size: 15px; }
.batch { position: sticky; bottom: max(24px,env(safe-area-inset-bottom)); width: 100%; min-height: 56px; border-radius: var(--radius-pill); z-index: 2; }
button:disabled { opacity: .5; }
.draft, details input { margin-bottom: 10px; }
.draft-row { background: var(--glass-chip); border-radius: var(--radius-input); padding-right: 12px; }
.draft-row input { background: none; }
select { max-width: 40%; color: inherit; background-color: transparent; border: none; font-size: 16px; height: 48px; }
</style>
