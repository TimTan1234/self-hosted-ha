<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { mdiAirFilter, mdiLightbulbOffOutline } from '@mdi/js';
import { Button } from '@ui-sdk/vue/button';
import { Input } from '@ui-sdk/vue/input';
import type { Device, SceneUpsertPayload, SensorDevice } from '@/api/types';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import {
  canTurnOffLight, filterLevel, isPresenceSensor, FILTER_THRESHOLD, VACANCY_MINUTES,
} from '@/utils/householdTemplates';

type Template = 'vacancy' | 'filter';
type Review = { title: string; description: string; confirmLabel: string } & (
  | { kind: 'vacancy'; payload: SceneUpsertPayload }
  | { kind: 'filter'; alias: string; threshold: number | null; previous: number | null }
);

const route = useRoute();
const devices = useDevicesStore();
const rooms = useRoomsStore();
const scenes = useScenesStore();
const connection = useConnectionStore();
const ui = useUiStore();
const active = ref<Template | null>(null);
const review = ref<Review | null>(null);
const pending = ref(false);
const error = ref('');
const sensorAlias = ref('');
const selected = ref<string[]>([]);
const minutes = ref<number | ''>(VACANCY_MINUTES);
const name = ref('');
const filterAlias = ref('');
const previous = ref<number | null>(null);
const threshold = ref<number | ''>(FILTER_THRESHOLD);
const connected = computed(() => connection.status === 'connected' && !connection.usingCachedSnapshot);
const all = computed(() => Object.values(devices.byAlias));
const sensors = computed(() => all.value.filter(isPresenceSensor));
const sensor = computed(() => sensors.value.find(d => d.alias === sensorAlias.value));
const lights = computed(() => {
  const room = sensor.value?.room;
  return room ? all.value.filter(d => canTurnOffLight(d, room)) : [];
});
const vacancyScenes = computed(() => scenes.scenes.filter(s => s.auto?.vacancy_room));
const alreadySet = computed(() => vacancyScenes.value.some(s => s.auto?.triggers[0]?.device === sensorAlias.value));
const filters = computed(() => all.value.filter((d): d is SensorDevice =>
  d.type === 'sensor' && 'filter_threshold' in d && (d.filter_threshold != null || filterLevel(d) !== null)));
const filter = computed(() => filters.value.find(d => d.alias === filterAlias.value));
const filterCount = computed(() => filters.value.filter(d => d.filter_threshold != null).length);
const changed = computed(() => filterAlias.value &&
  (!filter.value || (filter.value.filter_threshold ?? null) !== previous.value));
const canRemove = computed(() => previous.value !== null && filter.value && !changed.value
  && connection.wsStatus === 'connected' && !connection.usingCachedSnapshot && !connection.awaitingSnapshot);
const canSave = computed(() => draft(false) !== null);

function roomName(device: Device) { return rooms.roomById(device.room)?.name ?? device.room ?? '未分配'; }
function label(device: Device) { return roomName(device) + ' · ' + device.name; }
function chooseSensor(alias: string) {
  sensorAlias.value = alias;
  name.value = sensor.value ? (roomName(sensor.value).slice(0, 36) + '无人关灯') : '';
  selected.value = [];
  error.value = '';
}
function chooseFilter(alias: string) {
  filterAlias.value = alias;
  previous.value = filter.value?.filter_threshold ?? null;
  threshold.value = previous.value ?? FILTER_THRESHOLD;
  error.value = '';
}
function open(kind: Template, alias?: string) {
  if (pending.value) return;
  if (active.value === kind && !alias) { active.value = null; return; }
  active.value = kind;
  if (kind === 'vacancy') {
    minutes.value = VACANCY_MINUTES;
    chooseSensor(sensors.value[0]?.alias ?? '');
  } else {
    chooseFilter(alias ?? filters.value[0]?.alias ?? '');
  }
}

watch(() => typeof route.query.filter === 'string' && filters.value.find(d => d.alias === route.query.filter)?.alias,
  alias => { if (alias) open('filter', alias); }, { immediate: true });

function draft(remove: boolean): Review | null {
  if (active.value === 'vacancy' && !remove) {
    const device = sensor.value;
    const wait = minutes.value;
    const targets = lights.value.filter(d => selected.value.includes(d.alias) && d.available);
    if (!connected.value || !device || alreadySet.value || !name.value.trim() || !targets.length
      || targets.length !== selected.value.length || targets.length > 50 || !Number.isInteger(wait)
      || typeof wait !== 'number' || wait < 1 || wait > 1440) return null;
    return {
      kind: 'vacancy', title: '启用「' + name.value.trim() + '」？', confirmLabel: '确认保存并启用',
      description: label(device) + ' 从有人变为无人并持续 ' + wait + ' 分钟后，关闭'
        + targets.map(d => d.name).join('、') + '。全家共用，保存时不会关灯。',
      payload: {
        name: name.value.trim(), icon: 'mdi:lightbulb-off',
        actions: targets.map(d => ({ device: d.alias, action: 'turn_off', params: {} })),
        auto: {
          enabled: true, vacancy_room: device.room, cooldown_minutes: 0,
          triggers: [{ device: device.alias, kind: 'state', to: false, for_minutes: wait }],
        },
      },
    };
  }
  const device = filter.value;
  const value = threshold.value;
  if (active.value !== 'filter' || !device || changed.value) return null;
  if (remove ? !canRemove.value : (!connected.value || filterLevel(device) === null || value === previous.value
    || typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100)) return null;
  return {
    kind: 'filter', alias: device.alias, previous: previous.value, threshold: remove ? null : Number(value),
    title: remove ? '关闭滤芯提醒？' : '保存滤芯提醒？',
    confirmLabel: remove ? '确认关闭' : previous.value == null ? '确认保存并启用' : '确认保存',
    description: label(device) + (remove ? ' 将不再提醒，影响全家。'
      : ' 在余量为 ' + value + '% 及以下时提醒全家。余量回升后，首页提醒自动消失。'),
  };
}

async function save(approved: boolean) {
  const proposal = review.value;
  review.value = null;
  if (!approved || !proposal || pending.value) return;
  const current = draft(proposal.kind === 'filter' && proposal.threshold === null);
  if (JSON.stringify(proposal) !== JSON.stringify(current)) {
    error.value = '设备或设置已有变化，请重新核对';
    return;
  }
  pending.value = true;
  error.value = '';
  try {
    if (proposal.kind === 'vacancy') {
      await scenes.createScene(proposal.payload);
    } else {
      await devices.setFilterReminder(proposal.alias, proposal.threshold, proposal.previous);
      ui.pushToast(proposal.threshold === null ? '已关闭滤芯提醒' : '已保存滤芯提醒', 'success');
    }
    active.value = null;
    void nextTick(() => document.getElementById('template-' + proposal.kind)?.focus());
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败，请稍后再试';
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <section id="household-templates" class="templates" aria-labelledby="templates-heading">
    <div class="heading">
      <h2 id="templates-heading">常用模板</h2>
      <div class="choices">
        <Button id="template-vacancy" :aria-expanded="active === 'vacancy'" :disabled="pending"
          aria-controls="template-draft" @click="open('vacancy')">
          <MdiIcon :path="mdiLightbulbOffOutline" :size="20" />无人关灯
          <span v-if="vacancyScenes.length">{{ vacancyScenes.length }}</span>
        </Button>
        <Button id="template-filter" :aria-expanded="active === 'filter'" :disabled="pending"
          aria-controls="template-draft" @click="open('filter')">
          <MdiIcon :path="mdiAirFilter" :size="20" />滤芯提醒
          <span v-if="filterCount">{{ filterCount }}</span>
        </Button>
      </div>
    </div>
    <div v-show="active" id="template-draft">
      <form v-if="active" :aria-label="active === 'vacancy' ? '无人关灯草稿' : '滤芯提醒草稿'"
        :aria-busy="pending" @submit.prevent="review = draft(false)">
        <p v-if="!connected" role="status">等待设备同步，暂时无法启用。</p>
        <template v-if="active === 'vacancy'">
          <div v-for="item in vacancyScenes" :key="item.id" class="existing">
            <span>{{ item.name }} · {{ item.auto?.enabled ? '已启用' : '已暂停' }}</span>
            <RouterLink :to="{ name: 'scenes', query: { edit: item.id } }">编辑场景</RouterLink>
          </div>
          <p v-if="!sensors.length">需要在线的人体存在传感器。只检测移动的传感器无法判断静坐的人是否离开。</p>
          <template v-else>
            <label>人体存在传感器
              <select v-model="sensorAlias" :disabled="pending" required @change="chooseSensor(sensorAlias)">
                <option v-if="!sensor" value="" disabled>请选择传感器</option>
                <option v-for="d in sensors" :key="d.alias" :value="d.alias">{{ label(d) }}</option>
              </select>
            </label>
            <p v-if="alreadySet">此传感器已设置无人关灯，可在上方编辑场景。</p>
            <template v-else-if="sensor">
              <div class="fields">
                <label>场景名称
                  <Input v-model="name" :disabled="pending" required maxlength="40" />
                </label>
                <label>持续无人（分钟）
                  <input v-model.number="minutes" type="number" inputmode="numeric" required min="1"
                    max="1440" step="1" :disabled="pending" />
                </label>
              </div>
              <fieldset v-if="lights.length">
                <legend>选择要关闭的灯</legend>
                <div class="targets">
                  <label v-for="d in lights" :key="d.alias">
                    <input v-model="selected" type="checkbox" :value="d.alias"
                      :disabled="pending || (!d.available && !selected.includes(d.alias))" />
                    {{ d.name }}{{ d.available ? '' : '（离线）' }}
                  </label>
                </div>
              </fieldset>
              <p v-else>这个房间没有可关闭的灯。</p>
              <p v-if="selected.some(alias => !lights.some(d => d.alias === alias && d.available))" role="alert">
                有灯已离线或移出房间。<Button type="button" @click="selected = []">重新选择</Button>
              </p>
              <p v-else-if="lights.length">有人回来或传感器离线就取消本轮计时。保存后从下次离开开始，全家共用。</p>
            </template>
          </template>
        </template>
        <template v-else>
          <p v-if="!filters.length">需要能上报滤芯剩余百分比的传感器，请检查设备是否在线。</p>
          <template v-else>
            <div class="fields">
              <label>滤芯传感器
                <select v-model="filterAlias" required :disabled="pending" @change="chooseFilter(filterAlias)">
                  <option v-if="!filter" value="" disabled>请选择滤芯</option>
                  <option v-for="d in filters" :key="d.alias" :value="d.alias">{{ label(d) }}</option>
                </select>
              </label>
              <label>提醒阈值（%）
                <input v-model.number="threshold" type="number" inputmode="numeric" required min="0"
                  max="100" step="1" :disabled="pending" />
              </label>
            </div>
            <p v-if="changed && !pending" role="alert">
              家人已修改提醒或设备已变化，请重新核对。
              <Button type="button" @click="chooseFilter(filter?.alias ?? filters[0].alias)">重新载入提醒</Button>
            </p>
            <p v-else-if="filter && connected && filterLevel(filter) !== null">
              当前剩余 {{ filterLevel(filter) }}%。余量达到或低于设定值时，全家都能在首页看到提醒。
            </p>
            <p v-else-if="connected">暂时无法读取剩余百分比。恢复后会自动检查。</p>
          </template>
        </template>
        <p v-if="error" role="alert">{{ error }}</p>
        <footer>
          <Button v-if="active === 'filter' && previous !== null" type="button" class="remove"
            :disabled="!canRemove || pending" @click="review = draft(true)">关闭提醒</Button>
          <Button type="button" :disabled="pending" @click="open(active)">取消</Button>
          <Button v-if="active === 'filter' ? filters.length : sensor && !alreadySet && lights.length"
            type="submit" class="primary" :disabled="!canSave || pending">
            {{ pending ? '保存中…' : '核对设置' }}
          </Button>
        </footer>
      </form>
    </div>
    <ConfirmationDialog v-if="review" :title="review.title" :description="review.description"
      :confirm-label="review.confirmLabel" :positive="review.kind === 'vacancy' || review.threshold !== null"
      @answer="save" />
  </section>
</template>

<style scoped>
.templates { scroll-margin-top: var(--space-5); }
.heading, .choices, .existing, footer, button, a { display: flex; align-items: center; gap: var(--space-2); }
.heading, .existing { justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
h2 { font-size: var(--text-base); font-weight: 600; }
button, a {
  min-height: var(--touch-min);
  justify-content: center;
  font-weight: 600;
  padding: 0 14px;
  border: 1px solid var(--color-border-control);
  border-radius: var(--radius-sm);
  color: var(--color-ink);
  background: var(--color-surface);
}
.choices button { border-radius: var(--radius-pill); }
.choices span { font-variant-numeric: tabular-nums; }
button[aria-expanded="true"], button:hover:not(:disabled) {
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}
form {
  display: grid;
  gap: var(--space-4);
  padding: var(--space-4);
  margin-top: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  overflow-wrap: anywhere;
}
form > *, .fields > * { min-width: 0; }
.fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(145px, 28%); gap: var(--space-4); }
label, legend { font-weight: 500; font-size: var(--text-sm); }
label { display: grid; gap: var(--space-2); }
input:not([type=checkbox]), select {
  min-width: 0;
  width: 100%;
  min-height: var(--touch-min);
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  color: var(--color-ink);
  border: 1px solid var(--color-border-control);
  background-color: var(--color-bg);
  font-size: 16px;
}
select { padding-right: 36px; }
fieldset { margin: 0; padding: 0; border: 0; }
legend { padding: 0; }
.targets { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(130px, 100%), 1fr)); gap: 0 12px; }
.targets label { display: flex; align-items: center; min-height: var(--touch-min); cursor: pointer; }
.targets input { flex: none; height: 20px; width: 20px; accent-color: var(--color-accent); }
p { color: var(--color-ink-muted); font-size: var(--text-sm); line-height: 1.6; }
p[role="alert"], .remove { color: var(--color-danger); }
footer { justify-content: flex-end; flex-wrap: wrap; }
.remove { margin-right: auto; border: 0; padding: 0; }
button.primary { background: var(--color-accent); border-color: transparent; color: var(--color-accent-ink); }
button.primary:hover:not(:disabled) { background: var(--color-accent-hover); color: var(--color-accent-ink); }
button:disabled { color: var(--color-ink-muted); background: var(--color-bg-subtle); cursor: not-allowed; }
@media (max-width: 540px) {
  .fields { grid-template-columns: minmax(0, 1fr); }
  .choices { flex: 1 0 100%; }
  .choices button { flex: 1; padding-inline: 6px; }
  footer button { padding-inline: 10px; }
}
</style>
