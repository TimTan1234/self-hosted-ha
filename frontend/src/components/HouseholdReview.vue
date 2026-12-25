<script setup lang="ts">
import { computed, defineAsyncComponent, onUnmounted, ref, watch } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import { mdiChevronRight, mdiAlertCircleOutline } from '@mdi/js';
import { apiFetch } from '@/api/http';
import type { Countdown } from '@/api/types';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import { householdTime } from '@/utils/upcoming';
import { needsFilterChange } from '@/utils/householdTemplates';
import MdiIcon from './MdiIcon.vue';

const ScheduleReview = defineAsyncComponent(() => import('./ScheduleReview.vue'));

const connection = useConnectionStore();
const devices = useDevicesStore();
const rooms = useRoomsStore();
const scenes = useScenesStore();
const schedules = useSchedulesStore();
const ui = useUiStore();
const synced = computed(() => connection.status === 'connected' && !connection.usingCachedSnapshot);
const pending = ref(false);

// A short disconnect during HA startup should not announce the whole house.
// Independent deadlines keep unrelated device updates from resetting the wait.
const offline = ref(new Set<string>());
const waits = new Map<string, ReturnType<typeof setTimeout>>();
watch(() => synced.value ? Object.values(devices.byAlias).filter(d => !d.available).map(d => d.alias) : [], aliases => {
  const missing = new Set(aliases);
  for (const [alias, timer] of waits) {
    if (!missing.has(alias)) {
      clearTimeout(timer);
      waits.delete(alias);
      offline.value.delete(alias);
    }
  }
  for (const alias of missing) {
    if (!waits.has(alias)) waits.set(alias, setTimeout(() => offline.value.add(alias), 5000));
  }
}, { immediate: true });
onUnmounted(() => { for (const timer of waits.values()) clearTimeout(timer); });

interface Failure { scene: string; run: number; alias: string }
interface Issue {
  alias: string; name: string; room?: string; offline: boolean; inScene: boolean; timer?: Countdown;
  filter?: string;
}
const groups = computed(() => scenes.scenes.flatMap(scene => {
  const run = scene.last_run;
  if (!run || run.ok) return [];
  const aliases = new Set(run.failures.map(failure => failure.alias || ''));
  if (!aliases.size) aliases.add('');
  const failures = [...aliases].filter(alias => !run.reviewed?.includes(alias))
    .map(alias => ({ scene: scene.id, run: run.id, alias }));
  return failures.length ? [{ id: scene.id, name: scene.name, failures }] : [];
}));
const issues = computed(() => {
  const grouped = new Map<string, Issue>();
  function row(alias: string, fallback = '') {
    const key = alias || 'scene:' + fallback;
    let item = grouped.get(key);
    if (!item) {
      const device = devices.byAlias[alias];
      const room = device && rooms.roomById(device.room)?.name;
      item = { alias, room, name: device?.name ?? alias,
        offline: false, inScene: false };
      grouped.set(key, item);
    }
    return item;
  }
  for (const alias of offline.value) {
    const d = devices.byAlias[alias];
    if (!d || d.available) continue;
    const primary = d.parent && offline.value.has(d.parent) && ['sensor', 'event', 'binary_sensor'].includes(d.type)
      ? d.parent : alias;
    row(primary).offline = true;
  }
  for (const device of Object.values(devices.byAlias)) {
    if (needsFilterChange(device)) {
      if (device.parent) row(device.alias).name = devices.byAlias[device.parent]?.name ?? device.name;
      row(device.alias).filter = `滤芯 ${device.filter_level}%`;
    }
  }
  for (const group of groups.value) {
    for (const item of group.failures) row(item.alias, group.id).inScene = true;
  }
  for (const timer of schedules.countdowns) {
    if (timer.status === 'review') row(timer.device).timer = timer;
  }
  return [...grouped.values()];
});
const otherIssues = computed(() => issues.value.filter(i => !i.inScene || i.timer || i.filter));
const missed = computed(() => schedules.schedules.reduce((count, s) => count + Object.keys(s.missed ?? {}).length, 0));
const total = computed(() => issues.value.length + missed.value);
const overview = computed(() => {
  const list = [];
  const n = issues.value.filter(i => i.offline).length;
  if (n) list.push(n + ' 台离线');
  if (issues.value.some(i => i.filter)) list.push('滤芯余量低');
  if (groups.value.length) list.push(groups.value.length === 1
    ? groups.value[0].name + '未完成' : groups.value.length + ' 个场景未完成');
  if (issues.value.some(i => i.timer)) list.push('倒计时待核对');
  if (missed.value) list.push('定时待核对');
  return list;
});

function destination(issue: Issue) {
  if (issue.filter && !issue.offline && !issue.timer) {
    return { name: 'automations', query: { filter: issue.alias }, hash: '#household-templates' };
  }
  return { name: 'device', params: { alias: issue.alias } };
}

async function acknowledge(failures: Failure[], timer?: Countdown) {
  if (pending.value || !synced.value) return;
  pending.value = true;
  try {
    for (const item of failures) {
      if (!synced.value) throw new Error();
      await apiFetch('/api/scenes/' + encodeURIComponent(item.scene) + '/acknowledge', {
        method: 'POST', body: { run_id: item.run, alias: item.alias },
      });
      const last = scenes.sceneById(item.scene)?.last_run;
      if (last?.id === item.run && !last.reviewed?.includes(item.alias)) {
        last.reviewed = [...(last.reviewed ?? []), item.alias];
      }
    }
    if (timer) {
      if (!synced.value) throw new Error();
      await schedules.removeCountdown(timer);
    }
  } catch {
    ui.pushToast('提醒可能已变化，请重新核对', 'warning');
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <details v-if="synced && total" class="household-review review-card">
    <summary>
      <MdiIcon :path="mdiAlertCircleOutline" :size="20" />
      <span><strong class="phrases"><span v-for="phrase in overview" :key="phrase">{{ phrase }}</span></strong><small class="sr-only">{{ total }} 项待处理</small></span>
      <span class="list-end"><MdiIcon :path="mdiChevronRight" :size="22" /></span>
    </summary>
    <ul v-if="issues.length">
      <li v-for="group in groups" :key="group.id">
        <div class="review-row">
          <strong class="list-name">{{ group.name }}</strong>
          <Button :disabled="pending" :aria-label="group.name + ' 已核对'" @click="acknowledge(group.failures)">已核对</Button>
        </div>
        <div v-for="item in group.failures" :key="item.alias" class="review-row">
          <RouterLink v-if="devices.byAlias[item.alias]" :to="{ name: 'device', params: { alias: item.alias } }">
            <span class="list-name">{{ devices.byAlias[item.alias].name }}</span>
            <span v-if="!devices.byAlias[item.alias].available">离线</span>
          </RouterLink>
          <RouterLink v-else :to="{ name: 'scenes', hash: '#scene-' + item.scene }">{{ item.alias || group.name }}</RouterLink>
        </div>
      </li>
      <li v-for="issue in otherIssues" :key="issue.alias" class="issue review-row">
        <RouterLink :to="destination(issue)">
          <span class="list-name">{{ issue.name }}</span>
          <span class="phrases">
            <span v-if="issue.room">{{ issue.room }}</span>
            <span v-if="issue.offline && !issue.inScene">离线</span>
            <span v-if="issue.filter">{{ issue.filter }}</span>
            <span v-if="issue.timer">{{ householdTime(issue.timer.due).split(' ').at(-1) }} 的倒计时没有执行</span>
          </span>
          <MdiIcon v-if="!issue.timer" :path="mdiChevronRight" />
        </RouterLink>
        <Button v-if="issue.timer" :disabled="pending"
          :aria-label="issue.name + ' 倒计时 已核对'"
          @click="acknowledge([], issue.timer)">已核对</Button>
      </li>
    </ul>
    <ScheduleReview v-if="missed" embedded />
    <p v-if="missed || issues.some(i => i.timer || i.inScene)" class="sr-only">
      核对只会移除提醒，设备不会执行任何动作。
    </p>
    <p v-if="issues.some(i => i.filter)" class="sr-only">滤芯余量回升到提醒值以上后，提醒会自动消失。</p>
  </details>
</template>

<style scoped>
summary { display: flex; align-items: center; gap: 12px; min-height: 52px; }
summary > svg:first-child { color: var(--color-warn); }
strong { padding-block: 12px; font-weight: 600; }
strong.list-name { flex: 1; overflow-wrap: anywhere; }
ul { margin: 0; padding: 0; list-style: none; }
</style>
