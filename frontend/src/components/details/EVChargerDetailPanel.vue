<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { mdiAlertOutline, mdiOpenInNew } from '@mdi/js';
import type { EVChargerDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import SwipeConfirm from '@/components/controls/SwipeConfirm.vue';
import EVChargerStage from '@/components/stages/EVChargerStage.vue';
import { useDevicesStore } from '@/stores/devices';
import { sanitizeHttpUrl, useUiStore } from '@/stores/ui';
import { formatChargeDuration, formatChargerStatus } from '@/utils/deviceMeta';

const props = defineProps<{
  device: EVChargerDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
const ui = useUiStore();

const STANDARD_CURRENT_STEPS = [6, 8, 10, 13, 16, 20, 24, 32];
const DURATION_PRESETS = [0, 1, 2, 4, 6, 8, 12, 24];
const DELAY_PRESETS = [30, 60, 120, 240, 480];

const observedHardwareMaxAmps = ref<number>(props.device.current_limit_a ?? 32);
const customDelayInput = ref<number>(60);

watch(
  () => [props.device.alias, props.device.current_limit_a] as const,
  ([alias, limit], prev) => {
    if (prev && alias !== prev[0]) {
      observedHardwareMaxAmps.value = typeof limit === 'number' && limit > 0 ? limit : 32;
      return;
    }
    if (typeof limit === 'number' && limit > observedHardwareMaxAmps.value) {
      observedHardwareMaxAmps.value = limit;
    }
  },
);

const pending = computed(() => devicesStore.isDevicePending(props.device.alias));
const isCharging = computed(() => props.device.status === 'charging');
const canStartStop = computed(() =>
  isCharging.value
    ? props.device.actions.includes('stop')
    : props.device.actions.includes('start'),
);
const canSetCurrent = computed(() => props.device.actions.includes('set_current'));
const canSchedule = computed(() => props.device.actions.includes('schedule'));
const canCancelSchedule = computed(() => props.device.actions.includes('cancel_schedule'));
const canDurationLimit = computed(() => props.device.actions.includes('set_duration_limit'));

const currentSteps = computed(() => {
  const cap = Math.max(6, observedHardwareMaxAmps.value || 32);
  const steps = STANDARD_CURRENT_STEPS.filter((a) => a <= cap);
  if (typeof props.device.current_limit_a === 'number' && !steps.includes(props.device.current_limit_a)) {
    steps.push(props.device.current_limit_a);
    steps.sort((a, b) => a - b);
  }
  return steps.length ? steps : [6];
});

const consoleUrl = computed(() => sanitizeHttpUrl(ui.chargerConsoleUrl));

const heroReadout = computed(() => {
  if (props.offline) return '离线';
  if (typeof props.device.power_kw === 'number') {
    return `${props.device.power_kw.toFixed(1)} kW`;
  }
  return formatChargerStatus(props.device.status);
});

const scheduleText = computed(() => {
  const sched = props.device.schedule;
  if (!sched?.active) return null;
  if (sched.start_at) {
    const dt = new Date(sched.start_at);
    const label = Number.isNaN(dt.getTime())
      ? sched.start_at
      : dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `预计 ${label} 开始充电`;
  }
  return '已开启延时预约充电';
});

function handlePowerSwipeConfirm(): void {
  const action = isCharging.value ? 'stop' : 'start';
  void devicesStore.dispatchAction(props.device.alias, action);
}

function selectCurrent(amps: number): void {
  void devicesStore.dispatchAction(props.device.alias, 'set_current', { current_a: amps });
}

function selectDurationLimit(hours: number): void {
  void devicesStore.dispatchAction(props.device.alias, 'set_duration_limit', { hours });
}

function scheduleDelay(minutes: number): void {
  const clamped = Math.max(1, Math.min(1440, Math.round(minutes)));
  void devicesStore.dispatchAction(props.device.alias, 'schedule', { delay_minutes: clamped });
}

function cancelSchedule(): void {
  void devicesStore.dispatchAction(props.device.alias, 'cancel_schedule');
}

function isDurationSelected(hours: number): boolean {
  if (hours === 0) {
    return props.device.duration_limit_hours === null || props.device.duration_limit_hours === 0;
  }
  return props.device.duration_limit_hours === hours;
}
</script>

<template>
  <div class="detail-layout">
    <section class="hero-card" aria-label="充电桩状态">
      <EVChargerStage
        :status="device.status"
        :power-kw="device.power_kw"
        :current-a="device.current_a"
        :faults="device.faults"
        :offline="offline"
      />
      <div class="hero-info">
        <p class="hero-readout tabular-nums">{{ heroReadout }}</p>
        <p class="hero-sub">{{ formatChargerStatus(device.status) }}</p>
      </div>
    </section>

    <dl class="metric-grid tabular-nums">
      <div class="metric-card">
        <dt>实测电流</dt>
        <dd>{{ typeof device.current_a === 'number' ? `${device.current_a} A` : '—' }}</dd>
      </div>
      <div class="metric-card">
        <dt>电流上限</dt>
        <dd>
          {{ typeof device.current_limit_a === 'number' ? `${device.current_limit_a} A` : '—' }}
        </dd>
      </div>
      <div class="metric-card">
        <dt>本次充电量</dt>
        <dd>
          {{
            typeof device.session_energy_kwh === 'number'
              ? `${device.session_energy_kwh.toFixed(1)} kWh`
              : '—'
          }}
        </dd>
      </div>
      <div class="metric-card">
        <dt>本次时长</dt>
        <dd>{{ formatChargeDuration(device.charge_duration_s) }}</dd>
      </div>
    </dl>

    <div v-if="device.faults.length" class="fault-banner" role="alert">
      <MdiIcon :path="mdiAlertOutline" :size="20" />
      <div>
        <p class="fault-title">设备故障告警</p>
        <p class="fault-items">{{ device.faults.join(' · ') }}</p>
      </div>
    </div>

    <div class="detail-controls-col">
      <section v-if="canStartStop" class="group-box" aria-label="启停控制">
        <h2 class="sub-heading">充电启停</h2>
        <SwipeConfirm
          :label="isCharging ? '右滑停止充电' : '右滑开始充电'"
          :confirmed-label="isCharging ? '已发送停止指令' : '已发送启动指令'"
          :tone="isCharging ? 'danger' : 'ok'"
          :disabled="offline"
          :pending="pending"
          :aria-label="`${isCharging ? '停止' : '开始'}充电确认滑块`"
          @confirm="handlePowerSwipeConfirm"
        />
      </section>

      <section v-if="canSetCurrent" class="group-box" aria-label="充电电流设置">
        <h2 class="sub-heading">充电电流（A）</h2>
        <div class="seg-row tabular-nums">
          <button
            v-for="amps in currentSteps"
            :key="amps"
            type="button"
            class="seg-pill"
            :aria-pressed="device.current_limit_a === amps"
            :disabled="offline || pending"
            @click="selectCurrent(amps)"
          >
            {{ amps }} A
          </button>
        </div>
      </section>

      <section v-if="canDurationLimit" class="group-box" aria-label="充电时长限制">
        <h2 class="sub-heading">充电时长限制</h2>
        <div class="seg-row tabular-nums">
          <button
            v-for="hrs in DURATION_PRESETS"
            :key="hrs"
            type="button"
            class="seg-pill"
            :aria-pressed="isDurationSelected(hrs)"
            :disabled="offline || pending"
            @click="selectDurationLimit(hrs)"
          >
            {{ hrs === 0 ? '不限时' : `${hrs} 小时` }}
          </button>
        </div>
      </section>

      <section v-if="canSchedule || canCancelSchedule" class="group-box" aria-label="预约充电">
        <div class="heading-row">
          <h2 class="sub-heading">预约延时充电</h2>
          <button
            v-if="canCancelSchedule && device.schedule?.active"
            type="button"
            class="cancel-sched-btn"
            :disabled="offline || pending"
            @click="cancelSchedule"
          >
            取消预约
          </button>
        </div>
        <p v-if="scheduleText" class="schedule-banner tabular-nums">{{ scheduleText }}</p>

        <div v-if="canSchedule" class="schedule-controls">
          <div class="seg-row tabular-nums">
            <button
              v-for="mins in DELAY_PRESETS"
              :key="mins"
              type="button"
              class="seg-pill"
              :disabled="offline || pending"
              @click="scheduleDelay(mins)"
            >
              {{ mins < 60 ? `${mins} 分钟后` : `${mins / 60} 小时后` }}
            </button>
          </div>
          <form class="custom-delay-row" @submit.prevent="scheduleDelay(customDelayInput)">
            <label for="ev-custom-delay" class="custom-delay-label">自定义延时（分钟）</label>
            <input
              id="ev-custom-delay"
              v-model.number="customDelayInput"
              type="number"
              min="1"
              max="1440"
              step="1"
              :disabled="offline || pending"
              class="delay-input tabular-nums"
            />
            <button
              type="submit"
              class="delay-submit-btn"
              :disabled="offline || pending"
            >
              预约启动
            </button>
          </form>
        </div>
      </section>

      <div v-if="consoleUrl" class="group-box">
        <a
          :href="consoleUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="console-link"
        >
          <span>打开充电桩控制台</span>
          <MdiIcon :path="mdiOpenInNew" :size="18" />
        </a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.detail-layout,
.detail-controls-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.hero-card {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-4);
  padding: 14px;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-tile-active);
}

@media (min-width: 640px) {
  .hero-card {
    grid-template-columns: 272px minmax(0, 1fr);
    align-items: center;
  }
}

.hero-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 0 var(--space-1);
}

.hero-readout {
  text-align: center;
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.1;
}

.hero-sub {
  text-align: center;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

@media (min-width: 640px) {
  .hero-readout,
  .hero-sub {
    text-align: left;
  }
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
  margin: 0;
}

@media (min-width: 640px) {
  .metric-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

.metric-card {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.metric-card dt {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.metric-card dd {
  margin: 4px 0 0;
  font-size: var(--text-base);
  font-weight: 600;
}

.fault-banner {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.fault-title {
  font-size: var(--text-sm);
  font-weight: 600;
}

.fault-items {
  margin-top: 2px;
  font-size: var(--text-xs);
  overflow-wrap: anywhere;
}

.group-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.sub-heading {
  font-size: var(--text-sm);
  font-weight: 600;
  margin-bottom: 10px;
}

.heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: 10px;
}

.heading-row .sub-heading {
  margin-bottom: 0;
}

.seg-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.seg-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.seg-pill[aria-pressed='true'] {
  background: var(--color-accent);
  color: var(--color-accent-ink);
  border-color: var(--color-accent);
  font-weight: 600;
}

.seg-pill:disabled,
.cancel-sched-btn:disabled,
.delay-submit-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.schedule-banner {
  margin-bottom: 10px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 600;
}

.cancel-sched-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-danger);
  background: var(--color-surface);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.schedule-controls {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.custom-delay-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.custom-delay-label {
  font-size: var(--text-xs);
  line-height: 1.2;
  color: var(--color-ink-muted);
  text-box: trim-both cap alphabetic;
}

.delay-input {
  width: 88px;
  min-height: var(--touch-min);
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-sm);
  line-height: 1.25;
}

.delay-submit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 16px;
  border-radius: var(--radius-pill);
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.console-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: var(--touch-min);
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-accent-text);
}
</style>
