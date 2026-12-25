<script setup lang="ts">
import { useActivitySource } from '@/composables/useActivitySource';
import { computed, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { mdiHistory, mdiAutoFix, mdiLightningBoltOutline, mdiRefresh } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
import { getLatestDeviceAction } from '@/api/http';
import type { ActivityItem, Scene } from '@/api/types';
import { useActivityStore } from '@/stores/activity';
import { useAutomationsStore } from '@/stores/automations';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { formatActionChinese } from '@/utils/deviceMeta';
import { formatReadingTime } from '@/utils/deviceGroups';
import { failureDetail } from '@/utils/actionResult';
import SharedControlSwitch from './SharedControlSwitch.vue';

const props = defineProps<{ alias: string }>();
const devices = useDevicesStore();
const scenes = useScenesStore();
const automations = useAutomationsStore();
const activity = useActivityStore();
const connection = useConnectionStore();
const synced = computed(() => connection.wsStatus === 'connected' && !connection.awaitingSnapshot && !connection.usingCachedSnapshot);
const latest = ref<ActivityItem | null>(null);
const failed = ref(false);
const loading = ref(false);
const retry = ref(0);
const savingScene = ref('');

function remember(item?: ActivityItem | null) {
  if (item && item.alias === props.alias && item.kind === 'action' && (!latest.value || item.id > latest.value.id)) {
    latest.value = item;
  }
}

watch([() => props.alias, synced, retry], ([alias, ready], _, cleanup) => {
  let cancelled = false;
  cleanup(() => { cancelled = true; });
  latest.value = null;
  failed.value = false;
  if (!ready) return;
  if (!automations.loading && (!automations.loaded || automations.error)) {
    void automations.fetchAutomations().catch(() => {});
  }
  loading.value = true;
  void getLatestDeviceAction(alias).then(item => {
    if (!cancelled) remember(item);
  }).catch(() => {
    if (!cancelled) failed.value = true;
  }).finally(() => {
    if (!cancelled) loading.value = false;
  });
}, { immediate: true });

// The first, filtered read reaches further back than the shared activity feed.
// A delayed HTTP reply must not replace a newer live command.
watch(() => activity.items, items => {
  if (synced.value) remember(items.find(i => i.alias === props.alias && i.kind === 'action'));
});

const targeted = computed(() => new Set(scenes.scenes
  .filter(scene => scene.actions.some(a => a.device === props.alias)).map(scene => scene.id)));
const autoScenes = computed(() => scenes.scenes.flatMap(scene => {
  if (!scene.auto) return [];
  const controls = targeted.value.has(scene.id);
  const monitors = scene.auto.triggers.some(t => t.device === props.alias) ||
    scene.auto.conditions?.devices?.some(d => d.device === props.alias);
  return controls || monitors ? [{ scene, auto: scene.auto, controls }] : [];
}));
const rules = computed(() => automations.rules.flatMap(rule => {
  const via = rule.target_scenes?.filter(id => targeted.value.has(id)) ?? [];
  const controls = rule.target_aliases?.includes(props.alias) || via.length > 0 ||
    latest.value?.source === 'rule:' + rule.name;
  if (!controls && !rule.references?.includes(props.alias)) return [];
  return [{ rule, controls }];
}));

const sourceLabel = useActivitySource();

async function toggleAuto(scene: Scene, enabled: boolean) {
  if (savingScene.value) return;
  savingScene.value = scene.id;
  try {
    await scenes.setAutoEnabled(scene, enabled);
  } finally {
    savingScene.value = '';
  }
}
</script>

<template>
  <section v-if="synced && (autoScenes.length || rules.length || latest || failed || automations.error)"
    class="list-group" aria-label="控制来源" :aria-busy="loading">
    <div v-for="{ scene, auto, controls } in autoScenes" :key="'scene-' + scene.id" class="list-row">
      <MdiIcon :path="mdiAutoFix" />
      <span class="source-name">{{ scene.name }}<span v-if="!controls" class="list-sub">用作条件</span></span>
      <SharedControlSwitch kind="场景自动执行" :name="scene.name" :checked="auto.enabled"
        :disabled="!!savingScene" @change="toggleAuto(scene, $event)" />
    </div>
    <div v-for="{ rule, controls } in rules" :key="'rule-' + rule.name" class="list-row">
      <MdiIcon :path="mdiLightningBoltOutline" />
      <span class="source-name">{{ automations.displayName(rule.name) }}
        <span v-if="!controls" class="list-sub">用作条件</span>
        <span v-if="rule.load_error" class="list-sub list-error">加载失败</span>
        <span v-if="rule.enabled && rule.next_run && Date.parse(rule.next_run) > Date.now()" class="sr-only">
          下次定时检查 {{ formatReadingTime(rule.next_run) }}
        </span>
      </span>
      <SharedControlSwitch kind="自动化" :name="automations.displayName(rule.name)" :checked="rule.enabled"
        :disabled="!!rule.load_error || automations.toggling[rule.name]" @change="automations.setEnabled(rule.name, $event)" />
    </div>
    <button v-if="failed || automations.error" class="list-row list-error" @click="retry++">
      <MdiIcon :path="mdiRefresh" />加载失败<span class="list-end">重试</span>
    </button>
    <RouterLink v-if="latest" to="/activity" class="list-row">
      <MdiIcon :path="mdiHistory" />
      <span class="source-name">{{ sourceLabel(latest.source) }} · <span class="action">{{ formatActionChinese(latest.action, latest.params, devices.byAlias[alias]?.type) }}</span>
        <span v-if="!latest.ok" class="list-sub list-error">{{ failureDetail(latest.error, devices.byAlias, latest.message) }}</span>
      </span>
      <time class="list-end" :datetime="latest.ts">{{ formatReadingTime(latest.ts) }}</time>
    </RouterLink>
  </section>
</template>

<style scoped>
.list-row :deep(.sdk-switch) { margin-left: auto; flex: none; }
.action { display: inline-block; max-width: 100%; overflow-wrap: anywhere; }
.source-name { padding-block: 8px; }
time { font-size: var(--text-sm); }
</style>
