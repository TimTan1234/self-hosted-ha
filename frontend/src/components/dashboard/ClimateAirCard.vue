<script setup lang="ts">
import { computed } from 'vue';
import { mdiAirPurifier, mdiChevronRight, mdiRadar, mdiWeatherWindy } from '@mdi/js';
import { airQualityLabel, type ClimateTelemetry } from '@/composables/useDashboardTelemetry';
import MdiIcon from '@/components/MdiIcon.vue';

const props = defineProps<{ climate: ClimateTelemetry }>();

const RING_R = 24;
const RING_C = 2 * Math.PI * RING_R;

const primaryTone = computed(() => props.climate.primaryPm25?.grade.tone ?? 'cool');
const filterItems = computed(() => props.climate.filters.slice(0, 2));
const hasChips = computed(() => Boolean(props.climate.temperature || props.climate.humidity || props.climate.illuminance));
</script>

<template>
  <RouterLink :to="climate.to ?? '/insights'" class="bento-card bento-air" :data-tone="primaryTone">
    <div class="bento-head">
      <MdiIcon class="head-icon" :path="climate.primaryPm25 ? mdiAirPurifier : mdiWeatherWindy" :size="20" />
      <h2>空气与环境</h2>
      <span v-if="climate.primaryPm25" class="bento-badge" :data-tone="climate.primaryPm25.grade.tone">
        {{ airQualityLabel(climate.primaryPm25.grade) }}
      </span>
      <span v-else-if="climate.occupiedRooms.length" class="bento-badge" data-tone="ok">
        <span class="bento-dot live" />有人
      </span>
      <span class="bento-head-end" aria-hidden="true"><MdiIcon :path="mdiChevronRight" :size="18" /></span>
    </div>

    <div v-if="climate.primaryPm25" class="pm-block">
      <div class="pm-head">
        <strong class="pm-value tabular-nums">{{ climate.primaryPm25.value }}<small>μg/m³</small></strong>
        <span class="pm-meta">{{ climate.primaryPm25.roomName }} PM2.5</span>
      </div>
      <div class="aqi-bar" aria-hidden="true">
        <span class="aqi-pin" :style="{ left: climate.primaryPm25.grade.pct + '%' }" />
      </div>
    </div>

    <div v-if="filterItems.length || (climate.occupiedRooms.length && climate.primaryPm25)" class="air-row">
      <div v-for="f in filterItems" :key="f.alias" class="filter-chip" :data-low="f.level < 20 || undefined">
        <div class="filter-ring">
          <svg viewBox="0 0 58 58" aria-hidden="true">
            <circle cx="29" cy="29" :r="RING_R" class="ring-track" fill="none" stroke-width="3.5" />
            <circle
              cx="29"
              cy="29"
              :r="RING_R"
              class="ring-fill"
              fill="none"
              stroke-width="3.5"
              stroke-linecap="round"
              :stroke-dasharray="RING_C.toFixed(2)"
              :stroke-dashoffset="(RING_C * (1 - f.level / 100)).toFixed(2)"
              transform="rotate(-90 29 29)"
            />
          </svg>
          <span class="ring-num tabular-nums">{{ f.level }}%</span>
        </div>
        <span class="filter-label">{{ f.roomName }}滤芯</span>
      </div>
      <div v-if="climate.occupiedRooms.length && climate.primaryPm25" class="radar-chip">
        <MdiIcon :path="mdiRadar" :size="18" />
        <span>{{ climate.occupiedRooms[0] }}有人</span>
      </div>
    </div>

    <div v-if="hasChips" class="env-chips">
      <span v-if="climate.temperature" class="env-chip tabular-nums">温度 {{ climate.temperature }}</span>
      <span v-if="climate.humidity" class="env-chip tabular-nums">湿度 {{ climate.humidity }}</span>
      <span v-if="climate.illuminance" class="env-chip tabular-nums">照度 {{ climate.illuminance }}</span>
    </div>
  </RouterLink>
</template>

<style src="./bento.css"></style>
<style scoped>
.bento-air {
  --air-accent: var(--color-ok);
  --bento-glow: radial-gradient(88% 82% at 88% 12%, color-mix(in oklab, var(--color-ok) 15%, transparent), transparent 68%);
}
.bento-air[data-tone='cool'] {
  --air-accent: var(--color-cool);
  --bento-glow: radial-gradient(88% 82% at 88% 12%, color-mix(in oklab, var(--color-cool) 16%, transparent), transparent 68%);
}
.bento-air[data-tone='warm'] {
  --air-accent: var(--color-warm);
  --bento-glow: radial-gradient(88% 82% at 88% 12%, color-mix(in oklab, var(--color-warm) 18%, transparent), transparent 68%);
}
.bento-air[data-tone='danger'] {
  --air-accent: var(--color-danger);
  --bento-glow: radial-gradient(88% 82% at 88% 12%, color-mix(in oklab, var(--color-danger) 20%, transparent), transparent 68%);
}
.head-icon { color: var(--air-accent); flex: none; }

.pm-block { display: grid; gap: 10px; }
.pm-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 8px; }
.pm-value { font: 300 38px/1 var(--font-digits); letter-spacing: -0.03em; }
.pm-value small { font-size: 15px; font-weight: 400; color: var(--color-ink-muted); margin-left: 5px; letter-spacing: 0; }
.pm-meta { font-size: var(--text-sm); color: var(--color-ink-muted); overflow-wrap: anywhere; }

.aqi-bar {
  position: relative;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--aqi-track);
  box-shadow: inset 0 1px 2px rgb(0 0 0 / 18%);
}
.aqi-pin {
  position: absolute;
  top: 50%;
  width: 16px;
  height: 16px;
  translate: -50% -50%;
  border-radius: 50%;
  background: var(--color-ink);
  border: 2.5px solid var(--color-bg);
  box-shadow: 0 2px 8px rgb(0 0 0 / 32%);
}

.air-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.filter-ring {
  position: relative;
  width: 58px;
  height: 58px;
  flex: none;
}
.filter-ring svg { width: 100%; height: 100%; display: block; }
.ring-track { stroke: color-mix(in oklab, var(--color-ink) 16%, transparent); }
.ring-fill { stroke: var(--color-ok); }
.filter-chip[data-low] .ring-fill { stroke: var(--color-warm); }
.ring-num {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font: 500 15px/1 var(--font-digits);
  letter-spacing: -0.03em;
  color: var(--color-ink);
}
.filter-label {
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.radar-chip {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--radius-pill);
  background: var(--color-ok-soft);
  color: color-mix(in oklab, var(--color-ok) 72%, var(--color-ink));
  font-size: var(--text-sm);
  font-weight: 500;
  overflow-wrap: anywhere;
}

.env-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.env-chip {
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--glass-chip);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  box-shadow: inset 0 1px 0 var(--glass-hi);
  overflow-wrap: anywhere;
}
</style>
