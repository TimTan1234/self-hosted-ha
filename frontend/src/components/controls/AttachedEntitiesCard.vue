<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiChevronRight, mdiGauge, mdiWrenchOutline } from '@mdi/js';
import { tileIcon } from '../tiles/tileState';
import { sensorIcon } from '@/utils/deviceMeta';
import { getDeviceEntities } from '@/api/http';
import type { AttachedEntity, Device } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  formatAttachedEntityValue,
  formatHubChildValue,
  getChildDevices,
  isClearFault, isMainReading, commonPrefix, readingName,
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
const expanded = ref(false);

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

const main = computed(() => dedupedEntities.value.filter(isMainReading));
const diagnostics = computed(() => dedupedEntities.value.filter(e => !isMainReading(e)));
const prefix = computed(() => commonPrefix(entities.value.map(e => e.name)));
const childPrefix = computed(() => commonPrefix(hubChildren.value.map(d => d.name)));

const groups = computed(() => [main.value, diagnostics.value].map((rows, index) => ({
  rows, children: hubChildren.value.filter(child => (child.name.includes(' * ') || ('value' in child && isClearFault(child.name, child.value))) === !!index),
})));
const deviceName = computed(() => props.device.default_name || props.device.name);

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
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err instanceof Error && err.name === 'AbortError') return;
    fetchFailed.value = true;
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
    expanded.value = false;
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
  <section v-if="hubChildren.length || dedupedEntities.length || fetchFailed" class="attached-card list-group" aria-label="附属数据">
    <p v-if="fetchFailed" class="list-row list-error"><MdiIcon :path="mdiGauge" />附属数据读取失败</p>
    <template v-for="(group, index) in groups" :key="index">
      <button v-if="index && (group.children.length + group.rows.length)" class="list-row" :aria-expanded="expanded" @click="expanded = !expanded">
        <MdiIcon :path="mdiWrenchOutline" />诊断
        <span class="list-end"><MdiIcon :path="mdiChevronRight" /></span>
      </button>
      <template v-if="!index || expanded">
        <button v-for="child in group.children" :key="child.alias" class="list-row" @click="openAlias(child.alias)">
          <MdiIcon :path="tileIcon(child)" />
          <span class="list-name">{{ readingName(child.name, 'device_class' in child ? child.device_class : null, childPrefix, deviceName) }}</span>
          <span class="list-end"><span>{{ formatHubChildValue(child) }}</span><MdiIcon :path="mdiChevronRight" /></span>
        </button>
        <component :is="ent.alias ? 'button' : 'div'" v-for="ent in group.rows" :key="ent.entity_id"
          class="list-row" @click="ent.alias && openAlias(ent.alias)">
          <MdiIcon :path="sensorIcon(ent.device_class)" />
          <span class="list-name">{{ readingName(ent.name, ent.device_class, prefix, deviceName) }}</span>
          <span class="list-end"><span>{{ formatAttachedEntityValue(ent) }}</span><MdiIcon v-if="ent.alias" :path="mdiChevronRight" /></span>
        </component>
      </template>
    </template>
  </section>
</template>

<style scoped>
.list-end { max-width: 48%; }
</style>
