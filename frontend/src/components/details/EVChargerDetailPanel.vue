<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { mdiCalendarWeekOutline } from '@mdi/js';
import type { EVChargerDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { formatChargeDuration } from '@/utils/deviceMeta';
import { delayMinutes } from '@/utils/garage';
import MdiIcon from '../MdiIcon.vue';

const props = defineProps<{ device: EVChargerDevice; panel: string; disabled: boolean; weekly: boolean; allowSchedule: boolean }>();
const emit = defineEmits<{ weekly: [] }>();
const devices = useDevicesStore();
const observedMax = ref(32);
watch(() => [props.device.alias, props.device.current_limit_a] as const, ([alias, limit], prev) => {
  if (alias !== prev?.[0]) observedMax.value = limit && limit > 0 ? limit : 32;
  else if (limit && limit > observedMax.value) observedMax.value = limit;
}, { immediate: true });
const steps = computed(() => {
  const values = [6, 8, 10, 13, 16, 20, 24, 32].filter(a => a <= Math.max(6, observedMax.value));
  const value = props.device.current_limit_a;
  if (value && !values.includes(value)) values.push(value);
  return values.sort((a, b) => a - b);
});

function send(action: string, params?: Record<string, unknown>) {
  if (!props.disabled && props.device.actions.includes(action)) void devices.dispatchAction(props.device.alias, action, params);
}
const draft = ref('');
watch(() => [props.panel, props.allowSchedule, props.device.schedule?.active, props.device.alias], () => { draft.value = ''; });
function scheduleTime() {
  if (!draft.value || !props.allowSchedule) return;
  send('schedule', { delay_minutes: delayMinutes(draft.value) });
  draft.value = '';
}
</script>

<template>
  <div v-if="panel === 'power'" class="session">
    <span>本次 {{ device.session_energy_kwh == null ? '—' : device.session_energy_kwh.toFixed(1) + ' kWh' }}</span>
    <span>{{ formatChargeDuration(device.charge_duration_s) }}</span>
    <span class="sr-only">实测电流 {{ device.current_a == null ? '—' : device.current_a + ' A' }}</span>
  </div>
  <div v-else-if="panel === 'current'" class="choices" role="group" aria-label="充电电流设置">
    <button v-for="a in steps" :key="a" :aria-label="a + ' A'" :aria-pressed="device.current_limit_a === a"
      :disabled="disabled" @click="send('set_current', { current_a: a })">{{ a }}</button>
  </div>
  <template v-else-if="panel === 'time'">
    <div v-if="device.schedule?.active && device.actions.includes('cancel_schedule')" class="time-row">
      预约<button :disabled="disabled" @click="send('cancel_schedule')">取消预约</button>
    </div>
    <div v-else-if="!device.schedule?.active && allowSchedule" class="time-row">
      预约
      <div class="choices">
        <input class="field" type="time" aria-label="预约开始时间" :disabled="disabled" v-model="draft" />
        <button v-if="draft" class="confirm-time" :aria-label="'从 ' + draft + ' 开始充电'" :disabled="disabled" @click="scheduleTime">确定</button>
        <button v-else v-for="mins in [30, 60, 120, 240, 480]" :key="mins" :disabled="disabled"
          @click="send('schedule', { delay_minutes: mins })">{{ mins === 30 ? '30 分钟后' : mins / 60 + ' 小时后' }}</button>
      </div>
    </div>
    <div v-if="device.actions.includes('set_duration_limit')" class="time-row">
      限时
      <div class="choices">
        <button v-for="hours in [0, 1, 2, 4, 6, 8, 12, 24]" :key="hours" :disabled="disabled"
          :aria-pressed="(device.duration_limit_hours ?? 0) === hours"
          @click="draft = ''; send('set_duration_limit', { hours })">{{ hours ? hours + ' 小时' : '不限' }}</button>
      </div>
    </div>
    <button v-if="weekly" class="list-row" @click="draft = ''; emit('weekly')"><MdiIcon :path="mdiCalendarWeekOutline" />每周定时</button>
  </template>
</template>

<style scoped>
.session, .time-row { display: flex; align-items: center; gap: 12px; min-height: 52px; white-space: nowrap; }
.session { justify-content: space-around; font-family: var(--font-digits); }
.time-row > button { margin-left: auto; }
input.field { flex: none; width: 164px; height: 52px; }
.time-row .choices {
  flex: 1; padding-right: 24px;
  -webkit-mask-image: linear-gradient(to right, black calc(100% - 24px), transparent);
  mask-image: linear-gradient(to right, black calc(100% - 24px), transparent);
}
</style>
