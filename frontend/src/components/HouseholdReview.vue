<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import { mdiChevronDown, mdiAlertCircleOutline } from '@mdi/js';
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
import ScheduleReview from './ScheduleReview.vue';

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

interface Failure { scene: string; name: string; run: number; alias: string }
interface Issue {
  alias: string; name: string; offline: boolean; failures: Failure[]; timer?: Countdown;
  filter?: string;
}
const issues = computed(() => {
  const grouped = new Map<string, Issue>();
  function row(alias: string, fallback = '') {
    const key = alias || 'scene:' + fallback;
    let item = grouped.get(key);
    if (!item) {
      const device = devices.byAlias[alias];
      const room = device && rooms.roomById(device.room)?.name;
      item = { alias, name: device ? (room ? room + ' · ' : '') + device.name : alias,
        offline: false, failures: [] };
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
      row(device.alias).filter = `滤芯剩余 ${device.filter_level}%（提醒值 ${device.filter_threshold}%）`;
    }
  }
  for (const scene of scenes.scenes) {
    const run = scene.last_run;
    if (!run || run.ok) continue;
    const aliases = new Set(run.failures.map(failure => failure.alias || ''));
    if (!aliases.size) aliases.add('');
    for (const alias of aliases) {
      if (!run.reviewed?.includes(alias)) {
        row(alias, scene.id).failures.push({ scene: scene.id, name: scene.name, run: run.id, alias });
      }
    }
  }
  for (const timer of schedules.countdowns) {
    if (timer.status === 'review') row(timer.device).timer = timer;
  }
  return [...grouped.values()];
});
const missed = computed(() => schedules.schedules.reduce((count, s) => count + Object.keys(s.missed ?? {}).length, 0));
const total = computed(() => issues.value.length + missed.value);
const overview = computed(() => {
  const list = [];
  const n = issues.value.filter(i => i.offline).length;
  if (n) list.push(n + ' 台离线');
  if (issues.value.some(i => i.filter)) list.push('滤芯余量低');
  if (issues.value.some(i => i.failures.length)) list.push('场景未完成');
  if (issues.value.some(i => i.timer)) list.push('倒计时待核对');
  if (missed.value) list.push('定时待核对');
  return list.join(' · ');
});

async function acknowledge(item: Failure | Countdown) {
  if (pending.value || !synced.value) return;
  pending.value = true;
  try {
    if ('scene' in item) {
      await apiFetch('/api/scenes/' + encodeURIComponent(item.scene) + '/acknowledge', {
        method: 'POST', body: { run_id: item.run, alias: item.alias },
      });
      const last = scenes.sceneById(item.scene)?.last_run;
      if (last?.id === item.run && !last.reviewed?.includes(item.alias)) {
        last.reviewed = [...(last.reviewed ?? []), item.alias];
      }
    } else {
      await schedules.removeCountdown(item);
    }
  } catch {
    ui.pushToast('提醒可能已变化，请重新核对', 'warning');
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <details v-if="synced && total" class="household-review">
    <summary>
      <MdiIcon :path="mdiAlertCircleOutline" :size="20" />
      <span><strong>{{ total }} 项待处理</strong><small>{{ overview }}</small></span>
      <MdiIcon class="chevron" :path="mdiChevronDown" :size="22" />
    </summary>
    <ScheduleReview v-if="missed" />
    <ul v-if="issues.length">
      <li v-for="issue in issues" :key="issue.alias || issue.failures[0]?.scene" class="issue">
        <div class="device-row">
          <RouterLink v-if="devices.byAlias[issue.alias]" :to="{ name: 'device', params: { alias: issue.alias } }">
            {{ issue.name }}
          </RouterLink>
          <span v-else-if="issue.name">{{ issue.name }}</span>
          <span v-if="issue.offline" class="warning">设备离线</span>
        </div>
        <div v-if="issue.filter" class="check-row filter">
          <span>{{ issue.filter }}</span>
          <RouterLink :to="{ name: 'automations', query: { filter: issue.alias }, hash: '#household-templates' }">
            调整提醒
          </RouterLink>
        </div>
        <div v-for="failure in issue.failures" :key="failure.scene" class="check-row">
          <RouterLink :to="{ name: 'scenes', hash: '#scene-' + failure.scene }">
            {{ failure.name }} · 未完成
          </RouterLink>
          <Button :disabled="pending" :aria-label="failure.name + ' ' + issue.name + ' 已核对'"
            @click="acknowledge(failure)">已核对</Button>
        </div>
        <div v-if="issue.timer" class="check-row">
          <p>倒计时 · {{ householdTime(issue.timer.due) }}<br>{{ issue.timer.reason }}</p>
          <Button :disabled="pending" :aria-label="issue.name + ' 倒计时已核对'"
            @click="acknowledge(issue.timer)">已核对</Button>
        </div>
      </li>
    </ul>
    <p v-if="missed || issues.some(i => i.timer || i.failures.length)" class="help">
      核对只会移除提醒，设备不会执行任何动作。
    </p>
    <p v-if="issues.some(i => i.filter)" class="help">滤芯余量回升到提醒值以上后，提醒会自动消失。</p>
  </details>
</template>

<style scoped>
.household-review { background: var(--color-surface-elevated); border-radius: var(--radius-md); padding-inline: 16px;
  border: 1px solid var(--color-border-control); color: var(--color-ink); font-size: var(--text-sm); }
summary { list-style: none; cursor: pointer; padding-block: 10px; min-height: var(--touch-min);
  display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: center; color: var(--color-warn); }
summary::-webkit-details-marker { display: none; }
summary span { display: flex; flex-wrap: wrap; gap: 3px 12px; align-items: baseline; color: var(--color-ink); }
small, .help { color: var(--color-ink-muted); font-size: var(--text-xs); }
details[open] .chevron { transform: rotate(180deg); }
ul { padding: 0; margin: 0; list-style: none; }
.issue { border-top: 1px solid var(--color-border); padding-block: 8px; overflow-wrap: anywhere; }
.device-row, .check-row { display: flex; align-items: center; gap: 16px; justify-content: space-between; }
.check-row + .check-row { margin-top: 8px; }
.filter a { flex-shrink: 0; }
.warning { color: var(--color-warn); flex-shrink: 0; }
a { display: inline-flex; align-items: center; min-height: var(--touch-min); color: var(--color-accent-text);
  text-decoration: underline; text-underline-offset: .25em; }
.device-row a { font-weight: 600; }
button { border: 1px solid var(--color-border-control); flex-shrink: 0; padding: 0 14px; min-height: var(--touch-min);
  color: var(--color-ink); background: var(--color-bg); border-radius: var(--radius-sm); }
.help { margin-bottom: 14px; }
</style>
