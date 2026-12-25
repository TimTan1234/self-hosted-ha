<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useSchedulesStore } from '@/stores/schedules';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import { householdTime } from '@/utils/upcoming';
import { formatScheduleTarget } from '@/utils/actionSchema';

defineProps<{ embedded?: boolean }>();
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
  <section v-if="reminders.length" class="missed-runs" :class="{ 'review-card': !embedded }" aria-label="定时待核对">
    <h2 class="sr-only">停机期间可能错过了定时</h2>
    <p class="sr-only">没有自动补发指令，请核对设备当前状态。</p>
    <div v-for="run in reminders" :key="run.id + run.phase + run.due" class="missed-run review-row">
      <RouterLink :to="run.to">
        <span class="list-name">{{ run.name }}</span>
        <span class="phrases"><time :datetime="run.due">{{ householdTime(run.due) }}{{ run.phase === 'until' ? ' 的结束动作' : ' ' }}可能没有执行</time></span>
        <span class="sr-only">{{ run.target || '查看场景' }}</span>
      </RouterLink>
      <Button :disabled="saving" :aria-label="run.name + run.label + '动作已核对'" @click="acknowledge(run.id, run.phase, run.due)">已核对</Button>
    </div>
  </section>
</template>
