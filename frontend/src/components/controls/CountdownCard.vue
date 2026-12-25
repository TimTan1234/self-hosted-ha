<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import { mdiChevronRight, mdiTimerOutline } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
import type { Countdown } from '@/api/types';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import { isAirPurifierDevice } from '@/utils/deviceMeta';
import { householdTime } from '@/utils/upcoming';

const props = defineProps<{ alias: string }>();
const devices = useDevicesStore();
const schedules = useSchedulesStore();
const connection = useConnectionStore();
const ui = useUiStore();
const device = computed(() => devices.getDisplayDevice(props.alias));
const timer = computed(() => schedules.countdownFor(props.alias));
const ready = computed(() => {
  const d = device.value;
  return !!(schedules.supportsCountdowns && d && (d.type === 'light' || d.type === 'fan') &&
    !d.protect_power && !isAirPurifierDevice(d) && (!d.display_as || ['fan', 'light'].includes(d.display_as)) &&
    d.available && 'on' in d && d.on && d.last_changed && d.actions.includes('turn_off') && !d.pending && !connection.controlsBlocked);
});
const saving = ref(false);
const review = ref<{ item: Countdown; minutes: number; extend: boolean; label: string } | null>(null);

function request(minutes: number, extend = false) {
  const item = timer.value;
  if (item && item.status === 'active') {
    const label = !minutes ? '取消倒计时' : extend ? '延长 15 分钟' : '改为 ' + minutes + ' 分钟后关闭';
    review.value = { item, minutes, extend, label };
    return;
  }
  return save(minutes, item, extend);
}

function answer(approved: boolean) {
  const change = review.value;
  review.value = null;
  if (approved && change) return save(change.minutes, change.item, change.extend);
}

async function save(minutes: number, item?: Countdown, extend = false) {
  if (saving.value || (item && item.device !== props.alias)) return;
  if (timer.value?.id !== item?.id || (minutes && !ready.value) || connection.awaitingSnapshot) {
    ui.pushToast('设备或倒计时已变化，请重新确认', 'warning');
    return;
  }
  saving.value = true;
  try {
    if (minutes) {
      await schedules.setCountdown(props.alias, minutes, item, extend);
    } else if (item) {
      await schedules.removeCountdown(item);
    }
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '倒计时更新失败，请核对', 'error');
  } finally {
    saving.value = false;
  }
}
defineExpose({ visible: computed(() => !!timer.value || ready.value) });
</script>

<template>
  <section v-if="timer || ready" class="countdown" aria-label="倒计时关闭">
    <h2 v-if="!timer"><MdiIcon :path="mdiTimerOutline" />倒计时关闭</h2>
    <div v-if="timer" role="status">
      <p><time :datetime="timer.due">{{ householdTime(timer.due).split(' ').at(-1) }}</time> 关闭<span class="sr-only">，{{ timer.source }} 设置</span></p>
      <p v-if="timer.status === 'review'" class="warning">{{ timer.reason }}</p>
      <p v-else-if="timer.status === 'sending'">正在核对关闭结果…</p>
    </div>
    <div v-if="timer && timer.status !== 'sending'" class="options">
      <Button v-if="timer.status === 'active' && ready" :disabled="saving" @click="request(15, true)">延长 15 分钟</Button>
      <Button :aria-label="timer.status === 'review' ? undefined : '取消倒计时'" :disabled="saving || connection.awaitingSnapshot" @click="request(0)">
        {{ timer.status === 'review' ? '已核对' : '取消' }}
      </Button>
    </div>
    <div v-if="ready && !timer" class="options">
      <Button v-for="value in [15, 30, 60]" :key="value" :disabled="saving"
        :aria-label="value + ' 分钟后关闭'" @click="request(value)">{{ value }} 分钟</Button>
    </div>
    <details v-else-if="ready && timer?.status === 'active'">
      <summary class="list-row">重新设置时间<span class="list-end"><MdiIcon :path="mdiChevronRight" /></span></summary>
      <div class="options">
        <Button v-for="value in [15, 30, 60]" :key="value" :disabled="saving"
          :aria-label="'改为 ' + value + ' 分钟后关闭'" @click="request(value)">{{ value }} 分钟</Button>
      </div>
    </details>
    <ConfirmationDialog v-if="review" :title="review.label + '？'"
      :description="'“' + device?.name + '”原定 ' + householdTime(review.item.due) + ' 关闭，由 ' + review.item.source + ' 设置。'"
      :confirm-label="review.minutes ? '确认更改' : '确认取消倒计时'" @answer="answer" />
  </section>
</template>

<style scoped>
.countdown { display: grid; gap: 12px; overflow-wrap: anywhere; padding-top: 6px; }
h2 { display: flex; gap: 10px; align-items: center; color: var(--ink-muted-float); font-size: var(--text-sm); font-weight: 500; }
time { font-variant-numeric: tabular-nums; font-family: var(--font-digits); font-size: 28px; font-weight: 500; line-height: 1; }
.warning { color: var(--color-danger); }
.options { display: flex; gap: 8px; }
button { border: none; background: var(--glass-chip); border-radius: 26px; height: 52px; flex: 1; }
</style>
