<script setup lang="ts">
import { useActivitySource } from '@/composables/useActivitySource';
import { computed, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { Button } from '@ui-sdk/vue/button';
import { getLatestDeviceAction } from '@/api/http';
import type { ActivityItem, Scene } from '@/api/types';
import { useActivityStore } from '@/stores/activity';
import { useAutomationsStore } from '@/stores/automations';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { formatActionChinese } from '@/utils/deviceMeta';
import { failureLabel } from '@/utils/actionResult';
import { formatSceneAutoSummary } from '@/utils/sceneAuto';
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
  const route = via.map(id => scenes.sceneById(id)?.name ?? id).join('、');
  return [{ rule, controls, route }];
}));

const sourceLabel = useActivitySource();

function formatTime(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return date.toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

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
  <section v-if="synced" class="sources" aria-label="控制来源">
    <header>
      <h2>控制来源</h2>
      <RouterLink to="/activity">查看活动</RouterLink>
    </header>
    <p v-if="latest" class="recent">
      最近中控指令 · <time :datetime="latest.ts">{{ formatTime(latest.ts) }}</time>
      <strong>{{ sourceLabel(latest.source) }} · {{ formatActionChinese(latest.action, latest.params, devices.byAlias[alias]?.type) }}</strong>
      <span v-if="!latest.ok" class="warning">{{ failureLabel(latest.error, latest.message) === '待核对' ? '状态待确认，请查看设备' : latest.error === 'superseded' ? '已被后续操作替代' : '执行失败' }}</span>
    </p>
    <p v-else-if="loading">正在查看最近指令…</p>
    <p v-else-if="!failed">暂无中控指令。实体开关或其他应用的操作可能没有记录。</p>
    <p v-if="failed || automations.error" class="warning">
      {{ failed ? '最近指令暂时无法读取' : '自动化规则暂时无法读取' }}
      <Button type="button" @click="retry++">重试</Button>
    </p>
    <div v-for="{ scene, auto, controls } in autoScenes" :key="'scene-' + scene.id" class="source-row">
      <div>
        <strong>自动场景 · {{ scene.name }}</strong>
        <p>{{ controls ? '控制此设备' : '仅作为触发或条件' }} · {{ auto.enabled ? '已启用' : '已暂停' }}</p>
        <p>{{ formatSceneAutoSummary(auto, devices.byAlias) }}</p>
      </div>
      <SharedControlSwitch kind="场景自动触发" :name="scene.name" :checked="auto.enabled"
        :disabled="!!savingScene" @change="toggleAuto(scene, $event)" />
    </div>
    <div v-for="{ rule, controls, route } in rules" :key="'rule-' + rule.name" class="source-row">
      <div>
        <strong>自动化 · {{ rule.description || rule.name }}</strong>
        <p>{{ controls ? (route ? '通过场景「' + route + '」控制' : '可控制此设备') : '用于触发或条件' }} · {{ rule.load_error ? '加载失败' : rule.enabled ? '已启用' : '已暂停' }}</p>
        <p v-if="rule.enabled && rule.next_run && Date.parse(rule.next_run) > Date.now()">
          下次定时检查 <time :datetime="rule.next_run">{{ formatTime(rule.next_run) }}</time>
        </p>
      </div>
      <SharedControlSwitch kind="自动化" :name="rule.description || rule.name" :checked="rule.enabled"
        :disabled="!!rule.load_error || automations.toggling[rule.name]" @change="automations.setEnabled(rule.name, $event)" />
    </div>
  </section>
</template>

<style scoped>
.sources {
  display: grid;
  gap: var(--space-2);
  padding: 10px 16px 16px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  line-height: 1.55;
  overflow-wrap: anywhere;
}
header, .source-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
h2, strong { color: var(--color-ink); font-weight: 600; }
h2 { font-size: var(--text-base); }
.source-row { border-top: 1px solid var(--color-border); padding-top: var(--space-3); }
.source-row > div { flex: 1; min-width: 0; }
strong { display: block; }
a, button { display: inline-flex; align-items: center; min-height: var(--touch-min); color: var(--color-accent); }
.warning { color: var(--color-warn); }
time { font-variant-numeric: tabular-nums; }
</style>
