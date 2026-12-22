<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiChevronRight } from '@mdi/js';
import { ApiHttpError, getDeviceEntities } from '@/api/http';
import type { AttachedEntity, Device } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  formatAttachedEntityValue,
  formatHubChildValue,
  getChildDevices,
  isDiagnosticOrConfig,
  isUnavailableEntity,
  stripDeviceNamePrefix,
} from '@/utils/deviceGroups';

const POLL_MS = 15_000;

const props = defineProps<{
  device: Device;
}>();

const route = useRoute();
const router = useRouter();
const devicesStore = useDevicesStore();

const entities = ref<AttachedEntity[]>([]);
const fetchFailed = ref(false);
const hasLoaded = ref(false);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let abortController: AbortController | null = null;

const hubChildren = computed(() =>
  getChildDevices(props.device.alias, devicesStore.byAlias).sort((a, b) =>
    a.name.localeCompare(b.name, 'zh-CN'),
  ),
);

const hubChildAliasSet = computed(() => new Set(hubChildren.value.map((d) => d.alias)));

const dedupedEntities = computed(() =>
  entities.value.filter((e) => !e.alias || !hubChildAliasSet.value.has(e.alias)),
);

const availableNormal = computed(() =>
  dedupedEntities.value.filter((e) => !isUnavailableEntity(e) && !isDiagnosticOrConfig(e)),
);

const availableDiagnostic = computed(() =>
  dedupedEntities.value.filter((e) => !isUnavailableEntity(e) && isDiagnosticOrConfig(e)),
);

const unavailableEntities = computed(() =>
  dedupedEntities.value.filter((e) => isUnavailableEntity(e)),
);

const totalCount = computed(() => hubChildren.value.length + dedupedEntities.value.length);

const shouldRender = computed(() => totalCount.value > 0 || fetchFailed.value);

function displayName(rawName: string): string {
  return stripDeviceNamePrefix(rawName, props.device.name);
}

function openAlias(alias: string): void {
  void router.push({ name: 'device', params: { alias }, query: route.query });
}

async function loadEntities(): Promise<void> {
  abortController?.abort();
  const controller = new AbortController();
  abortController = controller;
  try {
    const res = await getDeviceEntities(props.device.alias, controller.signal);
    if (controller.signal.aborted) return;
    entities.value = Array.isArray(res.entities) ? res.entities : [];
    fetchFailed.value = false;
    hasLoaded.value = true;
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err instanceof ApiHttpError && err.status === 502) {
      fetchFailed.value = true;
    } else if (err instanceof Error && err.name === 'AbortError') {
      return;
    } else {
      fetchFailed.value = true;
    }
    hasLoaded.value = true;
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling(): void {
  stopPolling();
  if (typeof document !== 'undefined' && document.hidden) return;
  pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void loadEntities();
  }, POLL_MS);
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.hidden) {
    stopPolling();
    abortController?.abort();
  } else {
    void loadEntities();
    startPolling();
  }
}

watch(
  () => props.device.alias,
  () => {
    entities.value = [];
    fetchFailed.value = false;
    hasLoaded.value = false;
    void loadEntities();
    startPolling();
  },
);

onMounted(() => {
  void loadEntities();
  startPolling();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
});

onUnmounted(() => {
  stopPolling();
  abortController?.abort();
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
});
</script>

<template>
  <section v-if="shouldRender" class="attached-card" aria-label="更多数据">
    <header class="attached-head">
      <h2 class="attached-title tabular-nums">更多数据（{{ totalCount }}）</h2>
      <span v-if="fetchFailed" class="attached-error">暂时无法读取</span>
    </header>

    <ul v-if="hubChildren.length" class="attached-list" aria-label="附属设备">
      <li v-for="child in hubChildren" :key="child.alias" class="attached-item">
        <button
          type="button"
          class="attached-row is-clickable"
          @click="openAlias(child.alias)"
        >
          <span class="row-name">{{ displayName(child.name) }}</span>
          <span class="row-right">
            <span class="row-value tabular-nums">{{ formatHubChildValue(child) }}</span>
            <MdiIcon :path="mdiChevronRight" :size="16" class="row-chevron" />
          </span>
        </button>
      </li>
    </ul>

    <ul v-if="availableNormal.length" class="attached-list" aria-label="附属实体">
      <li v-for="ent in availableNormal" :key="ent.entity_id" class="attached-item">
        <button
          v-if="ent.alias"
          type="button"
          class="attached-row is-clickable"
          @click="openAlias(ent.alias)"
        >
          <span class="row-name">{{ displayName(ent.name) }}</span>
          <span class="row-right">
            <span class="row-value tabular-nums">{{ formatAttachedEntityValue(ent) }}</span>
            <MdiIcon :path="mdiChevronRight" :size="16" class="row-chevron" />
          </span>
        </button>
        <div v-else class="attached-row">
          <span class="row-name">{{ displayName(ent.name) }}</span>
          <span class="row-value tabular-nums">{{ formatAttachedEntityValue(ent) }}</span>
        </div>
      </li>
    </ul>

    <details v-if="availableDiagnostic.length" class="attached-details">
      <summary class="attached-summary tabular-nums">
        设备设置与诊断（{{ availableDiagnostic.length }}）
      </summary>
      <ul class="attached-list">
        <li v-for="ent in availableDiagnostic" :key="ent.entity_id" class="attached-item">
          <button
            v-if="ent.alias"
            type="button"
            class="attached-row is-clickable"
            @click="openAlias(ent.alias)"
          >
            <span class="row-name">{{ displayName(ent.name) }}</span>
            <span class="row-right">
              <span class="row-value tabular-nums">{{ formatAttachedEntityValue(ent) }}</span>
              <MdiIcon :path="mdiChevronRight" :size="16" class="row-chevron" />
            </span>
          </button>
          <div v-else class="attached-row">
            <span class="row-name">{{ displayName(ent.name) }}</span>
            <span class="row-value tabular-nums">{{ formatAttachedEntityValue(ent) }}</span>
          </div>
        </li>
      </ul>
    </details>

    <details v-if="unavailableEntities.length" class="attached-details">
      <summary class="attached-summary tabular-nums">
        显示全部（{{ unavailableEntities.length }}）
      </summary>
      <ul class="attached-list">
        <li v-for="ent in unavailableEntities" :key="ent.entity_id" class="attached-item">
          <button
            v-if="ent.alias"
            type="button"
            class="attached-row is-clickable is-muted"
            @click="openAlias(ent.alias)"
          >
            <span class="row-name">{{ displayName(ent.name) }}</span>
            <span class="row-right">
              <span class="row-value tabular-nums">{{ formatAttachedEntityValue(ent) }}</span>
              <MdiIcon :path="mdiChevronRight" :size="16" class="row-chevron" />
            </span>
          </button>
          <div v-else class="attached-row is-muted">
            <span class="row-name">{{ displayName(ent.name) }}</span>
            <span class="row-value tabular-nums">{{ formatAttachedEntityValue(ent) }}</span>
          </div>
        </li>
      </ul>
    </details>
  </section>
</template>

<style scoped>
.attached-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.attached-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.attached-title {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-ink);
}

.attached-error {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.attached-list {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  overflow: hidden;
}

.attached-item + .attached-item {
  border-top: 1px solid var(--color-border);
}

.attached-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 44px;
  padding: 10px 12px;
  border: none;
  background: transparent;
  color: var(--color-ink);
  font-size: var(--text-sm);
  text-align: left;
}

.attached-row.is-clickable {
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.attached-row.is-clickable:hover {
  background: var(--color-bg-subtle);
}

.attached-row.is-muted {
  color: var(--color-ink-subtle);
}

.row-name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--color-ink-muted);
}

.attached-row.is-clickable .row-name {
  color: var(--color-ink);
  font-weight: 500;
}

.row-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.row-value {
  font-weight: 600;
  color: var(--color-ink);
  white-space: nowrap;
}

.attached-row.is-muted .row-value {
  color: var(--color-ink-subtle);
  font-weight: 500;
}

.row-chevron {
  color: var(--color-ink-subtle);
  flex-shrink: 0;
}

.attached-details {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.attached-summary {
  display: flex;
  align-items: center;
  min-height: var(--touch-min);
  cursor: pointer;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-muted);
}
</style>
