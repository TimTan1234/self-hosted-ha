<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useSchedulesStore } from '@/stores/schedules';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import { formatScheduleTarget } from '@/utils/actionSchema';

const schedules = useSchedulesStore();
const devices = useDevicesStore();
const scenes = useScenesStore();
const connection = useConnectionStore();
const ui = useUiStore();
const saving = ref(false);

const reminders = computed(() => {
  if (connection.status !== 'connected' || connection.usingCachedSnapshot) return [];
  const byId = Object.fromEntries(scenes.scenes.map(scene => [scene.id, scene]));
  return schedules.schedules.flatMap(schedule =>
    Object.entries(schedule.missed ?? {}).map(([phase, due]) => {
      const target = phase === 'until'
        ? schedule.missed_targets?.until ?? schedule.until?.then
        : schedule.missed_targets?.at ?? schedule.then;
      return {
        id: schedule.id, name: schedule.name, phase, due,
        label: phase === 'until' ? '结束' : '开始',
        target: target ? formatScheduleTarget(target, devices.byAlias, byId) : '',
        to: target && 'device' in target
          ? { name: 'device', params: { alias: target.device } }
          : target && 'scene' in target
            ? { name: 'scenes', hash: '#scene-' + target.scene }
            : { name: 'automations', hash: '#schedule-' + schedule.id },
      };
    }),
  );
});

async function acknowledge(id: string, phase: string, due: string) {
  if (saving.value) return;
  saving.value = true;
  try {
    await schedules.acknowledge(id, phase, due);
  } catch {
    ui.pushToast('无法更新提醒，请刷新后重试', 'warning');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <section v-if="reminders.length" class="missed-runs" aria-label="定时待核对">
    <h2>停机期间可能错过了定时</h2>
    <p>没有自动补发指令，请核对设备当前状态。</p>
    <div v-for="run in reminders" :key="run.id + run.phase + run.due" class="missed-run">
      <div>
        <p>{{ run.name }} · {{ run.label }}动作 · <time :datetime="run.due">{{ run.due.slice(5, 16).replace('T', ' ') }}</time></p>
        <RouterLink :to="run.to">{{ run.target || '查看场景' }}</RouterLink>
      </div>
      <Button :disabled="saving" :aria-label="run.name + run.label + '动作已核对'" @click="acknowledge(run.id, run.phase, run.due)">已核对</Button>
    </div>
  </section>
</template>

<style scoped>
.missed-runs { padding: 14px 0; border-top: 1px solid var(--color-border); }
h2 { font-size: 1rem; margin-bottom: 4px; }
p { font-size: .875rem; line-height: 1.6; }
.missed-run { display: flex; justify-content: space-between; gap: 12px; align-items: center; padding-top: 10px; margin-top: 10px; border-top: 1px solid var(--color-border); overflow-wrap: anywhere; }
a { display: inline-flex; align-items: center; min-height: 44px; text-decoration: underline; text-underline-offset: 3px; }
button { border: 1px solid var(--color-border); color: var(--color-ink); flex-shrink: 0; min-height: 44px; padding: 0 14px; background: var(--color-bg); border-radius: 12px; }
</style>
